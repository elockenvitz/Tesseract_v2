import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { errorMessage } from "../_shared/error-message.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface StockPrice {
  symbol: string;
  price: number;
  error?: string;
}

async function fetchYahooPrice(symbol: string): Promise<number | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (!response.ok) return null;

    const data = await response.json();
    const result = data?.chart?.result?.[0];
    if (!result) return null;

    const meta = result.meta;
    return meta?.regularMarketPrice || meta?.previousClose || null;
  } catch (e) {
    console.error(`Error fetching ${symbol}:`, e);
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { symbols } = await req.json();

    if (!symbols || !Array.isArray(symbols)) {
      return new Response(
        JSON.stringify({ error: 'symbols array required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const results: StockPrice[] = [];

    // Fetch prices with small delays to avoid rate limiting
    for (const symbol of symbols) {
      const price = await fetchYahooPrice(symbol);
      results.push({
        symbol,
        price: price || 0,
        error: price ? undefined : 'Failed to fetch price'
      });
      // Small delay between requests
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    return new Response(
      JSON.stringify({ prices: results }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    // `error.message` on an `unknown` throws TypeError when the thrown value
    // is null or undefined -- inside the catch block, so nothing catches it
    // and the caller gets a bodiless 500. Logged as well as returned, because
    // a 500 the client sees and the server does not record is undiagnosable.
    console.error('[fetch-stock-prices] unexpected error:', error);
    return new Response(
      // INJECTED, TO BE REVERTED: reintroduces one of the 18 diagnostics the
      // lowered baseline now holds. CI must FAIL on this commit.
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
