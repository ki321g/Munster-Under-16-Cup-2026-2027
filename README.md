# Munster U16 Cup

Node.js/Express app showing fixtures, results and standings for the Munster U16 Cup, Groups 1 and 2.

Data is scraped (cheerio) from the server-rendered SportLoMo pages:

- Group 1: https://munsterrugby.sportlomo.com/league/221332/
- Group 2: https://munsterrugby.sportlomo.com/league/221333/

## Features

- Public, mobile-friendly page: standings, results and upcoming fixtures per group.
- Admin area (`/admin`): edit/add fixtures and scores, hide/restore fixtures, edit standings, "Fetch results now".
- Knockout tab (quarter-finals, semi-finals, final). Default pairings are 1st v 4th and 2nd v 3rd across the two groups. Slots show placeholders such as "1st Group 1" and fill in automatically once every game in a group has a result; winners move on once a knockout match has a score. Admin can change who plays whom, dates, venues and scores, reset the bracket, and switch the whole Knockout tab on or off for visitors. The automatic fetch never touches it.
- Edited items are **locked** so the automatic fetch never overwrites them (unlock from the admin page to hand them back to the fetch).
- Automatic fetch every night at 21:00 Europe/Dublin (node-cron), plus a fetch on startup if the last one is more than 2 days old.
- Storage: Supabase (over its HTTPS API) when `SUPABASE_URL` is set, otherwise one JSON file (`DATA_DIR/data.json`).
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
| `SUPABASE_URL` | no | - | Supabase project URL, e.g. `https://<project-ref>.supabase.co`. When set, data lives in Supabase instead of the JSON file |
| `SUPABASE_SECRET_KEY` | with `SUPABASE_URL` | - | Supabase **secret** key (`sb_secret_...`, or the legacy `service_role` key). Server-side only |
| `SUPABASE_TABLE` | no | `u16cup_state` | Table used in Supabase. Give each site its own table when several share one project |
| `CRON_SECRET` | no | - | Enables `GET /cron/fetch` for external schedulers; they must send `Authorization: Bearer <CRON_SECRET>` |
| `DATA_DIR` | no | `./data` | Folder holding `data.json` when no database is configured |
| `PORT` | no | `3000` | HTTP port |
| `NODE_ENV` | no | - | `production` enables secure cookies, HSTS, `trust proxy` |
| `TRUST_PROXY` | no | `1` in production | Number of reverse proxies in front of the app |
| `COOKIE_SECURE` | no | `true` in production | Set `false` only if serving plain HTTP |

Without `ADMIN_USER`/`ADMIN_PASSWORD_HASH` the public page works and admin login is disabled.

The bcrypt hash contains `$` characters. If your platform or shell expands `$`, quote the value with single quotes.

## Competition settings (competition.json)

One site can show several tournaments.

**The tournament list lives in the data store and is managed in the admin area**: header menu → *Manage tournaments* (`/admin/tournaments`). There you can add a tournament (title, address key, one row per group with its league page address), edit it, remove it, and choose which one the admin area opens first. Updating the site's code never changes that list.

[competition.json](competition.json) holds the site name/badge, plus the **starting** tournament list. The starting list is only used while the data store has no tournaments of its own (a brand-new site). After the first save it is ignored.

Group page addresses typed into the admin area must be `https` and on an allowed source site: `sportlomo.com` and its sub-domains by default. Set `SOURCE_HOSTS` (comma-separated) to allow others.

```json
{
  "site": {
    "title": "Munster Cup",
    "tagline": "Fixtures, results & standings",
    "badge": "MC",
    "sourceName": "munsterrugby.sportlomo.com",
    "sourceUrl": "https://munsterrugby.sportlomo.com/"
  },
  "defaultTournament": "u16",
  "tournaments": [
    {
      "key": "u16",
      "title": "Munster U16 Cup",
      "label": "U16",
      "defaultGroup": "g2",
      "showKnockout": true,
      "groups": [
        { "key": "g1", "label": "Group 1", "url": "https://munsterrugby.sportlomo.com/league/221332/" },
        { "key": "g2", "label": "Group 2", "url": "https://munsterrugby.sportlomo.com/league/221333/" }
      ]
    }
  ]
}
```

On a site that already has data, add tournaments in the admin area, not here.

| Setting | Meaning |
| --- | --- |
| `site.title`, `site.tagline`, `site.badge` | Site name, small line under it, and up to 4 characters in the red square |
| `site.sourceName`, `site.sourceUrl` | Footer link to where the data comes from (optional) |
| `defaultTournament` | `key` of the tournament the admin area opens first (optional, defaults to the first) |
| `tournaments[].key` | Short id used in the address: `u16` gives `/u16`. Lower-case letters, digits, dashes. Unique. Never change it once data exists |
| `tournaments[].title` | Full name, shown in the browser tab and tournament list |
| `tournaments[].label` | Short name for the switcher in the header (optional, defaults to the title) |
| `tournaments[].groups` | One entry per group/league table. `key`: short id, unique within the tournament, never change it once data exists. `label`: tab name. `url`: the SportLoMo league page |
| `tournaments[].defaultGroup` | `key` of the group tab opened first (optional, defaults to the first group) |
| `tournaments[].showKnockout` | Whether the Knockout tab is shown before an admin has used the switch in the admin page |

