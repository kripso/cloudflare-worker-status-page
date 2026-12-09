# Worker + D1 Database

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/templates/tree/main/d1-template)


<!-- dash-content-start -->

> [!IMPORTANT]
> When using C3 to create this project, select "no" when it asks if you want to deploy. You need to follow this project's [setup steps](https://github.com/cloudflare/templates/tree/main/d1-template#setup-steps) before deploying.

<!-- dash-content-end -->

## Getting Started

Outside of this repo, you can start a new project with this template using [C3](https://developers.cloudflare.com/pages/get-started/c3/) (the `create-cloudflare` CLI):

```
npm create cloudflare@latest -- --template=cloudflare/templates/d1-template
```

A live public deployment of this template is available at [https://d1-template.templates.workers.dev](https://d1-template.templates.workers.dev)

## Setup Steps

1. Install the project dependencies with a package manager of your choice:
   ```bash
   npm install
   ```
2. Create a [D1 database](https://developers.cloudflare.com/d1/get-started/) with the name "d1-template-database":
   ```bash
   npx wrangler d1 create d1-template-database
   ```
   ...and update the `database_id` field in `wrangler.json` with the new database ID.
3. Run the following db migration to initialize the database (notice the `migrations` directory in this project):
   ```bash
   npx wrangler d1 migrations apply --remote d1-template-database
   ```
4. Deploy the project!
   ```bash
   npx wrangler deploy
   ```

## Deployments

One codebase, two deployments from `wrangler.json`:

| | health.kripso-world.com | status.vendysmarket.com |
|---|---|---|
| Deploy (migrations, then the worker) | `npm run deploy` | `npm run deploy:vendy` |
| Account | own | Vendy's (needs a token for that account: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) |
| Services | rows in its D1 `services` table | `seeds/vendy.sql`, applied after migrations |
| Alerts | Telegram (`TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID` secrets) | Email via the `EMAIL` send_email binding to each address in the `ALERT_EMAIL_TO` secret (comma-separated), each a verified Email Routing destination; mail an Email Routing rule sends to the worker (kontakt@vendysmarket.com) is forwarded to the same addresses |
| `/alert` relay | on (`ALERT_TOKEN` secret) | on (`ALERT_TOKEN` secret): vendy-prod's monitor posts here |

`STATUS_TITLE` and `STATUS_SHORT_TITLE` name the page; unset, they default to "Service Status" and "Status".

Each deployment's `triggers.crons` sets how often it checks: every 10 minutes for health, every 5 for Vendy.
The page says so from the cron its last check ran on (D1 `schedule`), so nothing else states the interval.
