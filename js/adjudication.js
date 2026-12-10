/**
 * adjudication.js — the Arbiter's engine-independent core.
 *
 * Flow: apply Critic challenges → ask Scout to rebut disputed ones (real agent-to-agent
 * requests) → resolve each dispute under explicit rules → merge Critic/Guard additions
 * → score locally → assemble the report.
 *
 * Dispute rules (documented in docs/ARCHITECTURE.md):
 *  R1  Grounded evidence beats assertion.
 *  R2  Mitigating language in the SAME clause wins over the original flag.
 *  R3  Mitigation in a different clause cannot neutralise an unconditional clause → compromise + ask.
 *  R4  A mitigator that is itself flagged as ineffective is void → restore.
 */
import { applyChallenge, applyResolution, applyCorroboration, withHistory, aggregateRisk, verdictFor, bySeverityDesc } from './scoring.js';
import { familyOf, ASKS, label } from './rules.js';
import { splitClauses, clauseIndexForQuote } from './clauses.js';

const snip = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Default rule-based decision for a disputed finding. */
export function heuristicDecision(item, challenge, defense) {
  if (!defense) return { decision: 'accept', rationale: 'No rebuttal received from Scout; the Critic challenge stands (R1).' };
  if (defense.stance === 'concede') return { decision: 'accept', rationale: `Scout conceded: ${defense.evidence} (R1).` };
  if (defense.stance === 'partial') {
    return { decision: 'partial', proposedSeverity: defense.proposed_severity, rationale: `Scout partially defended and proposed severity ${defense.proposed_severity ?? '?'}; accepted within the Critic's bounds.` };
  }
  if (defense.undermined_mitigator) return { decision: 'restore', rationale: `${defense.evidence} Original severity restored (R4).` };
  if (challenge.scope === 'same-clause') return { decision: 'accept', rationale: 'Mitigation sits in the same clause and wins over the flag (R2).' };
  return { decision: 'compromise', rationale: `Mitigation is in a different clause while this clause is unconditional — severity split between Scout and Critic, and the conflict becomes a question for the counter-party (R3).` };
}

function ensureUnique(list, used, prefix) {
  return list.map((f) => {
    let id = f.id;
    let n = 1;
    while (used.has(id)) id = `${prefix}${used.size + n++}`;
    used.add(id);
    return id === f.id ? f : { ...f, id };
  });
}

/**
 * @param {object} ctx   runtime context of the Arbiter (for ctx.request to Scout)
 * @param {object} payload  'adjudicate' message payload
 * @param {object} [opts]
 * @param {Function} [opts.decide]  (item, challenge, defense) => {decision, rationale, proposedSeverity} (may be async)
 * @param {Function} [opts.narrate] async ({verdict,risk,...}) => {summary, asks?}
 * @param {string}   [opts.engineName]
 */
