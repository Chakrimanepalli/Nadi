# Nadi — uptime monitoring and status pages

Nadi checks websites every 1–5 minutes, alerts by email or webhook (Slack, Discord) when a site goes down, and publishes public status pages with 90-day uptime bars. Priced in rupees: Free, Pro ₹299/month, Business ₹799/month.

## Stack (Cloudflare only)
- **Workers** – API, status pages, cron checker (`src/index.js`, shared core in `src/core.js`)
- **Workers Static Assets** – landing page and dashboard (`public/`)
- **D1** – database `nadi` (schema in `migrations/`)
- **Cron Trigger** – every minute, checks up to 40 due monitors per run
- Optional: **Turnstile** on sign-up, **Resend** for alert emails, **Razorpay** for plans

## Deploy (Cloudflare Workers Builds)
1. Cloudflare dashboard → Workers & Pages → Create → Import a repository → pick this repo.
2. Build command: `npm install` · Deploy command: `npx wrangler deploy`. Root directory `/`.
3. The D1 database id is already in `wrangler.jsonc`. For a new database run `npm run migrate`.

## Settings (Worker → Settings → Variables and secrets)
| Name | Type | Needed for |
|---|---|---|
| `ADMIN_EMAILS` | text | Comma list of emails that see the Admin page |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | secret | Paid plans (use `rzp_test_` keys first) |
| `RAZORPAY_WEBHOOK_SECRET` | secret | Razorpay webhook at `/api/billing/webhook` |
| `RESEND_API_KEY` | secret | Emails, sent from alerts@c2cv.com (`ALERT_FROM` optional to change the sender) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | text / secret | Bot check on sign-up |

Use secrets (not plain variables) for anything sensitive: plain variables are replaced on each deploy.

## Local development and tests
```
npm install
npx wrangler d1 migrations apply nadi --local
npm run dev
node test/smoke.mjs http://localhost:8787
```
`test/smoke.mjs` covers sign-up, login, logout, sessions, access control, cross-site blocking, monitor CRUD, real up/down checks, incidents, status pages, plan limits, alerts, billing guards and account deletion. Point it at the production URL to test live.

## Free-tier fit
Workers Free: 100,000 requests/day, 10 ms CPU per request; the cron runs 1,440 times a day. D1 Free: 5 million rows read and 100,000 rows written per day. Each check writes about 3 rows, so the free tier handles roughly 30,000 checks a day (about 100 monitors at 5-minute checks). Past that, Workers Paid is $5/month.
