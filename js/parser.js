/**
 * parser.js — robust JSON extraction from LLM output, a small JSON-Schema-subset
 * validator (used to enforce the message schemas published in agent-network.json),
 * and quote-grounding helpers ("LLM proposes, deterministic verifier disposes").
 */

/* ------------------------------------------------------------ text helpers */

export function normText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[*_`#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const tokenize = (s) =>
  normText(s)
    .split(' ')
    .map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);

function longestRun(a, b) {
  // longest common contiguous token run (DP, O(n*m) – fine for clause-sized inputs)
  let best = 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/** Is `quote` (verbatim, modulo whitespace/case/quote-style/ellipsis) present in `doc`? */
export function isGrounded(doc, quote) {
  const d = normText(doc);
  const q = normText(quote);
  if (q.length < 8) return { grounded: false, ratio: 0 };
  if (d.includes(q)) return { grounded: true, ratio: 1 };
  const frags = q
    .split('...')
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  if (frags.length > 1) {
    const found = frags.filter((f) => d.includes(f)).length;
    const total = frags.reduce((n, f) => n + f.length, 0);
    return { grounded: found === frags.length && total >= 12, ratio: found / frags.length };
  }
  const qt = tokenize(q);
  if (qt.length < 3) return { grounded: false, ratio: 0 };
  const ratio = longestRun(qt, tokenize(d)) / qt.length;
  return { grounded: ratio >= 0.9, ratio: Number(ratio.toFixed(3)) };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Locate the character span of a quote inside the original (un-normalised) document. */
export function findQuoteSpan(doc, quote) {
  const q = String(quote ?? '').trim();
  if (q.length < 8) return null;
  const parts = q
    .split(/\.\.\.|…/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  const build = (s) =>
    new RegExp(
      escapeRe(s)
        .replace(/[‘’']/g, "['‘’]")
        .replace(/[“”"]/g, '["“”]')
        .replace(/\s+/g, '\\s+'),
      'i',
    );
  try {
    const first = build(parts[0] || q).exec(doc);
    if (!first) return null;
    if (parts.length <= 1) return { start: first.index, end: first.index + first[0].length };
    const lastRe = build(parts[parts.length - 1]);
    const tail = doc.slice(first.index + first[0].length);
    const last = lastRe.exec(tail);
    if (!last) return { start: first.index, end: first.index + first[0].length };
    const end = first.index + first[0].length + last.index + last[0].length;
    return { start: first.index, end };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ JSON extract */

function scanBalanced(s, from) {
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') {
      stack.pop();
      if (!stack.length) return { end: i + 1, closed: true, stack: [], inStr: false };
    }
  }
  return { end: s.length, closed: false, stack: [...stack], inStr };
}

const tryParse = (s) => {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch (error) {
    return { ok: false, error };
  }
};

function lightRepair(s) {
  return s
    .replace(/[“”]/g, '"')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/^﻿/, '');
}

function closeTruncated(str, stack, inStr) {
  let cur = str;
  for (let n = 0; n < 24; n++) {
    const cand = lightRepair(cur + (inStr ? '"' : '') + stack.slice().reverse().join(''));
    const r = tryParse(cand);
    if (r.ok) return r.value;
    const cut = Math.max(cur.lastIndexOf(','), cur.lastIndexOf('{'), cur.lastIndexOf('['));
    if (cut <= 0) break;
    cur = cur.slice(0, cur[cut] === ',' ? cut : cut + 1);
    // re-scan to learn the new stack state
    const sc = scanBalanced(cur, 0);
    stack = sc.stack;
    inStr = sc.inStr;
  }
  return undefined;
}

/**
 * Extract the first JSON object/array from arbitrary model output.
 * Handles ```json fences, leading/trailing prose, trailing commas, smart quotes
 * and truncated output (best effort).
 * @returns {{ok:true,value:any,repaired:boolean,source:string}|{ok:false,error:string}}
 */
export function extractJson(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty response' };
  const candidates = [];
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(text))) candidates.push({ s: m[1], source: 'fence' });
  const unclosed = /```(?:json|JSON)?\s*([\s\S]*)$/.exec(text);
  if (unclosed && !candidates.length) candidates.push({ s: unclosed[1], source: 'fence' });
  candidates.push({ s: text, source: 'raw' });

  for (const { s, source } of candidates) {
    const trimmed = s.trim();
    let r = tryParse(trimmed);
    if (r.ok && typeof r.value === 'object' && r.value !== null) return { ok: true, value: r.value, repaired: false, source };
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '{' && s[i] !== '[') continue;
      const sc = scanBalanced(s, i);
      const slice = s.slice(i, sc.end);
      if (sc.closed) {
        r = tryParse(slice);
        if (r.ok) return { ok: true, value: r.value, repaired: false, source: source === 'raw' ? 'embedded' : source };
        r = tryParse(lightRepair(slice));
        if (r.ok) return { ok: true, value: r.value, repaired: true, source: source === 'raw' ? 'embedded' : source };
      } else {
        const v = closeTruncated(slice, sc.stack, sc.inStr);
        if (v !== undefined) return { ok: true, value: v, repaired: true, source: 'truncated' };
      }
      break; // only the first opening bracket is a real candidate
    }
  }
  return { ok: false, error: 'no JSON object found in response' };
}

/* ------------------------------------------------------------------ schema */

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

function resolveRef(ref, root) {
  if (!ref.startsWith('#/')) return undefined;
  return ref
    .slice(2)
    .split('/')
    .reduce((o, k) => (o == null ? o : o[k.replace(/~1/g, '/').replace(/~0/g, '~')]), root);
}

/**
 * Validate `value` against a JSON-Schema subset:
 * type, enum, const, required, properties, additionalProperties(false), items, minItems, maxItems,
 * minLength, maxLength, pattern, minimum, maximum, $ref (local "#/..."), oneOf/anyOf (first match).
 * @returns {string[]} list of human-readable errors (empty when valid)
 */
export function validate(value, schema, { root = schema, path = '$' } = {}) {
  const errs = [];
  if (!schema || schema === true) return errs;
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root);
    if (!target) return [`${path}: unresolved $ref ${schema.$ref}`];
    return validate(value, target, { root, path });
  }
  if (schema.anyOf || schema.oneOf) {
    const opts = schema.anyOf || schema.oneOf;
    const ok = opts.some((s) => validate(value, s, { root, path }).length === 0);
    return ok ? errs : [`${path}: does not match any allowed shape`];
  }
  const t = typeOf(value);
  if (schema.type) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const match = allowed.some((a) => a === t || (a === 'number' && t === 'integer'));
    if (!match) return [`${path}: expected ${allowed.join('|')}, got ${t}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: must be one of ${schema.enum.join(', ')}`);
  if ('const' in schema && value !== schema.const) errs.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) errs.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength != null && value.length > schema.maxLength) errs.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) errs.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errs.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errs.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(v, schema.items, { root, path: `${path}[${i}]` })));
  }
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) errs.push(`${path}.${k}: required`);
    const props = schema.properties || {};
    for (const [k, s] of Object.entries(props)) if (k in value) errs.push(...validate(value[k], s, { root, path: `${path}.${k}` }));
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) if (!(k in props)) errs.push(`${path}.${k}: unexpected property`);
    }
  }
  return errs;
}

/** Validate a protocol message against the schemas published in agent-network.json. */
export function validateMessage(manifest, type, direction, payload) {
  const spec = manifest?.messages?.[type];
  if (!spec) return [`unknown message type "${type}"`];
  const schema = spec[direction];
  if (!schema) return [];
  return validate(payload, schema, { root: manifest });
}

/* ------------------------------------------------------------- normalisers */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function slugify(s) {
  return (
    String(s ?? 'other')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'other'
  );
}

/** Coerce a raw (possibly LLM-produced) finding into the canonical shape, or null. */
export function normalizeFinding(raw, { idPrefix = 'F', index = 0, source } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const quote = str(raw.quote ?? raw.clause ?? raw.excerpt ?? raw.text, 600);
  const claim = str(raw.claim ?? raw.issue ?? raw.summary ?? raw.description, 400);
  if (quote.length < 8 || claim.length < 3) return null;
  let sev = Math.round(Number(raw.severity));
  if (!Number.isFinite(sev)) sev = 3;
  let conf = Number(raw.confidence);
  if (!Number.isFinite(conf)) conf = 0.6;
  if (conf > 1) conf = conf / 100;
  const f = {
    id: str(raw.id, 40) || `${idPrefix}${index + 1}`,
    quote,
    category: slugify(raw.category),
    severity: clamp(sev, 1, 5),
    confidence: Number(clamp(conf, 0, 1).toFixed(2)),
    claim,
  };
  const rec = str(raw.recommendation ?? raw.advice, 400);
  if (rec) f.recommendation = rec;
  if (source) f.source = source;
  return f;
}
