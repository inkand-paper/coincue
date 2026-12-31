import { type NextRequest } from 'next/server';
import {
  type ClaimedAlarmExecution,
  processClaimedAlarm,
} from '@/lib/engine/executions';
import { createClient } from '@/lib/supabase/server';

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const alarmId = Number(id);
  if (!Number.isInteger(alarmId) || alarmId <= 0) {
    return Response.json({ error: 'Invalid alarm ID' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const serverSecret = process.env.SERVER_RPC_SECRET;
  if (!serverSecret) {
    return Response.json({ error: 'Server RPC secret missing' }, { status: 500 });
  }

  const { data, error } = await supabase.rpc('server_trigger_alarm_now', {
    p_server_secret: serverSecret,
    p_user_id: userId,
    p_alarm_id: alarmId,
  });

  if (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }

  const claimed = (Array.isArray(data) ? data[0] : data) as
    | ClaimedAlarmExecution
    | undefined;
  if (!claimed) {
    return Response.json({ error: 'Unable to trigger alarm' }, { status: 400 });
  }

  const result = await processClaimedAlarm(claimed);
  return Response.json({ ok: true, result });
}
