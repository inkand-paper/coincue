import { type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function PATCH(
  request: NextRequest,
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

  const body = await request.json();
  const { data: existing, error: fetchErr } = await supabase
    .from('investment_alarms')
    .select('*')
    .eq('id', alarmId)
    .eq('user_id', userId)
    .single();

  if (fetchErr || !existing) {
    return Response.json({ error: 'Alarm not found' }, { status: 404 });
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (typeof body.isActive === 'boolean') {
    if (
      body.isActive &&
      existing.max_runs !== null &&
      existing.completed_runs >= existing.max_runs
    ) {
      return Response.json(
        { error: 'This alarm already completed all scheduled investment runs.' },
        { status: 400 }
      );
    }

    updates.is_active = body.isActive;
    updates.status = body.isActive ? 'active' : 'paused';

    // When resuming an alarm whose next_run_at already passed, bump next_run_at forward cleanly
    if (body.isActive && new Date(existing.next_run_at).getTime() <= Date.now()) {
      const stepMs =
        existing.interval_type === 'minutes'
          ? existing.interval_value * 60_000
          : existing.interval_type === 'hours'
            ? existing.interval_value * 3_600_000
            : existing.interval_type === 'weekly'
              ? existing.interval_value * 7 * 86_400_000
              : existing.interval_value * 86_400_000;
      updates.next_run_at = new Date(Date.now() + stepMs).toISOString();
    }
  }

  if (typeof body.requireApproval === 'boolean') {
    updates.require_approval = body.requireApproval;
  }

  if (body.amountUsdt !== undefined) {
    const amt = Number(body.amountUsdt);
    if (Number.isFinite(amt) && amt >= 1) {
      updates.amount_usdt = amt;
    }
  }

  const { data: updated, error: updateErr } = await supabase
    .from('investment_alarms')
    .update(updates)
    .eq('id', alarmId)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (updateErr) {
    return Response.json({ error: updateErr.message }, { status: 500 });
  }

  return Response.json({ alarm: updated });
}

export async function DELETE(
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

  const { error } = await supabase
    .from('investment_alarms')
    .delete()
    .eq('id', alarmId)
    .eq('user_id', userId);

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ ok: true });
}
