function getBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return token && token.length > 10 ? token : null;
}

export function escapeTelegramHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatPrice(price: number): string {
  if (price >= 100) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (price >= 1) return price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return price.toLocaleString('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 8 });
}

export function isTelegramConfigured(): boolean {
  return getBotToken() !== null;
}

async function callTelegramApi<T>(
  method: string,
  payload: Record<string, unknown>,
  overrideToken?: string
): Promise<T> {
  const token = overrideToken ?? getBotToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });

  const data = (await res.json()) as {
    ok: boolean;
    result?: T;
    description?: string;
  };

  if (!res.ok || !data.ok) {
    throw new Error(data.description ?? `Telegram API ${method} failed (${res.status})`);
  }

  return data.result as T;
}

export async function sendTelegramText(
  chatId: string,
  htmlText: string,
  inlineButtons?: Array<Array<{ text: string; url?: string; callback_data?: string; web_app?: { url: string } }>>
): Promise<number | null> {
  if (!getBotToken()) return null;
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (inlineButtons && inlineButtons.length > 0) {
    payload.reply_markup = { inline_keyboard: inlineButtons };
  }
  const msg = await callTelegramApi<{ message_id: number }>('sendMessage', payload);
  return msg.message_id;
}

export async function sendApprovalPromptTelegram(params: {
  chatId: string;
  publicToken: string;
  alarmName: string;
  symbol: string;
  baseAsset: string;
  tradingMode: 'demo' | 'live';
  amountUsdt: number;
  livePrice: number;
  runNumber: number;
  maxRuns: number | null;
  expiryMinutes: number;
}): Promise<number | null> {
  if (!getBotToken()) return null;

  const estQty = params.amountUsdt / params.livePrice;
  const modeLabel =
    params.tradingMode === 'live' ? '🟢 Live Binance Spot' : '🧪 Demo Paper Wallet';
  const progressLabel = params.maxRuns
    ? `Run #${params.runNumber} of ${params.maxRuns}`
    : `Run #${params.runNumber} (Continuous)`;

  const text = [
    `🔔 <b>CoinCue Investment Alarm</b>`,
    `━━━━━━━━━━━━━━━━━━`,
    `📌 <b>Alarm:</b> ${escapeTelegramHtml(params.alarmName)}`,
    `🪙 <b>Asset:</b> <b>${escapeTelegramHtml(params.baseAsset)}/USDT</b> (${modeLabel})`,
    `💵 <b>Amount:</b> $${params.amountUsdt.toFixed(2)} USDT`,
    `📈 <b>Live Price:</b> $${formatPrice(params.livePrice)}`,
    `📦 <b>Est. Receive:</b> ~${estQty.toFixed(6)} ${escapeTelegramHtml(params.baseAsset)}`,
    `🔁 <b>Schedule:</b> ${progressLabel}`,
    `⏳ <b>Approval Window:</b> ${params.expiryMinutes} minutes`,
    ``,
    `Do you allow this investment now?`,
  ].join('\n');

  const msg = await callTelegramApi<{ message_id: number }>('sendMessage', {
    chat_id: params.chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: `✅ Allow ($${params.amountUsdt.toFixed(2)})`,
            callback_data: `approve:${params.publicToken}`,
          },
          {
            text: `❌ Skip`,
            callback_data: `skip:${params.publicToken}`,
          },
        ],
        [
          {
            text: '📊 Open CoinCue Dashboard',
            url: 'https://coincue.vercel.app/dashboard',
          },
        ],
      ],
    },
  });

  return msg.message_id;
}

export async function updateTelegramPromptAfterDecision(params: {
  chatId: string;
  messageId: number;
  htmlText: string;
}): Promise<void> {
  if (!getBotToken()) return;
  try {
    await callTelegramApi('editMessageText', {
      chat_id: params.chatId,
      message_id: params.messageId,
      text: params.htmlText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '📊 View Portfolio on CoinCue',
              url: 'https://coincue.vercel.app/dashboard',
            },
          ],
        ],
      },
    });
  } catch {
    // Message may already have been edited or deleted by user
  }
}

export async function answerTelegramCallback(
  callbackQueryId: string,
  text: string,
  showAlert = false
): Promise<void> {
  if (!getBotToken()) return;
  try {
    await callTelegramApi('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text,
      show_alert: showAlert,
    });
  } catch {
    // Ignore expired callback query timeouts
  }
}

