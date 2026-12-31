import { Suspense } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  Coins,
  Lock,
  Repeat,
  Send,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/server';

async function HeaderAuthActions() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const isSignedIn = Boolean(data?.claims?.sub);

  if (isSignedIn) {
    return (
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition-colors"
      >
        Open Dashboard
        <ArrowRight className="h-4 w-4" />
      </Link>
    );
  }

  return (
    <>
      <Link
        href="/login"
        className="px-3.5 py-2 text-sm font-medium text-slate-300 hover:text-white transition-colors"
      >
        Sign In
      </Link>
      <Link
        href="/login?mode=signup"
        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition-colors shadow-lg shadow-emerald-500/20"
      >
        Start Free
        <ArrowRight className="h-4 w-4" />
      </Link>
    </>
  );
}

async function HeroPrimaryCta() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const isSignedIn = Boolean(data?.claims?.sub);

  return (
    <Link
      href={isSignedIn ? '/dashboard' : '/login?mode=signup'}
      className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm sm:text-base transition-all shadow-lg shadow-emerald-500/20"
    >
      {isSignedIn ? 'Go to Your Dashboard' : 'Try With $10,000 Demo Wallet'}
      <ArrowRight className="h-4 w-4" />
    </Link>
  );
}

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 flex flex-col">
      {/* Navigation */}
      <header className="border-b border-slate-800/80 bg-[#060913]/85 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-emerald-400 to-cyan-500 flex items-center justify-center shadow-lg shadow-emerald-500/20">
              <BellRing className="h-5 w-5 text-slate-950 stroke-[2.4]" />
            </div>
            <div>
              <span className="font-bold text-lg tracking-tight text-white">
                CoinCue
              </span>
              <span className="ml-2 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                Smart DCA
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Suspense
              fallback={
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-sm"
                >
                  Start Free
                  <ArrowRight className="h-4 w-4" />
                </Link>
              }
            >
              <HeaderAuthActions />
            </Suspense>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1">
        <section className="relative overflow-hidden pt-16 pb-20 sm:pt-24 sm:pb-28">
          <div className="absolute inset-0 pointer-events-none">
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[720px] h-[360px] bg-emerald-500/10 blur-[130px] rounded-full" />
          </div>

          <div className="max-w-6xl mx-auto px-4 sm:px-6 relative grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-xs text-slate-300">
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                Built for busy founders &amp; long-term crypto investors
              </div>

              <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.08]">
                Automated crypto investing,{' '}
                <span className="bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-400 bg-clip-text text-transparent">
                  with your final say.
                </span>
              </h1>

              <p className="text-base sm:text-lg text-slate-400 max-w-xl leading-relaxed">
                Set custom investment alarms for{' '}
                <strong className="text-slate-200">any Binance cryptocurrency</strong>—choose
                how much to invest, how often, and how many times to repeat. When an alarm
                rings, approve the live quote in one tap on{' '}
                <strong className="text-slate-200">Telegram</strong> or let it run full-auto.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Suspense
                  fallback={
                    <Link
                      href="/login?mode=signup"
                      className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-sm sm:text-base shadow-lg shadow-emerald-500/20"
                    >
                      Try With $10,000 Demo Wallet
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  }
                >
                  <HeroPrimaryCta />
                </Suspense>
                <div className="flex items-center gap-2 text-xs text-slate-400 px-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                  100% Non-Custodial • Rejects withdrawal-enabled API keys
                </div>
              </div>
            </div>

            {/* Interactive Telegram Notification Preview Card */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 shadow-2xl shadow-black/50 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-full bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
                      <Send className="h-4 w-4 text-sky-400" />
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-white">
                        CoinCue Telegram Alert
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Instant 1-Tap Pre-Investment Prompt
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20">
                    Expires 14:58
                  </span>
                </div>

                <div className="rounded-xl bg-[#090e1c] border border-slate-800/90 p-4 space-y-2.5 font-mono text-xs">
                  <div className="flex items-center justify-between text-slate-400">
                    <span>ALARM</span>
                    <span className="text-slate-100 font-semibold">
                      Morning SOL Accumulator
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>ASSET</span>
                    <span className="text-emerald-400 font-semibold">
                      SOL / USDT
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>AMOUNT</span>
                    <span className="text-white font-semibold">$50.00 USDT</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>LIVE BINANCE PRICE</span>
                    <span className="text-slate-200">$184.20</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>EST. RECEIVE</span>
                    <span className="text-cyan-300">~0.271444 SOL</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400 pt-1 border-t border-slate-800/80">
                    <span>REPEAT PROGRESS</span>
                    <span className="text-slate-200">Run #3 of 10</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="py-2.5 px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-semibold text-center flex items-center justify-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4" />
                    Allow ($50.00)
                  </div>
                  <div className="py-2.5 px-3 rounded-xl bg-slate-800/80 border border-slate-700 text-slate-300 text-xs font-semibold text-center">
                    ✕ Skip This Run
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Feature Grid */}
        <section className="py-16 border-t border-slate-800/70 bg-[#080c19]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="rounded-2xl bg-slate-900/60 border border-slate-800/80 p-5 space-y-2.5">
              <Coins className="h-6 w-6 text-emerald-400" />
              <h3 className="font-semibold text-white text-sm">
                Every Binance Crypto
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Live sync with 400+ Binance Spot USDT pairs—BTC, ETH, SOL, BNB, XRP, SUI, PEPE, and every newly listed coin.
              </p>
            </div>

            <div className="rounded-2xl bg-slate-900/60 border border-slate-800/80 p-5 space-y-2.5">
              <Repeat className="h-6 w-6 text-cyan-400" />
              <h3 className="font-semibold text-white text-sm">
                Alarm-Style Schedules
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Set exact intervals or daily/weekly alarm times, dollar amount per buy, and exact number of repeats before auto-stopping.
              </p>
            </div>

            <div className="rounded-2xl bg-slate-900/60 border border-slate-800/80 p-5 space-y-2.5">
              <Wallet className="h-6 w-6 text-amber-400" />
              <h3 className="font-semibold text-white text-sm">
                $10,000 Demo Paper Wallet
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Test alarms risk-free using real live Binance prices and virtual USDT before switching to live Spot execution.
              </p>
            </div>

            <div className="rounded-2xl bg-slate-900/60 border border-slate-800/80 p-5 space-y-2.5">
              <Lock className="h-6 w-6 text-purple-400" />
              <h3 className="font-semibold text-white text-sm">
                AES-256-GCM Non-Custodial
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Funds stay in your own Binance account. API keys are encrypted at rest and withdrawal-enabled keys are blocked automatically.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
