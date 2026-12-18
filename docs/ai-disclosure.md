# AI Disclosure Statement

## Equal Access AI Compliance

Plumbline complies with the **AI Agents for Founders Challenge (HETIC 2026) Equal Access AI Policy**. Every runtime model call targets **open-weight models on Groq’s free tier** with no paid credits or premium runtime subscriptions required (`$0.00`). An automated CI policy check (`npm run check:providers`) scans every file in `server/` and enforces both the single endpoint (`https://api.groq.com/openai/v1/chat/completions`) and the two-model allowlist (`openai/gpt-oss-20b` and `openai/gpt-oss-120b`), rejecting undeclared or paid provider hosts.

## Runtime models & components

| Provider | Model / Engine | Role in the agent | Tier / Plan | Data sent | Calls per run (3-interview batch) |
| --- | --- | --- | --- | --- | --- |
| Groq | `openai/gpt-oss-20b` *(open-weight)* | **Pass 1 — Extractor:** proposes hypothesis-linked quotes, directions, and Mom-Test evidence classes using strict JSON schema (`reasoning_effort: low`, chunked to ≤ 14,000 chars for the 8,000 TPM free limit) | Free tier (`$0.00`, no billing) | Redacted transcript turns + sealed hypothesis text | 1 call per interview chunk (3 calls for 3 short interviews; 2–3 calls for a ~30-min transcript) |
| Groq | `openai/gpt-oss-120b` *(open-weight)* | **Pass 2 — Devil’s-advocate critic** *(also selectable as extractor)*: generates competing explanation, strongest counter-case, fragile assumptions, disconfirming experiment, and next-interview question | Free tier (`$0.00`, no billing) | Sealed hypotheses + **verified quotes only** + bias counts (never raw transcripts) | 1 call per critique |
| Local deterministic code | `local-evidence-rules-v1` + quote verifier + Mom-Test guard | Offline fallback extraction, verbatim quote verification with character offsets, Mom-Test hypothetical downgrade, SHA-256 chain verification, Beta-Binomial scoring, and bias audit | Built-in (`$0.00`, offline) | None | 0 network calls |

### Free-tier limits designed for (GroqCloud, verified December 18, 2026)
- Observed via response headers on `openai/gpt-oss-20b` and `openai/gpt-oss-120b`: **8,000 TPM** (tokens per minute), **100 RPD** (requests per day) per model.
- Because Groq reserves `prompt_tokens + max_completion_tokens` against the 8,000 TPM window, Plumbline sets `max_completion_tokens` to `2000` (extractor) and `1400` (critic), chunks transcripts to `14,000` chars (~3,500 tokens), pauses between chunks when remaining TPM is low, and retries HTTP `429`/`5xx` with exponential backoff before falling back to local rules.

### Measured tokens, calls, and latency (December 18, 2026)

Recorded live on the 3-interview synthetic guided sample via `node scripts/capture-sample.mjs` (saved in `server/sample-replay.json` so opening the sample in the UI incurs **0 live calls / $0.00**):

| Step | Role | Model | Input tokens | Output tokens *(reasoning)* | Latency | Cost |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Participant 01 · B2B SaaS founder | Extractor | `openai/gpt-oss-20b` | 761 | 373 *(231)* | 1,065 ms | $0.00 |
| Participant 02 · Marketplace founder | Extractor | `openai/gpt-oss-20b` | 705 | 286 *(170)* | 831 ms | $0.00 |
| Participant 03 · Developer-tools founder | Extractor | `openai/gpt-oss-20b` | 737 | 363 *(169)* | 1,438 ms | $0.00 |
| Project-wide critique | Critic | `openai/gpt-oss-120b` | 921 | 319 *(25)* | 1,608 ms | $0.00 |
| **Total (full 2-pass run)** | — | — | **3,124** | **1,341 *(595)*** | **4,942 ms** | **$0.00** |

*Estimated scaling for 5 longer real interviews (~3,500 words each):* ~10 extractor calls (~22K–28K input, ~5K–8K output tokens) + 1 critic call (~1.5K input, ~400 output tokens) ≈ **11 calls, ~30K–38K total tokens**, staying within Groq’s free daily limits (100 RPD).

## Key handling & deployment modes

1. **Guided sample (default judge path):** Replays the recorded live run above (`0` live calls, `$0.00`), still running the deterministic quote verifier, Mom-Test guard, SHA-256 chain check, and Beta-Binomial scorer locally.
2. **Optional hosted free demo key:** A deployment may configure `GROQ_API_KEY` (a free-tier account with billing disabled), protected by per-IP hourly (`DEMO_GROQ_LIMIT_PER_HOUR`, default `12`) and global daily (`DEMO_GROQ_DAILY_CAP`, default `60`) caps.
3. **Optional BYOK:** Any user may paste their own free-tier Groq key in the upload modal or Settings. Plumbline requires ticking an explicit confirmation that billing is disabled before sending the key. Keys live in browser memory and transient queued-job memory only, are deleted on completion or project deletion, and are never written to SQLite or logs.
4. **Offline local rules:** Leave the key empty (with no server key) or select *Local deterministic rules*.

Every live call is logged to `llm_calls` (provider, model, role, input/output tokens, latency, timestamp) and can be exported from **Settings → Download AI disclosure**.

## AI-assisted development (build-time only)

Per the challenge’s vibe-code-friendly disclosure rules, AI coding tools were used **only during design and development**, never at runtime:
- **Claude** assisted with drafting the initial product requirements document (PRD).
- **OpenAI Codex** and **Antigravity (Gemini)** assisted with implementation, code auditing, bug fixes, tests, and documentation under team review.
- All runtime code, deterministic verification logic, tests, and submission claims were reviewed and executed by the team.

## Limitations

The synthetic guided sample and the measured run above are **illustrative synthetic transcripts**, not real customer research. No external multi-annotator precision/recall study on consented real interviews has been completed yet. See [Evaluation](evaluation.md).
