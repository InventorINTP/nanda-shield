/**
 * agent-runtime.js — a tiny, dependency-free, DOM-free multi-agent runtime (ES Module).
 *
 * Features
 *  - Event bus (on / off / once / emit, plus a "*" wildcard listener)
 *  - Agent registry with per-agent timeout + retry policy
 *  - request()  : message passing with reply, timeout, retry + exponential backoff
 *  - handoff()  : request() that is traced as a transfer of control
 *  - fanout()   : parallel requests, allSettled-style results
 *  - signal()   : one-way message (no reply) — useful for visualising data flow
 *  - ctx.request(): agents can talk to other agents; the trace keeps who-called-whom
 *  - run()      : groups messages under a run id
 *  - trace      : append-only execution trace, exportable as JSON
 *
 * Works in browsers and Node >= 18. Import it into any other web app:
 *     import { AgentRuntime } from './agent-runtime.js';
 *
 * MIT License.
 */

export const RUNTIME_VERSION = '1.0.0';

/* ----------------------------------------------------------------- errors */

export class AgentError extends Error {
  constructor(message, { code = 'AGENT_ERROR', retryable = true, cause, details } = {}) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.retryable = retryable;
    if (cause !== undefined) this.cause = cause;
    if (details !== undefined) this.details = details;
  }
}

export class TimeoutError extends AgentError {
  constructor(message, opts = {}) {
    super(message, { code: 'TIMEOUT', retryable: true, ...opts });
    this.name = 'TimeoutError';
  }
}

export class AbortedError extends AgentError {
  constructor(message = 'Aborted') {
    super(message, { code: 'ABORTED', retryable: false });
    this.name = 'AbortedError';
  }
}

/* -------------------------------------------------------------- utilities */

const clone = (v) => {
  if (v === undefined) return undefined;
  try {
    return structuredClone(v);
  } catch {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch {
      return String(v);
    }
  }
};

const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new AbortedError());
      },
      { once: true },
    );
  });

const toAgentError = (err) => {
  if (err instanceof AgentError) return err;
  return new AgentError(err?.message || String(err), {
    code: err?.code || 'HANDLER_ERROR',
    retryable: err?.retryable !== false,
    cause: err,
  });
};

/* -------------------------------------------------------------- event bus */

export class EventBus {
  constructor() {
    this._handlers = new Map();
  }

  on(event, fn) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(fn);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    this._handlers.get(event)?.delete(fn);
  }

  once(event, fn) {
    const off = this.on(event, (data) => {
      off();
      fn(data);
    });
    return off;
  }

  emit(event, data) {
    for (const fn of [...(this._handlers.get(event) || [])]) this._safe(fn, data);
    for (const fn of [...(this._handlers.get('*') || [])]) this._safe(fn, { event, data });
  }

  _safe(fn, data) {
    try {
      fn(data);
    } catch (err) {
      // A faulty listener must never break the runtime.
      if (typeof console !== 'undefined') console.error('[AgentRuntime] listener error', err);
    }
  }
}

/* ---------------------------------------------------------------- runtime */

export class AgentRuntime extends EventBus {
  /**
   * @param {object} [options]
   * @param {number} [options.defaultTimeoutMs=20000]
   * @param {number} [options.defaultRetries=1]
   * @param {number} [options.backoffMs=250]
   * @param {number} [options.backoffFactor=2]
   * @param {number} [options.maxBackoffMs=4000]
   * @param {number} [options.maxDepth=8]  maximum nesting of agent->agent requests
   * @param {(kind:string, data:object)=>object} [options.scrub] rewrite trace data before it is stored/emitted
   * @param {(ms:number, signal?:AbortSignal)=>Promise<void>} [options.sleep] injectable (tests)
   * @param {()=>number} [options.now] injectable clock (tests)
   */
  constructor(options = {}) {
    super();
    const { sleep, now, ...rest } = options;
    this.options = {
      defaultTimeoutMs: 20000,
      defaultRetries: 1,
      backoffMs: 250,
      backoffFactor: 2,
      maxBackoffMs: 4000,
      maxDepth: 8,
      ...rest,
    };
    this.sleep = sleep || defaultSleep;
    this.now = now || (() => Date.now());
    this.agents = new Map();
    this.trace = [];
    this.runId = null;
    this._seq = 0;
    this._msgSeq = 0;
    this._runSeq = 0;
    this._t0 = this.now();
  }

  /* ------------------------------------------------------------ registry */

