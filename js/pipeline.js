/**
 * pipeline.js — the choreography of one analysis run.
 *
 *   user ─sanitize→ Guard ─analyze (handoff)→ Scout ─┬─challenge→ Critic ─┐
 *                                                    └─audit────→ Guard ──┤
 *                                      Arbiter ◀── adjudicate ────────────┘
 *                                      Arbiter ⇄ Scout (defend)  →  report
 *
 * Graceful degradation: if Critic or Guard fail after retries, the run continues
 * and the report lists them under `degraded`.
 */

const EMPTY_CHECKS = {
  purpose_limitation: 'n/a',
  granular_consent: 'n/a',
  easy_withdrawal: 'n/a',
  retention_limit: 'n/a',
  cross_border_safeguards: 'n/a',
  third_party_disclosure: 'n/a',
};

export async function runAnalysis(runtime, { text, signal } = {}) {
  runtime.resetStates();
  return runtime.run('nanda-shield-analysis', async () => {
    const opts = { signal };
    const san = await runtime.request('user', 'guard', 'sanitize', { text }, opts);
    const doc = san.text;

    const found = await runtime.handoff('guard', 'scout', 'analyze', { document: { text: doc, redacted_count: san.stats.tokens_redacted } }, opts);

    const [ch, au] = await runtime.fanout(
      'scout',
      [
        { to: 'critic', type: 'challenge', payload: { document_text: doc, findings: found.findings } },
        { to: 'guard', type: 'audit', payload: { document_text: doc, findings: found.findings } },
      ],
      opts,
    );

    const degraded = [];
    const challenges = ch.ok ? ch.value.challenges : [];
    const missed = ch.ok ? ch.value.missed : [];
    if (!ch.ok) degraded.push('critic');
    const audit = au.ok ? au.value : { privacy_findings: [], consent_checks: EMPTY_CHECKS, consent_score: 100 };
    if (!au.ok) degraded.push('guard');

    runtime.signal('guard', 'arbiter', 'audit_result', { privacy_findings: audit.privacy_findings.length, consent_score: audit.consent_score });

    const report = await runtime.request(
      'critic',
      'arbiter',
      'adjudicate',
      {
        document_text: doc,
        findings: found.findings,
        challenges,
        missed,
        privacy_findings: audit.privacy_findings,
        consent_checks: audit.consent_checks,
        consent_score: audit.consent_score,
        degraded,
      },
      opts,
    );

    runtime.signal('arbiter', 'report', 'report', { verdict: report.verdict, risk: report.risk });
    return {
      report,
      sanitized_text: doc,
      redactions: san.redactions,
      redaction_stats: san.stats,
      consent_checks: audit.consent_checks,
      degraded,
      trace: runtime.exportTrace(),
      summary: runtime.summary(),
    };
  });
}
