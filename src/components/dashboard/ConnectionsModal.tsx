'use client';

import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type { UserProfile } from '@/types/coincue';

interface Props {
  open: boolean;
  onClose: () => void;
  onUpdated: () => void;
  profile: UserProfile;
}

export function ConnectionsModal({ open, onClose, onUpdated, profile }: Props) {
  const [tab, setTab] = useState<'telegram' | 'binance' | 'demo'>('telegram');

  // Telegram states
  const [tgLoading, setTgLoading] = useState(false);
  const [tgTokenData, setTgTokenData] = useState<{
    token: string;
    botConfigured: boolean;
    botUsername: string | null;
    deepLink: string | null;
  } | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(false);

  // Binance states
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [binanceLoading, setBinanceLoading] = useState(false);

  // Demo wallet state
  const [resetLoading, setResetLoading] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  if (!open) return null;

  async function generateTelegramLink() {
    setFeedback(null);
    setTgLoading(true);
    try {
      const res = await fetch('/api/settings/telegram', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error ?? 'Failed to create link code' });
        return;
      }
      setTgTokenData(data);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to generate Telegram link',
      });
    } finally {
      setTgLoading(false);
    }
  }

  async function registerTelegramWebhook() {
    setFeedback(null);
    setWebhookLoading(true);
    try {
      const res = await fetch('/api/settings/telegram', { method: 'PUT' });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error ?? 'Webhook registration failed' });
        return;
      }
      setFeedback({
        type: 'success',
        text: `Telegram webhook active for @${data.botUsername}! Now click "Generate 1-Click Link" below.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Webhook setup error',
      });
    } finally {
      setWebhookLoading(false);
    }
  }

  async function unlinkTelegram() {
    setFeedback(null);
    setTgLoading(true);
    try {
      const res = await fetch('/api/settings/telegram', { method: 'DELETE' });
      if (res.ok) {
        setFeedback({ type: 'success', text: 'Telegram account unlinked.' });
        onUpdated();
      }
    } finally {
      setTgLoading(false);
    }
  }

  async function handleConnectBinance(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setBinanceLoading(true);
    try {
      const res = await fetch('/api/settings/binance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, apiSecret }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error ?? 'Binance verification failed' });
        return;
      }
      setApiKey('');
      setApiSecret('');
      setFeedback({
        type: 'success',
        text: `Binance Spot connected (${data.maskedKey})! Verified no withdrawal permissions. Available Spot balance: $${Number(
          data.usdtFreeBalance ?? 0
        ).toFixed(2)} USDT.`,
      });
      onUpdated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Connection failed',
      });
    } finally {
      setBinanceLoading(false);
    }
  }

  async function handleDisconnectBinance() {
    setFeedback(null);
    setBinanceLoading(true);
    try {
      const res = await fetch('/api/settings/binance', { method: 'DELETE' });
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: 'Encrypted Binance credentials deleted and live alarms paused.',
        });
        onUpdated();
      }
    } finally {
      setBinanceLoading(false);
    }
  }

  async function handleResetDemoWallet() {
    setFeedback(null);
    setResetLoading(true);
    try {
      const res = await fetch('/api/settings/demo-wallet/reset', { method: 'POST' });
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: 'Demo Paper Wallet reset to $10,000.00 virtual USDT.',
        });
        onUpdated();
      }
    } finally {
      setResetLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-xl rounded-2xl bg-[#0b1020] border border-slate-800 shadow-2xl overflow-hidden my-auto">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="font-bold text-white text-base">
              Connections &amp; Non-Custodial Vault
            </h2>
            <p className="text-xs text-slate-400">
              Link Telegram for 1-tap phone approvals &amp; connect Binance Spot
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-6 pt-4">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setTab('telegram');
                setFeedback(null);
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 ${
                tab === 'telegram' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              <Send className="h-3.5 w-3.5 text-sky-400" />
              Telegram Bot
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('binance');
                setFeedback(null);
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 ${
                tab === 'binance' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
              Live Binance
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('demo');
                setFeedback(null);
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 ${
                tab === 'demo' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              <Wallet className="h-3.5 w-3.5 text-amber-400" />
              Demo Wallet
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {feedback ? (
            <div
              className={`rounded-xl border p-3.5 flex items-start gap-2.5 text-xs ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          ) : null}

          {tab === 'telegram' ? (
            <div className="space-y-4">
              {profile.telegram_chat_id ? (
                <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 p-4 flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold text-white flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      Telegram Connected
                    </p>
                    <p className="text-xs text-slate-300 mt-1 font-mono">
                      {profile.telegram_username
                        ? `@${profile.telegram_username}`
                        : `Chat ID: ${profile.telegram_chat_id}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={tgLoading}
                    onClick={unlinkTelegram}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 text-xs text-rose-300 flex items-center gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Unlink
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Receive instant phone notifications whenever an investment alarm rings, complete with{' '}
                    <strong className="text-white">✅ Allow</strong> and{' '}
                    <strong className="text-white">❌ Skip</strong> buttons inside Telegram.
                  </p>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={tgLoading}
                      onClick={generateTelegramLink}
                      className="px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center gap-2 transition-colors"
                    >
                      {tgLoading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                      Generate 1-Click Connect Link
                    </button>

                    <button
                      type="button"
                      disabled={webhookLoading}
                      onClick={registerTelegramWebhook}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 text-xs font-medium flex items-center gap-1.5"
                    >
                      {webhookLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Activate Bot Webhook
                    </button>
                  </div>

                  {tgTokenData ? (
                    <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-3">
                      {tgTokenData.deepLink ? (
                        <a
                          href={tgTokenData.deepLink}
                          target="_blank"
                          rel="noreferrer"
                          className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2"
                        >
                          Open @{tgTokenData.botUsername} in Telegram &amp; Tap Start
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : null}

                      <div className="space-y-1">
                        <p className="text-[11px] text-slate-400">
                          Or send this command directly to your CoinCue Telegram bot (valid 15 mins):
                        </p>
                        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 font-mono text-xs text-emerald-300">
                          <span>/start {tgTokenData.token}</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(`/start ${tgTokenData.token}`);
                              setFeedback({
                                type: 'success',
                                text: 'Copied command to clipboard!',
                              });
                            }}
                            className="text-slate-400 hover:text-white"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {!tgTokenData.botConfigured ? (
                        <p className="text-[11px] text-amber-300/90 leading-relaxed">
                          Note: Every alarm also shows a live 1-Tap Approval Card right here on your Web Dashboard! Once you add your @BotFather <code>TELEGRAM_BOT_TOKEN</code> to Vercel env vars, phone alerts activate automatically.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'binance' ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-emerald-500/5 border border-emerald-500/20 p-3.5 flex items-start gap-2.5 text-xs text-slate-300">
                <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-white">Non-Custodial Security</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Keys are encrypted with <code>AES-256-GCM</code> in an isolated private vault. CoinCue automatically inspects permissions and{' '}
                    <strong className="text-slate-200">rejects any API key with Withdrawals enabled</strong>.
                  </p>
                </div>
              </div>

              {profile.binance_connected ? (
                <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4" />
                      Binance Spot Connected
                    </p>
                    <p className="text-xs font-mono text-slate-300 mt-1">
                      Key: {profile.binance_key_masked ?? 'Encrypted'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={binanceLoading}
                    onClick={handleDisconnectBinance}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 text-xs text-rose-300 flex items-center gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Disconnect
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConnectBinance} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-300">
                      Binance API Key (Spot Trading + Reading Only)
                    </label>
                    <input
                      type="text"
                      required
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="Paste your Binance API Key"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-300">
                      Binance API Secret
                    </label>
                    <input
                      type="password"
                      required
                      value={apiSecret}
                      onChange={(e) => setApiSecret(e.target.value)}
                      placeholder="Paste your Binance Secret Key"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={binanceLoading}
                    className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2"
                  >
                    {binanceLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Auditing Permissions &amp; Encrypting...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4" />
                        Verify &amp; Vault Binance Key
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          ) : null}

          {tab === 'demo' ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-2">
                <p className="text-xs text-slate-400">Current Demo USDT Cash Balance</p>
                <p className="text-2xl font-bold font-mono text-white">
                  ${Number(profile.demo_balance_usdt).toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{' '}
                  <span className="text-xs text-amber-400 font-normal">Virtual USDT</span>
                </p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Demo Paper Wallet executes orders against real-time Binance Spot prices without risking real money—ideal for testing new alarm schedules first.
                </p>
              </div>

              <button
                type="button"
                disabled={resetLoading}
                onClick={handleResetDemoWallet}
                className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-2"
              >
                {resetLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 text-amber-400" />
                )}
                Reset Demo Wallet to $10,000 USDT
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
