const fs = require("fs");
const path = require("path");

function parseCsvLine(line) {
  const res = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      res.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  res.push(cur);
  return res;
}

module.exports = async function handler(req, res) {
  try {
    const researchDir = path.join(process.cwd(), "research");
    const csvPath = path.join(researchDir, "nifty500_list.csv");
    const cachePath = path.join(researchDir, "price_cache.json");

    const csvText = fs.readFileSync(csvPath, "utf-8").replace(/^\uFEFF/, "");
    const lines = csvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
    const headers = parseCsvLine(lines[0] || "");
    const idxCompany = headers.indexOf("Company Name");
    const idxIndustry = headers.indexOf("Industry");
    const idxSymbol = headers.indexOf("Symbol");
    const idxSeries = headers.indexOf("Series");
    const idxIsin = headers.indexOf("ISIN Code");

    let cache = {};
    if (fs.existsSync(cachePath)) {
      try {
        cache = JSON.parse(fs.readFileSync(cachePath, "utf-8"));
      } catch (_) {
        cache = {};
      }
    }

    const stocks = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const symbol = (cols[idxSymbol] || "").trim();
      if (!symbol) continue;
      const cached = cache[symbol] || null;
      stocks.push({
        companyName: (cols[idxCompany] || "").trim(),
        industry: (cols[idxIndustry] || "").trim(),
        symbol,
        series: (cols[idxSeries] || "").trim(),
        isin: (cols[idxIsin] || "").trim(),
        price: cached ? cached.price ?? null : null,
        changePct: cached ? cached.changePct ?? null : null,
        marketCap: cached ? cached.marketCap ?? null : null,
        updatedAt: cached ? cached.updatedAt ?? null : null,
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ stocks, count: stocks.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