export async function adjudicateCore(ctx, payload, { decide = heuristicDecision, narrate, engineName = 'heuristic-rules@1' } = {}) {
  const { document_text: doc, challenges = [], consent_score, degraded = [] } = payload;
  const used = new Set();
  const findings = ensureUnique(payload.findings, used, 'S');
  const missed = ensureUnique(payload.missed || [], used, 'C');
  const privacy = ensureUnique(payload.privacy_findings || [], used, 'G');

  const clauses = splitClauses(doc);
  const ciCache = new Map();
  const ciOf = (it) => {
    if (!ciCache.has(it.id)) ciCache.set(it.id, clauseIndexForQuote(clauses, doc, it.quote));
    return ciCache.get(it.id);
  };

  const ledger = [];
  const metrics = {
    initial_findings: findings.length,
    rejected: 0,
    downgraded: 0,
    escalated: 0,
    added_by_critic: 0,
    added_by_guard: 0,
    corroborated: 0,
    disputes: 0,
    scout_conceded: 0,
    scout_defended: 0,
    restored: 0,
    compromised: 0,
    ungrounded_rejected: 0,
  };

  const scoutOnlyRisk = aggregateRisk(findings.map((f) => ({ ...f, status: 'active' })));
  const scoutOnlyVerdict = verdictFor(scoutOnlyRisk, findings.map((f) => ({ ...f, status: 'active' })));

  const chBy = new Map(challenges.map((c) => [c.finding_id, c]));
  const origBy = new Map(findings.map((f) => [f.id, { severity: f.severity, confidence: f.confidence }]));
  let items = findings.map((f) => withHistory({ ...f, source: f.source || 'scout' }, 'scout', 'flag', f.claim));

  /* 1 — apply Critic challenges */
  items = items.map((it) => {
    const c = chBy.get(it.id);
    if (!c) return it;
    if (c.verdict === 'reject') {
      metrics.rejected++;
      if (c.grounded === false) metrics.ungrounded_rejected++;
    }
    if (c.verdict === 'downgrade') metrics.downgraded++;
    if (c.verdict === 'escalate') metrics.escalated++;
    if (c.verdict !== 'upheld') {
      ledger.push({
        finding_id: it.id,
        kind: c.verdict === 'escalate' ? 'escalation' : 'challenge',
        agent: 'critic',
        verdict: c.verdict,
        text: `Critic ${c.verdict === 'reject' ? 'rejected' : c.verdict === 'downgrade' ? 'downgraded' : 'escalated'} ${it.id} (${label(it.category)}): ${c.reason}`,
      });
    }
    return applyChallenge(it, c);
  });

  /* 2 — Scout rebuttals for disputed findings (real agent-to-agent requests) */
  const isDispute = (it) => {
    const c = chBy.get(it.id);
    return !!c && (c.verdict === 'reject' || c.verdict === 'downgrade') && c.grounded !== false && origBy.get(it.id).severity >= 3;
  };
  const relatedAll = [...findings, ...missed, ...privacy];
  const defenses = new Map();
  for (const it of items.filter(isDispute)) {
    metrics.disputes++;
    const c = chBy.get(it.id);
    const raw = findings.find((f) => f.id === it.id);
    try {
      const d = await ctx.request('scout', 'defend', {
        finding: raw,
        challenge: c,
        document_text: doc,
        related_findings: relatedAll.filter((r) => r.id !== raw.id),
      });
      defenses.set(it.id, d);
      ledger.push({ finding_id: it.id, kind: 'rebuttal', agent: 'scout', stance: d.stance, text: `Scout ${d.stance === 'concede' ? 'conceded' : d.stance === 'partial' ? 'partly defended' : 'defended'} ${it.id}: ${d.evidence}` });
      if (d.stance === 'concede') metrics.scout_conceded++;
      if (d.stance === 'maintain') metrics.scout_defended++;
    } catch (err) {
      ctx.note(`No rebuttal from Scout for ${it.id}: ${err.message}`);
    }
  }

  /* 3 — Arbiter rulings */
  const clarifications = [];
  const resolved = [];
  for (const it of items) {
    if (!isDispute(it)) {
      resolved.push(it);
      continue;
    }
    const c = chBy.get(it.id);
    const d = defenses.get(it.id) || null;
    let dec;
    try {
      dec = (await decide(it, c, d)) || heuristicDecision(it, c, d);
    } catch (err) {
      ctx.note(`Arbiter decision hint failed for ${it.id} (${err.message}); using rule-based ruling.`);
      dec = heuristicDecision(it, c, d);
    }
    if (dec.decision === 'restore') metrics.restored++;
    if (dec.decision === 'compromise') {
      metrics.compromised++;
      if (c.mitigator_quote) clarifications.push(`Please confirm in writing which applies: “${snip(it.quote)}” or “${snip(c.mitigator_quote)}”.`);
    }
    const next = applyResolution(it, dec.decision, origBy.get(it.id), { proposedSeverity: dec.proposedSeverity, rationale: dec.rationale });
    ledger.push({ finding_id: it.id, kind: 'ruling', agent: 'arbiter', decision: dec.decision, text: `Arbiter ruled “${dec.decision}” on ${it.id}: ${dec.rationale}` });
    resolved.push(next);
  }
  items = resolved;

  /* 4 — Critic additions */
  for (const m of missed) {
    items.push(withHistory({ ...m, source: 'critic' }, 'critic', 'raise', m.claim));
    metrics.added_by_critic++;
    ledger.push({ finding_id: m.id, kind: 'added', agent: 'critic', text: `Critic found an issue Scout missed (${label(m.category)}): ${m.claim}` });
  }

  /* 5 — Guard findings: corroborate (same clause + family) or add */
  for (const g of privacy) {
    const gi = clauseIndexForQuote(clauses, doc, g.quote);
    const fam = familyOf(g.category);
    const twinIdx = gi < 0 ? -1 : items.findIndex((it) => familyOf(it.category) === fam && ciOf(it) === gi);
    if (twinIdx >= 0) {
      const twin = items[twinIdx];
      if (twin.status !== 'withdrawn') {
        if (twin.corroborated_by?.includes('guard')) continue;
        items[twinIdx] = applyCorroboration(twin, 'guard', `Guard independently flags this clause (${label(g.category)}).`);
        metrics.corroborated++;
        ledger.push({ finding_id: twin.id, kind: 'corroboration', agent: 'guard', text: `Guard independently corroborated ${twin.id} (${label(twin.category)}).` });
      } else {
        ledger.push({ finding_id: twin.id, kind: 'ignored', agent: 'guard', text: `Guard's overlapping flag on ${twin.id} was ignored because the clause is mitigated.` });
      }
      continue;
    }
    items.push(withHistory({ ...g, source: 'guard' }, 'guard', 'raise', g.claim));
    metrics.added_by_guard++;
    ledger.push({ finding_id: g.id, kind: 'added', agent: 'guard', text: `Guard added a privacy issue (${label(g.category)}): ${g.claim}` });
  }

  /* 6 — score locally + assemble */
  const active = items.filter((i) => i.status !== 'withdrawn').sort(bySeverityDesc);
  const withdrawn = items.filter((i) => i.status === 'withdrawn');
  const risk = aggregateRisk(active);
  const verdict = verdictFor(risk, active);
  const changed = metrics.rejected + metrics.downgraded + metrics.escalated + metrics.added_by_critic + metrics.added_by_guard;
  metrics.final_active = active.length;
  metrics.withdrawn = withdrawn.length;
  metrics.disagreement_index = Number((changed / Math.max(1, findings.length + metrics.added_by_critic + metrics.added_by_guard)).toFixed(2));

  const seen = new Set();
  const asks = [];
  for (const f of active) {
    if (asks.length >= 7) break;
    if (f.severity < 2 || seen.has(f.category)) continue;
    seen.add(f.category);
    asks.push(ASKS[f.category] || `Please clarify: ${f.claim}`);
  }
  asks.push(...clarifications.slice(0, 3));

  const decorate = (f) => ({ ...f, initial_severity: f.history?.[0]?.severity ?? f.severity, initial_agent: f.history?.[0]?.agent ?? 'scout', label: label(f.category) });
  const base = { verdict, risk, scoutOnlyRisk, scoutOnlyVerdict, metrics, active, withdrawn, asks };
  let summary;
  if (narrate) {
    try {
      summary = (await narrate(base))?.summary;
    } catch (err) {
      ctx.note(`Narrative generation failed (${err.message}); using template.`);
    }
  }
  if (!summary) summary = templateSummary(base);

  return {
    verdict,
    risk,
    scout_only_risk: scoutOnlyRisk,
    scout_only_verdict: scoutOnlyVerdict,
    consent_score: Number.isFinite(consent_score) ? consent_score : undefined,
    summary,
    findings: active.map(decorate),
    withdrawn: withdrawn.map(decorate),
    ledger,
    negotiation_asks: asks,
    metrics,
    degraded,
    disclaimer: `Decision support only — not legal or financial advice. Engine: ${engineName}. Scores are computed locally.`,
  };
}

export function templateSummary({ verdict, risk, scoutOnlyRisk, metrics }) {
  const bits = [];
  if (metrics.rejected) bits.push(`removed ${metrics.rejected} unsupported flag${metrics.rejected > 1 ? 's' : ''}`);
  if (metrics.downgraded) bits.push(`downgraded ${metrics.downgraded}`);
  if (metrics.escalated) bits.push(`escalated ${metrics.escalated} compound risk${metrics.escalated > 1 ? 's' : ''}`);
  const added = metrics.added_by_critic + metrics.added_by_guard;
  if (added) bits.push(`added ${added} issue${added > 1 ? 's' : ''} Scout missed`);
  const head = `${verdict} — network risk ${risk}/100 (Scout alone: ${scoutOnlyRisk}/100).`;
  const mid = bits.length ? ` Against Scout's first pass the network ${bits.join(', ')}.` : ' The network confirmed Scout\'s first pass.';
  const tail = metrics.disputes ? ` ${metrics.disputes} dispute${metrics.disputes > 1 ? 's were' : ' was'} settled through rebuttal and Arbiter rulings.` : '';
  return head + mid + tail;
}
