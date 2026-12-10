/**
 * render.js — DOM rendering helpers. Only textContent / DOM nodes are used (never innerHTML),
 * because document text and LLM output are untrusted.
 */
import { findQuoteSpan } from './parser.js';
import { label } from './rules.js';
import { describeVerdict } from './scoring.js';

export function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}

export const AGENT_NAMES = { user: 'Document', scout: 'Scout', critic: 'Red-Team Critic', guard: 'Privacy & Consent Guard', arbiter: 'Arbiter', report: 'Report' };
export const agentName = (id) => AGENT_NAMES[id] || id;
const sevDots = (n) => '●'.repeat(n) + '○'.repeat(5 - n);

/* ----------------------------------------------------------- timeline */

const count = (arr, fn) => arr.filter(fn).length;

/** One-line, human description of a message or reply for the timeline. */
export function describe(entry) {
  const p = entry.payload ?? {};
  if (entry.kind === 'message') {
    switch (entry.type) {
      case 'sanitize': return `Raw document (${p.text?.length ?? 0} chars) enters the trust boundary`;
      case 'analyze': return `Sanitised document handed off${p.document?.redacted_count ? ` (${p.document.redacted_count} PII tokens redacted)` : ''}`;
      case 'challenge': return `${p.findings?.length ?? 0} findings to verify and break`;
      case 'audit': return 'Document + findings for privacy & consent audit';
      case 'audit_result': return `${p.privacy_findings ?? 0} privacy findings · consent score ${p.consent_score ?? '?'}/100`;
      case 'adjudicate': return `Challenges, misses and privacy findings submitted for ruling`;
      case 'defend': return `Rebut the Critic on ${p.finding?.id}: “${p.challenge?.verdict}” (${p.challenge?.scope ?? 'n/a'})`;
      case 'report': return `${p.verdict} · risk ${p.risk}/100`;
      default: return entry.type;
    }
  }
  if (entry.kind === 'reply') {
    switch (entry.type) {
      case 'sanitize': return `${p.stats?.tokens_redacted ?? 0} PII tokens redacted locally — raw values discarded`;
      case 'analyze': return `${p.findings?.length ?? 0} findings raised (${count(p.findings || [], (f) => f.severity >= 4)} high severity)`;
      case 'challenge': {
        const c = p.challenges || [];
        return `${count(c, (x) => x.verdict === 'reject')} rejected · ${count(c, (x) => x.verdict === 'downgrade')} downgraded · ${count(c, (x) => x.verdict === 'escalate')} escalated · ${p.missed?.length ?? 0} missed issues added`;
      }
      case 'audit': return `${p.privacy_findings?.length ?? 0} privacy findings · consent score ${p.consent_score}/100`;
      case 'defend': return `Scout ${p.stance === 'concede' ? 'concedes' : p.stance === 'partial' ? 'partly defends' : 'defends'} ${p.finding_id}: ${p.evidence}`;
      case 'adjudicate': return `${p.verdict} · risk ${p.risk}/100 · ${p.findings?.length ?? 0} verified findings, ${p.withdrawn?.length ?? 0} withdrawn`;
      default: return 'reply';
    }
  }
  if (entry.kind === 'retry') return `Attempt ${entry.attempt} failed (${entry.code}: ${entry.message}) — retrying in ${entry.delayMs} ms`;
  if (entry.kind === 'timeout') return `${agentName(entry.agent)} timed out after ${entry.timeoutMs} ms`;
  if (entry.kind === 'error') return `${agentName(entry.agent)} failed: ${entry.message}`;
  if (entry.kind === 'note') return entry.text;
  return entry.kind;
}

const SHOWN = new Set(['message', 'reply', 'retry', 'timeout', 'error', 'note']);

export function timelineItem(entry) {
  if (!SHOWN.has(entry.kind)) return null;
  const actor = entry.kind === 'reply' ? entry.from : entry.kind === 'message' ? entry.from : entry.agent;
  const target = entry.kind === 'reply' ? entry.to : entry.to;
  const dispute = (entry.kind === 'message' && entry.type === 'defend') || (entry.kind === 'reply' && (entry.type === 'defend' || entry.type === 'challenge'));
  const cls = ['msg', `ag-${actor || 'user'}`, entry.kind, dispute ? 'dispute' : '', entry.kind === 'error' || entry.kind === 'timeout' ? 'bad' : '', entry.kind === 'retry' ? 'warn' : ''].filter(Boolean).join(' ');
  const head = h(
    'div',
    { class: 'msg-head' },
    h('span', { class: 'seq', text: `#${entry.seq}` }),
    h('span', { class: 'who', text: entry.kind === 'message' || entry.kind === 'reply' ? `${agentName(entry.from)} → ${agentName(entry.to)}` : agentName(entry.agent) }),
    entry.type ? h('span', { class: `chip t-${entry.kind}`, text: `${entry.kind === 'reply' ? '↩ ' : ''}${entry.type}` }) : h('span', { class: `chip t-${entry.kind}`, text: entry.kind }),
    entry.handoff ? h('span', { class: 'chip hand', text: 'handoff' }) : null,
    entry.oneWay ? h('span', { class: 'chip sig', text: 'signal' }) : null,
    entry.depth ? h('span', { class: 'chip nest', text: `nested ×${entry.depth}` }) : null,
    h('span', { class: 'time', text: `+${(entry.t / 1000).toFixed(2)}s` }),
  );
  const body = h('p', { class: 'msg-body', text: describe(entry) });
  const li = h('li', { class: cls, dataset: { kind: entry.kind, type: entry.type || '' } }, head, body);
  if (entry.payload !== undefined && (entry.kind === 'message' || entry.kind === 'reply')) {
    let json = JSON.stringify(entry.payload, null, 2);
    const full = json.length;
    if (json.length > 3500) json = `${json.slice(0, 3500)}\n… (${full - 3500} more chars — full JSON in Inspector → Run trace)`;
    li.append(h('details', { class: 'json-d' }, h('summary', { text: 'JSON message' }), h('pre', { text: json })));
  }
  return li;
}

