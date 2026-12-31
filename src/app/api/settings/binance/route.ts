import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { verifyBinanceApiKey } from '@/lib/binance/client';
import { encryptSecret, maskApiKey } from '@/lib/crypto/encryption';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const serverSecret = process.env.SERVER_RPC_SECRET;
  if (!serverSecret) {
    return Response.json({ error: 'Server configuration error' }, { status: 500 });
  }

  try {
    const body = await request.json();
    const apiKey = String(body.apiKey ?? '').trim();
    const apiSecret = String(body.apiSecret ?? '').trim();

    if (apiKey.length < 16 || apiSecret.length < 16) {
      return Response.json(
        { error: 'Please paste both a valid Binance API Key and API Secret.' },
        { status: 400 }
      );
    }

    const verification = await verifyBinanceApiKey(apiKey, apiSecret);

    const encryptedKey = encryptSecret(apiKey);
    const encryptedSecret = encryptSecret(apiSecret);
    const masked = maskApiKey(apiKey);

    const { error: rpcError } = await supabase.rpc(
      'server_upsert_binance_credentials',
      {
        p_server_secret: serverSecret,
        p_user_id: userId,
        p_api_key_encrypted: encryptedKey,
        p_api_secret_encrypted: encryptedSecret,
        p_api_key_masked: masked,
      }
    );

    if (rpcError) {
      return Response.json({ error: rpcError.message }, { status: 500 });
    }

    metric('coincue.binance.connected', 1, { outcome: 'success' });

    return Response.json({
      ok: true,
      maskedKey: masked,
      usdtFreeBalance: verification.usdtFreeBalance,
    });
  } catch (err) {
    metric('coincue.binance.connected', 1, { outcome: 'rejected' });
    const message =
      err instanceof Error ? err.message : 'Unable to verify Binance API key.';
    return Response.json({ error: message }, { status: 400 });
  }
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const serverSecret = process.env.SERVER_RPC_SECRET;
  if (!serverSecret) {
    return Response.json({ error: 'Server configuration error' }, { status: 500 });
  }

  const { error } = await supabase.rpc('server_disconnect_binance_credentials', {
    p_server_secret: serverSecret,
    p_user_id: userId,
  });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ ok: true });
}
