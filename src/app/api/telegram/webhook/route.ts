import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { handleExecutionDecision } from '@/lib/engine/executions';
import { createWorkerClient } from '@/lib/supabase/server';
import { answerTelegramCallback, sendTelegramText } from '@/lib/telegram/bot';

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

    // 2. Handle commands (/start <token>, /help)
    if (update.message?.text) {
      const chatId = String(update.message.chat.id);
      const username = update.message.from?.username
        ? String(update.message.from.username)
        : null;
      const text = String(update.message.text).trim();

      if (text.startsWith('/start')) {
        const parts = text.split(/\s+/);
        const linkToken = parts[1];

        if (!linkToken) {
          await sendTelegramText(
            chatId,
            [
              `👋 <b>Welcome to CoinCue!</b>`,
              ``,
              `To connect your CoinCue account, open your Web Dashboard → <b>Connections</b> → click <b>Connect Telegram</b>.`,
            ].join('\n')
          );
          return Response.json({ ok: true });
        }

        const worker = createWorkerClient();
        const serverSecret = process.env.SERVER_RPC_SECRET!;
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
              `✅ <b>CoinCue Account Linked!</b>`,
              ``,
              `Account: <code>${row.user_email ?? 'Connected'}</code>`,
              `Whenever your crypto investment alarms ring, you will receive a live price quote right here with 1-tap <b>Allow</b> and <b>Skip</b> buttons.`,
            ].join('\n')
          );
          metric('coincue.telegram.webhook', 1, { outcome: 'linked' });
        } else {
          await sendTelegramText(
            chatId,
            `⚠️ ${row?.message ?? 'Invalid or expired link token. Please generate a fresh link in your CoinCue dashboard.'}`
          );
        }
        return Response.json({ ok: true });
      }

      if (text === '/help' || text === '/status') {
        await sendTelegramText(
          chatId,
          [
            `🤖 <b>CoinCue Smart Investment Assistant</b>`,
            ``,
            `• Create &amp; customize crypto investment alarms on your CoinCue Web Dashboard.`,
            `• When an alarm rings, tap <b>✅ Allow</b> to execute the buy or <b>❌ Skip</b> to pass.`,
          ].join('\n')
        );
      }
    }

    return Response.json({ ok: true });
  } catch {
    metric('coincue.telegram.webhook', 1, { outcome: 'error' });
    return Response.json({ ok: true });
  }
}
