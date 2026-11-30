# Munster U16 Cup

Node.js/Express app showing fixtures, results and standings for the Munster U16 Cup, Groups 1 and 2.

Data is scraped (cheerio) from the server-rendered SportLoMo pages:

- Group 1: https://munsterrugby.sportlomo.com/league/221332/
- Group 2: https://munsterrugby.sportlomo.com/league/221333/

## Features

- Public, mobile-friendly page: standings, results and upcoming fixtures per group.
- Admin area (`/admin`): edit/add fixtures and scores, hide/restore fixtures, edit standings, "Fetch results now".
- Edited items are **locked** so the automatic fetch never overwrites them (unlock from the admin page to hand them back to the fetch).
- Automatic fetch every Sunday 21:00 Europe/Dublin (node-cron), plus a fetch on startup if the last one is more than 8 days old.
- Storage: Postgres (Supabase) when `DATABASE_URL` is set, otherwise one JSON file (`DATA_DIR/data.json`).
- Security: bcrypt-hashed admin password, signed HTTP-only session cookie, CSRF token on every form, login rate limiting (10 failed attempts / 15 min / IP), helmet headers with a strict CSP.

## Requirements

Node.js 20.12 or newer.

## Run locally

```
npm install
copy .env.example .env        # macOS/Linux: cp .env.example .env
npm run hash-password         # prompts for a password, prints ADMIN_PASSWORD_HASH=...
```

Paste the hash line into `.env`, set `ADMIN_USER` and a random `SESSION_SECRET`, then:

```
npm start
```

Open http://localhost:3000 (admin at http://localhost:3000/admin). The first start fetches data automatically.

`npm run dev` restarts on file changes.

## Test the scraper

```
npm run fetch             # dry run: prints parsed fixtures and standings for both groups
npm run fetch -- --save   # also merges the result into the data file
```

Exit code is non-zero if either group fails to fetch or parse.

## Configuration

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `ADMIN_USER` | for admin | - | Admin username |
| `ADMIN_PASSWORD_HASH` | for admin | - | bcrypt hash from `npm run hash-password` |
| `SESSION_SECRET` | in production | random per start | Signs the session cookie |
| `DATABASE_URL` | no | - | Postgres connection string. When set, data lives in the database instead of the JSON file |
| `DATABASE_PASSWORD` | no | - | Replaces the literal `[YOUR-DATABASE-PASSWORD]` placeholder in `DATABASE_URL` (URL-encoded for you) |
| `DATABASE_CA_CERT` | no | - | PEM CA certificate; when set the database server certificate is verified |
| `DATA_DIR` | no | `./data` | Folder holding `data.json` when no database is configured |
| `PORT` | no | `3000` | HTTP port |
| `NODE_ENV` | no | - | `production` enables secure cookies, HSTS, `trust proxy` |
| `TRUST_PROXY` | no | `1` in production | Number of reverse proxies in front of the app |
| `COOKIE_SECURE` | no | `true` in production | Set `false` only if serving plain HTTP |

Without `ADMIN_USER`/`ADMIN_PASSWORD_HASH` the public page works and admin login is disabled.

The bcrypt hash contains `$` characters. If your platform or shell expands `$`, quote the value with single quotes.

## Storage

Two backends, same behaviour:

- **Postgres / Supabase** (`DATABASE_URL` set). The whole dataset is one JSONB row in table `u16cup_state`, created automatically on first use. Updates run in a transaction with a row lock, so an admin edit and a fetch cannot overwrite each other. Nothing is cached in the app, so it works when the host runs several instances or restarts them often.
- **JSON file** (no `DATABASE_URL`). Needs a writable, persistent `DATA_DIR`. Good for local development.

Supabase setup:

1. In `.env` (or the host's environment settings) set `DATABASE_URL` and `DATABASE_PASSWORD`. You can keep the `[YOUR-DATABASE-PASSWORD]` placeholder in the URL exactly as Supabase shows it.
2. Run `npm run db-check`. It connects, creates the table and prints what is stored.
3. On first connection an existing local `data/data.json` is copied into the database, so earlier admin edits carry over.

Notes:

- **Use the pooler connection string unless you have IPv6.** Supabase's direct host (`db.<project-ref>.supabase.co`) only has an IPv6 address. From an IPv4-only network or host it cannot be reached (`ENOTFOUND`). In the Supabase dashboard choose Connect, then the "Session pooler" or "Transaction pooler" string, and use that as `DATABASE_URL`.
- The table has row level security enabled with no policies, which blocks access through Supabase's public REST API. The app connects as the table owner and is not affected.
- The connection is always encrypted. The server certificate is only verified if you provide `DATABASE_CA_CERT`.
- Never commit the database password. `.env` is git-ignored.

## Deploy

The app is a single Node process with no database. Any host that can run Node 20.12+ works.

1. Get the code onto the host and run `npm ci --omit=dev`.
2. Set environment variables: `NODE_ENV=production`, `ADMIN_USER`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`, and `DATA_DIR`.
3. Point `DATA_DIR` at storage that survives restarts and redeploys (a mounted persistent disk/volume, e.g. `/var/data/u16cup`). The process needs write access to it. Without this, admin edits are lost on redeploy.
4. Start with `npm start`. Run it under a process manager (systemd, PM2, Windows service, container restart policy) so it restarts on failure.
5. Serve it over HTTPS behind a reverse proxy that sets `X-Forwarded-Proto`. Secure cookies require HTTPS; if there is more than one proxy hop, set `TRUST_PROXY` to the hop count.
6. Health check endpoint: `GET /healthz`.

### Deploy with Docker

A `Dockerfile` is included (Node 22, non-root user, data in `/data`, built-in health check). Any host that runs containers can use it.

```
docker build -t u16cup .
docker run -d --name u16cup -p 3000:3000 \
  -v u16cup-data:/data \
  -e ADMIN_USER=admin \
  -e ADMIN_PASSWORD_HASH='<bcrypt hash>' \
  -e SESSION_SECRET='<long random string>' \
  --restart unless-stopped u16cup
```

- `NODE_ENV=production` and `DATA_DIR=/data` are set in the image. Mount a persistent volume/disk at `/data`.
- Put HTTPS in front (reverse proxy or the platform's TLS). Secure cookies need it.
- For a plain-HTTP smoke test on your own machine add `-e COOKIE_SECURE=false`.

### What the host must provide

- One always-on Node 20.12+ process or container (not serverless functions: the app needs a long-running process for the weekly cron and a writable disk).
- A persistent disk/volume for `DATA_DIR`.
- HTTPS, with the proxy sending `X-Forwarded-Proto`.
- Environment variables / secrets.
- Outbound HTTPS to `munsterrugby.sportlomo.com`.

Notes:

- With the JSON file backend run **one instance only**. With the database backend several instances are safe for data, but each always-on instance runs its own cron fetch.
- The Sunday 21:00 fetch only fires if the process is running at that time. Hosts that put idle apps to sleep, or run the app as short-lived serverless functions, will not run it. There the only automatic refresh is the startup check (last fetch older than 8 days), plus the admin "Fetch results now" button.
- On serverless hosts the login rate limit is counted per instance, so it is weaker than on a single always-on process.
- Back up `DATA_DIR/data.json` (or the `u16cup_state` table) if admin edits matter to you.
- Hosting choice: use a hosting option approved by your organisation's IT team.

## How the data merge works

- Each source fixture is keyed by SportLoMo's fixture id, so a fixture keeps its identity when it moves from "Upcoming Fixtures" to "Latest Results".
- On fetch: unlocked fixtures are replaced with source data (their hidden flag is kept); locked fixtures are untouched; manually added fixtures are always kept; unlocked source fixtures that disappear from the source are removed.
- Standings are replaced unless the group's standings are locked.
- If a page returns no fixtures and no standings, the fetch is treated as failed and stored data is left alone.

Score parsing: no results had been published when this was built, so the format is unconfirmed. The scraper reads `data-homescore`/`data-awayscore` attributes first, then falls back to text such as `12 - 7`, `12:7`, or any cell with exactly two numbers. Non-numeric text (e.g. `P - P`) is shown as-is. After the first results are posted, run `npm run fetch` and check the score column.

## Project layout

```
server.js              Express app, cron schedule, startup fetch
src/config.js          Environment configuration, group URLs
src/scraper.js         Fetch + cheerio parsing
src/fetchJob.js        Merge scraped data into the store (respects locks)
src/store.js           Storage: Postgres (Supabase) or JSON file
src/security.js        Password check, CSRF, rate limiting
src/routes/            Public and admin routes
views/, public/        EJS templates, CSS, small JS
scripts/               fetch, hash-password and db-check CLIs
```