/* ------------------------------------------------------------- results */

export function renderVerdict(container, report, meta) {
  const v = report.verdict;
  container.replaceChildren(
    h(
      'div',
      { class: `verdict v-${v.toLowerCase()}`, dataset: { verdict: v }, id: 'verdict-card' },
      h('div', { class: 'v-main' }, h('span', { class: 'v-label', text: v }), h('span', { class: 'v-risk' }, h('b', { text: String(report.risk) }), h('small', { text: '/100 risk' }))),
      h('p', { class: 'v-text', text: describeVerdict(v) }),
      h('p', { class: 'v-sum', text: report.summary }),
      meta?.engine ? h('p', { class: 'muted small', text: `Engine: ${meta.engine}` }) : null,
    ),
  );
}

export function renderDelta(container, report) {
  const m = report.metrics;
  const bar = (title, value, sub, cls) =>
    h(
      'div',
      { class: `bar ${cls}` },
      h('div', { class: 'bar-top' }, h('span', { text: title }), h('b', { text: String(value) })),
      h('div', { class: 'track', role: 'img', 'aria-label': `${title}: ${value} out of 100` }, h('span', { class: 'fill', style: `width:${value}%` })),
      h('small', { class: 'muted', text: sub }),
    );
  const missed = m.added_by_critic + m.added_by_guard;
  container.replaceChildren(
    h(
      'div',
      { class: 'delta' },
      h('h3', { text: 'Why a network beats one pass' }),
      bar('Scout alone (single pass)', report.scout_only_risk, `${m.initial_findings} flags — ${m.rejected} of them did not survive review`, 'solo'),
      bar('Verified by the network', report.risk, `${m.final_active} verified findings — ${missed} issue${missed === 1 ? '' : 's'} the single pass missed`, 'net'),
    ),
  );
}

export function renderMetrics(container, report) {
  const m = report.metrics;
  const chip = (n, text, cls) => (n ? h('span', { class: `chip-big ${cls}` }, h('b', { text: String(n) }), ` ${text}`) : null);
  container.replaceChildren(
    chip(m.rejected, m.rejected === 1 ? 'false alarm removed' : 'false alarms removed', 'rm'),
    chip(m.downgraded, 'severity downgraded', 'dn'),
    chip(m.escalated, m.escalated === 1 ? 'compound risk escalated' : 'compound risks escalated', 'up'),
    chip(m.added_by_critic + m.added_by_guard, 'issues Scout missed', 'add'),
    chip(m.disputes, m.disputes === 1 ? 'dispute settled by rebuttal' : 'disputes settled by rebuttal', 'dsp'),
    chip(m.corroborated, 'cross-agent corroborations', 'cor'),
    report.degraded?.length ? h('span', { class: 'chip-big bad' }, h('b', { text: '!' }), ` degraded: ${report.degraded.join(', ')}`) : null,
  );
}

const ACTION_TEXT = { flag: 'flagged', raise: 'raised', upheld: 'upheld', downgrade: 'downgraded', reject: 'rejected', escalate: 'escalated', accept: 'accepted challenge', restore: 'restored', compromise: 'compromise', partial: 'partial', corroborate: 'corroborated' };

