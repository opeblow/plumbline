# Architecture and data flow

## Runtime architecture

```mermaid
flowchart LR
  Browser[React browser app]
  API[Node HTTP API]
  Queue[SQLite durable job queue]
  Worker[In-process worker loop]
  SQLite[(SQLite database and WAL)]
  SMTP[Optional SMTP provider]
  Groq[Optional Groq open-weight model API]

  Browser -->|Same-origin HTTP, session cookie| API
  API --> SQLite
  API -->|Insert idempotent job| Queue
  Queue --> Worker
  Worker -->|Read redacted transcript and sealed hypotheses| SQLite
  Worker -->|Optional BYOK request| Groq
  Worker -->|Verify quote and calculate score locally| SQLite
  API -->|SSE progress plus polling fallback| Browser
  API -->|One-time email link| SMTP
```

## Interview pipeline

```mermaid
flowchart LR
  A[Paste or text upload] --> B[Redaction preview]
  B -->|Consent and submit| C[Parse speaker turns]
  C --> D[Persist redacted transcript and idempotent job]
  D --> E[Local evidence rules or optional Groq proposal]
  E --> F[Exact normalized quote verifier]
  F -->|Unverifiable proposals counted and discarded| G[Fixed evidence class weights]
  G --> H[Deterministic Beta posterior and interval]
  H --> I[Contradictions first]
  I --> J[Founder accepts or disputes]
  J --> K[Decision memo and source highlights]
```

## Trust boundaries

1. **Browser to API:** session cookie authenticates a guest or account owner. Mutating routes are scoped to that owner. Transcript text is size-limited and validated before storage.
2. **API to database:** SQLite is the source of truth for projects, sessions, hypotheses, interviews, claims, jobs, audit events, and provider-call accounting. Foreign keys cascade project deletion.
3. **Worker to model provider:** optional model calls are made only by the worker, using the user's transient Groq key. The provider receives redacted text and hypothesis text. The model cannot invoke tools or perform actions.
4. **Worker to decision surface:** proposed text is not stored as a claim unless the hypothesis is known and the quote verifier finds it in the specified source turn. Evidence weights and posterior math are computed in code.
5. **API to email provider:** optional SMTP sends a single-use, 15-minute link. The raw token is not stored; only its SHA-256 digest is.

## Current deployment boundary

This repository is a single-process, single-instance deployment using SQLite and local disk. The API and worker share a process. This is intentionally simpler than the PRD's proposed PostgreSQL/Redis architecture and is not horizontally scalable. A production multi-instance deployment needs shared persistence and queueing, distributed rate limits, TLS, monitored backups, and managed secrets. The repository does not claim those deployment properties.

## Data lifecycle

```mermaid
sequenceDiagram
  participant U as User browser
  participant A as Plumbline API
  participant D as SQLite
  participant M as Optional model provider
  U->>U: Paste transcript and inspect redaction preview
  U->>A: Submit redacted preview after consent
  A->>D: Store redacted transcript and idempotent job
  D->>A: Worker claims queued job
  A->>M: Optional redacted transcript + hypotheses, using BYOK
  M-->>A: Structured candidate claims
  A->>A: Verify quote, classify, score, discard invalid proposals
  A->>D: Store verified claims and audit record
  U->>A: Review contradictions and export memo
  A->>D: Delete project now or during 30-day retention cleanup
```
