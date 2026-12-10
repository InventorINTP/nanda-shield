/**
 * scoring.js — deterministic risk scoring and finding-adjustment rules.
 * Numbers in the final report are computed HERE, never by an LLM.
 */

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Weight (0..0.95) a single active finding contributes to the aggregate risk. */
export function findingWeight(f) {
  if (!f || f.status === 'withdrawn') return 0;
  const sev = clamp(Number(f.severity) || 1, 1, 5);
  const conf = clamp(Number(f.confidence ?? 0.6), 0, 1);
  return Math.min(0.95, 0.04 * Math.pow(sev, 1.6) * (0.5 + 0.5 * conf));
}

/** Noisy-OR aggregation → 0..100 (diminishing returns, order independent). */
export function aggregateRisk(findings) {
  let survive = 1;
  for (const f of findings || []) survive *= 1 - findingWeight(f);
  return Math.round(100 * (1 - survive));
}

export const VERDICTS = Object.freeze({ PROCEED: 'PROCEED', NEGOTIATE: 'NEGOTIATE', AVOID: 'AVOID' });

export function verdictFor(risk, findings = []) {
  const hard = findings.filter((f) => f.status !== 'withdrawn' && f.severity >= 5 && f.confidence >= 0.75).length;
  if (risk >= 60 || hard >= 2) return VERDICTS.AVOID;
  if (risk >= 30 || hard >= 1) return VERDICTS.NEGOTIATE;
  return VERDICTS.PROCEED;
}

/** Initial history entry for a freshly raised finding. */
export function withHistory(f, agent, action = 'flag', reason = '') {
  return {
    ...f,
    status: 'active',
    history: [{ agent, action, severity: f.severity, confidence: f.confidence, reason }],
  };
}

const push = (f, entry) => ({ ...f, history: [...(f.history || []), entry] });

/**
 * Apply a Critic challenge.
 * verdicts: upheld | downgrade | reject | escalate
 */
export function applyChallenge(f, c) {
  const before = { severity: f.severity, confidence: f.confidence };
  let next = { ...f };
  switch (c.verdict) {
    case 'reject':
      next.status = 'withdrawn';
      break;
    case 'downgrade':
      next.severity = clamp(f.severity - (c.delta || 1), 1, 5);
      next.confidence = Number(clamp(f.confidence * 0.9, 0, 1).toFixed(2));
      break;
    case 'escalate':
      next.severity = clamp(f.severity + 1, 1, 5);
      next.confidence = Number(clamp(f.confidence + 0.05, 0, 0.98).toFixed(2));
      break;
    case 'upheld':
    default:
      next.confidence = Number(clamp(f.confidence + 0.05, 0, 0.98).toFixed(2));
  }
  return push(next, {
    agent: 'critic',
    action: c.verdict,
    severity: next.severity,
    confidence: next.confidence,
    from: before.severity,
    reason: c.reason,
    scope: c.scope,
  });
}

/**
 * Apply an Arbiter resolution to a finding that was challenged.
 * decisions: accept | restore | compromise | partial
 * `orig` is the Scout's original (severity, confidence); `f` is post-challenge.
 */
export function applyResolution(f, decision, orig, { proposedSeverity, rationale } = {}) {
  let next = { ...f };
  switch (decision) {
    case 'restore':
      next.status = 'active';
      next.severity = orig.severity;
      next.confidence = Number(clamp(Math.max(f.confidence, orig.confidence * 0.95), 0, 0.98).toFixed(2));
      break;
    case 'compromise':
      next.status = 'active';
      next.severity = clamp(Math.ceil((orig.severity + (f.status === 'withdrawn' ? 1 : f.severity)) / 2), 1, 5);
      next.confidence = Number(clamp((orig.confidence + f.confidence) / 2, 0, 0.98).toFixed(2));
      break;
    case 'partial': {
      const lo = f.status === 'withdrawn' ? 1 : f.severity;
      next.status = 'active';
      next.severity = clamp(Number(proposedSeverity) || lo, lo, orig.severity);
      break;
    }
    case 'accept':
    default:
      break;
  }
  return push(next, {
    agent: 'arbiter',
    action: decision,
    severity: next.status === 'withdrawn' ? 0 : next.severity,
    confidence: next.confidence,
    reason: rationale,
  });
}

/** Conservative corroboration: only confidence goes up, never severity. */
export function applyCorroboration(f, by, reason) {
  const next = { ...f, confidence: Number(clamp(f.confidence + 0.04, 0, 0.98).toFixed(2)), corroborated_by: [...new Set([...(f.corroborated_by || []), by])] };
  return push(next, { agent: by, action: 'corroborate', severity: next.severity, confidence: next.confidence, reason });
}

export function bySeverityDesc(a, b) {
  return b.severity - a.severity || b.confidence - a.confidence || String(a.id).localeCompare(String(b.id));
}

export function describeVerdict(v) {
  return (
    {
      PROCEED: 'Low risk — no blocking issues found. Read the remaining flags before signing.',
      NEGOTIATE: 'Do not accept as-is — ask for the changes listed below first.',
      AVOID: 'High risk — the terms are materially one-sided or misleading. Walk away or renegotiate fundamentally.',
    }[v] || ''
  );
}
