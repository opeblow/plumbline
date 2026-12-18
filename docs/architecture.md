# Architecture and Data Flow

## Two-Pass Agent + Deterministic Verification

Plumbline separates **probabilistic language work** from **verification, scoring, and gating**:

```mermaid
flowchart LR
  Browser[React + TypeScript] -->|Same-origin session| API[Node HTTP API + security headers]
  API --> DB[(SQLite WAL: projects, turns, claims, dropped, jobs, audit)]
  API -->|Idempotent job| Queue[Durable in-process worker + backoff retry]
  Queue -->|Pass 1: redacted chunks ≤14K chars| Groq20[Groq Free: gpt-oss-20b]
  Groq20 -->|Strict JSON proposals| Verifier[Deterministic quote verifier + Mom-Test guard]
  Verifier -->|Matched verbatim| DB
  Verifier -->|Unmatched / interviewer| Dropped[(dropped_quotes)]
  Queue -->|Pass 2: verified quotes + priors only| Groq120[Groq Free: gpt-oss-120b Critic]
  Groq120 -->|Counter-case & experiment| DB
  API -->|SSE + polling-on-error| Browser
  API -->|Optional| SMTP[Optional SMTP]
```

## Interview Pipeline

```mermaid
flowchart LR
  A[TXT / MD / VTT / SRT] --> B[Redaction preview + consent]
  B --> C[Distinct speaker masks + WebVTT redaction]
  C --> D[Persist redacted turns & idempotent job]
  D --> E[Pass 1: gpt-oss-20b chunked / or local rules]
  E --> F[Exact normalized quote verifier + offsets]
  F -->|Dropped| X[Dropped-quotes inspector]
  F -->|Verified| G[Mom-Test guard + fixed weights capped 5×/interview]
  G --> H[Beta-Binomial posterior & 95% CI]
  H --> I[Contradictions first]
  I --> J[Founder accepts / disputes w/ reason / overrides]
  J --> K[Pass 2: gpt-oss-120b Devil's-Advocate critic]
  K --> L[Gated Markdown & PDF decision memo]
```

## Trust Boundaries

1. **Browser → API:** Random `HttpOnly`, `SameSite=Lax` session cookie (`Secure` when HTTPS/`x-forwarded-proto: https`); all routes are owner-scoped (foreign IDs return `404`). Security headers (`CSP`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`) are sent on every response.
2. **Pre-registration integrity:** Hypotheses lock into an append-only `hypothesis_commits` SHA-256 chain. `verifyHashChain()` recomputes every `payload_hash` and `entry_hash` from stored rows on read and `GET /api/projects/:id/verify-chain`.
3. **Worker → Groq API:** Only `https://api.groq.com/openai/v1/chat/completions` and `['openai/gpt-oss-20b', 'openai/gpt-oss-120b']` are allowed (checked in CI by `scripts/check-providers.mjs`). Pass 1 receives redacted chunks (≤ 14,000 chars) and sealed hypotheses; Pass 2 (critic) receives **only** verified quotes, sealed priors, posteriors, and bias counts — never raw transcripts. Neither model can call external tools or send messages.
4. **Verifier → Decision surface:** No claim is stored unless the hypothesis is sealed, the quote matches the cited turn verbatim (after NFKC/case/quote/whitespace normalization), and the turn is not an interviewer turn. `enforceEvidenceGuard()` caps hypothetical `"I would pay"` wording down to `Preference (1×)` even if a model proposes `Commitment`. Rejected proposals are preserved in `dropped_quotes` for inspection.
5. **Key handling:** Optional BYOK Groq keys require an explicit billing-disabled confirmation checkbox, remain solely in browser and transient queued-job memory, and are cleared upon completion, terminal failure, or project deletion. Optional server-side `GROQ_API_KEY` is capped by per-IP hourly and global daily limits.

## Single-Instance Deployment Boundary

API, worker loop, and SQLite WAL run in one non-root Node.js 22 container (`Dockerfile`, `compose.yaml`, `render.yaml`). This fits free-tier single-instance hosting and controlled pilots; multi-replica horizontal scaling would require PostgreSQL, a shared queue, and distributed rate limiting.
