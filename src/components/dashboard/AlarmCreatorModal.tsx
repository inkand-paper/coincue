'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BellRing,
  Check,
  Clock,
  Loader2,
  Repeat,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import type { IntervalType, MarketTicker, TradingMode } from '@/types/coincue';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  initialMarkets: MarketTicker[];
  totalMarketsCount: number;
  binanceConnected: boolean;
  userTimezone: string;
}

const QUICK_AMOUNTS = [10, 25, 50, 100, 250, 500];
const QUICK_COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'SUIUSDT', 'ADAUSDT'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatUsdPrice(price: number): string {
  if (price >= 100) {
    return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (price >= 1) {
    return price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  }
  return price.toLocaleString('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 8 });
}

export function AlarmCreatorModal({
  open,
  onClose,
  onCreated,
  initialMarkets,
  totalMarketsCount,
  binanceConnected,
  userTimezone,
}: Props) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchedMarkets, setSearchedMarkets] = useState<MarketTicker[]>(initialMarkets);
  const [searching, setSearching] = useState(false);

  const [selectedSymbol, setSelectedSymbol] = useState<string>(
    initialMarkets[0]?.symbol ?? 'BTCUSDT'
  );
  const [alarmName, setAlarmName] = useState('');
  const [amountUsdt, setAmountUsdt] = useState<string>('50');
  const [tradingMode, setTradingMode] = useState<TradingMode>('demo');

  const [requireApproval, setRequireApproval] = useState<boolean>(true);
  const [approvalExpiryMinutes, setApprovalExpiryMinutes] = useState<number>(15);

  const [intervalType, setIntervalType] = useState<IntervalType>('daily');
  const [intervalValue, setIntervalValue] = useState<string>('1');
  const [alarmTime, setAlarmTime] = useState<string>('09:30');
  const [dayOfWeek, setDayOfWeek] = useState<number>(1);

  const [repeatMode, setRepeatMode] = useState<'fixed' | 'continuous'>('fixed');
  const [maxRuns, setMaxRuns] = useState<string>('10');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const q = searchQuery.trim();
    if (!q) return;

    const handle = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/markets?q=${encodeURIComponent(q)}&limit=60`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.markets)) {
            setSearchedMarkets(data.markets);
          }
        }
      } catch {
        // Keep current list on transient network error
      } finally {
        setSearching(false);
      }
    }, 200);

    return () => clearTimeout(handle);
  }, [searchQuery, open]);

  const markets = searchQuery.trim() ? searchedMarkets : initialMarkets;

  const selectedMarket = useMemo(() => {
    return (
      markets.find((m) => m.symbol === selectedSymbol) ??
      initialMarkets.find((m) => m.symbol === selectedSymbol) ??
      initialMarkets[0]
    );
  }, [markets, initialMarkets, selectedSymbol]);

  if (!open) return null;

  const numericAmount = Number(amountUsdt) || 0;
  const numericMaxRuns = repeatMode === 'fixed' ? Math.max(Number(maxRuns) || 1, 1) : null;
  const estimatedCoins =
    selectedMarket && selectedMarket.lastPrice > 0
      ? numericAmount / selectedMarket.lastPrice
      : 0;
  const totalCommittedBudget =
    numericMaxRuns !== null ? numericAmount * numericMaxRuns : null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMarket) return;
    setError(null);
    setSubmitting(true);

    try {
      const detectedTz =
        Intl.DateTimeFormat().resolvedOptions().timeZone || userTimezone || 'Asia/Dhaka';

      const res = await fetch('/api/alarms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name:
            alarmName.trim() ||
            `${selectedMarket.baseAsset} ${requireApproval ? 'Smart Cue' : 'Auto-Invest'}`,
          symbol: selectedMarket.symbol,
          amountUsdt: numericAmount,
          tradingMode,
          requireApproval,
          approvalExpiryMinutes,
          intervalType,
          intervalValue:
            intervalType === 'daily' || intervalType === 'weekly'
              ? 1
              : Math.max(Number(intervalValue) || 1, 1),
          alarmTime:
            intervalType === 'daily' || intervalType === 'weekly' ? alarmTime : null,
          dayOfWeek: intervalType === 'weekly' ? dayOfWeek : null,
          timezone: detectedTz,
          maxRuns: repeatMode === 'fixed' ? numericMaxRuns : null,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Failed to create investment alarm.');
        return;
      }

      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save alarm.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-2xl bg-[#0b1020] border border-slate-800 shadow-2xl my-auto overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <BellRing className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <h2 className="font-bold text-white text-base">
                Create Crypto Investment Alarm
              </h2>
              <p className="text-xs text-slate-400">
                Search across {totalMarketsCount || '400+'}+ live Binance Spot cryptocurrencies
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-6 overflow-y-auto">
          {error ? (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3.5 flex items-start gap-2.5 text-xs text-rose-200">
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          ) : null}

          {/* 1. Coin Picker */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                1. Choose Any Cryptocurrency
              </label>
              {selectedMarket ? (
                <span className="text-xs font-mono text-emerald-400">
                  Selected: {selectedMarket.baseAsset}/USDT (${formatUsdPrice(selectedMarket.lastPrice)})
                </span>
              ) : null}
            </div>

            {/* Quick Coins */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_COINS.map((sym) => {
                const base = sym.replace(/USDT$/, '');
                const active = selectedSymbol === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setSelectedSymbol(sym)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {base}
                  </button>
                );
              })}
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any Binance coin (e.g. BTC, SOL, AVAX, PEPE, LINK, NEAR)..."
                className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
              {searching ? (
                <Loader2 className="h-4 w-4 text-emerald-400 animate-spin absolute right-3.5 top-1/2 -translate-y-1/2" />
              ) : null}
            </div>

            {/* Scrollable Live Market List */}
            <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/90 divide-y divide-slate-800/70">
              {markets.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">
                  No matching USDT spot coin found on Binance.
                </div>
              ) : (
                markets.slice(0, 40).map((m) => {
                  const isSelected = m.symbol === selectedSymbol;
                  const isUp = m.priceChangePercent24h >= 0;
                  return (
                    <button
                      key={m.symbol}
                      type="button"
                      onClick={() => setSelectedSymbol(m.symbol)}
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between text-left transition-colors ${
                        isSelected
                          ? 'bg-emerald-500/10'
                          : 'hover:bg-slate-900/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <div
                          className={`h-6 w-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                            isSelected
                              ? 'bg-emerald-500 text-slate-950'
                              : 'bg-slate-800 text-slate-200'
                          }`}
                        >
                          {isSelected ? <Check className="h-3.5 w-3.5" /> : m.baseAsset.slice(0, 3)}
                        </div>
                        <div>
                          <span className="text-xs font-bold text-white">
                            {m.baseAsset}
                          </span>
                          <span className="text-[11px] text-slate-500">/USDT</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 font-mono text-xs">
                        <span className="text-slate-200">
                          ${formatUsdPrice(m.lastPrice)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-0.5 text-[11px] w-16 justify-end ${
                            isUp ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isUp ? (
                            <TrendingUp className="h-3 w-3" />
                          ) : (
                            <TrendingDown className="h-3 w-3" />
                          )}
                          {isUp ? '+' : ''}
                          {m.priceChangePercent24h.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 2. Amount & Wallet Mode */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                2. Amount Per Investment (USDT)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-mono text-sm">
                  $
                </span>
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={amountUsdt}
                  onChange={(e) => setAmountUsdt(e.target.value)}
                  className="w-full pl-8 pr-14 py-2.5 rounded-xl bg-slate-950 border border-slate-800 font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-400">
                  USDT
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountUsdt(String(amt))}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono border transition-colors ${
                      Number(amountUsdt) === amt
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
              {selectedMarket && estimatedCoins > 0 ? (
                <p className="text-[11px] font-mono text-cyan-300">
                  ≈ {estimatedCoins.toFixed(6)} {selectedMarket.baseAsset} per run at live price
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Execution Account
              </label>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setTradingMode('demo')}
                  className={`p-2.5 rounded-xl border text-left transition-colors ${
                    tradingMode === 'demo'
                      ? 'bg-amber-500/10 border-amber-500/50 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center justify-between">
                    <span>🧪 Demo Paper Wallet</span>
                    {tradingMode === 'demo' ? (
                      <span className="text-[10px] text-amber-300">Selected</span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Virtual $10,000 USDT • Live Binance prices
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTradingMode('live')}
                  className={`p-2.5 rounded-xl border text-left transition-colors ${
                    tradingMode === 'live'
                      ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center justify-between">
                    <span>🟢 Live Binance Spot</span>
                    {!binanceConnected ? (
                      <span className="text-[10px] text-rose-400">Connect key first</span>
                    ) : tradingMode === 'live' ? (
                      <span className="text-[10px] text-emerald-300">Selected</span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Real Spot Market Buy via encrypted API key
                  </p>
                </button>
              </div>
            </div>
          </div>

          {/* 3. Alarm Schedule & How Many Times to Invest */}
          <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
            <div className="space-y-2.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-cyan-400" />
                3. Alarm Timing
              </label>

              <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-semibold">
                {(['minutes', 'hours', 'daily', 'weekly'] as IntervalType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setIntervalType(t)}
                    className={`py-1.5 rounded-lg capitalize transition-colors ${
                      intervalType === t
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {intervalType === 'minutes' || intervalType === 'hours' ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400">Every</span>
                  <input
                    type="number"
                    min={1}
                    max={intervalType === 'minutes' ? 1440 : 168}
                    value={intervalValue}
                    onChange={(e) => setIntervalValue(e.target.value)}
                    className="w-24 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
                  />
                  <span className="text-xs text-slate-300">{intervalType}</span>
                </div>
              ) : null}

              {intervalType === 'weekly' ? (
                <select
                  value={dayOfWeek}
                  onChange={(e) => setDayOfWeek(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  {WEEKDAYS.map((day, idx) => (
                    <option key={day} value={idx}>
                      Every {day}
                    </option>
                  ))}
                </select>
              ) : null}

              {intervalType === 'daily' || intervalType === 'weekly' ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400">Alarm time:</span>
                  <input
                    type="time"
                    value={alarmTime}
                    onChange={(e) => setAlarmTime(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              ) : null}
            </div>

            <div className="space-y-2.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                <Repeat className="h-3.5 w-3.5 text-emerald-400" />
                4. How Many Times to Invest
              </label>

              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setRepeatMode('fixed')}
                  className={`py-1.5 rounded-lg transition-colors ${
                    repeatMode === 'fixed'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Set Repeat Count
                </button>
                <button
                  type="button"
                  onClick={() => setRepeatMode('continuous')}
                  className={`py-1.5 rounded-lg transition-colors ${
                    repeatMode === 'continuous'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Continuous (∞)
                </button>
              </div>

              {repeatMode === 'fixed' ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={maxRuns}
                      onChange={(e) => setMaxRuns(e.target.value)}
                      className="w-28 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-xs text-slate-400">total investments</span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400">
                    Total planned budget:{' '}
                    <span className="text-emerald-300 font-semibold">
                      ${(totalCommittedBudget ?? 0).toFixed(2)} USDT
                    </span>
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-400 pt-1">
                  Bot will keep ringing on schedule until you pause or stop it.
                </p>
              )}
            </div>
          </div>

          {/* 4. Notification & Pre-Investment Permission */}
          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              5. Pre-Investment Permission Mode
            </label>

            <div className="grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setRequireApproval(true)}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  requireApproval
                    ? 'bg-emerald-500/10 border-emerald-500/50'
                    : 'bg-slate-950 border-slate-800 opacity-75 hover:opacity-100'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Ask Permission First (Recommended)
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  Sends a notification with live price &amp; asks you to tap{' '}
                  <strong className="text-slate-200">Allow</strong> or{' '}
                  <strong className="text-slate-200">Skip</strong> before spending money.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setRequireApproval(false)}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  !requireApproval
                    ? 'bg-cyan-500/10 border-cyan-500/50'
                    : 'bg-slate-950 border-slate-800 opacity-75 hover:opacity-100'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  <Zap className="h-4 w-4 text-cyan-400" />
                  Full Auto-Invest
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  Buys automatically when the alarm rings and sends an instant trade receipt notification.
                </p>
              </button>
            </div>

            {requireApproval ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-950 border border-slate-800/80 px-3.5 py-2.5 text-xs">
                <span className="text-slate-400">
                  Auto-expire unapproved quote after:
                </span>
                <div className="flex items-center gap-1.5">
                  {[5, 15, 30, 60].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setApprovalExpiryMinutes(mins)}
                      className={`px-2.5 py-1 rounded-lg font-mono text-[11px] border ${
                        approvalExpiryMinutes === mins
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {/* Optional custom label */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-400">
              Alarm Label (Optional)
            </label>
            <input
              type="text"
              value={alarmName}
              onChange={(e) => setAlarmName(e.target.value)}
              placeholder={
                selectedMarket
                  ? `e.g. Morning ${selectedMarket.baseAsset} Builder`
                  : 'e.g. Morning BTC Builder'
              }
              className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs sm:text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Submit Footer */}
          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-semibold transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !selectedMarket}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-semibold text-xs sm:text-sm transition-colors flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving Alarm...
                </>
              ) : (
                <>
                  <BellRing className="h-4 w-4" />
                  Activate Investment Alarm
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