How it behaves:

- **One tournament:** the home page `/` shows it directly.
- **Several tournaments:** `/` lists them, each has its own address (`/u16`, `/u14`), and the header gets a drop-down menu.
- Admin works per tournament (`/admin/u16`, `/admin/u14`) with the same menu. "Fetch results now" fetches the tournament you are on; the nightly scheduled fetch covers all of them.
- Each tournament has its own fixtures, standings, locks, knockout bracket and knockout on/off switch.
- Any number of groups works, including one. Mistakes in the file (duplicate keys, missing url, unknown default) stop the app at start-up with a message saying what to fix.
- The scraper understands SportLoMo league pages (`.../league/<id>/`). Other websites would need a new scraper.
- The default knockout bracket uses the first two groups (1st v 4th, 2nd v 3rd across groups). With one group it is semi-finals from the top four. Admin can change every pairing.
- All tournaments are stored together in one record (one row of the Supabase table, or one `data.json`). Removing a tournament in the admin area hides it but keeps its data; adding one back with the same address key restores it.
- The browser tab icon (`/favicon.svg`) is drawn from `site.badge`.
- Older single-tournament files (with `title` and `groups` at the top level) still work.

## Storage

Two backends, same behaviour:

- **Supabase** (`SUPABASE_URL` and `SUPABASE_SECRET_KEY` set). The whole dataset is one JSONB row in table `u16cup_state`. The app talks to Supabase over its HTTPS REST API using built-in `fetch`, so there is no database driver, no connection pool, and it works from IPv4-only networks, serverless hosts and behind firewalls that block the Postgres port. Saves use a version number (optimistic locking): if two writers collide, the second re-reads and re-applies its change instead of overwriting. Nothing is cached in the app, so several instances can share the data.
- **JSON file** (no `SUPABASE_URL`). Needs a writable, persistent `DATA_DIR`. Good for local development.

Supabase setup:

1. Create the table: open the Supabase dashboard, SQL Editor, paste the contents of [db/schema.sql](db/schema.sql) and run it.
2. Dashboard, Settings, API keys: copy the project URL and the **secret** key.
3. Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `.env` (or in the host environment settings).
4. Run `npm run db-check`. It reads, does a write test and prints what is stored.
5. On first use an existing local `data/data.json` is copied into Supabase, so earlier admin edits carry over.

Notes:

- Use the **secret** key, not the publishable key. The table has row level security enabled with no policies, so the publishable key cannot read or write it. That is deliberate: it keeps the data closed to anyone who only has the public key.
- The secret key bypasses row level security. Keep it on the server only: never commit it, never send it to the browser. `.env` is git-ignored.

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

- One always-on Node 20.12+ process or container (not serverless functions: the app needs a long-running process for the nightly cron and a writable disk).
- Storage: either Supabase (`SUPABASE_URL` + `SUPABASE_SECRET_KEY`) or a persistent disk/volume for `DATA_DIR`.
- HTTPS, with the proxy sending `X-Forwarded-Proto`.
- Environment variables / secrets.
- Outbound HTTPS to `munsterrugby.sportlomo.com` (and to your Supabase project if used).

Notes:

- With the JSON file backend run **one instance only**. With the Supabase backend several instances are safe for data, but each always-on instance runs its own cron fetch.
- The nightly 21:00 fetch only fires if the process is running at that time. Hosts that put idle apps to sleep, or run the app as short-lived serverless functions, will not run it. There the only automatic refresh is the startup check (last fetch older than 2 days), plus the admin "Fetch results now" button.
- **Scheduled fetch without an always-on process:** set `CRON_SECRET` and have the host scheduler (or any external scheduler) call `GET /cron/fetch` with the header `Authorization: Bearer <CRON_SECRET>` once a day (`vercel.json` asks for `0 21 * * *`). It runs the same fetch as the admin button and returns JSON. Scheduler timetables are usually in UTC: 21:00 UTC is 21:00 Irish time in winter and 22:00 in summer. Without `CRON_SECRET` the endpoint answers 404.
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
competition.json       Site name, and the starting list of tournaments for a brand-new site
src/config.js          Environment configuration
src/competition.js     Loads and validates competition.json
src/tournaments.js     Checks tournament definitions (file, data store, admin forms)
src/knockout.js        Knockout bracket: defaults and team resolution
src/scraper.js         Fetch + cheerio parsing
src/fetchJob.js        Merge scraped data into the store (respects locks)
src/store.js           Storage: Supabase (HTTPS API) or JSON file
src/security.js        Password check, CSRF, rate limiting
src/routes/            Public and admin routes
views/, public/        EJS templates, CSS, small JS
scripts/               fetch, hash-password and db-check CLIs
db/schema.sql          Table definition for Supabase
```
