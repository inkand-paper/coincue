import crypto from 'node:crypto';
import { type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  getTelegramBotProfile,
  isTelegramConfigured,
  setTelegramWebhookUrl,
} from '@/lib/telegram/bot';

export async function POST() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const token = `CC${crypto.randomBytes(9).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

  const { error } = await supabase.from('telegram_link_tokens').insert({
    user_id: userId,
    token,
    expires_at: expiresAt,
  });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  let botUsername = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || null;
  if (!botUsername && isTelegramConfigured()) {
    try {
      const me = await getTelegramBotProfile();
      botUsername = me.username;
    } catch {
      botUsername = null;
    }
  }

  const deepLink = botUsername
    ? `https://t.me/${botUsername.replace(/^@/, '')}?start=${token}`
    : null;

  return Response.json({
    token,
    expiresAt,
    botConfigured: isTelegramConfigured(),
    botUsername: botUsername ? botUsername.replace(/^@/, '') : null,
    deepLink,
  });
}

export async function PUT(request: NextRequest) {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  if (!claimsData?.claims?.sub) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isTelegramConfigured()) {
    return Response.json(
      {
        error:
          'TELEGRAM_BOT_TOKEN is not set yet. Create a bot via @BotFather on Telegram, add TELEGRAM_BOT_TOKEN to your Vercel environment variables, redeploy, and click Register Webhook.',
      },
      { status: 400 }
    );
  }

  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return Response.json(
      { error: 'TELEGRAM_WEBHOOK_SECRET is missing.' },
      { status: 500 }
    );
  }

  try {
    const origin = request.nextUrl.origin;
    if (origin.includes('localhost') || origin.includes('127.0.0.1')) {
      return Response.json(
        {
          error:
            'Telegram requires a public HTTPS URL for webhooks. Open your deployed Vercel URL to register the Telegram webhook in one click.',
        },
        { status: 400 }
      );
    }

    const me = await getTelegramBotProfile();
    const webhookUrl = `${origin}/api/telegram/webhook`;
    await setTelegramWebhookUrl({
      webhookUrl,
      secretToken: webhookSecret,
    });

    return Response.json({
      ok: true,
      botUsername: me.username,
      webhookUrl,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to register Telegram webhook';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { error } = await supabase
    .from('profiles')
    .update({
      telegram_chat_id: null,
      telegram_username: null,
      telegram_linked_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId);

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ ok: true });
}
