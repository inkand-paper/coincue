import { type NextRequest } from 'next/server';
import { fetchLivePriceMap, fetchTradableMarkets } from '@/lib/binance/client';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const symbolsParam = searchParams.get('symbols');

    if (symbolsParam) {
      const list = symbolsParam
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 50);
      const prices = await fetchLivePriceMap(list);
      return Response.json({ prices });
    }

    const query = (searchParams.get('q') ?? '').trim().toUpperCase();
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 40, 1), 500);

    const allMarkets = await fetchTradableMarkets();
    const filtered = query
      ? allMarkets.filter(
          (m) =>
            m.baseAsset.includes(query) ||
            m.symbol.includes(query)
        )
      : allMarkets;

    return Response.json({
      totalAvailable: allMarkets.length,
      markets: filtered.slice(0, limit),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to fetch live Binance markets';
    return Response.json({ error: message }, { status: 502 });
  }
}
