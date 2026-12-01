(() => {
  "use strict";

  const STORAGE_KEY = "nifty500_sheet_v3";
  const FIXED_COLS = 4; // A=Ticker, B=Current price, C=Screener Detail, D=Terminal Chart

  const state = {
    stocks: [],
    filtered: [],
    columns: [
      { id: "c_e", label: "Column E" },
      { id: "c_f", label: "Column F" }
    ],
    edits: {}, // { [symbol]: { [colId]: string } }
    search: "",
    industry: "",
    mcapTier: "",
    sortBy: null, // null | 'symbol' | 'price'
    sortDir: "asc", // 'asc' | 'desc'
    selected: { rowIdx: 0, colIdx: 0 }, // colIdx: 0=A(Ticker), 1=B(Price), 2=C(Detail), 3=D(Chart), 4+=custom
    editing: null, // { rowIdx, colIdx, initialValue }
    fetchingPrices: false,
    lastSyncText: "Prices idle"
  };

  const els = {
    searchInput: document.getElementById("search-input"),
    industrySelect: document.getElementById("industry-select"),
    mcapSelect: document.getElementById("mcap-select"),
    fetchPricesBtn: document.getElementById("fetch-prices-btn"),
    syncStatus: document.getElementById("sync-status"),
    stateLoading: document.getElementById("state-loading"),
    stateError: document.getElementById("state-error"),
    errorMessage: document.getElementById("error-message"),
    retryLoadBtn: document.getElementById("retry-load-btn"),
    stateEmpty: document.getElementById("state-empty"),
    emptyMessage: document.getElementById("empty-message"),
    clearFilterBtn: document.getElementById("clear-filter-btn"),
    sheetViewport: document.getElementById("sheet-viewport"),
    sheetThead: document.getElementById("sheet-thead"),
    sheetTbody: document.getElementById("sheet-tbody"),
    selectionSummary: document.getElementById("selection-summary")
  };

  function colIndexToLetter(idx) {
    let n = idx + 1;
    let letter = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      letter = String.fromCharCode(65 + rem) + letter;
      n = Math.floor((n - 1) / 26);
    }
    return letter;
  }

  function letterToColIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
  }

  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.columns) && parsed.columns.length > 0) {
        state.columns = parsed.columns;
      }
      if (parsed.edits && typeof parsed.edits === "object") {
        state.edits = parsed.edits;
      }
    } catch (_) {
      // Ignore corrupt localStorage
    }
  }

  function savePersisted() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ columns: state.columns, edits: state.edits })
      );
    } catch (_) {
      // Ignore quota errors
    }
  }

  function parseCsv(text) {
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
    if (lines.length < 2) return [];
    const headers = parseCsvLine(lines[0]);
    const idxCompany = headers.indexOf("Company Name");
    const idxIndustry = headers.indexOf("Industry");
    const idxSymbol = headers.indexOf("Symbol");
    const idxSeries = headers.indexOf("Series");
    const idxIsin = headers.indexOf("ISIN Code");

    const out = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const symbol = (cols[idxSymbol] || "").trim();
      if (!symbol) continue;
      out.push({
        companyName: (cols[idxCompany] || "").trim(),
        industry: (cols[idxIndustry] || "").trim(),
        symbol,
        series: (cols[idxSeries] || "").trim(),
        isin: (cols[idxIsin] || "").trim(),
        price: null,
        changePct: null,
        updatedAt: null
      });
    }
    return out;
  }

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

  function setViewState(mode, errorText) {
    els.stateLoading.hidden = mode !== "loading";
    els.stateError.hidden = mode !== "error";
    els.stateEmpty.hidden = mode !== "empty";
    els.sheetViewport.hidden = mode !== "full";
    if (errorText) {
      els.errorMessage.textContent = errorText;
    }
  }

  function formatINR(num) {
    if (num === null || num === undefined || Number.isNaN(num)) return "";
    return new Intl.NumberFormat("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(num);
  }

  function screenerUrl(symbol) {
    return `https://www.screener.in/company/${encodeURIComponent(symbol)}/`;
  }

  function tradingviewUrl(symbol) {
    return `https://in.tradingview.com/chart/m8VdPdzG/?symbol=NSE%3A${encodeURIComponent(symbol)}`;
  }

  function isEditableCol(colIdx) {
    return colIdx === 1 || colIdx >= FIXED_COLS;
  }

  function getRawCellValue(rowIdx, colIdx) {
    const stock = state.filtered[rowIdx];
    if (!stock) return "";
    if (colIdx === 0) return stock.symbol;
    if (colIdx === 2) return screenerUrl(stock.symbol);
    if (colIdx === 3) return tradingviewUrl(stock.symbol);
    const rowEdits = state.edits[stock.symbol] || {};
    if (colIdx === 1) {
      if (rowEdits._price !== undefined && rowEdits._price !== "") {
        return rowEdits._price;
      }
      return stock.price !== null && stock.price !== undefined ? String(stock.price) : "";
    }
    const col = state.columns[colIdx - FIXED_COLS];
    if (!col) return "";
    return rowEdits[col.id] !== undefined ? String(rowEdits[col.id]) : "";
  }

  function setRawCellValue(rowIdx, colIdx, value) {
    const stock = state.filtered[rowIdx];
    if (!stock || !isEditableCol(colIdx)) return;
    if (!state.edits[stock.symbol]) {
      state.edits[stock.symbol] = {};
    }
    if (colIdx === 1) {
      if (value === "") {
        delete state.edits[stock.symbol]._price;
      } else {
        state.edits[stock.symbol]._price = value;
      }
    } else {
      const col = state.columns[colIdx - FIXED_COLS];
      if (!col) return;
      if (value === "") {
        delete state.edits[stock.symbol][col.id];
      } else {
        state.edits[stock.symbol][col.id] = value;
      }
    }
    savePersisted();
  }

  function getNumericValue(rowIdx, colIdx, visited) {
    const raw = getRawCellValue(rowIdx, colIdx);
    if (raw === "") return 0;
    const evaluated = evaluateCell(raw, rowIdx, colIdx, visited);
    const num = Number(String(evaluated).replace(/,/g, ""));
    return Number.isFinite(num) ? num : 0;
  }

  function evaluateArithmetic(expr) {
    let pos = 0;
    const s = expr.replace(/\s+/g, "");

    function parseExpr() {
      let val = parseTerm();
      while (pos < s.length && (s[pos] === "+" || s[pos] === "-")) {
        const op = s[pos++];
        const rhs = parseTerm();
        val = op === "+" ? val + rhs : val - rhs;
      }
      return val;
    }

    function parseTerm() {
      let val = parseFactor();
      while (pos < s.length && (s[pos] === "*" || s[pos] === "/")) {
        const op = s[pos++];
        const rhs = parseFactor();
        val = op === "*" ? val * rhs : rhs === 0 ? NaN : val / rhs;
      }
      return val;
    }

    function parseFactor() {
      if (s[pos] === "+") {
        pos++;
        return parseFactor();
      }
      if (s[pos] === "-") {
        pos++;
        return -parseFactor();
      }
      if (s[pos] === "(") {
        pos++;
        const val = parseExpr();
        if (s[pos] === ")") pos++;
        return val;
      }
      const match = s.slice(pos).match(/^\d+(\.\d+)?/);
      if (!match) return NaN;
      pos += match[0].length;
      return Number(match[0]);
    }

    const result = parseExpr();
    if (pos !== s.length || Number.isNaN(result)) return null;
    return result;
  }

  function evaluateCell(raw, rowIdx, colIdx, visited = new Set()) {
    if (typeof raw !== "string" || !raw.startsWith("=")) return raw;
    const key = `${rowIdx}:${colIdx}`;
    if (visited.has(key)) return "#REF!";
    const nextVisited = new Set(visited);
    nextVisited.add(key);

    let body = raw.slice(1).trim();
    if (!body) return "";

    // Expand SUM(A1:A5) and AVERAGE(A1:A5)
    body = body.replace(/(SUM|AVERAGE)\(([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)\)/gi, (_, fn, c1, r1, c2, r2) => {
      const colStart = letterToColIndex(c1.toUpperCase());
      const colEnd = letterToColIndex(c2.toUpperCase());
      const rowStart = Math.max(0, Number(r1) - 1);
      const rowEnd = Math.min(state.filtered.length - 1, Number(r2) - 1);
      let sum = 0;
      let count = 0;
      for (let r = Math.min(rowStart, rowEnd); r <= Math.max(rowStart, rowEnd); r++) {
        for (let c = Math.min(colStart, colEnd); c <= Math.max(colStart, colEnd); c++) {
          sum += getNumericValue(r, c, nextVisited);
          count++;
        }
      }
      if (fn.toUpperCase() === "AVERAGE") {
        return count > 0 ? String(sum / count) : "0";
      }
      return String(sum);
    });

    // Replace cell references like B1, C12
    body = body.replace(/\b([A-Za-z]+)(\d+)\b/g, (_, colStr, rowStr) => {
      const targetCol = letterToColIndex(colStr.toUpperCase());
      const targetRow = Number(rowStr) - 1;
      if (targetRow < 0 || targetRow >= state.filtered.length || targetCol < 0) return "0";
      return String(getNumericValue(targetRow, targetCol, nextVisited));
    });

    const val = evaluateArithmetic(body);
    if (val === null) return "#ERR";
    return Number.isInteger(val) ? String(val) : val.toFixed(2);
  }

  const MCAP_TIERS = [
    { id: "q1", label: "Top 25%" },
    { id: "q2", label: "Middle top 25%" },
    { id: "q3", label: "Middle bottom 25%" },
    { id: "q4", label: "Bottom 25%" }
  ];

  function populateIndustries() {
    const set = new Set();
    for (const s of state.stocks) {
      if (s.industry) set.add(s.industry);
    }
    const sorted = Array.from(set).sort((a, b) => a.localeCompare(b));
    els.industrySelect.innerHTML = '<option value="">All industries</option>';
    for (const ind of sorted) {
      const opt = document.createElement("option");
      opt.value = ind;
      opt.textContent = ind;
      els.industrySelect.appendChild(opt);
    }
  }

  function computeMarketCapQuartiles() {
    const ranked = state.stocks
      .filter((s) => typeof s.marketCap === "number" && s.marketCap > 0)
      .sort((a, b) => (b.marketCap - a.marketCap) || a.symbol.localeCompare(b.symbol));

    for (const s of state.stocks) {
      s._mcapTier = "";
      s._mcapLabel = "";
      s._mcapRank = null;
    }

    const n = ranked.length;
    const counts = { q1: 0, q2: 0, q3: 0, q4: 0 };
    if (n > 0) {
      const q1End = Math.ceil(n * 0.25);
      const q2End = Math.ceil(n * 0.5);
      const q3End = Math.ceil(n * 0.75);

      ranked.forEach((s, idx) => {
        let tier = "q4";
        let label = "Bottom 25%";
        if (idx < q1End) {
          tier = "q1";
          label = "Top 25%";
        } else if (idx < q2End) {
          tier = "q2";
          label = "Middle top 25%";
        } else if (idx < q3End) {
          tier = "q3";
          label = "Middle bottom 25%";
        }
        s._mcapTier = tier;
        s._mcapLabel = label;
        s._mcapRank = idx + 1;
        counts[tier]++;
      });
    }

    for (const tier of MCAP_TIERS) {
      const opt = els.mcapSelect.querySelector(`option[value="${tier.id}"]`);
      if (opt) {
        opt.textContent = n > 0 ? `${tier.label} (${counts[tier.id]})` : tier.label;
      }
    }
  }

  function formatMarketCapCr(mcap) {
    if (typeof mcap !== "number" || mcap <= 0) return "";
    const cr = Math.round(mcap / 1e7);
    return `₹${new Intl.NumberFormat("en-IN").format(cr)} Cr`;
  }

  function applyFilterAndSort() {
    const q = state.search.trim().toLowerCase();
    const ind = state.industry;
    const tier = state.mcapTier;

    let list = state.stocks.filter((s) => {
      if (ind && s.industry !== ind) return false;
      if (tier && s._mcapTier !== tier) return false;
      if (!q) return true;
      return (
        s.symbol.toLowerCase().includes(q) ||
        s.companyName.toLowerCase().includes(q) ||
        s.industry.toLowerCase().includes(q)
      );
    });

    if (state.sortBy === "symbol") {
      list = list.slice().sort((a, b) => {
        const cmp = a.symbol.localeCompare(b.symbol);
        return state.sortDir === "asc" ? cmp : -cmp;
      });
    } else if (state.sortBy === "price") {
      list = list.slice().sort((a, b) => {
        const pa = getNumericDisplayPrice(a);
        const pb = getNumericDisplayPrice(b);
        if (pa === null && pb === null) return 0;
        if (pa === null) return 1;
        if (pb === null) return -1;
        return state.sortDir === "asc" ? pa - pb : pb - pa;
      });
    } else if (tier) {
      list = list.slice().sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0));
    }

    state.filtered = list;

    if (state.selected.rowIdx >= list.length) {
      state.selected.rowIdx = Math.max(0, list.length - 1);
    }

    if (list.length === 0) {
      const hasMcap = state.stocks.some((s) => typeof s.marketCap === "number" && s.marketCap > 0);
      if (tier && !hasMcap) {
        els.emptyMessage.textContent = "Click Fetch live prices to load market caps for quartile filtering.";
      } else {
        els.emptyMessage.textContent = "No Nifty 500 constituents match the current filter criteria.";
      }
      setViewState("empty");
    } else {
      setViewState("full");
      renderTable();
      syncSelectionUI();
    }
  }

  function getNumericDisplayPrice(stock) {
    const override = state.edits[stock.symbol]?._price;
    if (override !== undefined && override !== "") {
      const n = Number(String(override).replace(/,/g, ""));
      return Number.isFinite(n) ? n : null;
    }
    return stock.price !== null && stock.price !== undefined ? stock.price : null;
  }

  function sortIconSvg(active, dir) {
    if (!active) return "";
    const d = dir === "asc" ? "M3 7L6 4L9 7" : "M3 5L6 8L9 5";
    return `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="${d}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function renderHeaders() {
    const totalCols = FIXED_COLS + state.columns.length;
    const letterRow = document.createElement("tr");
    letterRow.className = "col-letters";

    const cornerTop = document.createElement("th");
    cornerTop.className = "row-gutter-head";
    cornerTop.scope = "col";
    cornerTop.setAttribute("aria-label", "Row number");
    letterRow.appendChild(cornerTop);

    for (let c = 0; c < totalCols; c++) {
      const th = document.createElement("th");
      th.scope = "col";
      th.dataset.colIdx = String(c);
      th.textContent = colIndexToLetter(c);
      if (c === 0) th.className = "col-ticker";
      else if (c === 1) th.className = "col-price";
      else if (c === 2 || c === 3) th.className = "col-detail";
      else th.className = "col-custom";
      if (state.selected.colIdx === c) th.classList.add("is-col-active");
      letterRow.appendChild(th);
    }

    const titleRow = document.createElement("tr");
    titleRow.className = "col-titles";

    const cornerTitle = document.createElement("th");
    cornerTitle.className = "row-gutter-head";
    cornerTitle.scope = "col";
    cornerTitle.textContent = "#";
    titleRow.appendChild(cornerTitle);

    // Column A: Ticker of company
    const thTicker = document.createElement("th");
    thTicker.scope = "col";
    thTicker.className = "col-ticker";
    thTicker.dataset.colIdx = "0";
    if (state.selected.colIdx === 0) thTicker.classList.add("is-col-active");
    thTicker.innerHTML = `
      <button type="button" class="head-btn" data-sort="symbol" aria-label="Sort by ticker">
        <span>Ticker of company</span>
        <span class="sort-indicator">${sortIconSvg(state.sortBy === "symbol", state.sortDir)}</span>
      </button>`;
    titleRow.appendChild(thTicker);

    // Column B: Current price
    const thPrice = document.createElement("th");
    thPrice.scope = "col";
    thPrice.className = "col-price col-price-head";
    thPrice.dataset.colIdx = "1";
    if (state.selected.colIdx === 1) thPrice.classList.add("is-col-active");
    thPrice.innerHTML = `
      <button type="button" class="head-btn head-btn--right" data-sort="price" aria-label="Sort by current price">
        <span class="sort-indicator">${sortIconSvg(state.sortBy === "price", state.sortDir)}</span>
        <span>Current price</span>
      </button>`;
    titleRow.appendChild(thPrice);

    // Column C: Screener Detail
    const thDetail = document.createElement("th");
    thDetail.scope = "col";
    thDetail.className = "col-detail col-detail-head";
    thDetail.dataset.colIdx = "2";
    if (state.selected.colIdx === 2) thDetail.classList.add("is-col-active");
    thDetail.textContent = "Screener";
    titleRow.appendChild(thDetail);

    // Column D: Terminal Chart
    const thTerminal = document.createElement("th");
    thTerminal.scope = "col";
    thTerminal.className = "col-detail col-detail-head";
    thTerminal.dataset.colIdx = "3";
    if (state.selected.colIdx === 3) thTerminal.classList.add("is-col-active");
    thTerminal.textContent = "Terminal";
    titleRow.appendChild(thTerminal);

    // Columns E+
    state.columns.forEach((col, i) => {
      const cIdx = FIXED_COLS + i;
      const th = document.createElement("th");
      th.scope = "col";
      th.className = "col-custom";
      th.dataset.colIdx = String(cIdx);
      if (state.selected.colIdx === cIdx) th.classList.add("is-col-active");

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "head-btn";
      btn.dataset.renameCol = col.id;
      btn.title = "Double-click to rename column";
      btn.textContent = col.label;
      th.appendChild(btn);
      titleRow.appendChild(th);
    });

    els.sheetThead.innerHTML = "";
    els.sheetThead.appendChild(letterRow);
    els.sheetThead.appendChild(titleRow);
  }

  function createLinkCell(rIdx, cIdx, href, label, ariaLabel) {
    const td = document.createElement("td");
    td.className = "sheet-cell cell-detail col-detail";
    td.dataset.rowIdx = String(rIdx);
    td.dataset.colIdx = String(cIdx);
    td.tabIndex = -1;
    if (state.selected.rowIdx === rIdx && state.selected.colIdx === cIdx) {
      td.classList.add("is-selected");
      td.tabIndex = 0;
    }
    const link = document.createElement("a");
    link.className = "key key--white detail-btn";
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = label;
    link.setAttribute("aria-label", ariaLabel);
    td.appendChild(link);
    return td;
  }

  function renderTable() {
    renderHeaders();

    const frag = document.createDocumentFragment();
    const totalCols = FIXED_COLS + state.columns.length;

    state.filtered.forEach((stock, rIdx) => {
      const tr = document.createElement("tr");
      tr.dataset.rowIdx = String(rIdx);
      if (rIdx === state.selected.rowIdx) {
        tr.classList.add("is-row-active");
      }

      const rowNumCell = document.createElement("th");
      rowNumCell.scope = "row";
      rowNumCell.className = "row-num";
      rowNumCell.textContent = String(rIdx + 1);
      tr.appendChild(rowNumCell);

      // Col A: Ticker + light small full name
      const tdTicker = document.createElement("td");
      tdTicker.className = "sheet-cell col-ticker";
      tdTicker.dataset.rowIdx = String(rIdx);
      tdTicker.dataset.colIdx = "0";
      tdTicker.tabIndex = -1;
      if (state.selected.rowIdx === rIdx && state.selected.colIdx === 0) {
        tdTicker.classList.add("is-selected");
        tdTicker.tabIndex = 0;
      }

      const wrap = document.createElement("div");
      wrap.className = "ticker-wrap";
      const symEl = document.createElement("span");
      symEl.className = "ticker-symbol";
      symEl.textContent = stock.symbol;
      const nameEl = document.createElement("span");
      nameEl.className = "ticker-name";
      nameEl.textContent = stock.companyName;
      wrap.appendChild(symEl);
      wrap.appendChild(nameEl);
      tdTicker.appendChild(wrap);
      tr.appendChild(tdTicker);

      // Col B: Current price
      const tdPrice = document.createElement("td");
      tdPrice.className = "sheet-cell cell-price col-price";
      tdPrice.dataset.rowIdx = String(rIdx);
      tdPrice.dataset.colIdx = "1";
      tdPrice.tabIndex = -1;
      if (state.selected.rowIdx === rIdx && state.selected.colIdx === 1) {
        tdPrice.classList.add("is-selected");
        tdPrice.tabIndex = 0;
      }
      renderPriceCellContent(tdPrice, stock, rIdx);
      tr.appendChild(tdPrice);

      // Col C: Screener Detail button
      tr.appendChild(createLinkCell(rIdx, 2, screenerUrl(stock.symbol), "Detail", `Open ${stock.symbol} on Screener`));

      // Col D: TradingView Terminal Chart button
      tr.appendChild(createLinkCell(rIdx, 3, tradingviewUrl(stock.symbol), "Chart", `Open ${stock.symbol} chart on TradingView`));

      // Cols E+
      for (let c = FIXED_COLS; c < totalCols; c++) {
        const td = document.createElement("td");
        td.className = "sheet-cell cell-custom col-custom";
        td.dataset.rowIdx = String(rIdx);
        td.dataset.colIdx = String(c);
        td.tabIndex = -1;
        if (state.selected.rowIdx === rIdx && state.selected.colIdx === c) {
          td.classList.add("is-selected");
          td.tabIndex = 0;
        }
        renderCustomCellContent(td, rIdx, c);
        tr.appendChild(td);
      }

      frag.appendChild(tr);
    });

    els.sheetTbody.innerHTML = "";
    els.sheetTbody.appendChild(frag);
  }

  function renderPriceCellContent(td, stock, rIdx) {
    const raw = getRawCellValue(rIdx, 1);
    const span = document.createElement("span");
    if (!raw) {
      span.className = "price-text is-missing";
      span.textContent = "—";
    } else {
      const evaluated = evaluateCell(raw, rIdx, 1);
      const num = Number(evaluated);
      span.className = "price-text";
      span.textContent = Number.isFinite(num) ? formatINR(num) : evaluated;
    }
    td.innerHTML = "";
    td.appendChild(span);
  }

  function renderCustomCellContent(td, rIdx, cIdx) {
    const raw = getRawCellValue(rIdx, cIdx);
    const evaluated = raw.startsWith("=") ? evaluateCell(raw, rIdx, cIdx) : raw;
    const isNum = evaluated !== "" && Number.isFinite(Number(String(evaluated).replace(/,/g, "")));
    td.classList.toggle("is-numeric", isNum);
    td.textContent = evaluated;
  }

  function refreshAllComputedCells() {
    const rows = els.sheetTbody.querySelectorAll("tr");
    rows.forEach((tr) => {
      const rIdx = Number(tr.dataset.rowIdx);
      const stock = state.filtered[rIdx];
      if (!stock) return;
      const cells = tr.querySelectorAll("td.sheet-cell");
      cells.forEach((td) => {
        const cIdx = Number(td.dataset.colIdx);
        if (cIdx === 1) renderPriceCellContent(td, stock, rIdx);
        else if (cIdx >= FIXED_COLS) renderCustomCellContent(td, rIdx, cIdx);
      });
    });
  }

  function syncSelectionUI(focusCell = false) {
    const { rowIdx, colIdx } = state.selected;
    const coord = `${colIndexToLetter(colIdx)}${rowIdx + 1}`;

    // Update active row/col highlight
    els.sheetThead.querySelectorAll("th.is-col-active").forEach((el) => el.classList.remove("is-col-active"));
    els.sheetThead.querySelectorAll(`th[data-col-idx="${colIdx}"]`).forEach((el) => el.classList.add("is-col-active"));

    els.sheetTbody.querySelectorAll("tr.is-row-active").forEach((el) => el.classList.remove("is-row-active"));
    els.sheetTbody.querySelectorAll("td.is-selected").forEach((el) => {
      el.classList.remove("is-selected");
      el.tabIndex = -1;
    });

    const targetRow = els.sheetTbody.querySelector(`tr[data-row-idx="${rowIdx}"]`);
    if (targetRow) {
      targetRow.classList.add("is-row-active");
      const targetCell = targetRow.querySelector(`td[data-col-idx="${colIdx}"]`);
      if (targetCell) {
        targetCell.classList.add("is-selected");
        targetCell.tabIndex = 0;
        if (focusCell) {
          targetCell.focus({ preventScroll: false });
          targetCell.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
    }

    const stock = state.filtered[rowIdx];
    if (stock) {
      const mcapPart = stock.marketCap ? `, ${stock._mcapLabel}, ${formatMarketCapCr(stock.marketCap)}` : "";
      els.selectionSummary.textContent = `${coord} ${stock.symbol} (${stock.industry}${mcapPart})`;
    }
  }

  function selectCell(rowIdx, colIdx, focusCell = true) {
    const maxRow = Math.max(0, state.filtered.length - 1);
    const maxCol = FIXED_COLS - 1 + state.columns.length;
    state.selected.rowIdx = Math.min(Math.max(0, rowIdx), maxRow);
    state.selected.colIdx = Math.min(Math.max(0, colIdx), maxCol);
    syncSelectionUI(focusCell);
  }

  function startInlineEdit(rowIdx, colIdx, seedChar = null) {
    if (!isEditableCol(colIdx)) return;
    if (state.editing) commitInlineEdit(true);

    const td = els.sheetTbody.querySelector(`td[data-row-idx="${rowIdx}"][data-col-idx="${colIdx}"]`);
    if (!td) return;

    const currentRaw = getRawCellValue(rowIdx, colIdx);
    const initial = seedChar !== null ? seedChar : currentRaw;
    state.editing = { rowIdx, colIdx, prevRaw: currentRaw };

    const input = document.createElement("input");
    input.type = "text";
    input.className = colIdx === 1 ? "cell-editor cell-editor--num" : "cell-editor";
    input.value = initial;
    input.setAttribute("aria-label", `Edit cell ${colIndexToLetter(colIdx)}${rowIdx + 1}`);

    td.appendChild(input);
    input.focus();
    if (seedChar === null) {
      input.select();
    } else {
      input.setSelectionRange(initial.length, initial.length);
    }

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        commitInlineEdit(true);
        selectCell(rowIdx + (e.shiftKey ? -1 : 1), colIdx, true);
      } else if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        commitInlineEdit(true);
        selectCell(rowIdx, colIdx + (e.shiftKey ? -1 : 1), true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        commitInlineEdit(false);
        selectCell(rowIdx, colIdx, true);
      }
    });

    input.addEventListener("blur", () => {
      if (state.editing) {
        commitInlineEdit(true);
      }
    });
  }

  function commitInlineEdit(save) {
    if (!state.editing) return;
    const { rowIdx, colIdx, prevRaw } = state.editing;
    const td = els.sheetTbody.querySelector(`td[data-row-idx="${rowIdx}"][data-col-idx="${colIdx}"]`);
    const input = td ? td.querySelector(".cell-editor") : null;
    const nextVal = input ? input.value : prevRaw;
    state.editing = null;

    if (input) input.remove();
    if (save) {
      setRawCellValue(rowIdx, colIdx, nextVal);
    }
    refreshAllComputedCells();
    syncSelectionUI(false);
  }

  function startHeaderRename(colId) {
    const th = els.sheetThead.querySelector(`th button[data-rename-col="${colId}"]`)?.closest("th");
    const col = state.columns.find((c) => c.id === colId);
    if (!th || !col) return;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "col-rename-input";
    input.value = col.label;
    input.setAttribute("aria-label", "Rename column");

    th.innerHTML = "";
    th.appendChild(input);
    input.focus();
    input.select();

    const finish = (save) => {
      const nextName = input.value.trim();
      if (save && nextName) {
        col.label = nextName;
        savePersisted();
      }
      renderHeaders();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });

    input.addEventListener("blur", () => finish(true), { once: true });
  }

  async function loadInitialStocks() {
    setViewState("loading");
    try {
      let stocks = null;
      try {
        const res = await fetch("/api/stocks", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.stocks)) {
            stocks = data.stocks;
          }
        }
      } catch (_) {
        // Fallback to CSV below
      }

      if (!stocks) {
        const csvRes = await fetch("/research/nifty500_list.csv", { cache: "no-store" });
        if (!csvRes.ok) {
          throw new Error(`HTTP ${csvRes.status} reading nifty500_list.csv`);
        }
        const csvText = await csvRes.text();
        stocks = parseCsv(csvText);

        try {
          const cacheRes = await fetch("/research/price_cache.json", { cache: "no-store" });
          if (cacheRes.ok) {
            const cache = await cacheRes.json();
            for (const item of stocks) {
              const cached = cache[item.symbol];
              if (cached) {
                item.price = cached.price ?? null;
                item.changePct = cached.changePct ?? null;
                item.marketCap = cached.marketCap ?? null;
                item.updatedAt = cached.updatedAt ?? null;
              }
            }
          }
        } catch (_) {
          // Price cache optional
        }
      }

      if (!stocks.length) {
        throw new Error("No Nifty 500 records found.");
      }

      state.stocks = stocks;
      populateIndustries();
      computeMarketCapQuartiles();
      applyFilterAndSort();

      const loadedCount = stocks.filter((s) => s.price !== null && s.price !== undefined).length;
      if (loadedCount > 0) {
        els.syncStatus.textContent = `${loadedCount}/${stocks.length} cached prices`;
        els.syncStatus.className = "sync-status num is-done";
      }
    } catch (err) {
      setViewState("error", `Unable to load Nifty 500 list: ${err.message}`);
    }
  }

  async function fetchLivePrices() {
    if (state.fetchingPrices || state.stocks.length === 0) return;
    state.fetchingPrices = true;
    els.fetchPricesBtn.disabled = true;
    els.fetchPricesBtn.textContent = "Fetching prices…";
    els.syncStatus.className = "sync-status num";

    const symbols = state.stocks.map((s) => s.symbol);
    const stockMap = new Map(state.stocks.map((s) => [s.symbol, s]));
    const batchSize = 50;
    let completed = 0;
    let resolved = 0;

    try {
      for (let i = 0; i < symbols.length; i += batchSize) {
        const chunk = symbols.slice(i, i + batchSize);
        const res = await fetch("/api/prices/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbols: chunk, force: true })
        });
        if (!res.ok) {
          throw new Error(`Price API unavailable (${res.status})`);
        }
        const data = await res.json();
        const prices = data.prices || {};
        for (const [sym, info] of Object.entries(prices)) {
          const item = stockMap.get(sym);
          if (item && info && info.price !== undefined) {
            item.price = info.price;
            item.changePct = info.changePct;
            if (info.marketCap !== undefined && info.marketCap !== null) {
              item.marketCap = info.marketCap;
            }
            item.updatedAt = info.updatedAt;
            resolved++;
          }
        }
        completed += chunk.length;
        els.syncStatus.textContent = `Prices ${completed}/${symbols.length}`;
        refreshAllComputedCells();
      }

      computeMarketCapQuartiles();
      applyFilterAndSort();

      const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      els.syncStatus.textContent = `${resolved}/${symbols.length} live at ${timeStr}`;
      els.syncStatus.className = "sync-status num is-done";
    } catch (err) {
      els.syncStatus.textContent = "Run server.py for live prices";
      els.syncStatus.className = "sync-status num is-error";
    } finally {
      state.fetchingPrices = false;
      els.fetchPricesBtn.disabled = false;
      els.fetchPricesBtn.textContent = "Fetch live prices";
    }
  }

  // Event wiring
  els.searchInput.addEventListener("input", (e) => {
    state.search = e.target.value;
    applyFilterAndSort();
  });

  els.industrySelect.addEventListener("change", (e) => {
    state.industry = e.target.value;
    applyFilterAndSort();
  });

  els.mcapSelect.addEventListener("change", (e) => {
    state.mcapTier = e.target.value;
    applyFilterAndSort();
  });

  els.clearFilterBtn.addEventListener("click", () => {
    state.search = "";
    state.industry = "";
    state.mcapTier = "";
    els.searchInput.value = "";
    els.industrySelect.value = "";
    els.mcapSelect.value = "";
    applyFilterAndSort();
  });

  els.retryLoadBtn.addEventListener("click", loadInitialStocks);
  els.fetchPricesBtn.addEventListener("click", fetchLivePrices);

  els.sheetThead.addEventListener("click", (e) => {
    const sortBtn = e.target.closest("button[data-sort]");
    if (sortBtn) {
      const key = sortBtn.dataset.sort;
      if (state.sortBy === key) {
        if (state.sortDir === "asc") state.sortDir = "desc";
        else state.sortBy = null;
      } else {
        state.sortBy = key;
        state.sortDir = "asc";
      }
      applyFilterAndSort();
    }
  });

  els.sheetThead.addEventListener("dblclick", (e) => {
    const renameBtn = e.target.closest("button[data-rename-col]");
    if (renameBtn) {
      startHeaderRename(renameBtn.dataset.renameCol);
    }
  });

  els.sheetTbody.addEventListener("click", (e) => {
    const td = e.target.closest("td.sheet-cell");
    if (!td || e.target.closest(".cell-editor")) return;
    const rIdx = Number(td.dataset.rowIdx);
    const cIdx = Number(td.dataset.colIdx);
    const clickedDetail = Boolean(e.target.closest(".detail-btn"));
    selectCell(rIdx, cIdx, !clickedDetail);
  });

  els.sheetTbody.addEventListener("dblclick", (e) => {
    const td = e.target.closest("td.sheet-cell");
    if (!td || e.target.closest(".cell-editor") || e.target.closest(".detail-btn")) return;
    const rIdx = Number(td.dataset.rowIdx);
    const cIdx = Number(td.dataset.colIdx);
    if (!isEditableCol(cIdx)) return;
    selectCell(rIdx, cIdx, false);
    startInlineEdit(rIdx, cIdx);
  });

  els.sheetTbody.addEventListener("keydown", (e) => {
    if (state.editing) return;
    const td = e.target.closest("td.sheet-cell");
    if (!td) return;

    const rIdx = state.selected.rowIdx;
    const cIdx = state.selected.colIdx;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      selectCell(rIdx + 1, cIdx, true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      selectCell(rIdx - 1, cIdx, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      selectCell(rIdx, cIdx + 1, true);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      selectCell(rIdx, cIdx - 1, true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      selectCell(rIdx, cIdx + (e.shiftKey ? -1 : 1), true);
    } else if (e.key === "Enter" || e.key === "F2") {
      if ((cIdx === 2 || cIdx === 3) && e.key === "Enter" && !e.target.closest(".detail-btn")) {
        e.preventDefault();
        const stock = state.filtered[rIdx];
        if (stock) {
          const targetUrl = cIdx === 2 ? screenerUrl(stock.symbol) : tradingviewUrl(stock.symbol);
          window.open(targetUrl, "_blank", "noopener,noreferrer");
        }
      } else if (isEditableCol(cIdx)) {
        e.preventDefault();
        startInlineEdit(rIdx, cIdx);
      }
    } else if (e.key === "Backspace" || e.key === "Delete") {
      if (isEditableCol(cIdx)) {
        e.preventDefault();
        setRawCellValue(rIdx, cIdx, "");
        refreshAllComputedCells();
        syncSelectionUI(true);
      }
    } else if (
      isEditableCol(cIdx) &&
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      e.preventDefault();
      startInlineEdit(rIdx, cIdx, e.key);
    }
  });

  loadPersisted();
  loadInitialStocks();
})();
