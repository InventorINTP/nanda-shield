# Demo script

Rules from the challenge (verify on the official page): English, public YouTube video **under 2:00**. The 2:45 pitch below is for live presentation; use the **1:55 cut** for the submission video.

## Pitch (about 2:45, spoken)

**[0:00] Hook.** "Everyone asks one LLM: is this contract safe? You get one confident answer, and no way to check it. Today I'll show you four agents that argue about it, and prove every claim."

**[0:15] The problem.** "A single pass hallucinates clauses, flags harmless text, and misses real traps. And you cannot audit it."

**[0:30] Run.** "This is NANDA-Shield. It runs entirely in your browser: no server, no key for the demo. I pick a SaaS contract and press run."

**[0:45] Network.** "Watch the packets. The Guard redacts personal data locally first. The Scout extracts risky clauses and quotes them word for word. The Critic attacks them. The Guard audits consent separately. The Arbiter settles disputes."

**[1:15] Rebuttal.** "Here the Critic says a flag is a false alarm. The Scout answers that the mitigating text is in a different clause and the penalty is unconditional. The Arbiter rules: compromise, and adds a negotiation ask. Every step is a typed JSON message."

**[1:45] Verdict.** "Result: AVOID, with a comparison. The Scout alone found nine flags; the network removed one unsupported flag, corrected three, escalated a compound risk and added two missed issues. Scores are computed by code, not by an LLM."

**[2:05] Open standards.** "Open the JSON Inspector: public manifests describe each agent, its schemas and trust policy, in NANDA style, plus the full execution trace, with personal data scrubbed."

**[2:25] Privacy and Live mode.** "Bring your own key for real models: it goes only to your provider and stays in memory. An LLM proposes; deterministic code checks every quote."

**[2:40] Close.** "NANDA-Shield: one answer is a guess; four agents give you the receipts. MIT licensed, open source."

## Submission cut (1:55)

| Time | Screen | Voice-over |
|---|---|---|
| 0:00–0:10 | Hero headline | "One LLM gives you an answer. Four agents give you the receipts." |
| 0:10–0:20 | Pick scenario 1, press run | "Browser only. No server, no key." |
| 0:20–0:45 | Topology with moving packets, trace filling | "Guard redacts locally. Scout quotes clauses. Critic attacks. Guard audits consent." |
| 0:45–1:10 | Zoom on a rebuttal in the trace, expand its JSON | "Critic challenges, Scout rebuts, Arbiter rules. Typed, auditable messages." |
| 1:10–1:30 | Verdict + Scout-alone vs network bars + metrics chips | "AVOID. The network removed false alarms, fixed severities, and found what one pass missed." |
| 1:30–1:45 | Open JSON Inspector (network, facts, trace) | "Public NANDA-style manifests and a PII-free trace." |
| 1:45–1:55 | Toggle Live mode panel, then GitHub page | "Bring your own key. MIT licensed." |

## Filming checklist

- Desktop 1440×900 (or 1080p), browser zoom 100%, light theme for contrast; speed set to **Fast** so the packets are visible within the time budget.
- Record one clean take of the whole flow, then cut. Do not show a real API key: use the Instant Demo for the main flow; if you show Live mode, show only the empty key field.
- Close other tabs, hide bookmarks, and do not show personal accounts.
- Upload as **public** on YouTube, English title and description, and add the live URL and repository link in the description. Confirm the length is under 2:00 on YouTube.
- Numbers quoted in the script (nine flags, one removed, three corrected, two added) come from the current heuristic engine on scenario 1; re-run and adjust if you change the rules.
