import { createClient } from '@/lib/supabase/server';

export async function POST() {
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

  const { error } = await supabase.rpc('server_reset_demo_wallet', {
    p_server_secret: serverSecret,
    p_user_id: userId,
    p_initial_balance: 10000,
  });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ ok: true, demoBalanceUsdt: 10000 });
}
