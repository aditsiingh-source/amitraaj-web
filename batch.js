const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const YAHOO_SYMBOL_OVERRIDES = {
  "M&M": "M&M.NS",
  "M&MFIN": "M&MFIN.NS",
  "NAM-INDIA": "NAM-INDIA.NS",
  "MCDOWELL-N": "UNITDSPR.NS",
};

let yfSession = { cookie: "", crumb: "", fetchedAt: 0 };

async function getYahooSession(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && yfSession.crumb && now - yfSession.fetchedAt < 15 * 60 * 1000) {
    return yfSession;
  }

  let cookie = "";
  try {
    const fcRes = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": UA } });
    const setCookies = typeof fcRes.headers.getSetCookie === "function"
      ? fcRes.headers.getSetCookie()
      : [fcRes.headers.get("set-cookie")].filter(Boolean);
    cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  } catch (_) {
    // Continue to getcrumb
  }

  const crumbRes = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, ...(cookie ? { Cookie: cookie } : {}) },
  });
  if (!crumbRes.ok) {
    throw new Error(`Crumb fetch failed (${crumbRes.status})`);
  }
  const crumb = (await crumbRes.text()).trim();
  yfSession = { cookie, crumb, fetchedAt: now };
  return yfSession;
}

async function fetchYahooChartFallback(symbol) {
  const yfSym = YAHOO_SYMBOL_OVERRIDES[symbol] || `${symbol}.NS`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yfSym)}?interval=1d&range=1d`;
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (!r.ok) return null;
    const payload = await r.json();
    const meta = payload?.chart?.result?.[0]?.meta;
    if (!meta || meta.regularMarketPrice === undefined || meta.regularMarketPrice === null) {
      return null;
    }
    const price = Number(meta.regularMarketPrice);
    const prevClose = meta.chartPreviousClose ?? meta.previousClose ?? null;
    const changePct =
      prevClose && prevClose > 0 ? Math.round(((price - prevClose) / prevClose) * 10000) / 100 : null;
    return {
      price: Math.round(price * 100) / 100,
      prevClose: prevClose ? Math.round(Number(prevClose) * 100) / 100 : null,
      changePct,
      marketCap: null,
      currency: meta.currency || "INR",
      updatedAt: Math.floor(Date.now() / 1000),
    };
  } catch (_) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {
      body = {};
    }
  }
  const symbols = Array.isArray(body?.symbols) ? body.symbols.map((s) => String(s).trim()).filter(Boolean) : [];
  if (!symbols.length || symbols.length > 60) {
    res.status(400).json({ error: "Provide 1 to 60 symbols per batch" });
    return;
  }

  const yfMap = new Map();
  for (const s of symbols) {
    yfMap.set(YAHOO_SYMBOL_OVERRIDES[s] || `${s}.NS`, s);
  }
  const joined = encodeURIComponent(Array.from(yfMap.keys()).join(","));
  const results = {};

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { cookie, crumb } = await getYahooSession(attempt > 0);
      const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${joined}&crumb=${encodeURIComponent(crumb)}`;
      const r = await fetch(url, {
        headers: {
          "User-Agent": UA,
          Accept: "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
      if (r.status === 401 && attempt === 0) {
        continue;
      }
      if (!r.ok) {
        break;
      }
      const payload = await r.json();
      const nowTs = Math.floor(Date.now() / 1000);
      for (const q of payload?.quoteResponse?.result || []) {
        const origSym = yfMap.get(q.symbol);
        if (!origSym || q.regularMarketPrice === undefined || q.regularMarketPrice === null) continue;
        const price = Number(q.regularMarketPrice);
        const prevClose = q.regularMarketPreviousClose ?? null;
        let changePct = q.regularMarketChangePercent;
        if (typeof changePct === "number") {
          changePct = Math.round(changePct * 100) / 100;
        } else if (prevClose && prevClose > 0) {
          changePct = Math.round(((price - prevClose) / prevClose) * 10000) / 100;
        } else {
          changePct = null;
        }
        const mcap = typeof q.marketCap === "number" && q.marketCap > 0 ? Math.round(q.marketCap) : null;
        results[origSym] = {
          price: Math.round(price * 100) / 100,
          prevClose: prevClose ? Math.round(Number(prevClose) * 100) / 100 : null,
          changePct,
          marketCap: mcap,
          currency: q.currency || "INR",
          updatedAt: nowTs,
        };
      }
      break;
    } catch (_) {
      // Retry or fallback
    }
  }

  const missing = symbols.filter((s) => !(s in results));
  if (missing.length) {
    const fallbacks = await Promise.all(missing.map((s) => fetchYahooChartFallback(s)));
    missing.forEach((sym, idx) => {
      if (fallbacks[idx]) results[sym] = fallbacks[idx];
    });
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ prices: results, fetched: Object.keys(results).length });
};
