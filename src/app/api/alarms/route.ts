import { metric } from '@vercel/functions';
import { type NextRequest } from 'next/server';
import { fetchTradableMarkets } from '@/lib/binance/client';
import { createClient } from '@/lib/supabase/server';
import type { IntervalType, TradingMode } from '@/types/coincue';

function computeInitialNextRunAt(params: {
  intervalType: IntervalType;
  intervalValue: number;
  alarmTime: string | null;
  dayOfWeek: number | null;
  timezone: string;
}): string {
  const now = new Date();

  if (params.intervalType === 'minutes') {
    return new Date(now.getTime() + params.intervalValue * 60_000).toISOString();
  }

  if (params.intervalType === 'hours') {
    return new Date(now.getTime() + params.intervalValue * 3_600_000).toISOString();
  }

  // Daily or Weekly with HH:MM in user's IANA timezone
  if (params.alarmTime && /^\d{2}:\d{2}$/.test(params.alarmTime)) {
    const [targetHour, targetMinute] = params.alarmTime.split(':').map(Number);
    const tz = params.timezone || 'Asia/Dhaka';

    try {
      // Search minute-accurate local wall-clock offset over the next 8 days
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour12: false,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const weekdayMap: Record<string, number> = {
        Sun: 0,
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6,
      };

      // Round up to next whole minute
      const candidate = new Date(Math.ceil((now.getTime() + 30_000) / 60_000) * 60_000);
      const maxSteps = 8 * 24 * 60;

      for (let i = 0; i < maxSteps; i++) {
        const parts = formatter.formatToParts(candidate);
        const wk = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
        const hrRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
        const hr = hrRaw === 24 ? 0 : hrRaw;
        const mn = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');

        const matchesTime = hr === targetHour && mn === targetMinute;
        const matchesDay =
          params.intervalType !== 'weekly' ||
          params.dayOfWeek === null ||
          weekdayMap[wk] === params.dayOfWeek;

        if (matchesTime && matchesDay) {
          return candidate.toISOString();
        }
        candidate.setTime(candidate.getTime() + 60_000);
      }
    } catch {
      // Fallback below if invalid timezone supplied
    }
  }

  const days = params.intervalType === 'weekly' ? 7 * params.intervalValue : params.intervalValue;
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

export async function GET() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;

  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data, error } = await supabase
    .from('investment_alarms')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ alarms: data ?? [] });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;

  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const symbolRaw = String(body.symbol ?? '').trim().toUpperCase();
    const amountUsdt = Number(body.amountUsdt);
    const tradingMode: TradingMode = body.tradingMode === 'live' ? 'live' : 'demo';
    const requireApproval = body.requireApproval !== false;
    const approvalExpiryMinutes = Math.min(
      Math.max(Number(body.approvalExpiryMinutes) || 15, 2),
      1440
    );
    const intervalType: IntervalType = ['minutes', 'hours', 'daily', 'weekly'].includes(
      body.intervalType
    )
      ? body.intervalType
      : 'daily';
    const intervalValue = Math.min(
      Math.max(Math.floor(Number(body.intervalValue) || 1), 1),
      10080
    );
    const alarmTime =
      typeof body.alarmTime === 'string' && /^\d{2}:\d{2}$/.test(body.alarmTime)
        ? body.alarmTime
        : null;
    const dayOfWeek =
      body.dayOfWeek !== null &&
      body.dayOfWeek !== undefined &&
      Number.isInteger(Number(body.dayOfWeek))
        ? Math.min(Math.max(Number(body.dayOfWeek), 0), 6)
        : null;
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim()
        : 'Asia/Dhaka';
    const maxRuns =
      body.maxRuns === null || body.maxRuns === '' || body.maxRuns === undefined
        ? null
        : Math.min(Math.max(Math.floor(Number(body.maxRuns)), 1), 10000);

    if (!Number.isFinite(amountUsdt) || amountUsdt < 1) {
      return Response.json(
        { error: 'Investment amount must be at least $1.00 USDT.' },
        { status: 400 }
      );
    }

    // Verify coin against live Binance Spot markets + check user profile in parallel
    const [markets, profileRes] = await Promise.all([
      fetchTradableMarkets(),
      supabase.from('profiles').select('binance_connected').eq('id', userId).single(),
    ]);

    const market = markets.find(
      (m) => m.symbol === symbolRaw || `${m.baseAsset}USDT` === symbolRaw
    );
    if (!market) {
      return Response.json(
        { error: `"${symbolRaw}" is not an active USDT Spot pair on Binance.` },
        { status: 400 }
      );
    }

    if (tradingMode === 'live') {
      if (!profileRes.data?.binance_connected) {
        return Response.json(
          {
            error:
              'Connect your Binance API key in Settings before creating a Live Binance alarm (or use Demo Wallet mode to test first).',
          },
          { status: 400 }
        );
      }
      if (amountUsdt < market.minNotionalUsdt) {
        return Response.json(
          {
            error: `Binance requires a minimum order of $${market.minNotionalUsdt.toFixed(2)} USDT for ${market.baseAsset}/USDT.`,
          },
          { status: 400 }
        );
      }
    }

    const alarmName =
      typeof body.name === 'string' && body.name.trim().length > 0
        ? body.name.trim().slice(0, 80)
        : `${market.baseAsset} Auto-Invest`;

    const nextRunAt = computeInitialNextRunAt({
      intervalType,
      intervalValue,
      alarmTime,
      dayOfWeek,
      timezone,
    });

    const { data: created, error: insertError } = await supabase
      .from('investment_alarms')
      .insert({
        user_id: userId,
        name: alarmName,
        symbol: market.symbol,
        base_asset: market.baseAsset,
        quote_asset: market.quoteAsset,
        amount_usdt: amountUsdt,
        trading_mode: tradingMode,
        require_approval: requireApproval,
        approval_expiry_minutes: approvalExpiryMinutes,
        interval_type: intervalType,
        interval_value: intervalValue,
        alarm_time: alarmTime,
        day_of_week: dayOfWeek,
        timezone,
        max_runs: maxRuns,
        next_run_at: nextRunAt,
        is_active: true,
        status: 'active',
      })
      .select('*')
      .single();

    if (insertError) {
      return Response.json({ error: insertError.message }, { status: 500 });
    }

    metric('coincue.alarms.created', 1, {
      mode: tradingMode,
      approval_required: String(requireApproval),
    });

    return Response.json({ alarm: created }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create alarm';
    return Response.json({ error: message }, { status: 500 });
  }
}