export function buildExecutionResultTelegramHtml(params: {
  alarmName: string;
  baseAsset: string;
  tradingMode: 'demo' | 'live';
  outcome: 'completed' | 'skipped' | 'expired' | 'failed';
  amountUsdt: number;
  executedPrice?: number;
  executedQuantity?: number;
  orderId?: string;
  runNumber: number;
  maxRuns: number | null;
  alarmCompleted?: boolean;
  errorMessage?: string;
  autoExecuted?: boolean;
}): string {
  const modeLabel =
    params.tradingMode === 'live' ? '🟢 Live Binance Spot' : '🧪 Demo Paper Wallet';
  const runText = params.maxRuns
    ? `${params.runNumber} / ${params.maxRuns}`
    : `#${params.runNumber}`;

  if (params.outcome === 'completed') {
    const lines = [
      params.autoExecuted
        ? `⚡ <b>Auto-Investment Executed</b>`
        : `✅ <b>Investment Approved &amp; Executed</b>`,
      `━━━━━━━━━━━━━━━━━━`,
      `📌 <b>Alarm:</b> ${escapeTelegramHtml(params.alarmName)}`,
      `🪙 <b>Bought:</b> <b>${(params.executedQuantity ?? 0).toFixed(6)} ${escapeTelegramHtml(params.baseAsset)}</b>`,
      `💵 <b>Spent:</b> $${params.amountUsdt.toFixed(2)} USDT`,
      `📈 <b>Fill Price:</b> $${formatPrice(params.executedPrice ?? 0)}`,
      `🏦 <b>Account:</b> ${modeLabel}`,
      `🔁 <b>Completed Runs:</b> ${runText}`,
    ];
    if (params.orderId) {
      lines.push(`🧾 <b>Order ID:</b> <code>${escapeTelegramHtml(params.orderId)}</code>`);
    }
    if (params.alarmCompleted) {
      lines.push(``, `🎉 <b>All ${params.maxRuns} scheduled investments for this alarm are now complete!</b>`);
    }
    return lines.join('\n');
  }

  if (params.outcome === 'skipped') {
    return [
      `⏭️ <b>Investment Skipped</b>`,
      `━━━━━━━━━━━━━━━━━━`,
      `📌 <b>Alarm:</b> ${escapeTelegramHtml(params.alarmName)}`,
      `🪙 <b>Asset:</b> ${escapeTelegramHtml(params.baseAsset)}/USDT ($${params.amountUsdt.toFixed(2)})`,
      `No funds were spent. Your alarm remains active for the next scheduled cue.`,
    ].join('\n');
  }

  if (params.outcome === 'expired') {
    return [
      `⏰ <b>Approval Window Expired</b>`,
      `━━━━━━━━━━━━━━━━━━`,
      `📌 <b>Alarm:</b> ${escapeTelegramHtml(params.alarmName)}`,
      `🪙 <b>Asset:</b> ${escapeTelegramHtml(params.baseAsset)}/USDT ($${params.amountUsdt.toFixed(2)})`,
      `No order was placed because the approval window expired (protecting you from stale prices).`,
    ].join('\n');
  }

  return [
    `⚠️ <b>Investment Failed</b>`,
    `━━━━━━━━━━━━━━━━━━`,
    `📌 <b>Alarm:</b> ${escapeTelegramHtml(params.alarmName)}`,
    `🪙 <b>Asset:</b> ${escapeTelegramHtml(params.baseAsset)}/USDT ($${params.amountUsdt.toFixed(2)})`,
    `❌ <b>Reason:</b> ${escapeTelegramHtml(params.errorMessage ?? 'Exchange rejected order')}`,
  ].join('\n');
}

export async function getTelegramBotProfile(overrideToken?: string): Promise<{
  id: number;
  username: string;
  first_name: string;
}> {
  return await callTelegramApi('getMe', {}, overrideToken);
}

export async function setTelegramWebhookUrl(params: {
  webhookUrl: string;
  secretToken: string;
  overrideToken?: string;
}): Promise<void> {
  await callTelegramApi(
    'setWebhook',
    {
      url: params.webhookUrl,
      secret_token: params.secretToken,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    },
    params.overrideToken
  );
}