export function findingCard(f, { withdrawn = false } = {}) {
  const chain = h(
    'ol',
    { class: 'chain' },
    f.history.map((s) =>
      h(
        'li',
        { class: `step ag-${s.agent}`, title: s.reason || '' },
        h('b', { text: agentName(s.agent).replace('Privacy & Consent ', '') }),
        ` ${ACTION_TEXT[s.action] || s.action}`,
        s.action === 'reject' || (withdrawn && s.severity === 0) ? null : h('span', { class: 'sv', text: ` S${s.severity}` }),
      ),
    ),
  );
  const reasons = f.history.filter((s) => s.reason && s.action !== 'flag' && s.action !== 'raise');
  return h(
    'article',
    { class: `finding sev-${f.severity} ${withdrawn ? 'wd' : ''}`, id: `f-${f.id}`, dataset: { id: f.id, category: f.category } },
    h(
      'header',
      {},
      h('span', { class: 'badge', text: f.label || label(f.category) }),
      withdrawn ? h('span', { class: 'sev', text: 'withdrawn' }) : h('span', { class: 'sev', title: `severity ${f.severity} of 5`, text: `${sevDots(f.severity)} S${f.severity}` }),
      h('span', { class: 'conf', text: `${Math.round(f.confidence * 100)}% conf.` }),
      f.initial_severity !== f.severity && !withdrawn ? h('span', { class: f.severity > f.initial_severity ? 'delta-up' : 'delta-dn', text: `${f.severity > f.initial_severity ? '▲' : '▼'} from S${f.initial_severity}` }) : null,
      h('span', { class: `src ag-${f.initial_agent}`, text: `${f.id} · by ${agentName(f.initial_agent).split(' ')[0]}` }),
    ),
    h('blockquote', { text: f.quote }),
    h('p', { class: 'claim', text: f.claim }),
    chain,
    reasons.length ? h('details', { class: 'why' }, h('summary', { text: 'Why the severity changed' }), h('ul', {}, reasons.map((s) => h('li', {}, h('b', { text: `${agentName(s.agent)}: ` }), s.reason)))) : null,
    f.recommendation && !withdrawn ? h('p', { class: 'rec', text: `→ ${f.recommendation}` }) : null,
  );
}

export function renderFindings(report) {
  document.getElementById('findings').replaceChildren(...(report.findings.length ? report.findings.map((f) => findingCard(f)) : [h('p', { class: 'muted', text: 'No findings — nothing in this document matched the risk patterns. Read it anyway.' })]));
  document.getElementById('withdrawn').replaceChildren(...report.withdrawn.map((f) => findingCard(f, { withdrawn: true })));
  document.getElementById('withdrawn-count').textContent = `(${report.withdrawn.length})`;
  document.getElementById('withdrawn-wrap').hidden = report.withdrawn.length === 0;
}

export function renderLedger(report) {
  const icon = { challenge: '⚔', escalation: '▲', rebuttal: '🛡', ruling: '⚖', added: '＋', corroboration: '✓✓', ignored: '∅' };
  document.getElementById('ledger').replaceChildren(
    ...(report.ledger.length ? report.ledger.map((l) => h('li', { class: `ag-${l.agent} k-${l.kind}` }, h('span', { class: 'ic', 'aria-hidden': 'true', text: icon[l.kind] || '•' }), h('span', { text: l.text }))) : [h('li', { class: 'muted', text: 'No disputes — the agents agreed.' })]),
  );
  document.getElementById('asks').replaceChildren(...(report.negotiation_asks.length ? report.negotiation_asks.map((a) => h('li', { text: a })) : [h('li', { class: 'muted', text: 'Nothing to ask.' })]));
}

const CHECK_LABELS = { purpose_limitation: 'Purpose limitation', granular_consent: 'Granular consent', easy_withdrawal: 'Easy withdrawal', retention_limit: 'Retention limit', cross_border_safeguards: 'Cross-border safeguards', third_party_disclosure: 'Third-party disclosure' };

export function renderConsent(container, checks, score) {
  const vals = Object.values(checks || {});
  if (!vals.length || vals.every((v) => v === 'n/a')) {
    container.replaceChildren();
    return;
  }
  container.replaceChildren(
    h('h4', { text: `Consent hygiene (heuristic) — ${score ?? '?'}/100` }),
    h('ul', { class: 'checks' }, Object.entries(checks).map(([k, v]) => h('li', { class: `ck-${v.replace('/', '')}` }, h('span', { class: 'ckv', text: v === 'pass' ? '✓' : v === 'fail' ? '✕' : v === 'warn' ? '!' : '–' }), ` ${CHECK_LABELS[k] || k}`))),
  );
}

/** Document view with verified findings highlighted. */
export function renderDocument(pre, text, findings) {
  const spans = [];
  for (const f of findings) {
    const s = findQuoteSpan(text, f.quote);
    if (s) spans.push({ ...s, f });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  let cursor = -1;
  for (const s of spans) {
    if (s.start >= cursor) {
      kept.push(s);
      cursor = s.end;
    }
  }
  const out = [];
  const pushPlain = (t) => {
    // style redaction tokens
    const re = /\[(?:EMAIL|PHONE|CARD|IBAN|SSN|RRN|SECRET)_\d+\]/g;
    let last = 0;
    let m;
    while ((m = re.exec(t))) {
      if (m.index > last) out.push(t.slice(last, m.index));
      out.push(h('span', { class: 'redacted', text: m[0], title: 'Redacted locally before any agent saw it' }));
      last = m.index + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
  };
  let pos = 0;
  for (const s of kept) {
    pushPlain(text.slice(pos, s.start));
    out.push(
      h('mark', {
        class: `hl sev-${s.f.severity}`,
        text: text.slice(s.start, s.end),
        title: `${s.f.id} · ${label(s.f.category)} · S${s.f.severity}`,
        dataset: { id: s.f.id },
        tabindex: '0',
        onclick: () => document.getElementById(`f-${s.f.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
      }),
    );
    pos = s.end;
  }
  pushPlain(text.slice(pos));
  pre.replaceChildren(...out);
}
