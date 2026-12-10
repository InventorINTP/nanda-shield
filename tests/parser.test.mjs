import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, validate, validateMessage, isGrounded, findQuoteSpan, normalizeFinding, normText } from '../js/parser.js';
import { manifest } from './helpers.mjs';

test('extractJson: plain, fenced, and embedded-in-prose JSON', () => {
  assert.deepEqual(extractJson('{"a":1}').value, { a: 1 });
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":[1,2]}\n```\nHope it helps').value, { a: [1, 2] });
  const r = extractJson('Here you go: {"a":{"b":"x } y"}} thanks');
  assert.deepEqual(r.value, { a: { b: 'x } y' } });
  assert.equal(r.source, 'embedded');
});

test('extractJson: repairs trailing commas and smart quotes', () => {
  const r = extractJson('{"a":1,"b":[1,2,],}');
  assert.equal(r.ok, true);
  assert.equal(r.repaired, true);
  assert.deepEqual(r.value, { a: 1, b: [1, 2] });
  const q = extractJson('{“a”: 1}');
  assert.deepEqual(q.value, { a: 1 });
});

test('extractJson: salvages truncated output', () => {
  const r = extractJson('{"findings":[{"id":"S1","quote":"abc def ghi"},{"id":"S2","quo');
  assert.equal(r.ok, true);
  assert.equal(r.source, 'truncated');
  assert.equal(r.value.findings[0].id, 'S1');
});

test('extractJson: rejects non-JSON and empty input', () => {
  assert.equal(extractJson('I cannot help with that.').ok, false);
  assert.equal(extractJson('').ok, false);
  assert.equal(extractJson(null).ok, false);
});

test('validate: required, types, enum, ranges, items, $ref', () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'integer', minimum: 1, maximum: 5 }, b: { enum: ['x', 'y'] }, c: { type: 'array', items: { type: 'string' }, maxItems: 2 } } };
  assert.deepEqual(validate({ a: 3, b: 'x', c: ['q'] }, schema), []);
  assert.ok(validate({}, schema)[0].includes('required'));
  assert.ok(validate({ a: 9 }, schema)[0].includes('above'));
  assert.ok(validate({ a: 1.5 }, schema)[0].includes('expected integer'));
  assert.ok(validate({ a: 1, b: 'z' }, schema)[0].includes('one of'));
  assert.ok(validate({ a: 1, c: [1] }, schema)[0].includes('expected string'));
  assert.ok(validate({ a: 1, c: ['a', 'b', 'c'] }, schema)[0].includes('more than'));
  const root = { $defs: { N: { type: 'number', minimum: 0 } } };
  assert.deepEqual(validate(1, { $ref: '#/$defs/N' }, { root }), []);
  assert.ok(validate(-1, { $ref: '#/$defs/N' }, { root }).length);
});

test('validateMessage enforces the schemas published in agent-network.json', () => {
  const good = { findings: [{ id: 'S1', quote: 'A clause that is long enough', category: 'x1', severity: 3, confidence: 0.5, claim: 'ok claim' }] };
  assert.deepEqual(validateMessage(manifest, 'analyze', 'output', good), []);
  const bad = { findings: [{ id: 'S1', quote: 'short', category: 'x1', severity: 9, confidence: 2, claim: 'ok claim' }] };
  assert.ok(validateMessage(manifest, 'analyze', 'output', bad).length >= 2);
  assert.ok(validateMessage(manifest, 'nope', 'input', {})[0].includes('unknown'));
});

test('isGrounded: exact, case/whitespace/quote-style tolerant, ellipsis, fabricated', () => {
  const doc = 'Provider may “increase fees” at any time.\n\nAll fees are   non-refundable.';
  assert.equal(isGrounded(doc, 'Provider may "increase fees" at any time.').grounded, true);
  assert.equal(isGrounded(doc, 'all fees are non-refundable').grounded, true);
  assert.equal(isGrounded(doc, 'Provider may ... at any time.').grounded, true);
  assert.equal(isGrounded(doc, 'Provider may terminate immediately without notice').grounded, false);
  assert.equal(isGrounded(doc, 'short').grounded, false);
});

test('isGrounded tolerates a trimmed trailing word but not a paraphrase', () => {
  const doc = 'The subscription renews automatically for successive twelve month terms unless cancelled earlier.';
  assert.equal(isGrounded(doc, 'The subscription renews automatically for successive twelve month terms unless cancelled').grounded, true);
  assert.equal(isGrounded(doc, 'It auto-renews each year unless you cancel in time').grounded, false);
});

test('findQuoteSpan locates the original text span', () => {
  const doc = 'Intro line.\nFees   are\n non-refundable here.';
  const span = findQuoteSpan(doc, 'Fees are non-refundable');
  assert.ok(span);
  assert.equal(doc.slice(span.start, span.end).replace(/\s+/g, ' '), 'Fees are non-refundable');
  assert.equal(findQuoteSpan(doc, 'nothing like this'), null);
});

test('normalizeFinding coerces LLM-shaped findings and rejects junk', () => {
  const f = normalizeFinding({ clause: 'A verbatim clause here', issue: 'Bad thing', severity: '4', confidence: 85, category: 'Auto Renewal!' }, { idPrefix: 'S', index: 2 });
  assert.equal(f.id, 'S3');
  assert.equal(f.severity, 4);
  assert.equal(f.confidence, 0.85);
  assert.equal(f.category, 'auto-renewal');
  assert.equal(normalizeFinding({ quote: 'x', claim: 'y' }), null);
  assert.equal(normalizeFinding(null), null);
  assert.equal(normalizeFinding({ quote: 'valid long quote', claim: 'c1c', severity: 99 }).severity, 5);
});

test('normText is idempotent', () => {
  const s = '“Hello”  — World…';
  assert.equal(normText(normText(s)), normText(s));
});
