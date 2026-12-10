/**
 * agents.js — wires an engine (heuristic or LLM) to the AgentRuntime as the four NANDA-Shield
 * agents. Every message is validated against the JSON-Schemas published in agent-network.json.
 */
import { AgentRuntime, AgentError } from './agent-runtime.js';
import { validateMessage } from './parser.js';
import { redactPII } from './redact.js';

export const AGENT_IDS = Object.freeze(['scout', 'critic', 'guard', 'arbiter']);

const unsupported = (agent, type) => new AgentError(`${agent} does not handle "${type}"`, { code: 'UNSUPPORTED', retryable: false });

/** Local, deterministic sanitiser — the trust boundary. Never touches the network. */
export function sanitize(text) {
  const r = redactPII(text);
  return {
    text: r.text,
    redactions: r.redactions,
    stats: { chars_in: String(text).length, chars_out: r.text.length, tokens_redacted: r.total },
  };
}

function guarded(manifest, impl) {
  return async (msg, ctx) => {
    const inErr = validateMessage(manifest, msg.type, 'input', msg.payload);
    if (inErr.length) throw new AgentError(`Invalid "${msg.type}" input: ${inErr[0]}`, { code: 'SCHEMA_IN', retryable: false, details: inErr });
    const out = await impl(msg, ctx);
    const outErr = validateMessage(manifest, msg.type, 'output', out);
    if (outErr.length) throw new AgentError(`Invalid "${msg.type}" output: ${outErr[0]}`, { code: 'SCHEMA_OUT', retryable: true, details: outErr });
    return out;
  };
}

/**
 * Register scout / critic / guard / arbiter on a runtime.
 * @param {AgentRuntime} runtime
 * @param {{manifest:object, engine:object}} deps
 */
export function registerAgents(runtime, { manifest, engine }) {
  const limits = Object.fromEntries(manifest.agents.map((a) => [a.id, a.limits || {}]));
  const meta = Object.fromEntries(manifest.agents.map((a) => [a.id, a]));
  const reg = (id, handlers) =>
    runtime.register({
      id,
      name: meta[id].name,
      role: meta[id].role,
      timeoutMs: limits[id].timeout_ms,
      retries: limits[id].retries,
      handler: guarded(manifest, (msg, ctx) => {
        const h = handlers[msg.type];
        if (!h) throw unsupported(id, msg.type);
        return h(msg, ctx);
      }),
    });

  reg('scout', { analyze: (m, c) => engine.analyze(m, c), defend: (m, c) => engine.defend(m, c) });
  reg('critic', { challenge: (m, c) => engine.challenge(m, c) });
  reg('guard', {
    sanitize: async (m, c) => {
      if (engine.think) await engine.think(c, 0.6);
      return sanitize(m.payload.text);
    },
    audit: (m, c) => engine.audit(m, c),
  });
  reg('arbiter', { adjudicate: (m, c) => engine.adjudicate(m, c) });
  return runtime;
}

/** Trace scrubber: the raw document (which may contain PII) must never be stored in the trace. */
export function traceScrub(kind, d) {
  if ((kind === 'message') && d.type === 'sanitize' && typeof d.payload?.text === 'string') {
    d.payload = { text: redactPII(d.payload.text).text, note: 'raw input redacted in trace' };
  }
  return d;
}

export function createNetwork({ manifest, engine, runtimeOptions = {} }) {
  const runtime = new AgentRuntime({ defaultTimeoutMs: 30000, defaultRetries: 1, scrub: traceScrub, ...runtimeOptions });
  registerAgents(runtime, { manifest, engine });
  return runtime;
}
