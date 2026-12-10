# Architecture

## Goals

1. Show that a *network* of specialised agents beats one LLM pass: grounding, adversarial review, independent privacy audit, explicit dispute resolution.
2. Run with no backend. Everything is a static file.
3. Make the agent protocol inspectable: public manifests, typed messages, an exportable trace.

## Layers

```
UI            app.js · render.js · topology.js · index.html · css
Pipeline      pipeline.js  (runAnalysis)  ·  agents.js (createNetwork, registerAgents)
Engines       engine-heuristic.js   engine-llm.js (+ llm.js providers)
Core logic    adjudication.js · scoring.js · rules.js · clauses.js · redact.js · parser.js
Runtime       agent-runtime.js   (framework-free, reusable)
Contract      agent-network.json  ·  .well-known/agent-facts.json
```

## Runtime (`agent-runtime.js`)

- **Event bus** (`EventBus`): `agent:state`, `message`, `reply`, `trace`, etc.; the UI subscribes, the runtime does not know about the UI.
- **Messaging:** `ctx.request(to, type, payload)` (awaits a reply), `ctx.handoff` (transfer of control, marked in the trace), `ctx.fanout` (parallel requests), `ctx.signalTo` (one-way, `oneWay: true`).
- **Reliability:** per-call timeout through `AbortController`, retry with exponential backoff, `maxDepth` to stop runaway nested requests, typed errors (`AgentError`, `TimeoutError`, `AbortedError`).
- **Trace:** every message and reply is recorded with sequence, parent id, depth and timing. `exportTrace()` produces `agent-runtime-trace/1`. A `scrub(kind, data)` option rewrites data before it is recorded (used so raw PII never enters the trace).
- **Schema enforcement:** `agents.js` wraps each handler so inputs/outputs are validated against the message schemas declared in `agent-network.json`.

## Pipeline

```
user→guard      sanitize          local PII redaction, injection hygiene
guard→scout     analyze (handoff) first-pass findings
scout→critic    challenge         uphold / downgrade / reject / escalate + missed issues
scout→guard     audit (fan-out)   privacy & consent findings and checklist
guard→arbiter   audit_result      (signal)
critic→arbiter  adjudicate        challenges go to the Arbiter
arbiter⇄scout   defend            Scout rebuts disputed challenges (nested request)
arbiter→report  report            verdict, risk, ledger, negotiation asks, metrics
```

If an agent fails or times out, the pipeline degrades (`report.degraded`) instead of crashing.

## "LLM proposes, deterministic code disposes"

- **Grounding (`parser.isGrounded`):** a finding's quote must be a whitespace/quote-normalised substring of the (redacted) document. Otherwise it is withdrawn with the reason recorded.
- **Mitigators:** a Critic downgrade or rejection needs a quote of the mitigating text that is itself grounded.
- **Scoring (`scoring.js`):** each finding weight is `0.04 · severity^1.6 · (0.5 + 0.5 · confidence)`; risk is a noisy-OR aggregate scaled to 0–100. Verdict: risk ≥ 60 → AVOID, ≥ 30 → NEGOTIATE, else PROCEED; any severity-5 finding forces at least a hard-stop rule. Nothing from an LLM sets these numbers.
- **Narrative:** an LLM-written summary is accepted only if every number in it matches known facts; otherwise a template summary is used.

## Dispute rules (Arbiter)

| Rule | Meaning |
|---|---|
| R1 | Grounded evidence beats assertion. |
| R2 | A mitigating clause in the same clause wins (downgrade accepted). |
| R3 | A distant mitigation cannot neutralise an unconditional clause: compromise plus a "confirm in writing" negotiation ask. |
| R4 | A mitigator that is itself risky (withdrawal friction, unilateral change, presumed consent, hidden fees, consent bundling) is void: the original finding is restored. |

Outcomes: accept, restore, compromise, partial. Each finding keeps a `history` chain shown in the UI.

## Engines

Both engines implement the same functions (`analyze`, `defend`, `challenge`, `audit`, `adjudicate`), so the topology, trace and scoring code are identical in both modes.

- **Heuristic (Instant Demo):** rule tables in `rules.js`; optional pacing (`paceMs`) for the staggered animation.
- **LLM (Live BYOK):** persona system prompts, a JSON-only protocol, tolerant extraction (`extractJson`), and local grounding checks on everything returned. Providers in `llm.js`: OpenAI chat completions, Anthropic messages (browser-access header), Gemini `generateContent` (key in header, not the URL). Error messages are scrubbed of the key.

## Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| Prompt injection in the document | Document is data; persona prompts say to ignore embedded instructions; output must be schema-valid and grounded | A model can still be swayed; grounding and local scoring limit the damage to the narrative and finding selection |
| Hallucinated evidence | Verbatim-substring check | Paraphrased real clauses are rejected (conservative) |
| PII leakage | Local redaction before any agent or LLM sees the text; trace scrubbing; only type+token are kept | Regex-based; unusual formats can slip through, so review text before sending in Live mode |
| API key exposure | Memory only by default; optional localStorage by explicit tick; sent only to the chosen provider; scrubbed from errors | Any script on the page can read a typed key; use a restricted key |
| Supply chain | No runtime dependencies, no CDN | Playwright is a dev-only dependency |

## Manifest and discovery

`agent-network.json` is the source of truth. `scripts/build-facts.mjs` derives `.well-known/agent-facts.json` (`--check` verifies it is current). Conformance to the official NANDA AgentFacts / Open Agentic Web specification is unverified, and the file says so. See the README caveat about well-known paths on GitHub Pages sub-paths.

## Testing

Unit tests cover the runtime (retry, timeout, handoff, depth, scrub), parser (JSON repair, validation, grounding), scoring, redaction (Luhn, IBAN mod-97), pipeline outcomes on all scenarios, LLM request/response shaping with mocks, and manifest consistency/static-site hygiene. The E2E drives real Chrome: all three scenarios, inspector, theme, stop/reset, mocked Live mode (including key hygiene and the 401 path), and a 390×844 mobile layout check.
