import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, parseResponse, createLlmClient, httpError, PROVIDERS } from '../js/llm.js';
import { createLlmEngine } from '../js/engine-llm.js';
import { createNetwork } from '../js/agents.js';
import { runAnalysis } from '../js/pipeline.js';
import { SCENARIOS } from '../js/scenarios.js';
import { manifest, noSleep } from './helpers.mjs';

const KEY = 'sk-test-SECRET-1234567890abcdef';
const args = { apiKey: KEY, model: 'm1', system: 'SYS', user: 'USR' };

test('request shapes per provider (URL, auth header, body)', () => {
  const o = buildRequest('openai', args);
  assert.equal(o.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(o.init.headers.authorization, `Bearer ${KEY}`);
  const ob = JSON.parse(o.init.body);
  assert.equal(ob.model, 'm1');
  assert.equal(ob.messages[0].role, 'system');
  assert.deepEqual(ob.response_format, { type: 'json_object' });

  const a = buildRequest('anthropic', args);
  assert.equal(a.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(a.init.headers['x-api-key'], KEY);
  assert.equal(a.init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.ok(a.init.headers['anthropic-version']);
  const ab = JSON.parse(a.init.body);
  assert.equal(ab.system, 'SYS');
  assert.equal(ab.messages[0].content, 'USR');
  assert.ok(ab.max_tokens > 0);

  const g = buildRequest('gemini', args);
  assert.equal(g.url, 'https://generativelanguage.googleapis.com/v1beta/models/m1:generateContent');
  assert.equal(g.init.headers['x-goog-api-key'], KEY);
  assert.ok(!g.url.includes(KEY), 'key is never placed in the URL');
  const gb = JSON.parse(g.init.body);
  assert.equal(gb.generationConfig.responseMimeType, 'application/json');
  assert.equal(gb.systemInstruction.parts[0].text, 'SYS');
});

test('response parsing per provider', () => {
  assert.equal(parseResponse('openai', { choices: [{ message: { content: 'hi' } }] }), 'hi');
  assert.equal(parseResponse('anthropic', { content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }] }), 'ab');
  assert.equal(parseResponse('gemini', { candidates: [{ content: { parts: [{ text: 'x' }, { text: 'y' }] } }] }), 'xy');
  assert.equal(parseResponse('openai', {}), '');
});

test('HTTP errors map to retryable / non-retryable codes', () => {
  assert.equal(httpError(401, {}).retryable, false);
  assert.equal(httpError(404, {}).code, 'MODEL_NOT_FOUND');
  assert.equal(httpError(429, {}).retryable, true);
  assert.equal(httpError(503, {}).retryable, true);
  assert.equal(httpError(400, { error: { message: 'bad' } }).retryable, false);
});

test('client: success path, key scrubbing on errors, network failure, missing key', async () => {
  const ok = createLlmClient({ provider: 'openai', apiKey: KEY, fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"a":1}' } }] }) }) });
  assert.equal(await ok.complete({ system: 's', user: 'u' }), '{"a":1}');

  const leaky = createLlmClient({ provider: 'openai', apiKey: KEY, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: `Incorrect API key provided: ${KEY}` } }) }) });
  await assert.rejects(leaky.complete({ system: 's', user: 'u' }), (e) => {
    assert.ok(!e.message.includes(KEY), 'error message must not contain the key');
    assert.equal(e.code, 'AUTH');
    return true;
  });

  const offline = createLlmClient({ provider: 'gemini', apiKey: KEY, fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.complete({ system: 's', user: 'u' }), (e) => e.code === 'NETWORK' && e.retryable);

  assert.throws(() => createLlmClient({ provider: 'openai', apiKey: '  ' }), (e) => e.code === 'NO_KEY');
  assert.throws(() => createLlmClient({ provider: 'nope', apiKey: 'k' }), (e) => e.code === 'BAD_PROVIDER');
  assert.ok(Object.values(PROVIDERS).every((p) => p.defaultModel));
});

/* ------------------------------------------------------------ LLM engine */

