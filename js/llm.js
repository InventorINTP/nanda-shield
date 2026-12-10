/**
 * llm.js — minimal, dependency-free BYOK clients for OpenAI, Anthropic and Gemini.
 * Called directly from the browser. The API key is never logged, traced or put in an error message.
 *
 * NOTE: default model IDs are editable in the UI and may become outdated; they are suggestions only.
 */
import { AgentError } from './agent-runtime.js';

export const PROVIDERS = {
  openai: { label: 'OpenAI', defaultModel: 'gpt-4o-mini', origin: 'https://api.openai.com', keyHint: 'sk-…' },
  anthropic: { label: 'Anthropic', defaultModel: 'claude-haiku-5-5', origin: 'https://api.anthropic.com', keyHint: 'sk-ant-…' },
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-2.0-flash', origin: 'https://generativelanguage.googleapis.com', keyHint: 'AIza…' },
};

/** Build the HTTP request for a provider (exported for tests). */
export function buildRequest(provider, { apiKey, model, system, user, temperature = 0.2, maxTokens = 2048 }) {
  const json = { 'content-type': 'application/json' };
  switch (provider) {
    case 'openai':
      return {
        url: `${PROVIDERS.openai.origin}/v1/chat/completions`,
        init: {
          method: 'POST',
          headers: { ...json, authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            response_format: { type: 'json_object' },
          }),
        },
      };
    case 'anthropic':
      return {
        url: `${PROVIDERS.anthropic.origin}/v1/messages`,
        init: {
          method: 'POST',
          headers: { ...json, 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system, messages: [{ role: 'user', content: user }] }),
        },
      };
    case 'gemini':
      return {
        url: `${PROVIDERS.gemini.origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        init: {
          method: 'POST',
          headers: { ...json, 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { responseMimeType: 'application/json', temperature },
          }),
        },
      };
    default:
      throw new AgentError(`Unknown provider: ${provider}`, { code: 'BAD_PROVIDER', retryable: false });
  }
}

/** Extract the assistant text from a provider's JSON response (exported for tests). */
export function parseResponse(provider, data) {
  switch (provider) {
    case 'openai':
      return data?.choices?.[0]?.message?.content ?? '';
    case 'anthropic':
      return (data?.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
    case 'gemini':
      return (data?.candidates?.[0]?.content?.parts || []).map((p) => p?.text ?? '').join('');
    default:
      return '';
  }
}

const safeMessage = (body) => String(body?.error?.message ?? body?.message ?? '').replace(/\s+/g, ' ').slice(0, 200);

export function httpError(status, body) {
  const detail = safeMessage(body);
  if (status === 401 || status === 403) return new AgentError(`Provider rejected the API key (HTTP ${status}). ${detail}`.trim(), { code: 'AUTH', retryable: false });
  if (status === 404) return new AgentError(`Model or endpoint not found (HTTP 404). Check the model name. ${detail}`.trim(), { code: 'MODEL_NOT_FOUND', retryable: false });
  if (status === 400 || status === 422) return new AgentError(`Provider rejected the request (HTTP ${status}). ${detail}`.trim(), { code: 'BAD_REQUEST', retryable: false });
  if (status === 429) return new AgentError(`Rate limited (HTTP 429). ${detail}`.trim(), { code: 'RATE_LIMIT', retryable: true });
  return new AgentError(`Provider error (HTTP ${status}). ${detail}`.trim(), { code: 'PROVIDER_ERROR', retryable: status >= 500 });
}

/**
 * @param {{provider:'openai'|'anthropic'|'gemini', apiKey:string, model?:string, fetchImpl?:typeof fetch}} cfg
 */
export function createLlmClient({ provider, apiKey, model, fetchImpl, temperature = 0.2, maxTokens = 2048 }) {
  if (!PROVIDERS[provider]) throw new AgentError(`Unknown provider: ${provider}`, { code: 'BAD_PROVIDER', retryable: false });
  if (!apiKey || !String(apiKey).trim()) throw new AgentError('An API key is required for Live mode.', { code: 'NO_KEY', retryable: false });
  const mdl = (model || PROVIDERS[provider].defaultModel).trim();
  const key = String(apiKey).trim();
  return {
    provider,
    model: mdl,
    async complete({ system, user, signal }) {
      const f = fetchImpl || globalThis.fetch;
      const { url, init } = buildRequest(provider, { apiKey: key, model: mdl, system, user, temperature, maxTokens });
      let res;
      try {
        res = await f(url, { ...init, signal });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw new AgentError('Network error calling the provider (offline, blocked by CORS, or a content blocker).', { code: 'NETWORK', retryable: true });
      }
      let body;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (!res.ok) {
        const e = httpError(res.status, body);
        e.message = e.message.split(key).join('[key]'); // never echo the key
        throw e;
      }
      const text = parseResponse(provider, body);
      if (!text) throw new AgentError('Provider returned an empty response.', { code: 'EMPTY', retryable: true });
      return text;
    },
  };
}
