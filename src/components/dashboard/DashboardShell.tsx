'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  Bell,
  BellRing,
  CheckCircle2,
  Clock,
  Coins,
  KeyRound,
  Loader2,
  LogOut,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wallet,
  XCircle,
  Zap,
} from 'lucide-react';
import { AlarmCreatorModal } from '@/components/dashboard/AlarmCreatorModal';
import { ConnectionsModal } from '@/components/dashboard/ConnectionsModal';
import { createClient } from '@/lib/supabase/client';
import type {
  DemoHolding,
  InvestmentAlarm,
  InvestmentExecution,
  MarketTicker,
  UserProfile,
} from '@/types/coincue';

interface Props {
  profile: UserProfile;
  alarms: InvestmentAlarm[];
  executions: InvestmentExecution[];
  holdings: DemoHolding[];
  initialMarkets: MarketTicker[];
  totalMarketsCount: number;
  livePrices: Record<string, number>;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatMoney(val: number | string): string {
  const num = Number(val) || 0;
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatCryptoPrice(val: number | string | null): string {
  const num = Number(val) || 0;
  if (num <= 0) return '—';
  if (num >= 100) {
    return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (num >= 1) {
    return `$${num.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  }
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 8 })}`;
}

function describeSchedule(alarm: InvestmentAlarm): string {
  if (alarm.interval_type === 'minutes') {
    return alarm.interval_value === 1
      ? 'Every minute'
      : `Every ${alarm.interval_value} mins`;
  }
  if (alarm.interval_type === 'hours') {
    return alarm.interval_value === 1
      ? 'Every hour'
      : `Every ${alarm.interval_value} hours`;
  }
  if (alarm.interval_type === 'weekly') {
    const day =
      alarm.day_of_week !== null ? WEEKDAY_SHORT[alarm.day_of_week] : 'Weekly';
    return `Every ${day} at ${alarm.alarm_time ?? '09:00'}`;
  }
  return `Daily at ${alarm.alarm_time ?? '09:00'}`;
}

export function DashboardShell({
  profile,
  alarms,
  executions,
  holdings,
  initialMarkets,
  totalMarketsCount,
  livePrices,
}: Props) {
  const router = useRouter();
  const [isRefreshing, startTransition] = useTransition();

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [activeBottomTab, setActiveBottomTab] = useState<'holdings' | 'history'>('holdings');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [nowMs, setNowMs] = useState<number | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const immediate = setTimeout(tick, 0);
    const interval = setInterval(tick, 15_000);
    return () => {
      clearTimeout(immediate);
      clearInterval(interval);
    };
  }, []);

  // Auto-sync Web Dashboard whenever alarms or approvals are updated from Telegram
  useEffect(() => {
    const supabase = createClient();
    const triggerRefresh = () => {
      startTransition(() => {
        router.refresh();
      });
    };

    const channel = supabase
      .channel(`coincue-live-${profile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'investment_alarms',
          filter: `user_id=eq.${profile.id}`,
        },
        triggerRefresh
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'investment_executions',
          filter: `user_id=eq.${profile.id}`,
        },
        triggerRefresh
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${profile.id}`,
        },
        triggerRefresh
      )
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    // Visibility-aware fallback sync in case network blocks WebSockets
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') {
        triggerRefresh();
      }
    }, 10_000);

    return () => {
      clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [profile.id, router]);

  function refreshDashboard() {
    startTransition(() => {
      router.refresh();
    });
  }

  // Compute live portfolio metrics
  const pendingApprovals = executions.filter(
    (e) =>
      e.status === 'awaiting_approval' &&
      (!e.expires_at || nowMs === null || new Date(e.expires_at).getTime() > nowMs)
  );

  let holdingsCostBasis = 0;
  let holdingsMarketValue = 0;
  for (const h of holdings) {
    const qty = Number(h.quantity) || 0;
    const cost = Number(h.total_invested_usdt) || 0;
    const livePx = livePrices[h.symbol] ?? (Number(h.avg_buy_price) || 0);
    holdingsCostBasis += cost;
    holdingsMarketValue += qty * livePx;
  }

