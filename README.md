# CoinCue — Smart Crypto Investment Alarms & 1-Tap DCA

Non-custodial automated crypto investment assistant built with **Next.js 16**, **Supabase (Postgres 17 + RLS)**, **Binance Spot API**, **Telegram Bot Webhooks**, and **Vercel Schedules**.

## Key Features
- **Every Binance Cryptocurrency:** Live sync across all 400+ tradable Binance Spot `*/USDT` pairs.
- **Alarm-Style Customization:** Customize coin, USDT amount per buy, alarm timing (`minutes`, `hours`, `daily at HH:MM`, `weekly`), and total repeat count (`N` investments or continuous).
- **1-Tap Pre-Investment Permission:** Sends an instant Telegram notification (plus an in-dashboard approval card) with the live Binance price quote and **Allow / Skip** buttons, protected by an automatic quote expiry window—or switch any alarm to **Full Auto-Invest**.
- **$10,000 Demo Paper Wallet:** Risk-free testing using real live Binance prices before connecting live funds.
- **Strictly Non-Custodial Vault:** User funds stay in their own Binance account. API keys are encrypted with `AES-256-GCM` in a non-exposed Postgres `private` schema, and any key with **Enable Withdrawals** turned on is rejected automatically.

## Running Locally
```bash
npm install
npm run dev
```

## Connecting Telegram Alerts (Optional 2-Minute Setup)
1. Message `@BotFather` on Telegram and send `/newbot` to create your bot and get a `TELEGRAM_BOT_TOKEN`.
2. Add `TELEGRAM_BOT_TOKEN` and `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` to your Vercel project environment variables (and `.env.local`) and redeploy.
3. Open your deployed CoinCue Dashboard → **Link Telegram** → click **Activate Bot Webhook**, then click **Generate 1-Click Connect Link**.

## Scheduling on Vercel
- **Native Vercel Schedules (`vercel.json`):** Runs `/api/schedules/check-alarms` automatically every 15 minutes on Vercel Hobby (or every 1 minute on Pro).
- **1-Minute Granularity on Free Tier:** Point free `cron-job.org` or Upstash QStash every 1 minute at `POST https://<your-domain>/api/cron/check-alarms` with header `Authorization: Bearer <CRON_SECRET>`.