function mockLlm() {
  const seen = { critic: 0, calls: [] };
  const sc = SCENARIOS.find((s) => s.id === 'investment-note').text;
  const G = 'Guaranteed monthly returns of up to 12% — no risk to your capital.';
  const FEES = 'A management fee of 2.5% and a performance fee of 20% apply, in addition to an early redemption charge of 8% in the first 36 months.';
  const URGENT = 'Limited seats: subscribe within 48 hours to secure this rate.';
  const SHARE = 'We collect your income and net worth to assess suitability and may share it with our affiliated sales partners for product offers.';
  return {
    seen,
    sc,
    provider: 'mock',
    model: 'mock-1',
    async complete({ system, user }) {
      seen.calls.push(system.slice(0, 24));
      if (system.startsWith('You are SCOUT, an extraction')) {
        // fenced JSON with a trailing comma + one hallucinated quote
        return '```json\n' + JSON.stringify({
          findings: [
            { id: 'x', quote: G, category: 'guaranteed-returns', severity: 5, confidence: 0.9, claim: 'Guaranteed returns claim.' },
            { quote: FEES, category: 'fee-stack', severity: 4, confidence: 0.8, claim: 'Stacked fees.' },
            { quote: 'Provider may terminate this agreement immediately without any notice.', category: 'unilateral-change', severity: 4, confidence: 0.8, claim: 'Hallucinated clause.' },
          ],
        }).replace(/\]\}$/, '],}') + '\n```';
      }
      if (system.includes('RED-TEAM CRITIC')) {
        if (++seen.critic === 1) return 'Sorry, I need more context before I can answer.'; // transient bad output → runtime retry
        return JSON.stringify({
          challenges: [
            { finding_id: 'S1', verdict: 'downgrade', reason: 'seems fine', mitigator_quote: 'This quote does not exist anywhere in the text.' },
            { finding_id: 'S2', verdict: 'upheld', reason: 'verified' },
            { finding_id: 'S3', verdict: 'upheld', reason: 'looks real' },
          ],
          missed: [
            { quote: URGENT, category: 'pressure-tactic', severity: 3, confidence: 0.8, claim: 'Artificial urgency.' },
            { quote: 'A made-up missed clause that is not in the doc.', category: 'other', severity: 4, confidence: 0.8, claim: 'Hallucination.' },
          ],
        });
      }
      if (system.includes('PRIVACY & CONSENT GUARD')) {
        return JSON.stringify({
          privacy_findings: [
            { quote: SHARE, category: 'data-sharing', severity: 4, confidence: 0.8, claim: 'Shares financial data with partners.' },
            { quote: 'Data is sold to brokers worldwide without any consent at all.', category: 'data-sharing', severity: 5, confidence: 0.9, claim: 'Hallucinated.' },
          ],
          consent_checks: { third_party_disclosure: 'fail', granular_consent: 'bogus' },
        });
      }
      if (system.startsWith('You are ARBITER') || system.includes('You are the ARBITER')) {
        return JSON.stringify({ summary: 'Risk is 99 out of 100 and 7 findings were removed.' }); // numbers not in the facts → must be discarded
      }
      return '{}';
    },
  };
}

test('LLM engine: proposes, deterministic code disposes (ungrounded quotes, unverifiable downgrades, fake numbers)', async () => {
  const llm = mockLlm();
  const rt = createNetwork({ manifest, engine: createLlmEngine({ llm }), runtimeOptions: { sleep: noSleep } });
  const res = await runAnalysis(rt, { text: llm.sc });
  const r = res.report;

  // transient bad JSON from the Critic was retried by the runtime
  assert.equal(res.summary.retries, 1);
  assert.equal(rt.trace.find((e) => e.kind === 'retry').code, 'BAD_JSON');

  // hallucinated Scout quote is rejected deterministically even though the Critic "upheld" it
  const ghost = r.withdrawn.find((f) => /terminate this agreement/.test(f.quote));
  assert.ok(ghost, 'ungrounded finding withdrawn');
  assert.equal(r.metrics.ungrounded_rejected, 1);
  assert.ok(ghost.history.some((h) => h.agent === 'critic' && h.action === 'reject'));

  // downgrade with a fabricated mitigator quote does NOT lower severity (evidence rule)
  const g = r.findings.find((f) => f.category === 'guaranteed-returns');
  assert.equal(g.severity, 5);
  assert.ok(g.history.find((h) => h.agent === 'critic').reason.includes('lacked a verifiable'));

  // grounded misses/privacy findings kept, hallucinated ones dropped
  assert.ok(r.findings.some((f) => f.category === 'pressure-tactic'));
  assert.ok(!JSON.stringify(r).includes('made-up missed clause'));
  assert.ok(!JSON.stringify(r).includes('sold to brokers'));
  assert.ok(r.findings.some((f) => f.category === 'data-sharing'));

  // fabricated numbers in the Arbiter narrative are discarded in favour of the local template
  assert.ok(!r.summary.includes('99 out of 100'));
  assert.ok(r.summary.includes(`${r.risk}/100`));
  assert.equal(r.verdict, 'AVOID');

  // consent checks coerced
  assert.equal(res.consent_checks.granular_consent, 'n/a');
  assert.equal(res.consent_checks.third_party_disclosure, 'fail');
});

test('LLM engine: a provider outage in one agent degrades the run instead of crashing it', async () => {
  const llm = mockLlm();
  const base = llm.complete.bind(llm);
  llm.complete = async (a) => {
    if (a.system.includes('RED-TEAM CRITIC')) {
      const e = new Error('provider down');
      e.retryable = false;
      throw e;
    }
    return base(a);
  };
  const rt = createNetwork({ manifest, engine: createLlmEngine({ llm }), runtimeOptions: { sleep: noSleep } });
  const res = await runAnalysis(rt, { text: llm.sc });
  assert.deepEqual(res.report.degraded, ['critic']);
  assert.ok(res.report.findings.length >= 2);
});

test('API key never appears in the exported trace', async () => {
  const llm = createLlmClient({
    provider: 'openai',
    apiKey: KEY,
    fetchImpl: async (_u, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages[0].content;
      const text = sys.startsWith('You are SCOUT, an extraction') ? { findings: [] } : sys.includes('RED-TEAM') ? { challenges: [], missed: [] } : sys.includes('PRIVACY') ? { privacy_findings: [], consent_checks: {} } : { summary: 'ok' };
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(text) } }] }) };
    },
  });
  const rt = createNetwork({ manifest, engine: createLlmEngine({ llm }), runtimeOptions: { sleep: noSleep } });
  const res = await runAnalysis(rt, { text: SCENARIOS[0].text });
  assert.ok(!JSON.stringify(res).includes(KEY));
  assert.equal(res.report.verdict, 'PROCEED');
});
