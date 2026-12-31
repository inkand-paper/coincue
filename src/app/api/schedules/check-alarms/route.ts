import { metric } from '@vercel/functions';
import { handleSchedule } from '@vercel/schedules';
import { evaluateDueAlarmsBatch } from '@/lib/engine/executions';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const summary = await evaluateDueAlarmsBatch(metadata.executionId);

  metric('coincue.schedule.sweep_count', summary.triggeredCount, {
    source: 'vercel_schedules',
  });
  metric('coincue.schedule.duration_ms', performance.now() - startedAt, {
    source: 'vercel_schedules',
  });
});
