# Deploying

Three free services, one per layer:

| Layer | Service | Why this one |
|---|---|---|
| Database | **Neon** (serverless Postgres) | Real Postgres with `pg_catalog`, roles and `ALTER ROLE ... SET`, which the read-only setup needs. The free tier suspends when idle and resumes on the next connection. |
| API | **Render** web service | Runs a long-lived Node process (connection pools, schema cache, in-memory rate limits). Serverless functions would reopen database pools on every cold start. |
| Frontend | **Vercel** | Static Vite build on a CDN. Its rewrite forwards `/api/*` to Render, so the browser only talks to one domain: no CORS setup, and the `X-Connection-Id` header just works. |

```
browser ──► vercel.app (static React)  ── /api/* rewrite ──►  onrender.com (Express)  ──►  Neon (read-only role)
                                                                     │
                                                                     └──► Gemini API
```

## 1. Database on Neon

1. Create a project at neon.tech. Copy the **owner** connection string (it ends in `?sslmode=require`).
2. Load Pagila (github.com/devrimgunduz/pagila): `pagila-schema.sql`, then `pagila-data.sql`.
   ```powershell
   psql "<neon owner url>" -f pagila-schema.sql
   psql "<neon owner url>" -f pagila-data.sql
   ```
   `film_embedding` needs the pgvector extension; enable it in Neon (`CREATE EXTENSION vector`) or skip that table, as the local setup did.
3. Create the read-only role the app uses:
   ```powershell
   psql "<neon owner url>" -v ro_password='<a long random password>' -f server/db/setup/readonly-role.sql
   ```
4. The app's `DATABASE_URL` is the same URL with `ai_readonly:<password>` as the user. On startup the server
   refuses to run unless this role really is read-only (`assertReadOnlyConnection`).

Optional: load `server/db/setup/bookstore-demo.sql` into a second Neon database so visitors can try "Connect a database"
with a second dataset.

## 2. API on Render

1. Render → **New → Blueprint** → choose this repository. It reads `render.yaml`.
2. Fill in the three secrets:
   - `DATABASE_URL`: the `ai_readonly` Neon URL from step 1
   - `GEMINI_API_KEY`: from aistudio.google.com/apikey (several keys separated by commas are tried in order)
   - `CLIENT_ORIGIN`: your Vercel URL (fill it in after step 3; only used for CORS if you call the API directly)
3. Deploy. `https://<service>.onrender.com/api/database/health` should say "PostgreSQL connected successfully".

What `render.yaml` sets:
- `NODE_ENV=production`: "Connect a database" refuses private and local addresses, so the server can't be used
  to probe Render's own network (the SSRF guard).
- `TRUST_PROXY=1`: rate limits use the visitor's IP instead of Render's proxy address.
- Build = `esbuild` bundle (`dist/index.js`, about 90 kB). Start = plain `node`, no TypeScript tooling at runtime.

Free-tier note: the service sleeps after a period without traffic, and the first request then waits while it starts (up to about a minute).
The client's 60-second timeout covers that. A paid instance, or a ping every 10 minutes, avoids it.

## 3. Frontend on Vercel

1. Vercel → **Add New → Project** → this repository, **Root Directory = `client`**. Vercel detects Vite.
2. If your Render service name differs from `ai-data-visualizer-api`, change the URL in `client/vercel.json`.
3. Deploy, and open the URL. The sidebar's database dot turns green when the API and Neon are reachable.

## Checklist

- [ ] `/api/database/health` is green on Render
- [ ] A question returns a chart (Gemini key set)
- [ ] "Connect a database" with `localhost` is refused (production SSRF rule)
- [ ] PDF download works (runs entirely in the browser)
