# Deployment and operations

## Current supported shape

The supported application shape is a single Node.js process serving the built frontend and API, with a SQLite database on persistent local storage. `docker compose up --build` runs this shape with a named data volume. The Node API and job worker are in the same process.

This is suitable for local demos and a controlled single-instance pilot. It is not a horizontally scalable multi-tenant architecture. Do not run multiple replicas against independent local SQLite files and assume they share projects or jobs.

## Production checklist

- Terminate TLS in front of the app and set `NODE_ENV=production` so cookies use `Secure`.
- Set `APP_ORIGIN` to the exact public origin; use SMTP credentials only in the deployment secret store.
- Mount `/app/data` on durable, access-restricted storage. Restrict backups and encrypt them where appropriate.
- Set up monitored backup and restore drills. A database file copy while SQLite WAL is active may be inconsistent; use SQLite's backup API or a quiesced copy that includes the WAL correctly.
- Monitor process health, disk capacity, SQLite busy errors, queue age, dead jobs, SMTP delivery, and provider failures. `/api/health` reports basic readiness only; it is not a full metrics or alerting service.
- Confirm current free model terms and configure BYOK only. Never place a shared model key on the server.
- Keep dependencies patched and inspect CI security reports. Run a security review before handling real customer transcripts at scale.
- Verify deletion and retention against backups and provider retention. App deletion cannot erase an operator backup or an external model provider's copy.

## Backup and restore

The database defaults to `data/plumbline.sqlite`; set `PLUMBLINE_DB` to another writable path. Keep backups encrypted, access-limited, and under a defined retention schedule. Test restore into an isolated instance before replacing live storage. Restoring a backup can restore projects previously deleted from the active database; document this behavior to users and expire backup copies according to policy.

## Environment variables

See [.env.example](../.env.example). `HOST`, `PORT`, and `PLUMBLINE_DB` control the server. `APP_ORIGIN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` enable sign-in mail. Do not commit `.env` or secrets.
