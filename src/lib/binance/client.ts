import crypto from 'node:crypto';
import type { MarketTicker } from '@/types/coincue';

const PUBLIC_ENDPOINTS = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://api3.binance.com',
  'https://data-api.binance.vision',
];

const SIGNED_ENDPOINTS = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://api3.binance.com',
];

interface CachedMarkets {
  expiresAt: number;
  markets: MarketTicker[];
}

let marketsCache: CachedMarkets | null = null;

async function fetchPublicBinance<T>(pathWithQuery: string): Promise<T> {
  let lastError: Error | null = null;

  for (const base of PUBLIC_ENDPOINTS) {
    try {
      const res = await fetch(`${base}${pathWithQuery}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 451 || res.status === 403) {
        lastError = new Error(`Binance regional block (${res.status}) on ${base}`);
        continue;
      }
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Binance error (${res.status}): ${errText.slice(0, 180)}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('Unable to reach Binance public market data endpoints.');
}

async function fetchSignedBinance<T>(
  method: 'GET' | 'POST',
  path: string,
  params: Record<string, string | number>,
  apiKey: string,
  apiSecret: string
): Promise<T> {
  let lastError: Error | null = null;

  for (const base of SIGNED_ENDPOINTS) {
    try {
      const searchParams = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        searchParams.set(k, String(v));
      }
      searchParams.set('timestamp', String(Date.now()));
      searchParams.set('recvWindow', '10000');

      const queryString = searchParams.toString();
      const signature = crypto
        .createHmac('sha256', apiSecret.trim())
        .update(queryString)
        .digest('hex');

      const url = `${base}${path}?${queryString}&signature=${signature}`;
      const res = await fetch(url, {
        method,
        headers: {
          'X-MBX-APIKEY': apiKey.trim(),
          Accept: 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });

      if (res.status === 451) {
        lastError = new Error(`Binance HTTP 451 regional restriction on ${base}`);
        continue;
      }

      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          body && typeof body === 'object' && 'msg' in body
            ? String((body as { msg: unknown }).msg)
            : `HTTP ${res.status}`;
        throw new Error(msg);
      }

      return body as T;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Do not retry auth/order validation errors on alternate hosts
      if (
        lastError.message &&
        !lastError.message.includes('451') &&
        !lastError.message.includes('fetch failed') &&
        !lastError.message.includes('timeout')
      ) {
        throw lastError;
      }
    }
  }

  throw lastError ?? new Error('Unable to reach Binance authenticated API.');
}

interface ExchangeSymbolInfo {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  isSpotTradingAllowed?: boolean;
  filters?: Array<{
    filterType: string;
    minNotional?: string;
  }>;
}

interface Ticker24hrRow {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

/**
 * Returns every tradable Spot USDT cryptocurrency on Binance, sorted by 24h volume.
 * Cached in memory for 60s across warm Fluid Compute requests.
 */
export async function fetchTradableMarkets(): Promise<MarketTicker[]> {
  if (marketsCache && marketsCache.expiresAt > Date.now()) {
    return marketsCache.markets;
  }

  const [exchangeInfo, tickers24h] = await Promise.all([
    fetchPublicBinance<{ symbols: ExchangeSymbolInfo[] }>('/api/v3/exchangeInfo'),
    fetchPublicBinance<Ticker24hrRow[]>('/api/v3/ticker/24hr'),
  ]);

  const tickerMap = new Map<string, Ticker24hrRow>();
  for (const t of tickers24h) {
    tickerMap.set(t.symbol, t);
  }

  const markets: MarketTicker[] = [];
  for (const s of exchangeInfo.symbols) {
    if (
      s.status !== 'TRADING' ||
      s.quoteAsset !== 'USDT' ||
      s.isSpotTradingAllowed === false ||
      s.baseAsset.endsWith('UP') ||
      s.baseAsset.endsWith('DOWN')
    ) {
      continue;
    }

    const ticker = tickerMap.get(s.symbol);
    if (!ticker) continue;

    const lastPrice = Number(ticker.lastPrice);
    if (!Number.isFinite(lastPrice) || lastPrice <= 0) continue;

    const notionalFilter = s.filters?.find(
      (f) => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL'
    );
    const minNotional = notionalFilter?.minNotional
      ? Math.max(Number(notionalFilter.minNotional), 5)
      : 5;

    markets.push({
      symbol: s.symbol,
      baseAsset: s.baseAsset,
      quoteAsset: s.quoteAsset,
      lastPrice,
      priceChangePercent24h: Number(ticker.priceChangePercent) || 0,
      quoteVolume24h: Number(ticker.quoteVolume) || 0,
      minNotionalUsdt: minNotional,
    });
  }

  markets.sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);

  marketsCache = {
    expiresAt: Date.now() + 60_000,
    markets,
  };

  return markets;
}

export async function fetchLivePrice(symbol: string): Promise<number> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const data = await fetchPublicBinance<{ symbol: string; price: string }>(
    `/api/v3/ticker/price?symbol=${encodeURIComponent(cleanSymbol)}`
  );
  const price = Number(data.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Invalid live price returned for ${cleanSymbol}`);
  }
  return price;
}

export async function fetchLivePriceMap(
  symbols: string[]
): Promise<Record<string, number>> {
  const unique = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
  );
  if (unique.length === 0) return {};

  if (unique.length === 1) {
    const p = await fetchLivePrice(unique[0]);
    return { [unique[0]]: p };
  }

  const encoded = encodeURIComponent(JSON.stringify(unique));
  const rows = await fetchPublicBinance<Array<{ symbol: string; price: string }>>(
    `/api/v3/ticker/price?symbols=${encoded}`
  );

  const out: Record<string, number> = {};
  for (const r of rows) {
    const num = Number(r.price);
    if (Number.isFinite(num) && num > 0) {
      out[r.symbol] = num;
    }
  }
  return out;
}

