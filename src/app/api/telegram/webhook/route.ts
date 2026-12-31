import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { fetchLivePriceMap } from '@/lib/binance/client';
import { handleExecutionDecision } from '@/lib/engine/executions';
import { createWorkerClient } from '@/lib/supabase/server';
import {
  answerTelegramCallback,
  escapeTelegramHtml,
  sendTelegramText,
} from '@/lib/telegram/bot';

const DASHBOARD_URL = 'https://coincue.vercel.app/dashboard';
const DASHBOARD_BUTTONS = [
  [{ text: '📊 Open CoinCue Dashboard', url: DASHBOARD_URL }],
];

interface SummaryAlarm {
  id: number;
  name: string;
  symbol: string;
  base_asset: string;
  amount_usdt: number | string;
  trading_mode: 'demo' | 'live';
  require_approval: boolean;
  interval_type: string;
  interval_value: number;
  alarm_time: string | null;
  completed_runs: number;
  max_runs: number | null;
  is_active: boolean;
  status: string;
}

interface SummaryHolding {
  symbol: string;
  base_asset: string;
  quantity: number | string;
  total_invested_usdt: number | string;
  avg_buy_price: number | string;
}

interface TelegramAccountSummary {
  linked: boolean;
  email?: string;
  demo_balance_usdt?: number | string;
  binance_connected?: boolean;
  pending_count?: number;
  alarms?: SummaryAlarm[];
  holdings?: SummaryHolding[];
}

