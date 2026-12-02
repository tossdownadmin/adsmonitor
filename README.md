# tossdown ads (Meta v1)

Watches every Meta ad account your System User token can see, flags problems with fixed rules, and uses Claude on Amazon Bedrock to explain each problem and recommend what to do. Everything shows up in the app; there are no Slack or email alerts.

```
Vercel Cron (daily, or every 3h on Pro)
  → pull 14 days of ad-level insights + 7-day ad set frequency + active campaign budgets + disapproved ads   (Meta Graph API, read-only)
  → store in Postgres
  → rules engine: last 3 days vs the 7 days before     (lib/rules.ts, thresholds in lib/rules-config.ts)
  → new/updated alerts; alerts that stop firing auto-resolve
  → Claude diagnoses new critical/high alerts using the matching skills   (lib/diagnose.ts + skills/*/SKILL.md)
  → Overview / Alerts / Account screens
```

## Alerts it raises

| Alert | Level | Fires when |
|---|---|---|
| Account status | account | account is disabled, unsettled, in review, etc. |
| Spend spike | account | yesterday's spend ≥ 1.6× the baseline daily average |
| CPA spike | campaign | 3-day CPA ≥ 1.35× baseline (or ≥ 1.5× target CPA) |
| ROAS drop | campaign | 3-day ROAS ≤ 70% of baseline (or of target ROAS) |
| Zero results | campaign | spent ≥ 2× normal CPA in 3 days with 0 results |
| Under/over-delivering | campaign | yesterday's spend < 60% or > 130% of daily budget |
| Creative fatigue | ad | CTR down ≥ 25% vs baseline (with enough impressions) |
| High frequency | ad set | 7-day frequency ≥ 3.5 (high ≥ 5) |
| Disapproved / issues | ad | ad is DISAPPROVED or WITH_ISSUES |

Small spenders are ignored. Each account has an automatic minimum spend, which you can override on its page. You can also set the primary result (purchase, lead, messaging…), target CPA and target ROAS per account there.

## Deploy to Vercel (about 20 minutes)

1. **Push this folder to a GitHub repo** and import it in Vercel (New Project → pick the repo). The framework is detected as Next.js.
2. **Database:** in the Vercel project go to Storage → Marketplace → **Neon** → Create, and connect it to the project. This sets `DATABASE_URL` for you. Tables are created automatically on first load.
3. **Environment variables** (Settings → Environment Variables). See `.env.example` for the full list:
   - `META_ACCESS_TOKEN`: the System User token (Business Settings → System users → Generate token, with `ads_read`; assign the ad accounts to that system user first).
   - `META_API_VERSION`: e.g. `v24.0` (use a current version).
   - `AWS_BEARER_TOKEN_BEDROCK`, `AWS_REGION`, `BEDROCK_MODEL_ID`: the Bedrock API key, the region where you enabled Claude, and the model / inference-profile ID exactly as the Bedrock console shows it.
   - `CRON_SECRET`: any long random string.
   - Google sign-in: see **Google sign-in and access** below. Until it is configured, `APP_PASSWORD` protects the app with a shared password.
4. **Deploy.** Open the site and click **Sync now**. The first sync pulls every account (1–3 minutes for about 25 accounts).
5. **Domain:** Settings → Domains → add `ads.tossdown.com`, then add the CNAME record Vercel shows you at your DNS provider.

### Schedule
`vercel.json` runs the sync once a day at 04:00 UTC (9:00 AM in Pakistan), because that's the most often the Vercel Hobby plan allows. On Pro, change the schedule to every 3 hours:

```json
{ "crons": [{ "path": "/api/cron/sync", "schedule": "0 */3 * * *" }] }
```

Sync and diagnosis run up to 300 seconds per call (`maxDuration`). This needs Fluid compute, which is on by default for new Vercel projects.

## Daily brief, tracking, creatives, budgets

