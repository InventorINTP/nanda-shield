/**
 * redact.js — local PII / secret redaction. Runs inside the browser BEFORE any
 * text is handed to an agent or (in Live mode) to an LLM provider.
 *
 * The redaction report never stores the raw values — only type + placeholder.
 */

export function luhnValid(digits) {
  const d = String(digits).replace(/\D/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function ibanValid(s) {
  const t = String(s).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(t)) return false;
  const rearranged = t.slice(4) + t.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const dgt of v) rem = (rem * 10 + (dgt.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

const validYmd6 = (s) => {
  const mm = Number(s.slice(2, 4));
  const dd = Number(s.slice(4, 6));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
};

const DETECTORS = [
  { type: 'SECRET', priority: 0, re: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})\b/g },
  { type: 'EMAIL', priority: 1, re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { type: 'RRN', priority: 2, re: /\b\d{6}-[1-4]\d{6}\b/g, ok: (s) => validYmd6(s) },
  { type: 'SSN', priority: 3, re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g },
  { type: 'CARD', priority: 4, re: /\b\d(?:[ -]?\d){12,18}\b/g, ok: (s) => luhnValid(s) },
  {
    type: 'IBAN',
    priority: 5,
    re: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{1,4}){3,9}\b/g,
    // trim trailing groups until the mod-97 checksum validates
    refine: (s) => {
      const parts = s.split(' ');
      for (let n = parts.length; n >= 2; n--) {
        const cand = parts.slice(0, n).join(' ');
        if (ibanValid(cand)) return cand;
      }
      return null;
    },
  },
  {
    type: 'PHONE',
    priority: 6,
    re: /(?<![\w.])\+?\d[\d\s().-]{7,}\d(?![\w])/g,
    ok: (s) => {
      const digits = s.replace(/\D/g, '');
      if (digits.length < 9 || digits.length > 15) return false;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s.trim())) return false; // ISO date
      const hasSep = /[\s().-]/.test(s.trim());
      return s.trim().startsWith('+') || s.trim().startsWith('0') || hasSep;
    },
  },
];

/**
 * @param {string} text
 * @returns {{text:string, redactions:{type:string, token:string}[], counts:Record<string,number>, total:number}}
 */
export function redactPII(text) {
  const src = String(text ?? '');
  const hits = [];
  for (const d of DETECTORS) {
    d.re.lastIndex = 0;
    let m;
    while ((m = d.re.exec(src))) {
      let value = m[0];
      if (d.refine) {
        value = d.refine(value);
        if (!value) continue;
      } else if (d.ok && !d.ok(value)) continue;
      hits.push({ start: m.index, end: m.index + value.length, type: d.type, priority: d.priority });
    }
  }
  hits.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);
  const kept = [];
  let cursor = -1;
  for (const h of hits) {
    if (h.start >= cursor) {
      kept.push(h);
      cursor = h.end;
    }
  }
  const counters = {};
  const redactions = [];
  let out = '';
  let last = 0;
  for (const h of kept) {
    counters[h.type] = (counters[h.type] || 0) + 1;
    const token = `[${h.type}_${counters[h.type]}]`;
    out += src.slice(last, h.start) + token;
    last = h.end;
    redactions.push({ type: h.type, token });
  }
  out += src.slice(last);
  return { text: out, redactions, counts: counters, total: redactions.length };
}
