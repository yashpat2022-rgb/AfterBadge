# Public AfterBadge deployment

Do not expose the local dev server, use the owner's SQLite database, or publish local secrets. The production Docker image includes only the frontend build, backend source, and dependencies.

## Before deployment

- Use a newly provisioned PostgreSQL database for public traffic (not a copy of the owner's SQLite file). Set up a dedicated runtime role with minimum needed table permissions once the schema is created.
- Configure a secure HTTPS frontend/backend on the same origin, such as afterbadge.example.com. Host TLS and DNS will be configured separately; do not deploy plain HTTP.
- Set the following secrets and configuration in the hosting service's server-side environment. Never paste secrets into chat, commit them, or put them in browser variables.

```text
AFTERBADGE_PUBLIC_MODE=1
AFTERBADGE_PUBLIC_ORIGIN=https://afterbadge.example.com
AFTERBADGE_SESSION_SECRET=<random secret of 32 or more bytes>
DATABASE_URL=<fresh Neon Postgres connection string with verified TLS>
AUTOINSIGHT_ENABLE_SYNC=true
AFTERBADGE_ENABLE_AI=false
```

The backend accepts a standard PostgreSQL URL and uses psycopg 3. Set Neon TLS to verify-full with the platform trusted CA configuration and channel binding where supported. Test this only once the owner has privately added credentials. Startup refuses SQLite in public mode and requires a valid HTTPS origin and separate session secret. Keep production and local environment variables separate.

## Public visitor experience

The shared database caches public NHTSA records, but saved vehicles, AI analysis runs, and review notes are mapped to a signed browser session. The session uses a 30-day Secure, HttpOnly, SameSite=Strict host-only cookie. Clearing cookies means losing access to that garage/history; it is not an account or a deletion request. Do not enter personal details in review notes.

Public requests are checked against the public origin for writes, and local file imports are disabled. Public endpoints send no-store headers, prevent iframe embedding, and use a same-origin content security policy. Public usage quotas are atomic database counters, not per-process memory: daily global and per-session limits plus a global per-minute limit. AI is disabled by default; once a separate free-tier Gemini key/quota is verified, enable it explicitly. Default uncached AI limit is 20/day globally, 5/day per visitor, 3/min globally; cached runs do not count. NHTSA search, sync, review and report reads are also capped. Recent reports may reuse public cached data for 24 hours. No paid tier or automatic upgrade should be enabled. Before production, confirm host request-level throttling and a database retention/cleanup policy, and test externally with independent browser profiles.

## Verification status

Local test suite exercises isolated visitor garages, private AI runs/reviews, quota persistence, origin checks, cookie tampering and body limits using disposable test databases and stubbed upstream requests. Real Neon and HTTPS hosting verification are required after the owner approves and configures hosting. No private data should be imported. Review dependency advisories before launch.
