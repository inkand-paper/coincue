import type { IntervalType } from '@/types/coincue';

export interface ParsedTelegramAlarm {
  mode: 'create' | 'update_time';
  baseAsset: string | null;
  symbol: string | null;
  amountUsdt: number | null;
  intervalType: IntervalType;
  intervalValue: number;
  alarmTime: string | null; // Canonical 24-hour HH:MM
  dayOfWeek: number | null;
  maxRuns: number | null;
  requireApproval: boolean;
}

const COIN_ALIASES: Record<string, string> = {
  BITCOIN: 'BTC',
  ETHEREUM: 'ETH',
  ETHER: 'ETH',
  SOLANA: 'SOL',
  BINANCE: 'BNB',
  RIPPLE: 'XRP',
  DOGECOIN: 'DOGE',
  CARDANO: 'ADA',
  AVALANCHE: 'AVAX',
  CHAINLINK: 'LINK',
  POLKADOT: 'DOT',
  POLYGON: 'POL',
  LITECOIN: 'LTC',
  TONCOIN: 'TON',
};

const WEEKDAY_ALIASES: Array<{ pattern: RegExp; day: number }> = [
  { pattern: /\b(sunday|sun)\b/i, day: 0 },
  { pattern: /\b(monday|mon)\b/i, day: 1 },
  { pattern: /\b(tuesday|tue|tues)\b/i, day: 2 },
  { pattern: /\b(wednesday|wed)\b/i, day: 3 },
  { pattern: /\b(thursday|thu|thur|thurs)\b/i, day: 4 },
  { pattern: /\b(friday|fri)\b/i, day: 5 },
  { pattern: /\b(saturday|sat)\b/i, day: 6 },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function format24hTo12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${suffix}`;
}

export function computeNextRunAtForTimezone(params: {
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

  if (params.alarmTime && /^\d{2}:\d{2}$/.test(params.alarmTime)) {
    const [targetHour, targetMinute] = params.alarmTime.split(':').map(Number);
    const tz = params.timezone || 'Asia/Dhaka';

    try {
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

      const candidate = new Date(Math.ceil((now.getTime() + 20_000) / 60_000) * 60_000);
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
      // Fall back below
    }
  }

  const days = params.intervalType === 'weekly' ? 7 * params.intervalValue : params.intervalValue;
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

function getLocalClockAfterMinutes(minutesFromNow: number, timezone: string): string {
  const target = new Date(Date.now() + minutesFromNow * 60_000);
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'Asia/Dhaka',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
    const parts = formatter.formatToParts(target);
    const hrRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '9');
    const hr = hrRaw === 24 ? 0 : hrRaw;
    const mn = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return `${pad2(hr)}:${pad2(mn)}`;
  } catch {
    return `${pad2(target.getUTCHours())}:${pad2(target.getUTCMinutes())}`;
  }
}

/**
 * Parses natural Telegram chat messages or `/set` & `/time` commands into an actionable alarm schedule.
 * Examples supported:
 * - "10:30 pm" / "22:30" / "/time 09:15" / "set time 8:45 am"
 * - "SOL at 10:30 pm" / "BTC 22:00"
 * - "BTC 50 09:30" / "SOL $25 at 10:30 pm"
 * - "invest 100 in ETH every day at 8:00 am 10 times"
 * - "DOGE 15 every 30 mins 5 times"
 * - "BNB 50 every 4 hours auto"
 */
export function parseTelegramAlarmInput(
  rawText: string,
  validBaseAssets: Set<string>,
  timezone = 'Asia/Dhaka'
): ParsedTelegramAlarm | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const isExplicitTimeCmd = /^\/time(?:@\S+)?\b/i.test(trimmed);
  const isExplicitSetCmd = /^\/(set|alarm)(?:@\S+)?\b/i.test(trimmed);

  // Remove leading command token if present
  let working = trimmed.replace(/^\/(set|time|alarm)(?:@\S+)?\s*/i, '').trim();
  if (!working) return null;

  const requireApproval = !/\b(full[-\s]?auto|auto[-\s]?invest|auto\s+buy|\bauto\b)\b/i.test(
    working
  );

  let intervalType: IntervalType | null = null;
  let intervalValue = 1;
  let alarmTime: string | null = null;
  let dayOfWeek: number | null = null;
  let maxRuns: number | null = null;

  // 1. Check relative "in X mins" (e.g. "in 5 mins", "after 10 minutes") -> sets daily alarm at that clock time
  const inMinsMatch = working.match(/\b(?:in|after)\s+(\d{1,3})\s*(?:m|min|mins|minute|minutes)\b/i);
  if (inMinsMatch) {
    const mins = Math.max(Number(inMinsMatch[1]), 1);
    alarmTime = getLocalClockAfterMinutes(mins, timezone);
    intervalType = 'daily';
    working = working.replace(inMinsMatch[0], ' ');
  }

  // 2. Check recurring minute/hour intervals: "every 15 mins", "every 4 hours", "hourly"
  const everyMinMatch = working.match(
    /\b(?:every\s+)?(\d{1,4})\s*(?:m|min|mins|minute|minutes)\b/i
  );
  const everyHourMatch = working.match(
    /\b(?:every\s+)?(\d{1,3})\s*(?:h|hr|hrs|hour|hours)\b/i
  );

  if (!alarmTime && everyMinMatch) {
    intervalType = 'minutes';
    intervalValue = Math.min(Math.max(Number(everyMinMatch[1]), 1), 1440);
    working = working.replace(everyMinMatch[0], ' ');
  } else if (!alarmTime && everyHourMatch) {
    intervalType = 'hours';
    intervalValue = Math.min(Math.max(Number(everyHourMatch[1]), 1), 168);
    working = working.replace(everyHourMatch[0], ' ');
  } else if (!alarmTime && /\bhourly\b/i.test(working)) {
    intervalType = 'hours';
    intervalValue = 1;
    working = working.replace(/\bhourly\b/i, ' ');
  }

  // 3. Check 12-hour time with AM/PM: "10:30 pm", "9.15am", "9pm", "11 am"
  if (!alarmTime) {
    const ampmColon = working.match(/\b(1[0-2]|0?[1-9])[:.]([0-5]\d)\s*(am|pm)\b/i);
    if (ampmColon) {
      let hr = Number(ampmColon[1]);
      const mn = Number(ampmColon[2]);
      const mer = ampmColon[3].toLowerCase();
      if (mer === 'pm' && hr < 12) hr += 12;
      if (mer === 'am' && hr === 12) hr = 0;
      alarmTime = `${pad2(hr)}:${pad2(mn)}`;
      working = working.replace(ampmColon[0], ' ');
    } else {
      const ampmHourOnly = working.match(/\b(1[0-2]|0?[1-9])\s*(am|pm)\b/i);
      if (ampmHourOnly) {
        let hr = Number(ampmHourOnly[1]);
        const mer = ampmHourOnly[2].toLowerCase();
        if (mer === 'pm' && hr < 12) hr += 12;
        if (mer === 'am' && hr === 12) hr = 0;
        alarmTime = `${pad2(hr)}:00`;
        working = working.replace(ampmHourOnly[0], ' ');
      }
    }
  }

  // 4. Check 24-hour HH:MM time: "09:30", "22:45", "8:00"
  if (!alarmTime) {
    const hhmmMatch = working.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
    if (hhmmMatch) {
      const hr = Number(hhmmMatch[1]);
      const mn = Number(hhmmMatch[2]);
      alarmTime = `${pad2(hr)}:${pad2(mn)}`;
      working = working.replace(hhmmMatch[0], ' ');
    }
  }

  // 5. Check weekday names for weekly alarms
  for (const w of WEEKDAY_ALIASES) {
    if (w.pattern.test(working)) {
      dayOfWeek = w.day;
      working = working.replace(w.pattern, ' ');
      break;
    }
  }

  if (alarmTime && !intervalType) {
    intervalType = dayOfWeek !== null ? 'weekly' : 'daily';
  } else if (!alarmTime && dayOfWeek !== null && !intervalType) {
    intervalType = 'weekly';
    alarmTime = '09:00';
  }

  // 6. Check repeat count: "10 times", "5 runs", "12x", "repeat 8"
  const repeatAfter = working.match(/\b(\d{1,4})\s*(?:times|time|runs|run|repeats|x)\b/i);
  const repeatBefore = working.match(/\b(?:repeat|for)\s+(\d{1,4})\b/i);
  if (repeatAfter) {
    maxRuns = Math.min(Math.max(Number(repeatAfter[1]), 1), 10000);
    working = working.replace(repeatAfter[0], ' ');
  } else if (repeatBefore) {
    maxRuns = Math.min(Math.max(Number(repeatBefore[1]), 1), 10000);
    working = working.replace(repeatBefore[0], ' ');
  }

  // 7. Detect cryptocurrency ticker or full name
  let detectedBase: string | null = null;
  const rawTokens = working
    .toUpperCase()
    .replace(/[^A-Z0-9/$.,\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  for (const tok of rawTokens) {
    const cleaned = tok.replace(/\/USDT$/, '').replace(/USDT$/, '');
    if (!cleaned || cleaned === 'USD' || cleaned === 'USDT') continue;
    if (COIN_ALIASES[cleaned] && validBaseAssets.has(COIN_ALIASES[cleaned])) {
      detectedBase = COIN_ALIASES[cleaned];
      break;
    }
    if (/^[A-Z0-9]{2,10}$/.test(cleaned) && !/^\d+$/.test(cleaned) && validBaseAssets.has(cleaned)) {
      detectedBase = cleaned;
      break;
    }
  }

  // 8. Detect USDT investment amount
  let amountUsdt: number | null = null;
  const explicitUsd =
    working.match(/\$\s*(\d+(?:\.\d+)?)/) ??
    working.match(/\b(\d+(?:\.\d+)?)\s*(?:\$|usdt|usd|dollars?)\b/i);

  if (explicitUsd) {
    const parsed = Number(explicitUsd[1]);
    if (Number.isFinite(parsed) && parsed >= 1) {
      amountUsdt = parsed;
    }
  } else {
    // Look for a remaining standalone number (e.g. "BTC 50 09:30" -> 50)
    const standaloneNums = working.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
    for (const numStr of standaloneNums) {
      const val = Number(numStr);
      if (Number.isFinite(val) && val >= 1 && val <= 1_000_000) {
        amountUsdt = val;
        break;
      }
    }
  }

  // Must have at least a schedule (time or interval) OR explicit /set with coin + amount
  if (!intervalType && !(isExplicitSetCmd && detectedBase && amountUsdt)) {
    return null;
  }

  const finalIntervalType: IntervalType = intervalType ?? 'daily';
  const finalAlarmTime =
    finalIntervalType === 'daily' || finalIntervalType === 'weekly'
      ? alarmTime ?? '09:00'
      : null;

  // Decide whether to update an existing alarm's time vs create a new alarm
  const mode: 'create' | 'update_time' =
    isExplicitTimeCmd || (amountUsdt === null && !isExplicitSetCmd)
      ? 'update_time'
      : 'create';

  return {
    mode,
    baseAsset: detectedBase,
    symbol: detectedBase ? `${detectedBase}USDT` : null,
    amountUsdt,
    intervalType: finalIntervalType,
    intervalValue,
    alarmTime: finalAlarmTime,
    dayOfWeek: finalIntervalType === 'weekly' ? dayOfWeek ?? 1 : null,
    maxRuns,
    requireApproval,
  };
}
