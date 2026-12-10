import test from 'node:test';
import assert from 'node:assert/strict';
import { findingWeight, aggregateRisk, verdictFor, withHistory, applyChallenge, applyResolution, applyCorroboration, bySeverityDesc } from '../js/scoring.js';

const F = (o = {}) => ({ id: 'S1', quote: 'q'.repeat(10), category: 'x', severity: 3, confidence: 0.8, claim: 'c', status: 'active', ...o });

test('weight grows with severity and confidence, is 0 when withdrawn, bounded', () => {
  const w = (s, c) => findingWeight(F({ severity: s, confidence: c }));
  for (let s = 1; s < 5; s++) assert.ok(w(s + 1, 0.8) > w(s, 0.8));
  assert.ok(w(3, 0.9) > w(3, 0.3));
  assert.equal(findingWeight(F({ status: 'withdrawn' })), 0);
  assert.ok(w(5, 1) <= 0.95);
});

test('aggregateRisk: 0 for none, monotonic in added findings, order independent, <=100', () => {
  assert.equal(aggregateRisk([]), 0);
  const a = F({ severity: 4 });
  const b = F({ severity: 2, id: 'S2' });
  const r1 = aggregateRisk([a]);
  const r2 = aggregateRisk([a, b]);
  assert.ok(r2 > r1);
  assert.equal(aggregateRisk([a, b]), aggregateRisk([b, a]));
  assert.ok(aggregateRisk(Array.from({ length: 30 }, (_, i) => F({ severity: 5, confidence: 1, id: `S${i}` }))) <= 100);
});

test('withdrawn findings do not contribute', () => {
  assert.equal(aggregateRisk([F({ severity: 5, status: 'withdrawn' })]), 0);
});

test('verdict thresholds and hard-stop rule', () => {
  assert.equal(verdictFor(0, []), 'PROCEED');
  assert.equal(verdictFor(29, []), 'PROCEED');
  assert.equal(verdictFor(30, []), 'NEGOTIATE');
  assert.equal(verdictFor(59, []), 'NEGOTIATE');
  assert.equal(verdictFor(60, []), 'AVOID');
  assert.equal(verdictFor(10, [F({ severity: 5, confidence: 0.9 })]), 'NEGOTIATE');
  assert.equal(verdictFor(10, [F({ severity: 5, confidence: 0.9 }), F({ id: 'S2', severity: 5, confidence: 0.8 })]), 'AVOID');
  assert.equal(verdictFor(10, [F({ severity: 5, confidence: 0.5 })]), 'PROCEED');
});

test('applyChallenge: upheld / downgrade / reject / escalate with history', () => {
  const base = withHistory(F({ severity: 4, confidence: 0.8 }), 'scout');
  const up = applyChallenge(base, { verdict: 'upheld', reason: 'ok' });
  assert.equal(up.severity, 4);
  assert.ok(up.confidence > 0.8);
  const down = applyChallenge(base, { verdict: 'downgrade', delta: 2, reason: 'mitigated', scope: 'nearby' });
  assert.equal(down.severity, 2);
  assert.ok(down.confidence < 0.8);
  assert.equal(applyChallenge(withHistory(F({ severity: 1 }), 'scout'), { verdict: 'downgrade', delta: 3, reason: 'r' }).severity, 1);
  assert.equal(applyChallenge(base, { verdict: 'reject', reason: 'r' }).status, 'withdrawn');
  assert.equal(applyChallenge(base, { verdict: 'escalate', reason: 'r' }).severity, 5);
  assert.equal(applyChallenge(withHistory(F({ severity: 5 }), 'scout'), { verdict: 'escalate', reason: 'r' }).severity, 5);
  assert.deepEqual(down.history.map((h) => h.agent + ':' + h.action), ['scout:flag', 'critic:downgrade']);
  assert.equal(base.history.length, 1, 'input is not mutated');
});

test('applyResolution: accept / restore / compromise / partial', () => {
  const orig = { severity: 5, confidence: 0.9 };
  const challenged = applyChallenge(withHistory(F({ severity: 5, confidence: 0.9 }), 'scout'), { verdict: 'downgrade', delta: 2, reason: 'r' });
  assert.equal(applyResolution(challenged, 'accept', orig, {}).severity, 3);
  assert.equal(applyResolution(challenged, 'restore', orig, {}).severity, 5);
  assert.equal(applyResolution(challenged, 'compromise', orig, {}).severity, 4);
  assert.equal(applyResolution(challenged, 'partial', orig, { proposedSeverity: 4 }).severity, 4);
  assert.equal(applyResolution(challenged, 'partial', orig, { proposedSeverity: 1 }).severity, 3, 'partial cannot go below the Critic result');
  const rejected = applyChallenge(withHistory(F({ severity: 4, confidence: 0.8 }), 'scout'), { verdict: 'reject', reason: 'r' });
  const revived = applyResolution(rejected, 'compromise', { severity: 4, confidence: 0.8 }, {});
  assert.equal(revived.status, 'active');
  assert.ok(revived.severity >= 2 && revived.severity <= 4);
});

test('corroboration raises confidence only, never severity', () => {
  const f = withHistory(F({ severity: 3, confidence: 0.7 }), 'scout');
  const c = applyCorroboration(f, 'guard', 'same clause');
  assert.equal(c.severity, 3);
  assert.ok(c.confidence > 0.7);
  assert.deepEqual(c.corroborated_by, ['guard']);
});

test('bySeverityDesc orders by severity then confidence', () => {
  const list = [F({ id: 'a', severity: 2 }), F({ id: 'b', severity: 5, confidence: 0.6 }), F({ id: 'c', severity: 5, confidence: 0.9 })].sort(bySeverityDesc);
  assert.deepEqual(list.map((f) => f.id), ['c', 'b', 'a']);
});
