import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentRuntime, AgentError, TimeoutError, AbortedError } from '../js/agent-runtime.js';
import { noSleep } from './helpers.mjs';

const mk = (opts = {}) => new AgentRuntime({ sleep: noSleep, defaultRetries: 0, defaultTimeoutMs: 500, ...opts });

test('request/reply returns handler value and records message + reply in the trace', async () => {
  const rt = mk();
  rt.register({ id: 'echo', handler: async (m) => ({ got: m.payload.x, type: m.type, from: m.from }) });
  const out = await rt.request('user', 'echo', 'ping', { x: 7 });
  assert.deepEqual(out, { got: 7, type: 'ping', from: 'user' });
  assert.deepEqual(rt.trace.map((e) => e.kind), ['message', 'reply']);
  assert.equal(rt.trace[1].from, 'echo');
});

test('events: message, reply, agent:state transitions', async () => {
  const rt = mk();
  rt.register({ id: 'a', handler: async () => 1 });
  const seen = [];
  rt.on('message', (m) => seen.push(`msg:${m.type}`));
  rt.on('reply', () => seen.push('reply'));
  rt.on('agent:state', (s) => seen.push(`state:${s.state}`));
  await rt.request('u', 'a', 't');
  assert.deepEqual(seen, ['msg:t', 'state:working', 'reply', 'state:done']);
});

test('retries with exponential backoff and succeeds', async () => {
  const delays = [];
  const rt = mk({ sleep: async (ms) => delays.push(ms), backoffMs: 10 });
  let n = 0;
  rt.register({
    id: 'flaky',
    retries: 2,
    handler: async (_m, ctx) => {
      n++;
      if (ctx.attempt < 3) throw new Error('boom');
      return 'ok';
    },
  });
  assert.equal(await rt.request('u', 'flaky', 't'), 'ok');
  assert.equal(n, 3);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(rt.trace.filter((e) => e.kind === 'retry').length, 2);
  assert.equal(rt.summary().retries, 2);
});

test('non-retryable errors are not retried', async () => {
  const rt = mk();
  let n = 0;
  rt.register({
    id: 'strict',
    retries: 3,
    handler: async () => {
      n++;
      throw new AgentError('nope', { code: 'BAD', retryable: false });
    },
  });
  await assert.rejects(rt.request('u', 'strict', 't'), (e) => e.code === 'BAD');
  assert.equal(n, 1);
  assert.equal(rt.getState('strict'), 'error');
  assert.equal(rt.trace.filter((e) => e.kind === 'error').length, 1);
});

test('plain errors with retryable:false are respected', async () => {
  const rt = mk();
  let n = 0;
  rt.register({
    id: 'x',
    retries: 2,
    handler: async () => {
      n++;
      throw Object.assign(new Error('fatal'), { retryable: false, code: 'AUTH' });
    },
  });
  await assert.rejects(rt.request('u', 'x', 't'), (e) => e.code === 'AUTH');
  assert.equal(n, 1);
});

test('timeout raises TimeoutError and aborts the handler signal', async () => {
  const rt = mk();
  let aborted = false;
  rt.register({
    id: 'slow',
    handler: (_m, ctx) =>
      new Promise((_, rej) => {
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
          rej(new Error('aborted'));
        });
      }),
  });
  await assert.rejects(rt.request('u', 'slow', 't', {}, { timeoutMs: 20 }), (e) => e instanceof TimeoutError && e.code === 'TIMEOUT');
  assert.ok(aborted);
  assert.ok(rt.trace.some((e) => e.kind === 'timeout'));
  assert.ok(rt.trace.some((e) => e.kind === 'error'));
});

test('timeout followed by a successful retry', async () => {
  const rt = mk();
  rt.register({
    id: 'sometimes',
    retries: 1,
    handler: (_m, ctx) => (ctx.attempt === 1 ? new Promise(() => {}) : Promise.resolve('recovered')),
  });
  assert.equal(await rt.request('u', 'sometimes', 't', {}, { timeoutMs: 20 }), 'recovered');
  assert.equal(rt.summary().timeouts, 1);
  assert.equal(rt.summary().retries, 1);
});

test('unknown agent is a non-retryable error', async () => {
  const rt = mk();
  await assert.rejects(rt.request('u', 'ghost', 't'), (e) => e.code === 'UNKNOWN_AGENT');
});

