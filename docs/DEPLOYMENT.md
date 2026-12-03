# RoadTrack: Live deployment (Vercel + Render + Neon)

A free-tier deployment for showcasing RoadTrack. The local one-command start (`docker compose up`) is unchanged.

```
Browser ──► Vercel (SPA)  ── /api/* rewrite ──►  Render (Express API)  ──►  Neon (PostgreSQL 17)
```

- **One origin.** The browser only talks to the Vercel domain, and Vercel proxies `/api/*` to Render. The cookie, CSRF and origin checks work unchanged, and no CORS is needed.
- **Least privilege (DB15).** The API connects as **`roadtrack_app`**, never as the database owner. The migrations create that role with its DB15 grants. The owner (`neondb_owner`) is used only to run migrations.
- **Secrets stay out of Git.** Connection strings, passwords and `JWT_SECRET` live only in Render's environment settings and in your local terminal session.

## 1. Neon: database

1. Create a project: **Postgres 17**, region **AWS Asia Pacific (Singapore)** (this deployment; or the region nearest your users, matched on Render).
2. In **Connect**, turn **Connection pooling off**, so the host has no `-pooler` in it. The API sets a startup option that the pooler does not pass through.
3. Copy the connection string (role `neondb_owner`) and keep `?sslmode=require`. If it ends with `&channel_binding=require`, remove that part.
4. Do **not** create roles in the Neon console: console-created roles get admin rights. The migration creates `roadtrack_app` with plain SQL.

## 2. Database setup (from a local clone, PowerShell)

```powershell
npm ci
npm run db:generate -w @roadtrack/api

# 1. Tables, triggers and the roadtrack_app role (as the owner)
$env:DATABASE_URL = "<owner URL>"
npm run db:migrate -w @roadtrack/api
Remove-Item Env:DATABASE_URL

# 2. A password for roadtrack_app
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

In Neon's **SQL Editor** (as `neondb_owner`), give `roadtrack_app` a login, then confirm it is not owner-equivalent:

```sql
ALTER ROLE roadtrack_app LOGIN PASSWORD '<password from above>';

-- both must be false
SELECT has_table_privilege('roadtrack_app', 'audit_log', 'UPDATE') AS can_update_audit,
       pg_has_role('roadtrack_app', 'neondb_owner', 'MEMBER')     AS is_owner_member;
```

The **`roadtrack_app` URL** is the owner URL with the user and password replaced:
`postgresql://roadtrack_app:<password>@<host>/neondb?sslmode=require`

Load the demo data as `roadtrack_app`:

```powershell
$env:SEED_DATABASE_URL = "<roadtrack_app URL>"
$env:SEED_USER_PASSWORD = "<demo password to share with visitors>"
npm run db:seed -w @roadtrack/api
Remove-Item Env:SEED_DATABASE_URL, Env:SEED_USER_PASSWORD
```

## 3. Vercel: web app

**Add New → Project** and import the repository. **Root Directory: leave it as the repository root.** This is an npm-workspaces monorepo: the lockfile and the `@roadtrack/shared` package the web app imports live at the root, so `apps/web` cannot be built on its own.

The build settings are in [`vercel.json`](../vercel.json), so the dashboard needs no overrides:

| Setting | Value (from `vercel.json`) |
|---|---|
| Framework Preset | Vite |
| Install Command | `npm ci` |
| Build Command | `npm run build -w @roadtrack/web` |
| Output Directory | `apps/web/dist` |

No environment variables: the web app calls the relative path `/api/v1`. Deploy and note the production domain. It must equal Render's `ALLOWED_ORIGINS` exactly.

## 4. Render: API

**New → Web Service**, connect the repository, then set:

| Setting | Value |
|---|---|
| Branch | `main` |
| Region | the same as Neon (this deployment: Singapore) |
| Runtime / Instance | Node / Free |
| Root Directory | *(blank)* |
| Build Command | `npm ci --include=dev && npm run db:generate -w @roadtrack/api` |
| Start Command | `node apps/api/src/server.js` |
| Health Check Path | `/api/v1/health` |

`--include=dev` is needed because `NODE_ENV=production` would otherwise skip the Prisma CLI that generates the client.

**Environment variables (Render only, never in Git):**

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `22` |
| `DATABASE_URL` | the **`roadtrack_app`** URL (never the owner URL) |
| `JWT_SECRET` | output of `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `ALLOWED_ORIGINS` | the exact Vercel domain from step 3, e.g. `https://roadtrack-xyz.vercel.app` |
| `TRUST_PROXY` | `2` (Vercel's proxy plus Render's) |

Deploy, then open `https://<service>.onrender.com/api/v1/health`. It should return `{"status":"ok","db":"ok"}`.

## 5. Connect the web app to the API

[`vercel.json`](../vercel.json) at the repository root rewrites `/api/*` to the Render service (`https://roadtrack-rfi-management.onrender.com`). If the Render URL ever changes, update the destination, then commit and push; Vercel redeploys on its own.

What each part does:
- **First rewrite:** proxies the API.
- **Second rewrite:** the single-page-app fallback, so deep links reload.
- **Caching header on `/api`:** stops Vercel from caching API responses.
- **Remaining headers:** the same static-asset caching and security headers nginx sets locally.

## 6. Smoke test

1. `https://<vercel-domain>/api/v1/health` returns `{"status":"ok","db":"ok"}`.
2. Sign in as `pm@roadtrack.local` with the demo password. In DevTools, the `__Host-rt_session` cookie is HttpOnly, Secure and SameSite=Strict.
3. Follow [DEMO.md](DEMO.md):
   - the contractor's WMM RFI is refused ("GSB not approved…");
   - an engineer's partial approval works;
   - a Variant B revocation previews and flags the layers above;
   - the dashboard drops to match.
4. Sign out, and reload a deep link such as `/rfis`.

## Notes

- **Cold starts.** Render's free service sleeps after 15 idle minutes, and the first request then takes about a minute. Neon suspends after 5 idle minutes and wakes quickly. Open the site shortly before sharing it.
- **Free limits.**
  - **Neon:** 1 GB, 100 compute-hours a month, no expiry. Its docs warn that free projects inactive for 90 days may be deleted.
  - **Render:** a free web service, one instance (the login rate limiter is in memory).
  - **Cost:** $0.
- **Resetting the demo data** (visitors can revoke approvals, which cannot be undone). The role and its password survive the reset:
  ```powershell
  $env:DATABASE_URL = "<owner URL>"; npx -w @roadtrack/api prisma migrate reset --force; Remove-Item Env:DATABASE_URL
  ```
  Then run the seed again as in step 2.
- **Preview deployments** on Vercel have other domains, so their writes are refused (403). Only the production domain works.