export async function POST(request: NextRequest) {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const incomingSecret = request.headers.get('x-telegram-bot-api-secret-token');

  if (!expectedSecret || incomingSecret !== expectedSecret) {
    metric('coincue.telegram.webhook', 1, { outcome: 'unauthorized' });
    return Response.json({ error: 'Unauthorized webhook' }, { status: 401 });
  }

  try {
    const update = await request.json();

    // 1. Handle inline button taps: approve:<uuid> or skip:<uuid>
    if (update.callback_query) {
      const cb = update.callback_query;
      const callbackId = String(cb.id);
      const chatId = cb.message?.chat?.id ? String(cb.message.chat.id) : null;
      const dataStr = typeof cb.data === 'string' ? cb.data : '';
      const [action, publicToken] = dataStr.split(':');

      if (
        !chatId ||
        !publicToken ||
        (action !== 'approve' && action !== 'skip')
      ) {
        await answerTelegramCallback(callbackId, 'Invalid button payload.');
        return Response.json({ ok: true });
      }

      const decision = await handleExecutionDecision({
        publicToken,
        action,
        decisionSource: 'telegram',
        expectedTelegramChatId: chatId,
      });

      await answerTelegramCallback(
        callbackId,
        decision.message,
        decision.outcome === 'failed' || decision.outcome === 'expired'
      );

      metric('coincue.telegram.webhook', 1, { outcome: `callback_${decision.outcome}` });
      return Response.json({ ok: true });
    }

    // 2. Handle commands (/start, /status, /alarms, /portfolio, /dashboard, /help)
    if (update.message?.text) {
      const chatId = String(update.message.chat.id);
      const username = update.message.from?.username
        ? String(update.message.from.username)
        : null;
      const text = String(update.message.text).trim();
      const command = text.split(/\s+/)[0].split('@')[0].toLowerCase();

      const worker = createWorkerClient();
      const serverSecret = process.env.SERVER_RPC_SECRET!;

      if (command === '/start') {
        const parts = text.split(/\s+/);
        const linkToken = parts[1];

        if (linkToken) {
          const { data } = await worker.rpc('server_link_telegram_by_token', {
            p_server_secret: serverSecret,
            p_token: linkToken,
            p_chat_id: chatId,
            p_username: username,
          });

          const row = Array.isArray(data) ? data[0] : data;
          if (row?.linked) {
            await sendTelegramText(
              chatId,
              [
                `✅ <b>CoinCue Account Connected!</b>`,
                `━━━━━━━━━━━━━━━━━━`,
                `👤 <b>Account:</b> <code>${escapeTelegramHtml(row.user_email ?? 'Linked')}</code>`,
                ``,
                `Whenever your crypto investment alarms ring, you will receive a live Binance quote right here with 1-tap <b>✅ Allow</b> and <b>❌ Skip</b> buttons.`,
                ``,
                `<b>Quick Commands:</b>`,
                `• /status — Wallet &amp; active alarm summary`,
                `• /alarms — List your scheduled alarms`,
                `• /portfolio — Live holdings &amp; P&amp;L`,
                `• /help — How approvals &amp; safety work`,
              ].join('\n'),
              DASHBOARD_BUTTONS
            );
            metric('coincue.telegram.webhook', 1, { outcome: 'linked' });
          } else {
            await sendTelegramText(
              chatId,
              `⚠️ ${escapeTelegramHtml(row?.message ?? 'Invalid or expired link token. Generate a fresh link from your CoinCue dashboard.')}`,
              DASHBOARD_BUTTONS
            );
          }
          return Response.json({ ok: true });
        }

        // Bare /start without token -> check if already linked
        const { data: summaryRaw } = await worker.rpc('server_get_telegram_summary', {
          p_server_secret: serverSecret,
          p_chat_id: chatId,
        });
        const summary = (summaryRaw ?? { linked: false }) as TelegramAccountSummary;

        if (summary.linked) {
          const activeCount = (summary.alarms ?? []).filter((a) => a.is_active).length;
          await sendTelegramText(
            chatId,
            [
              `👋 <b>Welcome back to CoinCue!</b>`,
              `━━━━━━━━━━━━━━━━━━`,
              `👤 <b>Account:</b> <code>${escapeTelegramHtml(summary.email ?? 'Connected')}</code>`,
              `🧪 <b>Demo Cash:</b> $${Number(summary.demo_balance_usdt ?? 0).toFixed(2)} USDT`,
              `🟢 <b>Binance Live:</b> ${summary.binance_connected ? 'Connected' : 'Not connected (Demo Mode)'}`,
              `🔔 <b>Active Alarms:</b> ${activeCount}`,
              ``,
              `Use /alarms, /portfolio, or tap below to manage your investment schedules.`,
            ].join('\n'),
            DASHBOARD_BUTTONS
          );
        } else {
          await sendTelegramText(
            chatId,
            [
              `👋 <b>Welcome to CoinCue!</b>`,
              `━━━━━━━━━━━━━━━━━━`,
              `Your personal smart crypto investment alarm &amp; 1-tap DCA assistant.`,
              ``,
              `<b>To link your account in 10 seconds:</b>`,
              `1. Open your CoinCue Dashboard below`,
              `2. Click <b>Link Telegram</b> in the top bar`,
              `3. Tap <b>Generate 1-Click Connect Link</b>`,
            ].join('\n'),
            DASHBOARD_BUTTONS
          );
        }
        return Response.json({ ok: true });
      }

      if (command === '/dashboard') {
        await sendTelegramText(
          chatId,
          `📊 <b>CoinCue Web Dashboard</b>\nCreate or edit crypto investment alarms, test ring notifications, and manage connections:`,
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      if (command === '/status' || command === '/alarms' || command === '/portfolio') {
        const { data: summaryRaw } = await worker.rpc('server_get_telegram_summary', {
          p_server_secret: serverSecret,
          p_chat_id: chatId,
        });
        const summary = (summaryRaw ?? { linked: false }) as TelegramAccountSummary;

        if (!summary.linked) {
          await sendTelegramText(
            chatId,
            `🔗 <b>Account Not Linked Yet</b>\nOpen your CoinCue Dashboard → <b>Link Telegram</b> → <b>Generate 1-Click Connect Link</b> to connect your account.`,
            DASHBOARD_BUTTONS
          );
          return Response.json({ ok: true });
        }

        const alarms = summary.alarms ?? [];
        const holdings = summary.holdings ?? [];

        if (command === '/alarms') {
          if (alarms.length === 0) {
            await sendTelegramText(
              chatId,
              `🔔 <b>No Investment Alarms Yet</b>\nTap below to create your first custom crypto alarm across 500+ Binance coins!`,
              DASHBOARD_BUTTONS
            );
            return Response.json({ ok: true });
          }

          const lines = [`🔔 <b>Your CoinCue Investment Alarms (${alarms.length})</b>`, `━━━━━━━━━━━━━━━━━━`];
          for (const a of alarms.slice(0, 10)) {
            const stateIcon = a.status === 'completed' ? '🎉' : a.is_active ? '🟢' : '⏸️';
            const progress = a.max_runs ? `${a.completed_runs}/${a.max_runs}` : `${a.completed_runs} runs`;
            const mode = a.require_approval ? 'Ask First' : 'Full Auto';
            lines.push(
              `${stateIcon} <b>${escapeTelegramHtml(a.base_asset)}/USDT</b> — $${Number(a.amount_usdt).toFixed(2)} (${mode}, ${progress})\n   <i>${escapeTelegramHtml(a.name)}</i>`
            );
          }
          await sendTelegramText(chatId, lines.join('\n'), DASHBOARD_BUTTONS);
          return Response.json({ ok: true });
        }

        if (command === '/portfolio') {
          const demoCash = Number(summary.demo_balance_usdt ?? 0);
          if (holdings.length === 0) {
            await sendTelegramText(
              chatId,
              [
                `💼 <b>CoinCue Demo Portfolio</b>`,
                `━━━━━━━━━━━━━━━━━━`,
                `💵 <b>Virtual Cash:</b> $${demoCash.toFixed(2)} USDT`,
                `🪙 <b>Crypto Holdings:</b> None yet`,
                ``,
                `Trigger or approve your first alarm to start accumulating!`,
              ].join('\n'),
              DASHBOARD_BUTTONS
            );
            return Response.json({ ok: true });
          }

          const symbols = holdings.map((h) => h.symbol);
          const prices = await fetchLivePriceMap(symbols).catch(() => ({} as Record<string, number>));

          let totalInvested = 0;
          let totalMarketVal = 0;
          const lines = [`💼 <b>CoinCue Accumulated Portfolio</b>`, `━━━━━━━━━━━━━━━━━━`];

          for (const h of holdings.slice(0, 10)) {
            const qty = Number(h.quantity) || 0;
            const cost = Number(h.total_invested_usdt) || 0;
            const avg = Number(h.avg_buy_price) || 0;
            const live = prices[h.symbol] ?? avg;
            const val = qty * live;
            const pnl = val - cost;
            totalInvested += cost;
            totalMarketVal += val;

            lines.push(
              `🪙 <b>${escapeTelegramHtml(h.base_asset)}</b>: ${qty.toFixed(6)} ($${val.toFixed(2)} | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`
            );
          }

          const totalPnl = totalMarketVal - totalInvested;
          lines.push(
            `━━━━━━━━━━━━━━━━━━`,
            `💵 <b>Demo Cash:</b> $${demoCash.toFixed(2)} USDT`,
            `📈 <b>Holdings Value:</b> $${totalMarketVal.toFixed(2)} (${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)})`
          );

          await sendTelegramText(chatId, lines.join('\n'), DASHBOARD_BUTTONS);
          return Response.json({ ok: true });
        }

        // /status overview
        const activeAlarms = alarms.filter((a) => a.is_active).length;
        await sendTelegramText(
          chatId,
          [
            `📊 <b>CoinCue Account Status</b>`,
            `━━━━━━━━━━━━━━━━━━`,
            `👤 <b>Email:</b> <code>${escapeTelegramHtml(summary.email ?? '')}</code>`,
            `🧪 <b>Demo Cash:</b> $${Number(summary.demo_balance_usdt ?? 0).toFixed(2)} USDT`,
            `🟢 <b>Live Binance:</b> ${summary.binance_connected ? 'Connected (Spot)' : 'Demo Mode'}`,
            `🔔 <b>Active Alarms:</b> ${activeAlarms} / ${alarms.length}`,
            `⏳ <b>Pending Approvals:</b> ${summary.pending_count ?? 0}`,
            `🪙 <b>Held Assets:</b> ${holdings.length}`,
          ].join('\n'),
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      // Default /help
      await sendTelegramText(
        chatId,
        [
          `🤖 <b>CoinCue Smart Investment Assistant</b>`,
          `━━━━━━━━━━━━━━━━━━`,
          `1️⃣ Create custom alarms for any of 500+ Binance coins on your dashboard.`,
          `2️⃣ When an alarm rings, CoinCue sends you the live price quote right here.`,
          `3️⃣ Tap <b>✅ Allow</b> to invest immediately or <b>❌ Skip</b> to pass.`,
          ``,
          `<b>Commands:</b>`,
          `/status — Account &amp; alarm overview`,
          `/alarms — Your scheduled investment alarms`,
          `/portfolio — Accumulated crypto &amp; live P&amp;L`,
          `/dashboard — Launch Web Dashboard`,
        ].join('\n'),
        DASHBOARD_BUTTONS
      );
    }

    return Response.json({ ok: true });
  } catch {
    metric('coincue.telegram.webhook', 1, { outcome: 'error' });
    return Response.json({ ok: true });
  }
}