  const unrealizedPnl = holdingsMarketValue - holdingsCostBasis;
  const unrealizedPnlPct =
    holdingsCostBasis > 0 ? (unrealizedPnl / holdingsCostBasis) * 100 : 0;

  const activeAlarmsCount = alarms.filter((a) => a.is_active && a.status === 'active').length;
  const completedTradesCount = executions.filter((e) => e.status === 'completed').length;

  async function handleTriggerNow(alarm: InvestmentAlarm) {
    setToast(null);
    setBusyKey(`trigger-${alarm.id}`);
    try {
      const res = await fetch(`/api/alarms/${alarm.id}/trigger`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setToast({ type: 'error', message: data.error ?? 'Failed to ring alarm' });
        return;
      }

      if (data.result?.mode === 'approval_sent') {
        setToast({
          type: 'success',
          message: data.result.telegramNotified
            ? `Alarm rang! Sent approval prompt to Telegram & opened your live approval card below.`
            : `Alarm rang! Review and Allow or Skip the live quote below.`,
        });
      } else {
        setToast({
          type: 'success',
          message: `Full-Auto alarm executed $${formatMoney(alarm.amount_usdt)} ${alarm.base_asset} buy!`,
        });
      }
      refreshDashboard();
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to trigger alarm',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDecision(publicToken: string, action: 'approve' | 'skip') {
    setToast(null);
    setBusyKey(`decision-${publicToken}-${action}`);
    try {
      const res = await fetch(`/api/executions/${publicToken}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setToast({ type: 'error', message: data.error ?? 'Execution failed' });
        refreshDashboard();
        return;
      }

      setToast({
        type: 'success',
        message: data.result?.message ?? 'Decision processed!',
      });
      refreshDashboard();
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Decision request failed',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleActive(alarm: InvestmentAlarm) {
    setBusyKey(`toggle-${alarm.id}`);
    try {
      const res = await fetch(`/api/alarms/${alarm.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !alarm.is_active }),
      });
      const data = await res.json();
      if (!res.ok) {
        setToast({ type: 'error', message: data.error ?? 'Update failed' });
      } else {
        refreshDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleApprovalMode(alarm: InvestmentAlarm) {
    setBusyKey(`mode-${alarm.id}`);
    try {
      const res = await fetch(`/api/alarms/${alarm.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requireApproval: !alarm.require_approval }),
      });
      if (res.ok) {
        setToast({
          type: 'success',
          message: !alarm.require_approval
            ? `Switched "${alarm.name}" to Ask Permission First.`
            : `Switched "${alarm.name}" to Full Auto-Invest.`,
        });
        refreshDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteAlarm(alarm: InvestmentAlarm) {
    setBusyKey(`del-${alarm.id}`);
    try {
      const res = await fetch(`/api/alarms/${alarm.id}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setToast({ type: 'success', message: `Deleted alarm "${alarm.name}".` });
        refreshDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-slate-800/80 bg-[#060913]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-emerald-400 to-cyan-500 flex items-center justify-center shadow-lg shadow-emerald-500/20">
              <BellRing className="h-5 w-5 text-slate-950 stroke-[2.4]" />
            </div>
            <div>
              <span className="font-bold text-lg tracking-tight text-white">
                CoinCue
              </span>
              <span className="hidden sm:inline-block ml-2 text-[11px] text-slate-400">
                {profile.email}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Connection Pills */}
            <button
              type="button"
              onClick={() => setConnectionsOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 transition-colors"
            >
              <Send
                className={`h-3.5 w-3.5 ${
                  profile.telegram_chat_id ? 'text-sky-400' : 'text-slate-500'
                }`}
              />
              <span className="hidden md:inline">
                {profile.telegram_chat_id
                  ? profile.telegram_username
                    ? `@${profile.telegram_username}`
                    : 'Telegram Linked'
                  : 'Link Telegram'}
              </span>
              <span className="text-slate-700">|</span>
              <KeyRound
                className={`h-3.5 w-3.5 ${
                  profile.binance_connected ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span>
                {profile.binance_connected ? 'Binance Live' : 'Demo Mode'}
              </span>
              <Settings2 className="h-3.5 w-3.5 text-slate-400 ml-0.5" />
            </button>

            <button
              type="button"
              onClick={refreshDashboard}
              title="Refresh live prices"
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300"
            >
              <RefreshCw
                className={`h-4 w-4 ${isRefreshing ? 'animate-spin text-emerald-400' : ''}`}
              />
            </button>

            <form action="/auth/signout" method="post">
              <button
                type="submit"
                title="Sign out"
                className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </form>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-8 flex-1">
        {/* Toast Feedback */}
        {toast ? (
          <div
            className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm ${
              toast.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {toast.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {/* LIVE PENDING APPROVAL BANNER ("Ask Permission Before Investing") */}
        {pendingApprovals.length > 0 ? (
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
              <BellRing className="h-4 w-4 animate-bounce text-amber-400" />
              Awaiting Your Permission to Invest ({pendingApprovals.length})
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {pendingApprovals.map((item) => {
                const livePx =
                  livePrices[item.symbol] ?? (Number(item.quoted_price) || 0);
                const amt = Number(item.amount_usdt) || 0;
                const estCoins = livePx > 0 ? amt / livePx : 0;
                const approving = busyKey === `decision-${item.public_token}-approve`;
                const skipping = busyKey === `decision-${item.public_token}-skip`;

                return (
                  <div
                    key={item.public_token}
                    className="rounded-2xl bg-gradient-to-br from-emerald-950/60 via-slate-900 to-slate-900 border border-emerald-500/40 p-5 shadow-xl shadow-emerald-950/30 space-y-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          {item.trading_mode === 'live'
                            ? '🟢 Live Binance Spot'
                            : '🧪 Demo Paper Wallet'}
                        </span>
                        <h3 className="text-base font-bold text-white mt-2">
                          {item.alarm_name} — Buy ${formatMoney(amt)} of{' '}
                          {item.base_asset}?
                        </h3>
                      </div>
                      <span className="text-xs font-mono text-slate-300 bg-slate-950/80 border border-slate-800 px-2.5 py-1 rounded-lg">
                        {item.max_runs_snapshot
                          ? `Run #${item.run_number}/${item.max_runs_snapshot}`
                          : `Run #${item.run_number}`}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-950/90 border border-slate-800/80 p-3 font-mono text-xs">
                      <div>
                        <p className="text-[10px] text-slate-500">AMOUNT</p>
                        <p className="text-white font-semibold">${formatMoney(amt)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-500">LIVE PRICE</p>
                        <p className="text-slate-200">{formatCryptoPrice(livePx)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-500">EST. RECEIVE</p>
                        <p className="text-cyan-300">
                          {estCoins > 0
                            ? `~${estCoins.toFixed(5)} ${item.base_asset}`
                            : '—'}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={approving || skipping}
                        onClick={() => handleDecision(item.public_token, 'approve')}
                        className="py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                      >
                        {approving ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4" />
                        )}
                        Allow &amp; Invest ${formatMoney(amt)}
                      </button>

                      <button
                        type="button"
                        disabled={approving || skipping}
                        onClick={() => handleDecision(item.public_token, 'skip')}
                        className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors"
                      >
                        {skipping ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <XCircle className="h-4 w-4 text-slate-400" />
                        )}
                        Skip This Run
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Executive KPI Cards */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl bg-slate-900/70 border border-slate-800/90 p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Demo USDT Cash</span>
              <Wallet className="h-4 w-4 text-amber-400" />
            </div>
            <p className="text-xl sm:text-2xl font-bold font-mono text-white">
              ${formatMoney(profile.demo_balance_usdt)}
            </p>
            <p className="text-[11px] text-slate-500">
              Risk-free virtual Spot balance
            </p>
          </div>

          <div className="rounded-2xl bg-slate-900/70 border border-slate-800/90 p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Accumulated Crypto</span>
              <Coins className="h-4 w-4 text-emerald-400" />
            </div>
            <p className="text-xl sm:text-2xl font-bold font-mono text-white">
              ${formatMoney(holdingsMarketValue)}
            </p>
            <p
              className={`text-[11px] font-mono ${
                unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {holdingsCostBasis > 0
                ? `${unrealizedPnl >= 0 ? '+' : ''}$${formatMoney(unrealizedPnl)} (${unrealizedPnlPct.toFixed(2)}%)`
                : 'No holdings yet'}
            </p>
          </div>

          <div className="rounded-2xl bg-slate-900/70 border border-slate-800/90 p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Alarms</span>
              <Bell className="h-4 w-4 text-cyan-400" />
            </div>
            <p className="text-xl sm:text-2xl font-bold font-mono text-white">
              {activeAlarmsCount}
              <span className="text-sm text-slate-500 font-normal">
                {' '}
                / {alarms.length}
              </span>
            </p>
            <p className="text-[11px] text-slate-500">
              Scheduled investment cues
            </p>
          </div>

          <div className="rounded-2xl bg-slate-900/70 border border-slate-800/90 p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Completed Buys</span>
              <Activity className="h-4 w-4 text-purple-400" />
            </div>
            <p className="text-xl sm:text-2xl font-bold font-mono text-white">
              {completedTradesCount}
            </p>
            <p className="text-[11px] text-slate-500">
              Total executed investments
            </p>
          </div>
        </section>

        {/* Active Investment Alarms Section */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-lg font-bold text-white">
                  Your Investment Alarms
                </h2>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-medium text-emerald-300">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      realtimeConnected
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-cyan-400'
                    }`}
                  />
                  Live Telegram Sync
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Set here or just type any time in @coinnnnnnnBot on Telegram (e.g. &quot;10:30 PM&quot; or &quot;SOL 50 9:30 AM&quot;) — updates automatically!
              </p>
            </div>

            <button
              type="button"
              onClick={() => setCreatorOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs sm:text-sm transition-colors shadow-lg shadow-emerald-500/20"
            >
              <Plus className="h-4 w-4 stroke-[2.5]" />
              New Investment Alarm
            </button>
          </div>

          {alarms.length === 0 ? (
            <div className="rounded-2xl bg-slate-900/50 border border-dashed border-slate-800 p-10 text-center space-y-4">
              <div className="h-12 w-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto">
                <Sparkles className="h-6 w-6 text-emerald-400" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="font-bold text-white text-base">
                  Create your first crypto investment alarm
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Pick any Binance coin (like BTC, ETH, or SOL), choose how much money and how many times to invest, and test the 1-tap approval flow immediately with your $10,000 Demo Wallet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreatorOpen(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs sm:text-sm"
              >
                <Plus className="h-4 w-4" />
                Create First Alarm
              </button>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {alarms.map((alarm) => {
                const livePx = livePrices[alarm.symbol] ?? 0;
                const progressPct =
                  alarm.max_runs && alarm.max_runs > 0
                    ? Math.min(100, (alarm.completed_runs / alarm.max_runs) * 100)
                    : null;
                const isCompleted = alarm.status === 'completed';

                return (
                  <div
                    key={alarm.id}
                    className={`rounded-2xl border p-5 space-y-4 transition-colors ${
                      alarm.is_active
                        ? 'bg-slate-900/80 border-slate-800'
                        : 'bg-slate-900/40 border-slate-800/60 opacity-80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-sm text-white">
                            {alarm.base_asset}/USDT
                          </span>
                          {livePx > 0 ? (
                            <span className="text-xs font-mono text-slate-400">
                              ({formatCryptoPrice(livePx)})
                            </span>
                          ) : null}
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                              alarm.trading_mode === 'live'
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {alarm.trading_mode === 'live' ? 'Live Binance' : 'Demo'}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                              isCompleted
                                ? 'bg-purple-500/10 text-purple-300 border-purple-500/30'
                                : alarm.is_active
                                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {isCompleted
                              ? 'Completed'
                              : alarm.is_active
                                ? 'Active'
                                : 'Paused'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400">{alarm.name}</p>
                      </div>

                      <div className="text-right font-mono">
                        <p className="text-base font-bold text-white">
                          ${formatMoney(alarm.amount_usdt)}
                        </p>
                        <p className="text-[11px] text-slate-400">per run</p>
                      </div>
                    </div>

                    {/* Schedule & Progress */}
                    <div className="rounded-xl bg-slate-950/90 border border-slate-800/80 p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between text-slate-300">
                        <span className="inline-flex items-center gap-1.5 text-slate-400">
                          <Clock className="h-3.5 w-3.5 text-cyan-400" />
                          {describeSchedule(alarm)}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {isCompleted
                            ? 'Finished all runs'
                            : `Next: ${new Date(alarm.next_run_at).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}`}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400">Investments completed</span>
                        <span className="font-mono text-white font-semibold">
                          {alarm.max_runs
                            ? `${alarm.completed_runs} / ${alarm.max_runs} runs`
                            : `${alarm.completed_runs} runs (Continuous)`}
                        </span>
                      </div>

                      {progressPct !== null ? (
                        <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      ) : null}
                    </div>

                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busyKey === `mode-${alarm.id}` || isCompleted}
                        onClick={() => handleToggleApprovalMode(alarm)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300 transition-colors"
                      >
                        {alarm.require_approval ? (
                          <>
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                            Ask Before Buying
                          </>
                        ) : (
                          <>
                            <Zap className="h-3.5 w-3.5 text-cyan-400" />
                            Full Auto
                          </>
                        )}
                      </button>

                      <div className="flex items-center gap-1.5">
                        {!isCompleted ? (
                          <button
                            type="button"
                            disabled={busyKey === `trigger-${alarm.id}`}
                            onClick={() => handleTriggerNow(alarm)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition-colors"
                          >
                            {busyKey === `trigger-${alarm.id}` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <BellRing className="h-3.5 w-3.5" />
                            )}
                            Test Ring Now
                          </button>
                        ) : null}

                        {!isCompleted ? (
                          <button
                            type="button"
                            disabled={busyKey === `toggle-${alarm.id}`}
                            onClick={() => handleToggleActive(alarm)}
                            title={alarm.is_active ? 'Pause alarm' : 'Resume alarm'}
                            className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300"
                          >
                            {alarm.is_active ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5 text-emerald-400" />
                            )}
                          </button>
                        ) : null}

                        <button
                          type="button"
                          disabled={busyKey === `del-${alarm.id}`}
                          onClick={() => handleDeleteAlarm(alarm)}
                          title="Delete alarm"
                          className="p-1.5 rounded-lg bg-slate-950 hover:bg-rose-500/20 border border-slate-800 text-slate-400 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Bottom Tabs: Portfolio Holdings & Execution Log */}
        <section className="space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-800">
            <button
              type="button"
              onClick={() => setActiveBottomTab('holdings')}
              className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
                activeBottomTab === 'holdings'
                  ? 'border-emerald-400 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Accumulated Portfolio ({holdings.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveBottomTab('history')}
              className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
                activeBottomTab === 'history'
                  ? 'border-emerald-400 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Approval &amp; Trade History ({executions.length})
            </button>
          </div>

          {activeBottomTab === 'holdings' ? (
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-x-auto">
              {holdings.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No crypto accumulated yet. Create an alarm and click{' '}
                  <strong className="text-slate-200">Test Ring Now</strong> to approve your first buy!
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/70 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Asset</th>
                      <th className="px-4 py-3">Quantity Held</th>
                      <th className="px-4 py-3">Avg Buy Price</th>
                      <th className="px-4 py-3">Live Price</th>
                      <th className="px-4 py-3">Invested</th>
                      <th className="px-4 py-3 text-right">Market Value &amp; P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono">
                    {holdings.map((h) => {
                      const qty = Number(h.quantity) || 0;
                      const avg = Number(h.avg_buy_price) || 0;
                      const invested = Number(h.total_invested_usdt) || 0;
                      const live = livePrices[h.symbol] ?? avg;
                      const val = qty * live;
                      const pnl = val - invested;
                      const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;

                      return (
                        <tr key={h.id} className="hover:bg-slate-900/90">
                          <td className="px-4 py-3.5 font-sans font-bold text-white">
                            {h.base_asset}
                            <span className="text-slate-500 font-normal">/USDT</span>
                          </td>
                          <td className="px-4 py-3.5 text-slate-200">
                            {qty.toFixed(6)} {h.base_asset}
                          </td>
                          <td className="px-4 py-3.5 text-slate-300">
                            {formatCryptoPrice(avg)}
                          </td>
                          <td className="px-4 py-3.5 text-slate-200">
                            {formatCryptoPrice(live)}
                          </td>
                          <td className="px-4 py-3.5 text-slate-300">
                            ${formatMoney(invested)}
                          </td>
                          <td className="px-4 py-3.5 text-right">
                            <div className="text-white font-semibold">
                              ${formatMoney(val)}
                            </div>
                            <div
                              className={`text-[11px] ${
                                pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {pnl >= 0 ? '+' : ''}${formatMoney(pnl)} (
                              {pnlPct.toFixed(2)}%)
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-x-auto">
              {executions.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No alarm notifications or executed investments yet.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/70 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Time</th>
                      <th className="px-4 py-3">Alarm &amp; Asset</th>
                      <th className="px-4 py-3">Amount</th>
                      <th className="px-4 py-3">Fill / Quote</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Source / Order</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {executions.map((ex) => (
                      <tr key={ex.id} className="hover:bg-slate-900/90">
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                          {new Date(ex.triggered_at).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">
                            {ex.base_asset}/USDT{' '}
                            <span className="text-[11px] font-normal text-slate-400">
                              ({ex.alarm_name})
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Run #{ex.run_number}
                            {ex.max_runs_snapshot ? `/${ex.max_runs_snapshot}` : ''} •{' '}
                            {ex.trading_mode === 'live' ? 'Live' : 'Demo'}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-white">
                          ${formatMoney(ex.amount_usdt)}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">
                          {ex.executed_quantity ? (
                            <div>
                              <span className="text-emerald-300">
                                +{Number(ex.executed_quantity).toFixed(6)} {ex.base_asset}
                              </span>
                              <div className="text-[11px] text-slate-500">
                                @ {formatCryptoPrice(ex.executed_price)}
                              </div>
                            </div>
                          ) : (
                            formatCryptoPrice(ex.quoted_price)
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${
                              ex.status === 'completed'
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : ex.status === 'awaiting_approval'
                                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                  : ex.status === 'failed'
                                    ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                    : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {ex.status.replace('_', ' ')}
                          </span>
                          {ex.error_message ? (
                            <p className="text-[11px] text-rose-400 mt-1 max-w-xs">
                              {ex.error_message}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-[11px] text-slate-400">
                          <div>{ex.decision_source ?? 'pending'}</div>
                          {ex.exchange_order_id ? (
                            <div className="text-slate-500">{ex.exchange_order_id}</div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </section>
      </main>

      <AlarmCreatorModal
        open={creatorOpen}
        onClose={() => setCreatorOpen(false)}
        onCreated={() => {
          setToast({
            type: 'success',
            message:
              'Investment alarm activated! Click "Test Ring Now" on the card anytime to test the live notification & approval flow.',
          });
          refreshDashboard();
        }}
        initialMarkets={initialMarkets}
        totalMarketsCount={totalMarketsCount}
        binanceConnected={profile.binance_connected}
        userTimezone={profile.timezone}
      />

      <ConnectionsModal
        open={connectionsOpen}
        onClose={() => setConnectionsOpen(false)}
        onUpdated={refreshDashboard}
        profile={profile}
      />
    </div>
  );
}
