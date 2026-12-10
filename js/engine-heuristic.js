/**
 * engine-heuristic.js — Instant Demo engine. No LLM, no network, fully deterministic.
 * Each agent has its own rule set and role; they disagree for real reasons, not by script.
 */
import { splitClauses, clauseIndexForQuote } from './clauses.js';
import { isGrounded } from './parser.js';
import { adjudicateCore } from './adjudication.js';
import { SCOUT_RULES, CRITIC_MISSED_RULES, MITIGATORS, ESCALATIONS, GUARD_RULES, SENSITIVE_RE, UNDERMINERS, label } from './rules.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const snip = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function createHeuristicEngine({ paceMs = 0 } = {}) {
  const engine = {
    name: 'heuristic-rules@1',
    mode: 'demo',
    paceMs,
    async think(ctx, factor = 1) {
      if (engine.paceMs > 0) await ctx.sleep(Math.round(engine.paceMs * factor));
    },

    /* ------------------------------------------------------------ Scout */
    async analyze(msg, ctx) {
      const doc = msg.payload.document.text;
      await engine.think(ctx, 1);
      const clauses = splitClauses(doc);
      const out = [];
      for (const c of clauses) {
        const seen = new Set();
        for (const r of SCOUT_RULES) {
          if (seen.has(r.category) || !r.pattern.test(c.text)) continue;
          seen.add(r.category);
          out.push({
            id: `S${out.length + 1}`,
            quote: snip(c.text, 600),
            category: r.category,
            severity: clamp(r.base + (r.adjust ? r.adjust(c.text) : 0), 1, 5),
            confidence: r.confidence,
            claim: r.claim,
            recommendation: r.recommendation,
            source: 'scout',
          });
        }
      }
      return { findings: out.slice(0, 40) };
    },

    async defend(msg, ctx) {
      const { finding, challenge, related_findings = [] } = msg.payload;
      await engine.think(ctx, 0.7);
      const rule = SCOUT_RULES.find((r) => r.category === finding.category);
      const mq = challenge.mitigator_quote;
      const twin = mq ? related_findings.find((r) => r.id !== finding.id && UNDERMINERS.has(r.category) && isGrounded(r.quote, mq).grounded && isGrounded(mq, r.quote).grounded) : null;
      if (twin) {
        return {
          finding_id: finding.id,
          stance: 'maintain',
          undermined_mitigator: true,
          evidence: `The mitigating clause is itself flagged (${twin.id}: ${label(twin.category)}), so it does not neutralise this finding.`,
        };
      }
      if (challenge.scope === 'same-clause') {
        if ((challenge.match_count || 1) >= 2) {
          return { finding_id: finding.id, stance: 'concede', evidence: `mitigating language sits in the same clause (${challenge.match_count} signals) — the challenge is correct` };
        }
        return {
          finding_id: finding.id,
          stance: 'partial',
          proposed_severity: clamp(finding.severity - 1, 1, 5),
          evidence: 'One mitigating signal in the clause, but it does not remove the underlying exposure.',
        };
      }
      const m = rule?.strong ? rule.strong.exec(finding.quote) : null;
      if (m) {
        return {
          finding_id: finding.id,
          stance: 'maintain',
          evidence: `The clause states the term unconditionally (“${snip(m[0], 60)}”); mitigating text in another clause does not override it.`,
        };
      }
      return { finding_id: finding.id, stance: 'concede', evidence: 'no unconditional wording in the clause; the mitigating language is credible' };
    },

    /* ----------------------------------------------------------- Critic */
    async challenge(msg, ctx) {
      const { document_text: doc, findings } = msg.payload;
      await engine.think(ctx, 1.1);
      const clauses = splitClauses(doc);
      const flagged = new Set(findings.map((f) => clauseIndexForQuote(clauses, doc, f.quote)));

      // 1) hunt for what Scout missed (different rule set, only unflagged clauses)
      const missed = [];
      for (const c of clauses) {
        if (flagged.has(c.i)) continue;
        for (const r of CRITIC_MISSED_RULES) {
          if (!r.pattern.test(c.text)) continue;
          missed.push({
            id: `C${missed.length + 1}`,
            quote: snip(c.text, 600),
            category: r.category,
            severity: r.severity,
            confidence: r.confidence,
            claim: r.claim,
            recommendation: r.recommendation,
            source: 'critic',
          });
          break;
        }
      }
      const universe = [...findings, ...missed];

      // 2) challenge every Scout finding
      const challenges = findings.map((f) => {
        const g = isGrounded(doc, f.quote);
        if (!g.grounded) {
          return { finding_id: f.id, verdict: 'reject', scope: 'none', grounded: false, reason: 'The quote does not appear in the document (ungrounded) — rejected deterministically.' };
        }
        const ci = clauseIndexForQuote(clauses, doc, f.quote);
        const here = clauses[ci]?.text ?? f.quote;
        const near = [clauses[ci - 1], clauses[ci + 1]].filter(Boolean);
        const mits = MITIGATORS[f.category] || [];
        const same = mits.filter((re) => re.test(here));
        if (same.length) {
          if (same.length >= 2) {
            return { finding_id: f.id, verdict: 'reject', scope: 'same-clause', match_count: same.length, grounded: true, mitigator_quote: here, reason: `Mitigating language in the same clause (${same.length} signals) neutralises the flag.` };
          }
          return { finding_id: f.id, verdict: 'downgrade', delta: 2, scope: 'same-clause', match_count: 1, grounded: true, mitigator_quote: here, reason: 'One mitigating signal in the same clause reduces the exposure.' };
        }
        for (const re of mits) {
          const hit = near.find((c) => re.test(c.text));
          if (hit) return { finding_id: f.id, verdict: 'downgrade', delta: 1, scope: 'nearby', match_count: 1, grounded: true, mitigator_quote: hit.text, reason: 'Mitigating language appears in an adjacent clause.' };
        }
        for (const re of mits) {
          const hit = clauses.find((c) => c.i !== ci && re.test(c.text));
          if (hit) return { finding_id: f.id, verdict: 'downgrade', delta: 2, scope: 'elsewhere', match_count: 1, grounded: true, mitigator_quote: hit.text, reason: 'Mitigating language appears in a different clause of the document (weak evidence).' };
        }
        for (const e of ESCALATIONS) {
          if (e.category === f.category && f.severity < 5 && e.when(universe, doc, f)) {
            return { finding_id: f.id, verdict: 'escalate', scope: 'none', grounded: true, reason: e.reason };
          }
        }
        return { finding_id: f.id, verdict: 'upheld', scope: 'none', grounded: true, reason: 'Quote verified in the document; no mitigating language found.' };
      });
      return { challenges, missed };
    },

    /* ------------------------------------------------------------ Guard */
    async audit(msg, ctx) {
      const { document_text: doc, findings } = msg.payload;
      await engine.think(ctx, 1.1);
      const clauses = splitClauses(doc);
      const out = [];
      for (const c of clauses) {
        const seen = new Set();
        for (const r of GUARD_RULES) {
          if (seen.has(r.category) || !r.pattern.test(c.text)) continue;
          seen.add(r.category);
          out.push({
            id: `G${out.length + 1}`,
            quote: snip(c.text, 600),
            category: r.category,
            severity: clamp(r.severity(c.text), 1, 5),
            confidence: r.confidence,
            claim: r.claim,
            recommendation: r.recommendation,
            source: 'guard',
          });
        }
      }
      const cats = new Set([...out.map((f) => f.category), ...findings.map((f) => f.category)]);
      const hasData = /\b(?:data|personal|information|privacy|consent)\b/i.test(doc);
      const frictionRe = /(?:withdraw|revoke|opt[- ]out|cancel)[^.]{0,80}(?:registered (?:mail|post)|notari[sz]ed|by fax|in person|signed letter)/i;
      const sharing = [...out, ...findings].filter((f) => f.category === 'data-sharing');
      const na = (v) => (hasData ? v : 'n/a');
      const checks = {
        purpose_limitation: na(cats.has('purpose-vague') ? 'warn' : 'pass'),
        granular_consent: na(cats.has('consent-bundling') || cats.has('broad-consent') ? 'fail' : cats.has('presumed-consent') ? 'warn' : 'pass'),
        easy_withdrawal: na(frictionRe.test(doc) ? 'fail' : /withdraw|opt[- ]out|unsubscribe/i.test(doc) ? 'pass' : 'warn'),
        retention_limit: na(cats.has('retention') ? 'fail' : /(?:delete|erase)[^.]{0,40}(?:within|upon)|retain\w*[^.]{0,40}\d+\s+(?:days|months|years)/i.test(doc) ? 'pass' : 'warn'),
        cross_border_safeguards: cats.has('cross-border') ? 'fail' : 'n/a',
        third_party_disclosure: na(sharing.some((f) => f.severity >= 4) ? 'fail' : sharing.length ? 'warn' : 'pass'),
      };
      const vals = Object.values(checks);
      const score = vals.every((v) => v === 'n/a') ? 100 : clamp(100 - vals.filter((v) => v === 'fail').length * 20 - vals.filter((v) => v === 'warn').length * 8, 0, 100);
      SENSITIVE_RE.lastIndex = 0;
      return { privacy_findings: out.slice(0, 20), consent_checks: checks, consent_score: score };
    },

    /* ---------------------------------------------------------- Arbiter */
    async adjudicate(msg, ctx) {
      await engine.think(ctx, 1);
      return adjudicateCore(ctx, msg.payload, { engineName: engine.name });
    },
  };
  return engine;
}
