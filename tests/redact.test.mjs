import test from 'node:test';
import assert from 'node:assert/strict';
import { redactPII, luhnValid, ibanValid } from '../js/redact.js';
import { sanitize } from '../js/agents.js';

test('emails and phones are replaced by placeholders and raw values are not reported', () => {
  const r = redactPII('Mail jane.doe@example.org or call +1 (555) 010-0199 today.');
  assert.equal(r.text, 'Mail [EMAIL_1] or call [PHONE_1] today.');
  assert.equal(r.total, 2);
  assert.ok(!JSON.stringify(r.redactions).includes('example.org'));
  assert.ok(!JSON.stringify(r.redactions).includes('555'));
});

test('card numbers need a valid Luhn checksum', () => {
  assert.equal(luhnValid('4111 1111 1111 1111'), true);
  assert.equal(luhnValid('4111 1111 1111 1112'), false);
  assert.equal(redactPII('Card 4111 1111 1111 1111 on file').text, 'Card [CARD_1] on file');
  assert.equal(redactPII('Reference 4111 1111 1111 1112').total, 0);
});

test('IBAN (mod-97), SSN and Korean RRN formats', () => {
  assert.equal(ibanValid('GB82 WEST 1234 5698 7654 32'), true);
  assert.equal(ibanValid('GB82 WEST 1234 5698 7654 33'), false);
  assert.equal(redactPII('IBAN GB82 WEST 1234 5698 7654 32 ok').text, 'IBAN [IBAN_1] ok');
  assert.match(redactPII('SSN 123-45-6789 here').text, /\[SSN_1\]/);
  assert.match(redactPII('RRN 900101-1234567 here').text, /\[RRN_1\]/);
  assert.ok(!redactPII('RRN 901301-1234567 here').text.includes('[RRN_'), 'month 13 is not an RRN date (may still be caught as a long number)');
});

test('API-key-like secrets are redacted', () => {
  const r = redactPII('key=sk-abcdefghijklmnopqrstuvwxyz123456 end');
  assert.equal(r.text, 'key=[SECRET_1] end');
});

test('ordinary numbers, money and ISO dates survive', () => {
  const t = 'Pay USD 1,200,000 by 2026-12-31; clause 12.5 applies to 100% of 36 months.';
  assert.equal(redactPII(t).text, t);
});

test('counters are per type and overlapping matches resolve once', () => {
  const r = redactPII('a@x.io b@y.io c@z.io');
  assert.equal(r.text, '[EMAIL_1] [EMAIL_2] [EMAIL_3]');
  assert.deepEqual(r.counts, { EMAIL: 3 });
});

test('Guard.sanitize returns stats and the placeholder text', () => {
  const s = sanitize('Contact: team@example.com');
  assert.equal(s.text, 'Contact: [EMAIL_1]');
  assert.equal(s.stats.tokens_redacted, 1);
  assert.equal(s.stats.chars_in, 25);
});
