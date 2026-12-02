# RoadTrack: Deployment plan (not yet deployed)

> **Status: prepared, not executed.** No hosted services have been provisioned. This plan records what the code requires for a hosted deployment on **Vercel (web) + Render (API) + managed PostgreSQL 17**. The local one-command start (`docker compose up`) is unchanged and remains the reference environment.

## 1. Target topology

```
Browser ──HTTPS──► Vercel  (roadtrack-<name>.vercel.app)
                    ├─ /            → static SPA (apps/web/dist)
                    └─ /api/*       → rewrite (proxy) → Render web service (Node 22, Express API)
                                                         └─► managed PostgreSQL 17 (TLS)
```

**Why the rewrite matters.** RoadTrack's security design assumes **one origin** (ARCHITECTURE §15):
- the session cookie is `__Host-rt_session`, HttpOnly, Secure and SameSite=Strict;
- the CSRF cookie and token are bound to the session;
- writes are checked against `ALLOWED_ORIGINS`;
- no CORS.

A Vercel rewrite of `/api/*` to Render keeps all of this intact:
- The browser only ever talks to the Vercel domain, so the cookies are first-party there. `__Host-` works because the site is HTTPS with no `Domain` attribute.
- The API sees the browser's `Origin` header unchanged.
- No CORS configuration is needed. Calling Render directly from the browser would need cross-site cookies (SameSite=None) and CORS, which weakens the design. **Do not do that.**

## 2. Database: managed PostgreSQL 17

- **Provider.** Render PostgreSQL 17, or any managed PostgreSQL 17 (Neon, Supabase, RDS). The migrations need the `btree_gist` extension; all of these offer it, and migration 1 runs `CREATE EXTENSION IF NOT EXISTS btree_gist`.
- **TLS.** Append `?sslmode=require` to the connection URLs. `createPrisma` keeps URL parameters and adds its UTC session option to them (`db/connection.js`).
- **Roles (DB15).** The migrations run as the owner. The API should connect as the least-privilege `roadtrack_app`, which migration 3 creates as NOLOGIN with the right grants. After the first migration, run once as the owner:
  ```sql
  ALTER ROLE roadtrack_app LOGIN PASSWORD '<generated>';
  ```
  If the provider's owner role cannot alter roles, the API can run as the owner instead. Every trigger, constraint and immutability rule (DB1–DB19) still applies. Only the grant layer, DB15, is lost; record that in the deployment notes.
- **Backups.** Use the provider's daily backups. The audit and fact tables are append-only by design.

## 3. API: Render web service

| Setting | Value |
|---|---|
| Runtime | Node 22 (`.nvmrc`), root = repository root (npm workspaces) |
| Build command | `npm ci && npm run db:generate -w @roadtrack/api` |
| Pre-deploy command | `npm run db:migrate -w @roadtrack/api` with `DATABASE_URL` = the **owner** URL (Render "pre-deploy"; on plans without it, run migrations as a one-off job before switching traffic) |
| Start command | `node apps/api/src/server.js` |
| Health check path | `/api/v1/health` (200 `{status:"ok", db:"ok"}`) |
| Instance | 1 instance. The login rate limiter is in memory (DEC-28); more instances need a shared store first |

**Environment variables (API):**

| Variable | Value |
|---|---|
| `NODE_ENV` | `production`: enables `__Host-` cookies, Secure and the production guards; the development clock and the seed are refused |
| `DATABASE_URL` | the `roadtrack_app` connection URL (`…?sslmode=require`) |
| `JWT_SECRET` | 48 random bytes, e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. The API refuses short, default or low-variety secrets |
| `ALLOWED_ORIGINS` | `https://roadtrack-<name>.vercel.app` (https only in production; add a custom domain if used) |
| `TRUST_PROXY` | number of proxy hops in front of the API: Vercel's edge and Render's load balancer, so **`2`**. It decides which `X-Forwarded-For` entry is the client IP for the per-IP login limit. Verify after the first deploy and adjust. Until then the per-e-mail limit still applies |
| `LOG_LEVEL` | `info` |
| `PORT` | set by Render |

## 4. Web: Vercel project

| Setting | Value |
|---|---|
| Root directory | repository root (the web app imports `@roadtrack/shared` from the workspace) |
| Install command | `npm ci` |
| Build command | `npm run build -w @roadtrack/web` |
| Output directory | `apps/web/dist` |
| Node version | 22 |

`vercel.json` at the repository root, to be added at deployment time with the real Render URL:

```json
{
  "rewrites": [
    { "source": "/api/:path*", "destination": "https://<render-service>.onrender.com/api/:path*" },
    { "source": "/(.*)", "destination": "/index.html" }
  ],
  "headers": [
    {
      "source": "/assets/(.*)",
      "headers": [{ "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }]
    }
  ]
}
```

The second rewrite is the SPA fallback (client-side routes such as `/rfis/…`), equivalent to nginx's `try_files … /index.html`. The web app needs no environment variables in production: it calls the relative `/api/v1` path.

## 5. Sample data on the hosted demo

The seed refuses `NODE_ENV=production` on purpose. To load the demo story into the hosted database once, run it from a trusted machine:

```bash
SEED_DATABASE_URL='<roadtrack_app URL>?sslmode=require' NODE_ENV=development \
SEED_USER_PASSWORD='<a demo password to share with the panel>' npm run db:seed -w @roadtrack/api
```

The demo timestamps (October–November 2026) make the 30-day stuck-stretch and 48-hour rules visible without the development clock, which production never enables (BR-63).

## 6. Verification after deploying

1. `GET https://<vercel-domain>/api/v1/health` returns `{"status":"ok","db":"ok"}`.
2. Sign in from a browser. The `Set-Cookie` headers show `__Host-rt_session` and `__Host-rt_csrf` with `Secure; HttpOnly; SameSite=Strict`.
3. Panel steps 2–4 behave as locally: the refusal text, km done 0.3, and two browsers approving at once.
4. A write sent with a foreign `Origin` gets 403 `ORIGIN_NOT_ALLOWED`; one without a CSRF token gets 403 `CSRF_TOKEN_INVALID`.
5. `docker compose up` still works locally, unchanged.

## 7. Known hosting constraints

- **Cold starts.** On free tiers Render instances sleep, and the first request takes several seconds. Warm the service before a live demo.
- **One API instance** while login rate limiting is in memory.
- **Proxy hops.** `TRUST_PROXY` must match the real hop count. Too low and every client shares one rate-limit key; too high and clients can spoof their IP.
