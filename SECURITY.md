# Security Policy

## Supported versions

Security fixes are made against the latest code on `main`. There is no separate long-term support branch yet.

## Report a vulnerability privately

Please do not publish exploitable details in a public issue. If GitHub private vulnerability reporting is enabled, use the repository's **Security → Report a vulnerability** flow. Otherwise contact the repository owner privately through their GitHub profile and include **Plumbline security report** in the subject. Do not include real interview data unless it is essential; use synthetic examples whenever possible.

Please include the affected version or commit, impact, reproduction steps, and any suggested mitigation. The maintainer will acknowledge a report within five business days and coordinate a fix and disclosure date. This response target is an intended service level, not a guarantee.

## Security design and known boundaries

- Project reads and mutations are scoped to the session owner; unknown or foreign project IDs return not found.
- Session and one-time sign-in tokens are random and stored as SHA-256 digests. Cookies are HttpOnly and SameSite=Lax; production must use TLS and `NODE_ENV=production` to enable Secure cookies.
- Email links expire after 15 minutes and are single-use. SMTP is optional and must be configured by the operator.
- The BYOK model key is held in browser memory for the session and in memory for its queued job. Do not put a shared model key in a hosted instance.
- Transcript size is capped at 2 MB. Redaction is deterministic but incomplete; review its preview. Only the speaker label and basic email, URL, and phone patterns are detected. Names elsewhere in transcript text and other sensitive information may remain.
- SQLite and transcript data are stored on the server's local filesystem. Operators must restrict filesystem access, encrypt disks/backups where appropriate, secure backups, and use TLS when remote.
- The API and worker run in one Node process. This repository does not yet include distributed rate limiting, managed secrets, centralized monitoring, PostgreSQL row-level security, or an independent penetration test.
- CI checks dependencies, scans for committed secrets, checks the runtime provider allowlist, runs deterministic tests, and builds the app. Passing CI is not a security certification.

See [PRIVACY.md](PRIVACY.md) for data handling and [docs/evaluation.md](docs/evaluation.md) for product and model limitations.