export interface BinanceKeyVerification {
  canTrade: boolean;
  usdtFreeBalance: number;
}

/**
 * Verifies a user's Binance API key & secret before saving:
 * 1. Rejects ANY key that has `enableWithdrawals: true` (strict non-custodial safety).
 * 2. Ensures Spot trading is enabled.
 * 3. Reads available USDT Spot balance.
 */
export async function verifyBinanceApiKey(
  apiKey: string,
  apiSecret: string
): Promise<BinanceKeyVerification> {
  // 1. Check API restrictions to reject withdrawal-enabled keys
  try {
    const restrictions = await fetchSignedBinance<{
      enableReading?: boolean;
      enableSpotAndMarginTrading?: boolean;
      enableWithdrawals?: boolean;
    }>('GET', '/sapi/v1/account/apiRestrictions', {}, apiKey, apiSecret);

    if (restrictions.enableWithdrawals === true) {
      throw new Error(
        'Security Rejection: This API key has "Enable Withdrawals" turned ON. For your safety, CoinCue strictly rejects keys with withdrawal access. Please disable Withdrawals in Binance API Management and only enable Reading + Spot Trading.'
      );
    }

    if (restrictions.enableSpotAndMarginTrading === false) {
      throw new Error(
        'This Binance API key does not have "Enable Spot & Margin Trading" turned on. Please enable Spot Trading in Binance API Management.'
      );
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('Security Rejection') ||
        err.message.includes('Spot & Margin Trading') ||
        err.message.includes('Invalid API-key') ||
        err.message.includes('Signature for this request is not valid'))
    ) {
      throw err;
    }
    // Sub-account keys may not support /sapi/v1/account/apiRestrictions; verify via /api/v3/account below
  }

  // 2. Verify account access & trading flag
  const account = await fetchSignedBinance<{
    canTrade: boolean;
    canWithdraw?: boolean;
    balances: Array<{ asset: string; free: string; locked: string }>;
  }>('GET', '/api/v3/account', {}, apiKey, apiSecret);

  if (!account.canTrade) {
    throw new Error(
      'This Binance account or API key is not permitted to place Spot trades.'
    );
  }

  const usdtRow = account.balances.find((b) => b.asset === 'USDT');
  const usdtFreeBalance = usdtRow ? Number(usdtRow.free) || 0 : 0;

  return {
    canTrade: true,
    usdtFreeBalance,
  };
}

export interface SpotBuyFill {
  orderId: string;
  executedQty: number;
  quoteSpentUsdt: number;
  avgFillPrice: number;
}

/**
 * Executes a real Binance Spot Market Buy spending `amountUsdt` (`quoteOrderQty`).
 */
export async function executeBinanceMarketBuy(
  apiKey: string,
  apiSecret: string,
  symbol: string,
  amountUsdt: number
): Promise<SpotBuyFill> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const formattedQuoteQty = Number(amountUsdt).toFixed(2);

  const order = await fetchSignedBinance<{
    orderId: number;
    status: string;
    executedQty: string;
    cummulativeQuoteQty: string;
  }>(
    'POST',
    '/api/v3/order',
    {
      symbol: cleanSymbol,
      side: 'BUY',
      type: 'MARKET',
      quoteOrderQty: formattedQuoteQty,
    },
    apiKey,
    apiSecret
  );

  const executedQty = Number(order.executedQty);
  const quoteSpentUsdt = Number(order.cummulativeQuoteQty);

  if (!Number.isFinite(executedQty) || executedQty <= 0) {
    throw new Error(
      `Binance order ${order.orderId} returned status ${order.status} with 0 filled quantity.`
    );
  }

  const avgFillPrice = quoteSpentUsdt / executedQty;

  return {
    orderId: String(order.orderId),
    executedQty,
    quoteSpentUsdt,
    avgFillPrice,
  };
}
