import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { fetchLivePriceMap, fetchTradableMarkets } from '@/lib/binance/client';
import { createClient } from '@/lib/supabase/server';
import type {
  DemoHolding,
  InvestmentAlarm,
  InvestmentExecution,
  MarketTicker,
  UserProfile,
} from '@/types/coincue';

async function DashboardDataLoader() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;

  if (!claims?.sub) {
    redirect('/login');
  }

  const userId = claims.sub;
  const userEmail = typeof claims.email === 'string' ? claims.email : null;

  const [profileRes, alarmsRes, executionsRes, holdingsRes, marketsRes] =
    await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      supabase
        .from('investment_alarms')
        .select('*')
        .order('created_at', { ascending: false }),
      supabase
        .from('investment_executions')
        .select('*')
        .order('triggered_at', { ascending: false })
        .limit(35),
      supabase
        .from('demo_holdings')
        .select('*')
        .order('total_invested_usdt', { ascending: false }),
      fetchTradableMarkets().catch(() => [] as MarketTicker[]),
    ]);

  let profile = profileRes.data as UserProfile | null;
  if (!profile) {
    const { data: createdProfile } = await supabase
      .from('profiles')
      .upsert({
        id: userId,
        email: userEmail,
        display_name: userEmail ? userEmail.split('@')[0] : 'Investor',
      })
      .select('*')
      .single();
    profile =
      (createdProfile as UserProfile | null) ?? {
        id: userId,
        email: userEmail,
        display_name: 'Investor',
        default_trading_mode: 'demo',
        demo_balance_usdt: 10000,
        binance_connected: false,
        binance_key_masked: null,
        binance_connected_at: null,
        telegram_chat_id: null,
        telegram_username: null,
        telegram_linked_at: null,
        timezone: 'Asia/Dhaka',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
  }

  const alarms = (alarmsRes.data ?? []) as InvestmentAlarm[];
  const executions = (executionsRes.data ?? []) as InvestmentExecution[];
  const holdings = (holdingsRes.data ?? []) as DemoHolding[];

  const livePrices: Record<string, number> = {};
  for (const m of marketsRes) {
    livePrices[m.symbol] = m.lastPrice;
  }

  const missingSymbols = Array.from(
    new Set([
      ...alarms.map((a) => a.symbol),
      ...holdings.map((h) => h.symbol),
      ...executions
        .filter((e) => e.status === 'awaiting_approval')
        .map((e) => e.symbol),
    ])
  ).filter((sym) => !livePrices[sym]);

  if (missingSymbols.length > 0) {
    const extra = await fetchLivePriceMap(missingSymbols).catch(() => ({}));
    Object.assign(livePrices, extra);
  }

  return (
    <DashboardShell
      profile={profile}
      alarms={alarms}
      executions={executions}
      holdings={holdings}
      initialMarkets={marketsRes.slice(0, 80)}
      totalMarketsCount={marketsRes.length}
      livePrices={livePrices}
    />
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#060913] flex items-center justify-center gap-2.5 text-slate-300 text-sm">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
          Loading your CoinCue dashboard &amp; live Binance prices...
        </div>
      }
    >
      <DashboardDataLoader />
    </Suspense>
  );
}
