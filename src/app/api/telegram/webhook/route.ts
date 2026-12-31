import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { fetchLivePriceMap, fetchTradableMarkets } from '@/lib/binance/client';
import {
  type ClaimedAlarmExecution,
  handleExecutionDecision,
  processClaimedAlarm,
} from '@/lib/engine/executions';
import { createWorkerClient } from '@/lib/supabase/server';
import {
  answerTelegramCallback,
  escapeTelegramHtml,
  sendTelegramText,
} from '@/lib/telegram/bot';
import {
  computeNextRunAtForTimezone,
  format24hTo12h,
  parseTelegramAlarmInput,
} from '@/lib/telegram/natural-alarm';

const DASHBOARD_URL = 'https://coincue.vercel.app/dashboard';
const DASHBOARD_BUTTONS = [
  [{ text: '📊 Open CoinCue Dashboard', url: DASHBOARD_URL }],
];

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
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
  day_of_week?: number | null;
  completed_runs: number;
  max_runs: number | null;
  is_active: boolean;
  status: string;
  next_run_at?: string;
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

function formatAlarmScheduleText(alarm: {
  interval_type: string;
  interval_value: number;
  alarm_time: string | null;
  day_of_week?: number | null;
}): string {
  if (alarm.interval_type === 'minutes') {
    return alarm.interval_value === 1
      ? 'Every minute'
      : `Every ${alarm.interval_value} minutes`;
  }
  if (alarm.interval_type === 'hours') {
    return alarm.interval_value === 1
      ? 'Every hour'
      : `Every ${alarm.interval_value} hours`;
  }
  const friendlyTime = alarm.alarm_time
    ? `${format24hTo12h(alarm.alarm_time)} (${alarm.alarm_time})`
    : '09:00 AM';
  if (alarm.interval_type === 'weekly') {
    const dayName =
      alarm.day_of_week !== null && alarm.day_of_week !== undefined
        ? WEEKDAY_NAMES[alarm.day_of_week] ?? 'Monday'
        : 'Monday';
    return `Every ${dayName} at ${friendlyTime}`;
  }
  return `Daily at ${friendlyTime}`;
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
    const worker = createWorkerClient();
    const serverSecret = process.env.SERVER_RPC_SECRET!;

    // 1. Handle inline button taps
    if (update.callback_query) {
      const cb = update.callback_query;
      const callbackId = String(cb.id);
      const chatId = cb.message?.chat?.id ? String(cb.message.chat.id) : null;
      const dataStr = typeof cb.data === 'string' ? cb.data : '';
      const parts = dataStr.split(':');
      const action = parts[0];

      if (!chatId) {
        await answerTelegramCallback(callbackId, 'Missing chat context.');
        return Response.json({ ok: true });
      }

      // 1a. Investment Approve / Skip buttons
      if ((action === 'approve' || action === 'skip') && parts[1]) {
        const decision = await handleExecutionDecision({
          publicToken: parts[1],
          action,
          decisionSource: 'telegram',
          expectedTelegramChatId: chatId,
        });

        await answerTelegramCallback(
          callbackId,
          decision.message,
          decision.outcome === 'failed' || decision.outcome === 'expired'
        );

        metric('coincue.telegram.webhook', 1, {
          outcome: `callback_${decision.outcome}`,
        });
        return Response.json({ ok: true });
      }

      // 1b. Ring or Pause/Resume alarm directly from Telegram
      if ((action === 'ring' || action === 'toggle') && parts[1]) {
        const alarmId = Number(parts[1]);
        const { data: ctrlData } = await worker.rpc(
          'server_telegram_alarm_control',
          {
            p_server_secret: serverSecret,
            p_chat_id: chatId,
            p_alarm_id: alarmId,
            p_control: action,
          }
        );

        if (!ctrlData?.ok) {
          await answerTelegramCallback(
            callbackId,
            ctrlData?.error ?? 'Unable to control alarm.',
            true
          );
          return Response.json({ ok: true });
        }

        if (action === 'toggle') {
          const stateMsg = ctrlData.is_active
            ? `▶️ Resumed ${ctrlData.base_asset} alarm!`
            : `⏸️ Paused ${ctrlData.base_asset} alarm!`;
          await answerTelegramCallback(callbackId, stateMsg);
          await sendTelegramText(
            chatId,
            `${stateMsg}\n✨ <i>Synced automatically to your Web Dashboard.</i>`,
            DASHBOARD_BUTTONS
          );
          return Response.json({ ok: true });
        }

        // action === 'ring'
        await answerTelegramCallback(callbackId, '🔔 Ringing your alarm now...');
        await processClaimedAlarm(ctrlData.claimed as ClaimedAlarmExecution);
        return Response.json({ ok: true });
      }

      // 1c. Quick-time preset or "Apply HH:MM to specific alarm" button (`settime:<alarmId|latest>:<HH>:<MM>`)
      if (action === 'settime' && parts.length >= 4) {
        const targetRaw = parts[1];
        const hhmm = `${parts[2]}:${parts[3]}`;
        const targetAlarmId =
          targetRaw !== 'latest' && Number.isInteger(Number(targetRaw))
            ? Number(targetRaw)
            : null;

        const { data: profRows } = await worker.rpc(
          'server_get_profile_by_telegram',
          {
            p_server_secret: serverSecret,
            p_chat_id: chatId,
          }
        );
        const prof = Array.isArray(profRows) ? profRows[0] : null;
        if (!prof) {
          await answerTelegramCallback(
            callbackId,
            'Link your CoinCue account first!',
            true
          );
          return Response.json({ ok: true });
        }

        const tz = prof.timezone || 'Asia/Dhaka';
        const nextRunAt = computeNextRunAtForTimezone({
          intervalType: 'daily',
          intervalValue: 1,
          alarmTime: hhmm,
          dayOfWeek: null,
          timezone: tz,
        });

        const { data: resData } = await worker.rpc(
          'server_set_alarm_from_telegram',
          {
            p_server_secret: serverSecret,
            p_chat_id: chatId,
            p_mode: 'update_time',
            p_name: '',
            p_symbol: 'BTCUSDT',
            p_base_asset: 'BTC',
            p_amount_usdt: null,
            p_require_approval: true,
            p_interval_type: 'daily',
            p_interval_value: 1,
            p_alarm_time: hhmm,
            p_day_of_week: null,
            p_max_runs: null,
            p_next_run_at: nextRunAt,
            p_target_alarm_id: targetAlarmId,
          }
        );

        if (resData?.ok && resData.alarm) {
          const al = resData.alarm as SummaryAlarm;
          await answerTelegramCallback(
            callbackId,
            `⏰ Set ${al.base_asset} alarm to ${format24hTo12h(hhmm)}!`
          );
          await sendTelegramText(
            chatId,
            [
              `⏰ <b>Alarm Time Updated Automatically!</b>`,
              `━━━━━━━━━━━━━━━━━━`,
              `🪙 <b>Asset:</b> ${escapeTelegramHtml(al.base_asset)}/USDT ($${Number(al.amount_usdt).toFixed(2)})`,
              `🕒 <b>New Schedule:</b> Daily at <b>${format24hTo12h(hhmm)}</b> (${escapeTelegramHtml(tz)})`,
              `✨ <i>Updated live on your Web Dashboard!</i>`,
            ].join('\n'),
            [
              [
                { text: '🔔 Test Ring Now', callback_data: `ring:${al.id}` },
                { text: '⏸️ Pause', callback_data: `toggle:${al.id}` },
              ],
              [{ text: '📊 View Live on Web Dashboard', url: DASHBOARD_URL }],
            ]
          );
        }
        return Response.json({ ok: true });
      }

      await answerTelegramCallback(callbackId, 'Unsupported action.');
      return Response.json({ ok: true });
    }

    // 2. Handle chat commands & natural-language time / alarm messages
    if (update.message?.text) {
      const chatId = String(update.message.chat.id);
      const username = update.message.from?.username
        ? String(update.message.from.username)
        : null;
      const text = String(update.message.text).trim();
      const firstToken = text.split(/\s+/)[0];
      const command = firstToken.startsWith('/')
        ? firstToken.split('@')[0].toLowerCase()
        : null;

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
                `💡 <b>Set alarm times right from Telegram!</b>`,
                `Just type a time or coin schedule here and it sets automatically on your Web Dashboard:`,
                `• <code>10:30 PM</code> — Updates your alarm time`,
                `• <code>SOL 50 09:30 AM</code> — Daily $50 SOL alarm`,
                `• <code>BTC 25 at 10:00 PM 10 times</code> — 10-run DCA`,
                ``,
                `<b>Commands:</b> /time • /set • /alarms • /portfolio • /status`,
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

        const { data: summaryRaw } = await worker.rpc(
          'server_get_telegram_summary',
          {
            p_server_secret: serverSecret,
            p_chat_id: chatId,
          }
        );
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
              `🔔 <b>Active Alarms:</b> ${activeCount}`,
              ``,
              `💡 <b>Tip:</b> Simply send any time (like <code>10:30 PM</code>) or schedule (like <code>SOL 50 9:30 AM</code>) right here and your Web Dashboard updates automatically!`,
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
              `<b>Link your account in 10 seconds:</b>`,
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
          `📊 <b>CoinCue Web Dashboard</b>\nAny alarm or time you set here in Telegram syncs automatically with your live Web Dashboard:`,
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      // Bare `/time` or `/set` with no arguments -> show interactive presets + simple instructions
      if (
        (command === '/time' || command === '/set') &&
        text.split(/\s+/).length === 1
      ) {
        await sendTelegramText(
          chatId,
          [
            `⏰ <b>Set Alarm Time Directly From Telegram</b>`,
            `━━━━━━━━━━━━━━━━━━`,
            `Tap a quick time below, or just type any message in chat—no need to open the browser!`,
            ``,
            `<b>Examples you can type right now:</b>`,
            `• <code>10:30 PM</code>  <i>(updates your alarm time)</i>`,
            `• <code>SOL 21:45</code>  <i>(sets your SOL alarm to 9:45 PM)</i>`,
            `• <code>BTC 50 09:30 AM</code>  <i>(creates $50 daily BTC alarm)</i>`,
            `• <code>ETH 25 at 8:00 PM 10 times</code>  <i>(10-run schedule)</i>`,
            `• <code>DOGE 15 every 30 mins</code>  <i>(interval schedule)</i>`,
          ].join('\n'),
          [
            [
              { text: '🌅 09:00 AM', callback_data: 'settime:latest:09:00' },
              { text: '☀️ 02:00 PM', callback_data: 'settime:latest:14:00' },
              { text: '🌙 10:00 PM', callback_data: 'settime:latest:22:00' },
            ],
            [{ text: '📊 Open Web Dashboard', url: DASHBOARD_URL }],
          ]
        );
        return Response.json({ ok: true });
      }

      if (
        command === '/status' ||
        command === '/alarms' ||
        command === '/portfolio'
      ) {
        const { data: summaryRaw } = await worker.rpc(
          'server_get_telegram_summary',
          {
            p_server_secret: serverSecret,
            p_chat_id: chatId,
          }
        );
        const summary = (summaryRaw ?? { linked: false }) as TelegramAccountSummary;

        if (!summary.linked) {
          await sendTelegramText(
            chatId,
            `🔗 <b>Account Not Linked Yet</b>\nOpen your CoinCue Dashboard → <b>Link Telegram</b> → <b>Generate 1-Click Connect Link</b>.`,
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
              `🔔 <b>No Investment Alarms Yet</b>\nJust reply here with e.g. <code>BTC 50 09:30 AM</code> to create one automatically!`,
              DASHBOARD_BUTTONS
            );
            return Response.json({ ok: true });
          }

          const lines = [
            `🔔 <b>Your CoinCue Investment Alarms (${alarms.length})</b>`,
            `━━━━━━━━━━━━━━━━━━`,
          ];
          for (const a of alarms.slice(0, 10)) {
            const stateIcon =
              a.status === 'completed' ? '🎉' : a.is_active ? '🟢' : '⏸️';
            const progress = a.max_runs
              ? `${a.completed_runs}/${a.max_runs}`
              : `${a.completed_runs} runs`;
            const mode = a.require_approval ? 'Ask First' : 'Full Auto';
            const sched = formatAlarmScheduleText(a);
            lines.push(
              `${stateIcon} <b>${escapeTelegramHtml(a.base_asset)}/USDT</b> — $${Number(a.amount_usdt).toFixed(2)} • ${sched}\n   <i>${mode} • ${progress}</i>`
            );
          }
          lines.push(
            ``,
            `💡 <i>Reply with any time (e.g. <code>10:30 PM</code>) to reschedule!</i>`
          );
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
                `Send e.g. <code>SOL 50 10:30 PM</code> to create an alarm right from chat!`,
              ].join('\n'),
              DASHBOARD_BUTTONS
            );
            return Response.json({ ok: true });
          }

          const symbols = holdings.map((h) => h.symbol);
          const prices = await fetchLivePriceMap(symbols).catch(
            () => ({} as Record<string, number>)
          );

          let totalInvested = 0;
          let totalMarketVal = 0;
          const lines = [
            `💼 <b>CoinCue Accumulated Portfolio</b>`,
            `━━━━━━━━━━━━━━━━━━`,
          ];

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

      if (command === '/help') {
        await sendTelegramText(
          chatId,
          [
            `🤖 <b>CoinCue Smart Investment Assistant</b>`,
            `━━━━━━━━━━━━━━━━━━`,
            `<b>Set or Change Alarm Time From Chat:</b>`,
            `• Type <code>10:30 PM</code> or <code>/time 22:30</code> → updates your alarm time automatically on the Web Dashboard!`,
            `• Type <code>BTC 50 09:30 AM</code> or <code>SOL 25 at 10:00 PM 10 times</code> → creates a new investment alarm automatically!`,
            ``,
            `<b>1-Tap Approvals:</b>`,
            `When an alarm rings, CoinCue sends the live Binance price here with <b>✅ Allow</b> and <b>❌ Skip</b> buttons.`,
            ``,
            `<b>Commands:</b> /time • /set • /alarms • /portfolio • /status • /dashboard`,
          ].join('\n'),
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      // 3. Natural-language time & alarm message handler (works with `/set ...`, `/time ...`, OR plain chat text!)
      const { data: profRows } = await worker.rpc(
        'server_get_profile_by_telegram',
        {
          p_server_secret: serverSecret,
          p_chat_id: chatId,
        }
      );
      const prof = Array.isArray(profRows) ? profRows[0] : null;

      if (!prof) {
        await sendTelegramText(
          chatId,
          `🔗 <b>Connect Your Account First</b>\nOpen CoinCue Dashboard → <b>Link Telegram</b> → <b>Generate 1-Click Connect Link</b> so you can set alarm times directly from Telegram!`,
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      const markets = await fetchTradableMarkets().catch(() => []);
      const validBases = new Set<string>(
        markets.length > 0
          ? markets.map((m) => m.baseAsset)
          : ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'SUI', 'LINK', 'PEPE']
      );

      const userTz = prof.timezone || 'Asia/Dhaka';
      const parsed = parseTelegramAlarmInput(text, validBases, userTz);

      if (!parsed) {
        await sendTelegramText(
          chatId,
          [
            `💡 <b>Quick Tip — Set Alarm Time by Typing:</b>`,
            `• Just a time: <code>10:30 PM</code> or <code>09:15</code>`,
            `• Coin + time: <code>SOL 10:30 PM</code>`,
            `• New alarm: <code>BTC 50 09:30 AM</code> or <code>ETH 25 at 9:00 PM 10 times</code>`,
          ].join('\n'),
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      const nextRunAt = computeNextRunAtForTimezone({
        intervalType: parsed.intervalType,
        intervalValue: parsed.intervalValue,
        alarmTime: parsed.alarmTime,
        dayOfWeek: parsed.dayOfWeek,
        timezone: userTz,
      });

      const baseAsset = parsed.baseAsset ?? 'BTC';
      const alarmLabel =
        parsed.mode === 'create'
          ? `${baseAsset} ${parsed.requireApproval ? 'Telegram Cue' : 'Auto-Invest'}`
          : '';

      const { data: upsertRes, error: upsertErr } = await worker.rpc(
        'server_set_alarm_from_telegram',
        {
          p_server_secret: serverSecret,
          p_chat_id: chatId,
          p_mode: parsed.mode,
          p_name: alarmLabel,
          p_symbol: parsed.symbol,
          p_base_asset: parsed.baseAsset,
          p_amount_usdt: parsed.amountUsdt,
          p_require_approval: parsed.requireApproval,
          p_interval_type: parsed.intervalType,
          p_interval_value: parsed.intervalValue,
          p_alarm_time: parsed.alarmTime,
          p_day_of_week: parsed.dayOfWeek,
          p_max_runs: parsed.maxRuns,
          p_next_run_at: nextRunAt,
          p_target_alarm_id: null,
        }
      );

      if (upsertErr || !upsertRes?.ok || !upsertRes.alarm) {
        await sendTelegramText(
          chatId,
          `⚠️ Unable to save alarm: ${escapeTelegramHtml(upsertErr?.message ?? 'Please try again.')}`,
          DASHBOARD_BUTTONS
        );
        return Response.json({ ok: true });
      }

      const saved = upsertRes.alarm as SummaryAlarm;
      const actionWasUpdate = upsertRes.action === 'updated';
      const scheduleText = formatAlarmScheduleText(saved);
      const repeatLabel = saved.max_runs
        ? `${saved.completed_runs} / ${saved.max_runs} investments`
        : 'Continuous (until paused)';

      const inlineRows: Array<
        Array<{ text: string; url?: string; callback_data?: string }>
      > = [
        [
          { text: '🔔 Test Ring Now', callback_data: `ring:${saved.id}` },
          { text: '⏸️ Pause Alarm', callback_data: `toggle:${saved.id}` },
        ],
      ];

      // If user sent only a clock time and has other active alarms, offer 1-tap switch buttons
      const otherAlarms = Array.isArray(upsertRes.other_alarms)
        ? (upsertRes.other_alarms as Array<{ id: number; base_asset: string }>)
        : [];
      if (actionWasUpdate && parsed.alarmTime && !parsed.baseAsset && otherAlarms.length > 0) {
        const switchRow = otherAlarms.slice(0, 2).map((o) => ({
          text: `↪️ Set ${o.base_asset} to ${format24hTo12h(parsed.alarmTime!)}`,
          callback_data: `settime:${o.id}:${parsed.alarmTime}`,
        }));
        inlineRows.push(switchRow);
      }

      inlineRows.push([
        { text: '📊 View Live on Web Dashboard', url: DASHBOARD_URL },
      ]);

      metric('coincue.telegram.webhook', 1, {
        outcome: actionWasUpdate ? 'alarm_time_updated' : 'alarm_created',
      });

      await sendTelegramText(
        chatId,
        [
          actionWasUpdate
            ? `⏰ <b>Alarm Time Set Automatically!</b>`
            : `✅ <b>New Investment Alarm Created!</b>`,
          `━━━━━━━━━━━━━━━━━━`,
          `🪙 <b>Asset:</b> <b>${escapeTelegramHtml(saved.base_asset)}/USDT</b>`,
          `💵 <b>Amount:</b> $${Number(saved.amount_usdt).toFixed(2)} USDT`,
          `🕒 <b>Schedule:</b> <b>${escapeTelegramHtml(scheduleText)}</b>`,
          `🌍 <b>Timezone:</b> ${escapeTelegramHtml(userTz)}`,
          `🔁 <b>Repeats:</b> ${repeatLabel}`,
          `🛡️ <b>Mode:</b> ${saved.require_approval ? 'Ask Permission First' : 'Full Auto-Invest'}`,
          ``,
          `✨ <i>Synced automatically to your Web Dashboard!</i>`,
        ].join('\n'),
        inlineRows
      );
    }

    return Response.json({ ok: true });
  } catch {
    metric('coincue.telegram.webhook', 1, { outcome: 'error' });
    return Response.json({ ok: true });
  }
}
