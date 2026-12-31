import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { evaluateDueAlarmsBatch } from '@/lib/engine/executions';

async function runCronSweep(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');

  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const startedAt = performance.now();
  const summary = await evaluateDueAlarmsBatch();

  metric('coincue.schedule.sweep_count', summary.triggeredCount, {
    source: 'external_cron',
  });
  metric('coincue.schedule.duration_ms', performance.now() - startedAt, {
    source: 'external_cron',
  });

  return Response.json({ ok: true, ...summary });
}

export async function GET(request: NextRequest) {
  return await runCronSweep(request);
}

export async function POST(request: NextRequest) {
  return await runCronSweep(request);
}