- **Daily brief** (`/brief`): written after the scheduled sync (or the first sync of the day). It covers what changed since the last brief, the three things to do first, and which accounts lost 10+ health points since yesterday. Facts are gathered by code; Claude only writes them up (skill: `skills/daily-brief`).
- **Tracking health** (`/tracking`): flags a pixel with no events for 24h, conversion events falling while page views hold, and ad conversion rate collapsing while clicks hold. Once real orders are pushed to `POST /api/orders` (Bearer `ORDERS_SECRET`; body `[{"account_id":"act_123","date":"2026-12-01","orders":84,"revenue":152000}]`), it also flags Meta recording a much smaller share of real orders. Skill: `skills/tracking-health`.
- **Creatives** (account page): ads to scale or pause over the last 7 days, compared with the account's average cost per result. "Suggest next creative angles" asks Claude for 3–5 new angles based on the winners and losers (skill: `skills/creative-angles`).
- **Budget moves** (account page): ±20% per campaign. Decrease when cost per result is 30%+ above average or there are no results after spending 2× the average. Increase when 15%+ below average and the campaign already spends its budget. Thresholds are in `lib/budget.ts`.
- **History:** each spending account backfills 90 days on its first sync. Rules use it to downgrade "spikes" that are only a return to normal, and Claude gets weekly totals and an average by day of the week.

## Google sign-in and access

1. Google Cloud console → APIs & Services → **OAuth consent screen**: choose **Internal** if everyone uses the company Google Workspace (otherwise External and add the team as test users or publish).
2. **Credentials → Create credentials → OAuth client ID → Web application.** Authorised redirect URIs: `https://ads.tossdown.com/api/auth/callback` (and `https://<project>.vercel.app/api/auth/callback` if you use that URL too).
3. In Vercel set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` (long random string) and `ADMIN_EMAILS` (your email). Optionally set `ALLOWED_DOMAINS=tossdown.com` so the whole team can sign in without being invited. Redeploy.
4. Sign in, open **Access**, and add people by email as Member or Admin.
5. Delete `APP_PASSWORD` from Vercel. It is only used while Google sign-in isn't configured.

Admins listed in `ADMIN_EMAILS` can't be removed from the Access page. Removing someone signs them out on their next page load. `/api/cron` and `/api/orders` stay protected by their own secrets.

The in-app **Help** page (`/help`) explains every screen to the team. Its thresholds are read from the same code the rules use, so it stays accurate when they change.

## Skills registry
Each `skills/<name>/SKILL.md` file is a skill. The frontmatter field `rules:` says which alert types load it. `_core` is loaded for every diagnosis. To add one, create a folder with a SKILL.md, push, and it's live on the next deploy. The **Skills** page lists what's loaded.

Ideas to add next: borrow from MIT-licensed packs like `AgriciDaniel/claude-ads` or `gomarble-ai/ai-ads-agent`. Keep their LICENSE notice in the folder you copy into.

## Tuning
- All thresholds are in `lib/rules-config.ts`.
- The number of new critical/high alerts Claude diagnoses automatically per sync is `AUTO_DIAGNOSE_LIMIT` (default 8). Every other alert has a **Diagnose with Claude** button.
- A manually resolved alert stays quiet for 3 days even if the condition persists. An alert whose condition clears is auto-resolved on the next sync.

## Local development
```bash
cp .env.example .env.local   # fill in values; any Postgres URL works locally
npm install
npm run dev
```
`scripts/test-sync.ts` runs a full sync against fake Meta and Bedrock responses, which is handy for testing rule changes:
`DATABASE_URL=postgres://... npx tsx scripts/test-sync.ts`

## Not in v1 (next steps)
- Real login and user roles (replace `middleware.ts`).
- Google Ads (add `lib/google.ts` that writes into the same `ad_daily` shape; the rules engine works unchanged).
- Approve-and-execute actions (pause ad, change budget) with an audit log. This needs `ads_management` on the token.
- Ad set budget (ABO) pacing; v1 checks campaign budgets only.
