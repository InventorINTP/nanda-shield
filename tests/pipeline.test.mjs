import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetwork } from '../js/agents.js';
import { createHeuristicEngine } from '../js/engine-heuristic.js';
import { runAnalysis } from '../js/pipeline.js';
import { SCENARIOS, BENIGN_SAMPLE } from '../js/scenarios.js';
import { aggregateRisk, verdictFor } from '../js/scoring.js';
import { isGrounded } from '../js/parser.js';
import { AgentError } from '../js/agent-runtime.js';
import { manifest, noSleep } from './helpers.mjs';

const net = (engine = createHeuristicEngine()) => createNetwork({ manifest, engine, runtimeOptions: { sleep: noSleep } });
const run = async (id) => {
  const rt = net();
  const sc = SCENARIOS.find((s) => s.id === id);
  const res = await runAnalysis(rt, { text: sc.text });
  return { rt, res, report: res.report };
};
const cats = (list) => list.map((f) => f.category);
const find = (list, c) => list.find((f) => f.category === c);

test('SaaS contract: false alarm removed, misses added, compound risk escalated, Scout defends', async () => {
  const { report: r } = await run('saas-contract');
  assert.equal(r.verdict, 'AVOID');
  const trial = r.withdrawn.find((f) => f.category === 'auto-charge');
  assert.ok(trial && /14-day trial/.test(trial.quote), 'trial auto-charge clause is a rejected false alarm');
  assert.ok(cats(r.findings).includes('refund-policy') && cats(r.findings).includes('data-loss-disclaimer'), 'Critic adds what Scout missed');
  const renewal = find(r.findings, 'auto-renewal');
  assert.equal(renewal.initial_severity, 4);
  assert.equal(renewal.severity, 5, 'long notice + termination fee escalates');
  const cap = find(r.findings, 'liability-cap');
  assert.ok(cap.history.some((h) => h.agent === 'arbiter' && h.action === 'compromise'), 'distant mitigation → compromise');
  assert.ok(r.ledger.some((l) => l.kind === 'rebuttal' && l.stance === 'maintain'));
  assert.ok(r.negotiation_asks.some((a) => /confirm in writing/.test(a)));
});

test('Investment brochure: guarantee contradiction is arbitrated, yield disclaimer rejects the flag', async () => {
  const { report: r } = await run('investment-note');
  assert.equal(r.verdict, 'AVOID');
  assert.ok(r.withdrawn.some((f) => f.category === 'yield-projection'));
  const g = find(r.findings, 'guaranteed-returns');
  assert.ok(g.severity >= 4);
  assert.ok(g.history.some((h) => h.action === 'compromise'));
  assert.ok(find(r.findings, 'capital-protection'));
  assert.ok(cats(r.findings).includes('pressure-tactic') && cats(r.findings).includes('liquidity-risk'));
  assert.equal(find(r.findings, 'lock-in').severity, 4, 'exit charge + fees + discretionary withdrawals escalates');
});

test('Consent form: Guard trust boundary, undermined mitigator restored, negated clause rejected', async () => {
  const { report: r, res } = await run('consent-form');
  assert.equal(r.verdict, 'AVOID');
  assert.ok(res.redactions.length >= 1);
  assert.ok(res.sanitized_text.includes('[EMAIL_1]') && !res.sanitized_text.includes('privacy@example.com'));
  assert.ok(!JSON.stringify(res.trace).includes('privacy@example.com'), 'raw PII never reaches the trace');
  assert.ok(cats(r.findings).includes('consent-bundling') && cats(r.findings).includes('cross-border'), 'Guard adds privacy issues');
  const neg = r.withdrawn.find((f) => f.category === 'data-sharing');
  assert.ok(neg && /never sell/.test(neg.quote), 'the negated "never sell" clause is not a violation');
  assert.ok(r.ledger.some((l) => l.kind === 'ignored' && l.agent === 'guard'), "Guard's overlapping flag on a mitigated clause is ignored");
  const ret = find(r.findings, 'retention');
  assert.ok(ret.history.some((h) => h.agent === 'arbiter' && h.action === 'restore'), 'mitigator that is itself friction is void (R4)');
  assert.equal(r.consent_score, 0);
});

test('Benign document yields PROCEED with no findings', async () => {
  const rt = net();
  const { report: r } = await runAnalysis(rt, { text: BENIGN_SAMPLE });
  assert.equal(r.verdict, 'PROCEED');
  assert.equal(r.risk, 0);
  assert.equal(r.findings.length, 0);
});