  register(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id) throw new TypeError('agent.id is required');
    if (typeof spec.handler !== 'function') throw new TypeError(`agent "${spec.id}" needs a handler function`);
    if (this.agents.has(spec.id)) throw new Error(`duplicate agent id: ${spec.id}`);
    const agent = { name: spec.id, role: '', meta: {}, ...spec, state: 'idle' };
    this.agents.set(spec.id, agent);
    this.emit('agent:registered', { id: agent.id, name: agent.name, role: agent.role });
    return this;
  }

  unregister(id) {
    return this.agents.delete(id);
  }

  has(id) {
    return this.agents.has(id);
  }

  list() {
    return [...this.agents.values()].map(({ id, name, role, state }) => ({ id, name, role, state }));
  }

  getState(id) {
    return this.agents.get(id)?.state ?? 'unknown';
  }

  _setState(id, state, extra = {}) {
    const agent = this.agents.get(id);
    if (!agent) return;
    agent.state = state;
    this.emit('agent:state', { id, state, ts: this.now(), ...extra });
  }

  /** Reset all agents to idle (e.g. before a new run). */
  resetStates() {
    for (const id of this.agents.keys()) this._setState(id, 'idle');
  }

  /* --------------------------------------------------------------- trace */

  _record(kind, data = {}) {
    let d = clone(data);
    if (typeof this.options.scrub === 'function') d = this.options.scrub(kind, d) ?? d; // e.g. redact payloads before they are traced
    const entry = { seq: ++this._seq, t: this.now() - this._t0, runId: this.runId, kind, ...d };
    this.trace.push(entry);
    this.emit('trace', entry);
    return entry;
  }

  clearTrace() {
    this.trace = [];
    this._seq = 0;
    this._t0 = this.now();
  }

  exportTrace() {
    return {
      schema: 'agent-runtime-trace/1',
      runtime: RUNTIME_VERSION,
      exportedAt: new Date(this.now()).toISOString(),
      agents: this.list().map(({ id, name, role }) => ({ id, name, role })),
      entries: clone(this.trace),
    };
  }

  summary() {
    const s = { messages: 0, replies: 0, retries: 0, timeouts: 0, errors: 0, handoffs: 0, durationMs: 0, perAgent: {} };
    for (const e of this.trace) {
      if (e.kind === 'message') {
        s.messages++;
        if (e.handoff) s.handoffs++;
        s.perAgent[e.to] = (s.perAgent[e.to] || 0) + 1;
      }
      if (e.kind === 'reply') s.replies++;
      if (e.kind === 'retry') s.retries++;
      if (e.kind === 'timeout') s.timeouts++;
      if (e.kind === 'error') s.errors++;
      s.durationMs = Math.max(s.durationMs, e.t);
    }
    return s;
  }

  /* ----------------------------------------------------------------- run */

  /** Group messages under a run id. Only one run should be active at a time. */
  async run(name, fn) {
    const prev = this.runId;
    this.runId = `run-${++this._runSeq}`;
    this._record('run:start', { name });
    this.emit('run:start', { runId: this.runId, name });
    try {
      const out = await fn(this);
      this._record('run:end', { name, ok: true });
      this.emit('run:end', { runId: this.runId, name, ok: true });
      return out;
    } catch (err) {
      this._record('run:end', { name, ok: false, error: err?.message });
      this.emit('run:end', { runId: this.runId, name, ok: false, error: err });
      throw err;
    } finally {
      this.runId = prev;
    }
  }

  /* ------------------------------------------------------------ messaging */

  _makeMessage(from, to, type, payload, opts = {}) {
    return Object.freeze({
      id: `m${++this._msgSeq}`,
      runId: this.runId,
      from,
      to,
      type,
      payload,
      ts: this.now(),
      depth: opts.depth ?? 0,
      parent: opts.parent ?? null,
      handoff: opts.kind === 'handoff',
      oneWay: !!opts.oneWay,
    });
  }

  /** One-way message: recorded and emitted, but nothing is invoked. */
  signal(from, to, type, payload = {}, opts = {}) {
    const msg = this._makeMessage(from, to, type, payload, { ...opts, oneWay: true });
    this._record('message', { id: msg.id, from, to, type, payload, depth: msg.depth, parent: msg.parent, oneWay: true });
    this.emit('message', msg);
    return msg;
  }

  /** Transfer control to another agent (traced as a handoff). */
  handoff(from, to, type, payload = {}, opts = {}) {
    return this.request(from, to, type, payload, { ...opts, kind: 'handoff' });
  }

  /**
   * Parallel requests. Never rejects; each result is {to,type,ok,value|error}.
   * @param {string} from
   * @param {{to:string,type:string,payload?:any,opts?:object}[]} calls
   */
  async fanout(from, calls, opts = {}) {
    return Promise.all(
      calls.map(async (c) => {
        try {
          const value = await this.request(from, c.to, c.type, c.payload ?? {}, { ...opts, ...(c.opts || {}) });
          return { to: c.to, type: c.type, ok: true, value };
        } catch (error) {
          return { to: c.to, type: c.type, ok: false, error };
        }
      }),
    );
  }

  /**
   * Send a message and await the reply, with timeout and retry.
   * @returns {Promise<any>} the handler's return value
   */
  async request(from, to, type, payload = {}, opts = {}) {
    const agent = this.agents.get(to);
    if (!agent) throw new AgentError(`Unknown agent: ${to}`, { code: 'UNKNOWN_AGENT', retryable: false });
    const depth = opts.depth ?? 0;
    if (depth > this.options.maxDepth) {
      throw new AgentError(`Max agent nesting depth (${this.options.maxDepth}) exceeded`, { code: 'MAX_DEPTH', retryable: false });
    }
    const timeoutMs = opts.timeoutMs ?? agent.timeoutMs ?? this.options.defaultTimeoutMs;
    const retries = opts.retries ?? agent.retries ?? this.options.defaultRetries;
    const msg = this._makeMessage(from, to, type, payload, { depth, parent: opts.parent, kind: opts.kind });
    this._record('message', {
      id: msg.id,
      from,
      to,
      type,
      payload,
      depth,
      parent: msg.parent,
      handoff: msg.handoff,
    });
    if (msg.handoff) this.emit('handoff', msg);
    this.emit('message', msg);

    const outer = opts.signal;
    let attempt = 0;
    let lastErr;

    while (attempt <= retries) {
      attempt++;
      if (outer?.aborted) throw new AbortedError();
      this._setState(to, 'working', { msgId: msg.id, attempt });
      const ctrl = new AbortController();
      const onOuterAbort = () => ctrl.abort();
      outer?.addEventListener('abort', onOuterAbort, { once: true });
      const started = this.now();
      let timer;
      try {
        const ctx = this._makeCtx(agent, msg, attempt, ctrl.signal);
        const handlerP = Promise.resolve().then(() => agent.handler(msg, ctx));
        handlerP.catch(() => {}); // avoid unhandled rejections when the timeout wins
        const timeoutP = new Promise((_, reject) => {
          timer = setTimeout(() => {
            ctrl.abort();
            reject(new TimeoutError(`${to} did not reply to "${type}" within ${timeoutMs}ms`, { details: { timeoutMs } }));
          }, timeoutMs);
        });
        const abortP = new Promise((_, reject) => {
          if (outer) outer.addEventListener('abort', () => reject(new AbortedError()), { once: true });
        });
        const result = await Promise.race([handlerP, timeoutP, abortP]);
        const durationMs = this.now() - started;
        this._record('reply', { id: msg.id, from: to, to: from, type, attempt, durationMs, payload: result });
        this.emit('reply', { msg, result, attempt, durationMs });
        this._setState(to, 'done', { msgId: msg.id });
        return result;
      } catch (err) {
        lastErr = toAgentError(err);
        if (lastErr instanceof TimeoutError) {
          this._record('timeout', { id: msg.id, agent: to, type, attempt, timeoutMs });
          this.emit('timeout', { msg, attempt, timeoutMs });
        }
        const canRetry = attempt <= retries && lastErr.retryable !== false && !outer?.aborted;
        if (!canRetry) {
          this._record('error', { id: msg.id, agent: to, type, attempt, code: lastErr.code, message: lastErr.message });
          this.emit('error', { msg, error: lastErr, attempt });
          this._setState(to, 'error', { msgId: msg.id, error: lastErr.message });
          throw lastErr;
        }
        const delay = Math.min(
          this.options.maxBackoffMs,
          this.options.backoffMs * Math.pow(this.options.backoffFactor, attempt - 1),
        );
        this._record('retry', { id: msg.id, agent: to, type, attempt, nextAttempt: attempt + 1, delayMs: delay, code: lastErr.code, message: lastErr.message });
        this.emit('retry', { msg, attempt, delayMs: delay, error: lastErr });
        this._setState(to, 'retrying', { msgId: msg.id, attempt });
        await this.sleep(delay, outer);
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener('abort', onOuterAbort);
      }
    }
    /* c8 ignore next */
    throw lastErr;
  }

  _makeCtx(agent, msg, attempt, signal) {
    const rt = this;
    const nested = (kind) => (to, type, payload = {}, o = {}) => {
      rt._setState(agent.id, 'waiting', { on: to });
      return rt
        .request(agent.id, to, type, payload, { ...o, kind, depth: msg.depth + 1, parent: msg.id, signal: o.signal || signal })
        .finally(() => {
          if (rt.getState(agent.id) === 'waiting') rt._setState(agent.id, 'working', { msgId: msg.id });
        });
    };
    return Object.freeze({
      runtime: rt,
      agentId: agent.id,
      message: msg,
      attempt,
      signal,
      sleep: (ms) => rt.sleep(ms, signal),
      request: nested(undefined),
      handoff: (to, type, payload, o) => nested('handoff')(to, type, payload, o),
      fanout: (calls, o = {}) =>
        rt.fanout(agent.id, calls, { ...o, depth: msg.depth + 1, parent: msg.id, signal: o.signal || signal }),
      signalTo: (to, type, payload) => rt.signal(agent.id, to, type, payload, { depth: msg.depth + 1, parent: msg.id }),
      emit: (event, data) => rt.emit(event, { agent: agent.id, ...data }),
      note: (text, data) => rt._record('note', { agent: agent.id, text, data }),
    });
  }
}

export default AgentRuntime;