test('fanout never rejects and reports per-call results', async () => {
  const rt = mk();
  rt.register({ id: 'good', handler: async () => 'yes' });
  rt.register({ id: 'bad', handler: async () => { throw new AgentError('x', { retryable: false }); } });
  const res = await rt.fanout('u', [
    { to: 'good', type: 't' },
    { to: 'bad', type: 't' },
  ]);
  assert.equal(res[0].ok, true);
  assert.equal(res[0].value, 'yes');
  assert.equal(res[1].ok, false);
  assert.ok(res[1].error instanceof AgentError);
});

test('agent-to-agent requests via ctx keep parent/depth and set the caller to "waiting"', async () => {
  const rt = mk();
  const states = [];
  rt.on('agent:state', (s) => s.id === 'outer' && states.push(s.state));
  rt.register({ id: 'inner', handler: async (m) => m.payload.n * 2 });
  rt.register({ id: 'outer', handler: async (_m, ctx) => ctx.request('inner', 'double', { n: 21 }) });
  assert.equal(await rt.request('u', 'outer', 't'), 42);
  const msgs = rt.trace.filter((e) => e.kind === 'message');
  assert.equal(msgs[1].from, 'outer');
  assert.equal(msgs[1].depth, 1);
  assert.equal(msgs[1].parent, msgs[0].id);
  assert.ok(states.includes('waiting'));
});

test('max nesting depth stops runaway agent loops', async () => {
  const rt = mk({ maxDepth: 3 });
  rt.register({ id: 'loop', handler: async (_m, ctx) => ctx.request('loop', 't') });
  await assert.rejects(rt.request('u', 'loop', 't'), (e) => e.code === 'MAX_DEPTH');
});

test('handoff is traced as a handoff; signal is one-way and invokes nothing', async () => {
  const rt = mk();
  let called = false;
  rt.register({ id: 'b', handler: async () => { called = true; return 'ok'; } });
  const events = [];
  rt.on('handoff', (m) => events.push(m.type));
  await rt.handoff('a', 'b', 'take-over', {});
  assert.deepEqual(events, ['take-over']);
  assert.equal(rt.trace[0].handoff, true);
  called = false;
  rt.signal('a', 'b', 'fyi', { n: 1 });
  assert.equal(called, false);
  assert.equal(rt.trace.at(-1).oneWay, true);
});

test('outer AbortSignal cancels a pending request', async () => {
  const rt = mk();
  rt.register({ id: 'hang', handler: () => new Promise(() => {}) });
  const ctrl = new AbortController();
  const p = rt.request('u', 'hang', 't', {}, { signal: ctrl.signal, timeoutMs: 5000 });
  setTimeout(() => ctrl.abort(), 10);
  await assert.rejects(p, (e) => e instanceof AbortedError);
});

test('run() groups trace entries, exportTrace() is JSON-serialisable', async () => {
  const rt = mk();
  rt.register({ id: 'a', handler: async () => ({ ok: true }) });
  await rt.run('demo', async () => rt.request('u', 'a', 't', { secret: 'x' }));
  const json = JSON.stringify(rt.exportTrace());
  const back = JSON.parse(json);
  assert.equal(back.schema, 'agent-runtime-trace/1');
  assert.ok(back.entries.every((e) => e.runId === 'run-1'));
  assert.deepEqual(back.entries.map((e) => e.kind), ['run:start', 'message', 'reply', 'run:end']);
  assert.equal(rt.summary().messages, 1);
});

test('trace payloads are snapshots (later mutation does not alter the trace)', async () => {
  const rt = mk();
  rt.register({ id: 'a', handler: async () => 1 });
  const payload = { list: [1] };
  await rt.request('u', 'a', 't', payload);
  payload.list.push(2);
  assert.deepEqual(rt.trace[0].payload.list, [1]);
});

test('a throwing listener cannot break the runtime', async () => {
  const rt = mk();
  rt.register({ id: 'a', handler: async () => 'fine' });
  const orig = console.error;
  console.error = () => {};
  rt.on('message', () => { throw new Error('listener bug'); });
  try {
    assert.equal(await rt.request('u', 'a', 't'), 'fine');
  } finally {
    console.error = orig;
  }
});

test('register validates input and rejects duplicates', () => {
  const rt = mk();
  assert.throws(() => rt.register({ id: '', handler() {} }), TypeError);
  assert.throws(() => rt.register({ id: 'x' }), TypeError);
  rt.register({ id: 'x', handler: async () => 1 });
  assert.throws(() => rt.register({ id: 'x', handler: async () => 1 }), /duplicate/);
});