test('Invariants: grounded quotes, local scoring, history present, deterministic output', async () => {
  for (const sc of SCENARIOS) {
    const a = await runAnalysis(net(), { text: sc.text });
    const b = await runAnalysis(net(), { text: sc.text });
    assert.deepEqual(a.report, b.report, `${sc.id} is deterministic`);
    const r = a.report;
    assert.equal(r.risk, aggregateRisk(r.findings));
    assert.equal(r.verdict, verdictFor(r.risk, r.findings));
    for (const f of [...r.findings, ...r.withdrawn]) {
      assert.ok(isGrounded(a.sanitized_text, f.quote).grounded, `${sc.id}/${f.id} quote is verbatim`);
      assert.ok(f.history.length >= 1);
      assert.ok(f.severity >= 1 && f.severity <= 5 || f.status === 'withdrawn');
    }
    assert.ok(r.findings.every((f, i, arr) => i === 0 || arr[i - 1].severity >= f.severity), 'sorted by severity');
    const ids = [...r.findings, ...r.withdrawn].map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  }
});

test('Trace shows real agent-to-agent messaging with correct topology', async () => {
  const { rt, res } = await run('consent-form');
  const msgs = res.trace.entries.filter((e) => e.kind === 'message');
  const key = (m) => `${m.from}>${m.to}:${m.type}`;
  const keys = msgs.map(key);
  assert.equal(keys[0], 'user>guard:sanitize');
  assert.equal(keys[1], 'guard>scout:analyze');
  assert.equal(msgs[1].handoff, true);
  for (const k of ['scout>critic:challenge', 'scout>guard:audit', 'guard>arbiter:audit_result', 'critic>arbiter:adjudicate', 'arbiter>scout:defend', 'arbiter>report:report']) {
    assert.ok(keys.includes(k), `missing ${k}`);
  }
  const adj = msgs.find((m) => m.type === 'adjudicate');
  const defends = msgs.filter((m) => m.type === 'defend');
  assert.ok(defends.length >= 2);
  assert.ok(defends.every((d) => d.parent === adj.id && d.depth === 1), 'defend is nested under adjudicate');
  const edges = new Set(manifest.topology.edges.map((e) => `${e.from}>${e.to}:${e.message}`));
  for (const k of keys) assert.ok(edges.has(k), `message ${k} is declared in the manifest topology`);
  for (const id of ['scout', 'critic', 'guard', 'arbiter']) assert.equal(rt.getState(id), 'done');
});

test('Degrades gracefully when the Critic fails permanently', async () => {
  const engine = createHeuristicEngine();
  engine.challenge = async () => {
    throw new AgentError('critic offline', { code: 'DOWN', retryable: false });
  };
  const { report } = await runAnalysis(net(engine), { text: SCENARIOS[0].text });
  assert.deepEqual(report.degraded, ['critic']);
  assert.ok(report.findings.length > 0);
  assert.equal(report.metrics.added_by_critic, 0);
});

test('Transient failures are retried by the runtime', async () => {
  const engine = createHeuristicEngine();
  const orig = engine.audit;
  let n = 0;
  engine.audit = async (m, c) => {
    if (++n < 2) throw new Error('flaky');
    return orig(m, c);
  };
  const rt = net(engine);
  const { report, summary } = await runAnalysis(rt, { text: SCENARIOS[2].text });
  assert.equal(summary.retries, 1);
  assert.deepEqual(report.degraded, []);
});

test('Schema guard: an agent that returns a malformed message is rejected and retried', async () => {
  const engine = createHeuristicEngine();
  let n = 0;
  const orig = engine.analyze;
  engine.analyze = async (m, c) => (++n === 1 ? { findings: [{ id: 'S1', quote: 'x', category: 'a', severity: 9, confidence: 3, claim: 'c' }] } : orig(m, c));
  const rt = net(engine);
  const { summary } = await runAnalysis(rt, { text: SCENARIOS[1].text });
  assert.equal(summary.retries, 1);
  assert.equal(rt.trace.find((e) => e.kind === 'retry').code, 'SCHEMA_OUT');
});

test('Input over the schema limit is refused before any agent sees it', async () => {
  const rt = net();
  await assert.rejects(runAnalysis(rt, { text: 'x'.repeat(60001) }), (e) => e.code === 'SCHEMA_IN');
});

test('Runtime is reusable: two sequential runs keep separate run ids', async () => {
  const rt = net();
  await runAnalysis(rt, { text: SCENARIOS[1].text });
  await runAnalysis(rt, { text: SCENARIOS[2].text });
  assert.deepEqual([...new Set(rt.trace.map((e) => e.runId))], ['run-1', 'run-2']);
});
