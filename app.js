/* InvestTrack — personal US stocks + crypto + funding tracker.
   Everything you enter is saved only in this browser (IndexedDB). Nothing personal is ever sent anywhere.
   Network use: public market prices (CoinGecko, Finnhub with your own key, the shared delayed snapshot),
   the USD→PHP market rate, and public news feeds. */
'use strict';

const APP_ID = 'invest-tracker';
const DB_NAME = 'invest-tracker';
const BACKUP_VERSION = 1;

// Where the shared public market snapshot lives (published by .github/workflows/market-data.yml)
const DATA_BASE = (() => {
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    const owner = h.split('.')[0];
    const repo = location.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
    return `https://raw.githubusercontent.com/${owner}/${repo}/data/`;
  }
  return './data/';
})();

/* ================= utilities ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad2 = n => String(n).padStart(2, '0');
const localDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const today = () => localDate(new Date());
const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const num = v => { if (v === '' || v == null) return NaN; return Number(String(v).replace(/[,₱$\s]/g, '')); };
const ok = v => typeof v === 'number' && isFinite(v);
const sum = (a, f = x => x) => a.reduce((s, x) => s + (f(x) || 0), 0);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = s => { if (!s) return '—'; const d = typeof s === 'string' ? parseDate(s) : new Date(s); return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };
const fmtTime = ms => { const d = new Date(ms); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const fmtStamp = ms => { if (!ms) return '—'; const d = new Date(ms); const sameDay = localDate(d) === today(); return (sameDay ? 'today ' : `${MONTHS[d.getMonth()]} ${d.getDate()}, `) + fmtTime(ms); };
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`; return `${Math.round(s / 86400)} d ago`;
}
const CUR = { PHP: '₱', USD: '$' };
function decimalsFor(v) { const a = Math.abs(v); if (a === 0 || a >= 1) return 2; if (a >= 0.01) return 4; return 6; }
function fmtNum(v, dec) { return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
// money as HTML (blurred when amounts are hidden)
function money(v, cur, { sign = false, dec } = {}) {
  if (!ok(v)) return '<span class="faint">—</span>';
  const d = dec ?? decimalsFor(v);
  const s = sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '');
  return `<span class="money num">${s}${CUR[cur]}${fmtNum(Math.abs(v), d)}</span>`;
}
function moneyTxt(v, cur, dec) { if (!ok(v)) return '—'; return (v < 0 ? '−' : '') + CUR[cur] + fmtNum(Math.abs(v), dec ?? decimalsFor(v)); }
function compact(v, cur) {
  if (!ok(v)) return '—'; const a = Math.abs(v), s = v < 0 ? '−' : '', c = cur ? CUR[cur] : '';
  if (a >= 1e9) return s + c + (a / 1e9).toFixed(2) + 'B'; if (a >= 1e6) return s + c + (a / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return s + c + (a / 1e3).toFixed(1) + 'K'; return s + c + fmtNum(a, a < 10 ? decimalsFor(a) : 0);
}
const pct = (v, sign = true) => ok(v) ? `${sign && v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%` : '—';
const qtyFmt = v => ok(v) ? (+v.toFixed(8)).toLocaleString('en-US', { maximumFractionDigits: 8 }) : '—';
const cls = v => !ok(v) || Math.abs(v) < 1e-9 ? 'flat' : v > 0 ? 'pos' : 'neg';
const chip = (v, txt) => `<span class="chip ${cls(v)}">${cls(v) === 'pos' ? '▲' : cls(v) === 'neg' ? '▼' : ''} ${txt}</span>`;
function hashColor(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 24% 44%)`; }
const PALETTE = ['#5F7586', '#B58C35', '#627F57', '#BF7A5C', '#8B5E83', '#4F8A8B', '#C9A043', '#7A6A9B', '#9C6B4E', '#6F9161', '#A89C8A', '#8F8576'];

async function fetchWithTimeout(url, ms = 12000, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...opts, signal: ctl.signal, cache: 'no-store' }); if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return r; }
  finally { clearTimeout(t); }
}
const getJSON = (u, ms) => fetchWithTimeout(u, ms).then(r => r.json());

/* ================= storage (IndexedDB, per device) ================= */
const store = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return this.db;
  },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  async set(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
};

const defaults = () => ({
  v: 1, mode: 'empty', // empty | demo | personal
  settings: { look: { mode: 'auto' }, finnhubKey: '', fxMode: 'live', fxManual: null, hide: false },
  stocks: [], crypto: [], fundStocks: [], fundCrypto: [], dividends: [], snapshots: [], coins: {},
});
let S = defaults();
let C = { stockQ: {}, cryptoQ: {}, fx: null, news: null, snap: null, status: {} };

async function save() {
  try { await store.set('state', JSON.parse(JSON.stringify(S))); }
  catch (e) { toast('Could not save on this device: ' + e.message); }
}
const saveCache = () => store.set('cache', JSON.parse(JSON.stringify(C))).catch(() => {});
function markPersonal() {
  if (S.mode === 'empty') S.mode = 'personal';
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

/* ================= calculations ================= */
const byDate = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.ts || 0) - (b.ts || 0);

// Average-cost method. Sells reduce cost basis at the average cost; the difference is realized P/L.
function positions(txs, keyOf) {
  const map = new Map(); let error = null;
  for (const t of [...txs].sort(byDate)) {
    const k = keyOf(t);
    if (!map.has(k)) map.set(k, { key: k, sym: t.sym, name: t.name, coin: t.coin, image: t.image, qty: 0, cost: 0, realized: 0, costSold: 0, proceeds: 0, bought: 0, txs: [] });
    const p = map.get(k); p.txs.push(t); p.name = t.name || p.name; if (t.image) p.image = t.image;
    const q = +t.qty, px = +t.price, fee = +t.fee || 0;
    if (t.type === 'buy') { p.qty += q; p.cost += q * px + fee; p.bought += q * px + fee; }
    else {
      if (q > p.qty + 1e-9 && !error) error = { tx: t, held: p.qty };
      const avg = p.qty > 0 ? p.cost / p.qty : 0, used = Math.min(q, p.qty);
      p.realized += used * px - fee - avg * used; p.costSold += avg * used; p.proceeds += q * px - fee;
      p.cost -= avg * used; p.qty -= used;
      if (p.qty < 1e-10) { p.qty = 0; p.cost = 0; }
    }
  }
  return { list: [...map.values()], error };
}
const stockKey = t => t.sym, coinKey = t => t.coin;

function assetBook(kind) {
  const txs = kind === 'stocks' ? S.stocks : S.crypto;
  const { list } = positions(txs, kind === 'stocks' ? stockKey : coinKey);
  const Q = kind === 'stocks' ? C.stockQ : C.cryptoQ;
  let missing = 0;
  for (const p of list) {
    const q = Q[kind === 'stocks' ? p.sym : p.coin];
    p.q = q; p.avg = p.qty > 0 ? p.cost / p.qty : null;
    p.price = q && ok(q.price) ? q.price : null;
    p.value = p.qty > 0 && ok(p.price) ? p.qty * p.price : (p.qty > 0 ? null : 0);
    p.upl = ok(p.value) && p.qty > 0 ? p.value - p.cost : null;
    p.uplPct = ok(p.upl) && p.cost > 0 ? p.upl / p.cost * 100 : null;
    p.day = p.qty > 0 && q && ok(q.change) ? q.change * p.qty : null;
    if (p.qty > 0 && !ok(p.price)) missing++;
  }
  const open = list.filter(p => p.qty > 0).sort((a, b) => (b.value ?? b.cost) - (a.value ?? a.cost));
  const closed = list.filter(p => p.qty <= 0);
  const cost = sum(open, p => p.cost);
  const value = missing ? null : sum(open, p => p.value);
  const realized = sum(list, p => p.realized);
  const costSold = sum(list, p => p.costSold);
  const day = open.some(p => !ok(p.day)) ? null : sum(open, p => p.day);
  const upl = ok(value) ? value - cost : null;
  const buys = sum(txs.filter(t => t.type === 'buy'), t => t.qty * t.price + (+t.fee || 0));
  const sells = sum(txs.filter(t => t.type === 'sell'), t => t.qty * t.price - (+t.fee || 0));
  const funded = kind === 'stocks' ? sum(S.fundStocks, f => f.usd) : sum(S.fundCrypto, f => f.php);
  const fundCount = kind === 'stocks' ? S.fundStocks.length : S.fundCrypto.length;
  const usdMissing = kind === 'stocks' ? S.fundStocks.filter(f => !(f.usd > 0)).length : 0;
  const income = kind === 'stocks' ? sum(S.dividends || [], d => d.amount - (d.tax || 0)) : 0; // dividends after tax
  // estimated uninvested cash at the broker (unknown while any GoTrade deposit is missing its USD amount)
  const cash = fundCount && !usdMissing ? funded - buys + sells + income : null;
  const prevValue = ok(value) && ok(day) ? value - day : null;
  return { kind, cur: kind === 'stocks' ? 'USD' : 'PHP', list, open, closed, cost, value, realized, costSold, upl, uplPct: ok(upl) && cost > 0 ? upl / cost * 100 : null,
    day, dayPct: ok(prevValue) && prevValue > 0 ? day / prevValue * 100 : null, missing, cash, funded, buys, sells, income, usdMissing,
    totalPL: ok(upl) ? upl + realized + income : null, totalPLPct: ok(upl) && cost + costSold > 0 ? (upl + realized + income) / (cost + costSold) * 100 : null };
}

function avgFundRate() {
  const f = S.fundStocks.filter(x => x.usd > 0 && x.php > 0);
  return f.length ? { rate: sum(f, x => x.php) / sum(f, x => x.usd), n: f.length } : null;
}
// USD→PHP rate used only for the combined (PHP) dashboard view. Always shown next to the numbers.
function fxRate() {
  const avg = avgFundRate(); const m = S.settings.fxMode;
  if (m === 'manual' && ok(S.settings.fxManual) && S.settings.fxManual > 0) return { rate: S.settings.fxManual, label: 'your manual rate', short: 'Manual' };
  if (m === 'avg' && avg) return { rate: avg.rate, label: `your average GoTrade funding rate (${avg.n} deposits)`, short: 'Your avg' };
  if (C.fx && ok(C.fx.rate)) {
    const stale = Date.now() - C.fx.fetchedAt > 36 * 3600e3;
    return { rate: C.fx.rate, label: `market rate from ExchangeRate-API, ${fmtDate(C.fx.time)}${stale ? ' (cached — offline)' : ''}`, short: stale ? 'Market (cached)' : 'Market' };
  }
  if (avg) return { rate: avg.rate, label: `your average GoTrade funding rate (market rate unavailable)`, short: 'Your avg' };
  return null;
}

function portfolio() {
  const st = assetBook('stocks'), cr = assetBook('crypto'), fx = fxRate();
  const r = fx?.rate;
  const sV = ok(st.value) && r ? st.value * r : (st.open.length ? null : 0);
  const cV = cr.value;
  const value = ok(sV) && ok(cV) ? sV + cV : null;
  const cost = r || !st.open.length ? st.cost * (r || 0) + cr.cost : null;
  const upl = ok(value) && ok(cost) ? value - cost : null;
  const realized = r || !(st.realized + st.income) ? (st.realized + st.income) * (r || 0) + cr.realized : null; // trading gains + dividends
  const costSold = r || !st.costSold ? st.costSold * (r || 0) + cr.costSold : null;
  const totalPL = ok(upl) && ok(realized) ? upl + realized : null;
  const base = ok(cost) && ok(costSold) ? cost + costSold : null;
  const day = ok(st.day) && ok(cr.day) && r ? st.day * r + cr.day : null;
  const fundPHP = sum(S.fundStocks, f => f.php) + sum(S.fundCrypto, f => f.php);
  const cashOk = (st.cash == null || st.cash >= -0.005) && (cr.cash == null || cr.cash >= -0.005);
  const cashPHP = r && cashOk && !st.usdMissing ? Math.max(0, st.cash || 0) * r + Math.max(0, cr.cash || 0) : null;
  return { st, cr, fx, sV, cV, value, cost, upl, realized, totalPL, totalPLPct: ok(totalPL) && base > 0 ? totalPL / base * 100 : null,
    uplPct: ok(upl) && cost > 0 ? upl / cost * 100 : null, day, fundPHP, cashPHP, cashOk,
    hasAny: S.stocks.length + S.crypto.length + S.fundStocks.length + S.fundCrypto.length > 0 };
}

function recordSnapshot() {
  const P = portfolio();
  if (!ok(P.value) || !ok(P.cost) || (!P.st.open.length && !P.cr.open.length)) return;
  const d = today(); const snap = { d, v: +P.value.toFixed(2), c: +P.cost.toFixed(2), s: P.st.value, k: P.cr.value, fx: P.fx?.rate, demo: S.mode === 'demo' || undefined };
  const i = S.snapshots.findIndex(x => x.d === d);
  if (i >= 0) S.snapshots[i] = snap; else S.snapshots.push(snap);
  S.snapshots.sort((a, b) => a.d < b.d ? -1 : 1);
  save();
}

/* ================= market data ================= */
const POPULAR_COINS = [
  { coin: 'bitcoin', sym: 'BTC', name: 'Bitcoin' }, { coin: 'ethereum', sym: 'ETH', name: 'Ethereum' }, { coin: 'solana', sym: 'SOL', name: 'Solana' },
  { coin: 'ripple', sym: 'XRP', name: 'XRP' }, { coin: 'dogecoin', sym: 'DOGE', name: 'Dogecoin' }, { coin: 'cardano', sym: 'ADA', name: 'Cardano' },
  { coin: 'binancecoin', sym: 'BNB', name: 'BNB' }, { coin: 'tether', sym: 'USDT', name: 'Tether' }, { coin: 'usd-coin', sym: 'USDC', name: 'USDC' },
];
let busy = false;

async function loadSnapshot(force) {
  if (!force && C.snap && Date.now() - C.snap.checkedAt < 8 * 60e3) return C.snap;
  try {
    const j = await getJSON(DATA_BASE + 'quotes.json?t=' + Math.floor(Date.now() / 60e3));
    C.snap = { generatedAt: j.generatedAt, quotes: j.quotes, checkedAt: Date.now() };
    C.status.snapshot = { ok: true, at: Date.now() };
  } catch (e) { C.status.snapshot = { ok: false, error: e.message, at: Date.now() }; if (C.snap) C.snap.checkedAt = Date.now(); }
  return C.snap;
}

async function refreshStocks() {
  const held = [...new Set(positions(S.stocks, stockKey).list.filter(p => p.qty > 0).map(p => p.sym))];
  const extra = openSheetSym ? [openSheetSym] : [];
  const syms = [...new Set([...held, ...extra])];
  const snap = await loadSnapshot();
  const key = S.settings.finnhubKey.trim();
  let liveOk = 0, liveFail = 0, lastErr = '';
  for (const sym of syms) {
    const sq = snap?.quotes?.[sym];
    let got = null;
    if (key) {
      try {
        const j = await getJSON(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym.replace('-', '.'))}&token=${encodeURIComponent(key)}`, 10000);
        if (ok(j.c) && j.c > 0) { got = { price: j.c, change: j.d, changePct: j.dp, prevClose: j.pc, time: j.t ? j.t * 1000 : null, kind: 'live', source: 'Finnhub', fetchedAt: Date.now() }; liveOk++; }
        else { liveFail++; lastErr = `${sym}: no price from Finnhub`; }
      } catch (e) { liveFail++; lastErr = e.status === 429 ? 'Finnhub rate limit — try again in a minute' : e.status === 401 || e.status === 403 ? 'Finnhub key not accepted' : e.message; }
    }
    if (!got && sq && snap.generatedAt) got = { price: sq.price, change: sq.change, changePct: sq.changePct, prevClose: sq.prevClose, time: sq.time, kind: 'delayed', source: 'Delayed snapshot (Yahoo Finance via GitHub)', fetchedAt: snap.generatedAt };
    if (got) { got.spark = sq?.spark || C.stockQ[sym]?.spark; got.sparkT = sq?.sparkT || C.stockQ[sym]?.sparkT; C.stockQ[sym] = got; }
  }
  C.status.stocks = { at: Date.now(), ok: !syms.length || syms.every(s => C.stockQ[s] && Date.now() - C.stockQ[s].fetchedAt < 3 * 3600e3), live: liveOk, liveFail, error: lastErr || (C.status.snapshot?.ok === false && !key ? 'Delayed snapshot unavailable (' + C.status.snapshot.error + ')' : '') };
}

async function refreshCrypto() {
  const ids = [...new Set([...positions(S.crypto, coinKey).list.filter(p => p.qty > 0).map(p => p.coin), ...(openSheetCoin ? [openSheetCoin] : [])])];
  if (!ids.length) { C.status.crypto = { at: Date.now(), ok: true }; return; }
  try {
    const j = await getJSON(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=php&ids=${ids.map(encodeURIComponent).join(',')}&sparkline=true&price_change_percentage=24h`);
    for (const m of j) {
      C.cryptoQ[m.id] = { price: m.current_price, change: m.price_change_24h, changePct: m.price_change_percentage_24h, time: Date.parse(m.last_updated), kind: 'live', source: 'CoinGecko', fetchedAt: Date.now(),
        spark: (m.sparkline_in_7d?.price || []).filter((_, i, a) => i % 6 === 0 || i === a.length - 1).map(v => +v.toPrecision(6)), image: m.image, name: m.name, sym: (m.symbol || '').toUpperCase() };
      if (S.coins[m.id] && !S.coins[m.id].image) S.coins[m.id].image = m.image;
    }
    C.status.crypto = { at: Date.now(), ok: true };
  } catch (e) { C.status.crypto = { at: Date.now(), ok: false, error: e.status === 429 ? 'CoinGecko rate limit — prices will retry shortly' : e.message }; }
}

async function refreshFx() {
  if (C.fx && Date.now() - C.fx.fetchedAt < 3 * 3600e3) return;
  try {
    const j = await getJSON('https://open.er-api.com/v6/latest/USD');
    if (j.result === 'success' && ok(j.rates?.PHP)) C.fx = { rate: j.rates.PHP, time: j.time_last_update_unix * 1000, fetchedAt: Date.now(), source: 'ExchangeRate-API' };
  } catch { /* keep cached rate; label shows it */ }
}

// ---------- news ----------
const NEWS_DIRECT = [ // feeds that allow direct browser access
  { cat: 'us', source: 'MarketWatch Markets', url: 'https://feeds.content.dowjones.io/public/rss/mw_marketpulse' },
];
function parseRSS(xml, feed) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  return $$('item', doc).map(it => {
    const g = n => it.getElementsByTagName(n)[0]?.textContent?.trim() || '';
    const div = document.createElement('div'); div.innerHTML = g('description');
    let summary = (div.textContent || '').replace(/\s+/g, ' ').trim(); if (summary.length > 320) summary = summary.slice(0, 300).replace(/\s+\S*$/, '') + '…';
    const date = Date.parse(g('pubDate') || g('dc:date'));
    return { title: g('title'), link: g('link') || g('guid'), date: isNaN(date) ? null : date, summary, source: feed.source, cat: feed.cat };
  }).filter(a => a.title && /^https?:\/\//.test(a.link));
}
async function refreshNews() {
  const feeds = []; let arts = [];
  const tasks = [
    getJSON(DATA_BASE + 'news.json?t=' + Math.floor(Date.now() / 60e3)).then(j => {
      arts.push(...j.articles);
      for (const f of j.feeds) feeds.push({ ...f, via: 'snapshot', at: j.generatedAt });
    }).catch(e => feeds.push({ source: 'Shared news snapshot', cat: 'all', ok: false, error: e.message })),
    ...NEWS_DIRECT.map(f => fetchWithTimeout(f.url, 12000).then(r => r.text()).then(x => { const a = parseRSS(x, f); arts.push(...a); feeds.push({ source: f.source, cat: f.cat, ok: true, count: a.length, via: 'live' }); })
      .catch(e => feeds.push({ source: f.source, cat: f.cat, ok: false, error: e.message, via: 'live' }))),
  ];
  const key = S.settings.finnhubKey.trim();
  if (key) for (const [cat, fc] of [['us', 'general'], ['crypto', 'crypto']]) tasks.push(
    getJSON(`https://finnhub.io/api/v1/news?category=${fc}&token=${encodeURIComponent(key)}`).then(j => {
      const a = j.filter(n => n.headline && n.url).map(n => ({ title: n.headline, link: n.url, date: n.datetime * 1000, summary: (n.summary || '').slice(0, 320), source: n.source || 'Finnhub', cat }));
      arts.push(...a); feeds.push({ source: `Finnhub ${cat === 'us' ? 'market' : 'crypto'} news`, cat, ok: true, count: a.length, via: 'live' });
    }).catch(e => feeds.push({ source: `Finnhub ${cat} news`, cat, ok: false, error: e.message, via: 'live' })));
  await Promise.all(tasks);
  if (!arts.length && C.news?.items?.length) { C.news.feeds = feeds; C.news.failedAt = Date.now(); return; }
  const seen = new Set();
  const norm = t => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);
  arts = arts.filter(a => a.title && a.link).sort((a, b) => (b.date || 0) - (a.date || 0)).filter(a => {
    const k = norm(a.title), u = a.link.split('?')[0].replace(/\/$/, '');
    if (seen.has(k) || seen.has(u)) return false; seen.add(k); seen.add(u); return true;
  });
  // merge same-named sources from snapshot + live (keep live status if both)
  const fmap = new Map(); for (const f of feeds) { const k = f.source; if (!fmap.has(k) || (f.ok && !fmap.get(k).ok)) fmap.set(k, f); }
  C.news = { items: arts.slice(0, 250), feeds: [...fmap.values()], fetchedAt: Date.now() };
}

async function refreshAll({ manual = false, news = false } = {}) {
  if (busy) return; busy = true; $('#refreshBtn')?.classList.add('spin');
  try {
    if (!navigator.onLine) { if (manual) toast('You are offline — showing saved prices'); return; }
    if (manual) C.snap && (C.snap.checkedAt = 0);
    const jobs = [refreshFx(), refreshStocks(), refreshCrypto()];
    if (news || manual || !C.news || Date.now() - (C.news.fetchedAt || 0) > 15 * 60e3) jobs.push(refreshNews());
    await Promise.allSettled(jobs);
    C.status.lastAt = Date.now();
    recordSnapshot(); saveCache();
    if (manual) toast('Prices updated');
  } finally {
    busy = false; $('#refreshBtn')?.classList.remove('spin');
    if (!document.querySelector('.sheet input:focus, .sheet textarea:focus')) render(false); else updateStatus();
  }
}

function quoteLabel(q) {
  if (!q) return { cls: 'none', text: 'No price', long: 'No price available' };
  const age = Date.now() - q.fetchedAt;
  const asOf = q.time ? ` · price as of ${fmtStamp(q.time)}` : '';
  if (q.kind === 'live' && age < 15 * 60e3) return { cls: 'live', text: q.source === 'Finnhub' ? 'Real-time' : 'Live', long: `${q.source === 'Finnhub' ? 'Real-time' : 'Live'} · ${q.source}${asOf}` };
  if (q.kind === 'delayed' && age < 2 * 3600e3) return { cls: 'delayed', text: 'Delayed', long: `Delayed (refreshed about every 30 min) · ${q.source}, published ${fmtStamp(q.fetchedAt)}${asOf}` };
  return { cls: 'cached', text: 'Cached', long: `Cached — last fetched ${ago(q.fetchedAt)} (${q.source})${asOf}` };
}

function updateStatus() {
  const pill = $('#statusPill'); if (!pill) return;
  let s = 'live', t = '';
  const st = C.status;
  if (!navigator.onLine) { s = 'offline'; t = 'Offline · saved data'; }
  else if (!st.lastAt) { s = 'delayed'; t = 'Loading…'; }
  else {
    const q = [...Object.values(C.stockQ), ...Object.values(C.cryptoQ)].map(quoteLabel);
    if (st.stocks?.ok === false || st.crypto?.ok === false) { s = 'error'; t = 'Some prices failed'; }
    else if (q.some(x => x.cls === 'cached' || x.cls === 'none')) { s = 'error'; t = 'Some prices cached'; }
    else if (q.some(x => x.cls === 'delayed')) { s = 'delayed'; t = 'Delayed · ' + fmtTime(st.lastAt); }
    else t = 'Updated ' + fmtTime(st.lastAt);
  }
  pill.dataset.s = s; pill.querySelector('span').textContent = t; pill.title = t + ' — tap to refresh';
}

/* ================= charts ================= */
let chartDefs = {}, chartSeq = 0;
function chartSlot(def) { const id = 'c' + (++chartSeq); chartDefs[id] = def; return `<div class="chart" data-chart="${id}" style="height:${def.h || 220}px"></div>`; }
function mountCharts() {
  for (const el of $$('.chart[data-chart]')) {
    const d = chartDefs[el.dataset.chart]; if (!d) continue;
    const w = Math.max(240, el.clientWidth || 600);
    el.innerHTML = (d.type === 'bars' ? barsSVG : lineSVG)(d, w) + '<div class="tip"></div>';
    bindTip(el, d);
  }
}
function niceTicks(min, max, n = 4) {
  if (min === max) { const p = Math.abs(min) * 0.1 || 1; min -= p; max += p; }
  const span = max - min, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0))), r = step0 / mag;
  const step = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step, ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks };
}
function lineSVG(d, w) {
  const h = d.h || 220, P = { l: 54, r: 10, t: 12, b: 24 };
  const all = d.series.flatMap(s => s.points); if (!all.length) return '';
  let x0 = Math.min(...all.map(p => p.x)), x1 = Math.max(...all.map(p => p.x)); if (x0 === x1) { x0 -= 864e5; x1 += 864e5; }
  let ymin = Math.min(...all.map(p => p.y)), ymax = Math.max(...all.map(p => p.y));
  if (d.zero) ymin = Math.min(0, ymin);
  const { lo, hi, ticks } = niceTicks(ymin, ymax);
  const X = x => P.l + (x - x0) / (x1 - x0) * (w - P.l - P.r), Y = y => P.t + (1 - (y - lo) / (hi - lo || 1)) * (h - P.t - P.b);
  let g = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(d.label || 'chart')}"><defs>`;
  d.series.forEach((s, i) => g += `<linearGradient id="ag${i}${d.uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".32"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`);
  g += '</defs>';
  for (const t of ticks) g += `<line class="grid-l" x1="${P.l}" x2="${w - P.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${P.l - 8}" y="${Y(t) + 3.5}" text-anchor="end">${esc(compact(t, d.cur))}</text>`;
  const nx = Math.min(5, Math.max(2, Math.floor(w / 110)));
  for (let i = 0; i < nx; i++) { const xv = x0 + (x1 - x0) * i / (nx - 1); const dt = new Date(xv); g += `<text class="axis" x="${X(xv)}" y="${h - 6}" text-anchor="${i === 0 ? 'start' : i === nx - 1 ? 'end' : 'middle'}">${MONTHS[dt.getMonth()]} ${(x1 - x0) > 300 * 864e5 ? "'" + String(dt.getFullYear()).slice(2) : dt.getDate()}</text>`; }
  d.series.forEach((s, i) => {
    const pts = s.points.map(p => [X(p.x), Y(p.y)]); if (!pts.length) return;
    let path = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`; let len = 0;
    for (let k = 1; k < pts.length; k++) {
      if (s.step) { path += `H${pts[k][0].toFixed(1)}V${pts[k][1].toFixed(1)}`; len += Math.abs(pts[k][0] - pts[k - 1][0]) + Math.abs(pts[k][1] - pts[k - 1][1]); }
      else { path += `L${pts[k][0].toFixed(1)},${pts[k][1].toFixed(1)}`; len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); }
    }
    if (pts.length === 1) g += `<circle cx="${pts[0][0]}" cy="${pts[0][1]}" r="4" fill="${s.color}"/>`;
    if (s.area && pts.length > 1) g += `<path class="area" d="${path}V${h - P.b}H${pts[0][0].toFixed(1)}Z" fill="url(#ag${i}${d.uid})"/>`;
    g += `<path class="draw" style="--len:${Math.ceil(len) + 2}" d="${path}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2.4}" ${s.dash ? 'stroke-dasharray="5 5"' : ''} stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  g += `<line class="hl" x1="0" x2="0" y1="${P.t}" y2="${h - P.b}" stroke="var(--line-2)" stroke-width="1" opacity="0"/>`;
  d.series.forEach((s, i) => g += `<circle class="hd" data-i="${i}" r="4.5" fill="var(--card)" stroke="${s.color}" stroke-width="2.4" opacity="0"/>`);
  d._geo = { X, Y, x0, x1, w, h, P };
  return g + '</svg>';
}
function barsSVG(d, w) {
  const h = d.h || 220, P = { l: 54, r: 6, t: 12, b: 24 }, n = d.cats.length; if (!n) return '';
  const totals = d.cats.map((_, i) => sum(d.series, s => s.values[i]));
  const { lo, hi, ticks } = niceTicks(0, Math.max(...totals, 1));
  const Y = y => P.t + (1 - (y - lo) / (hi - lo || 1)) * (h - P.t - P.b);
  const bw = (w - P.l - P.r) / n, gap = Math.min(10, bw * .28);
  let g = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(d.label || 'chart')}">`;
  for (const t of ticks) g += `<line class="grid-l" x1="${P.l}" x2="${w - P.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${P.l - 8}" y="${Y(t) + 3.5}" text-anchor="end">${esc(compact(t, d.cur))}</text>`;
  const every = Math.ceil(n / Math.max(2, Math.floor(w / 56)));
  d.cats.forEach((c, i) => {
    let base = 0; const x = P.l + i * bw + gap / 2;
    d.series.forEach(s => { const v = s.values[i] || 0; if (v > 0) { const y1 = Y(base + v), y0 = Y(base); g += `<rect class="bar" style="animation-delay:${i * 25}ms" x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${(bw - gap).toFixed(1)}" height="${Math.max(0, y0 - y1).toFixed(1)}" rx="${Math.min(5, (bw - gap) / 3)}" fill="${s.color}"/>`; } base += v; });
    if (i % every === 0) g += `<text class="axis" x="${(x + (bw - gap) / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle">${esc(c.short)}</text>`;
  });
  d._geo = { bw, P, w, h, n };
  return g + '</svg>';
}
function bindTip(el, d) {
  const tip = el.querySelector('.tip'), svg = el.querySelector('svg'); if (!svg || !d._geo) return;
  const hide = () => { tip.classList.remove('on'); svg.querySelector('.hl')?.setAttribute('opacity', 0); $$('.hd', svg).forEach(c => c.setAttribute('opacity', 0)); };
  el.onpointerleave = hide;
  el.onpointermove = e => {
    const r = svg.getBoundingClientRect(), mx = (e.clientX - r.left) * (d._geo.w / r.width);
    if (d.type === 'bars') {
      const { bw, P, n } = d._geo; const i = Math.floor((mx - P.l) / bw); if (i < 0 || i >= n) return hide();
      const c = d.cats[i];
      tip.innerHTML = `<b>${esc(c.long)}</b>` + d.series.map(s => `<div><span style="color:${s.color}">●</span> ${esc(s.name)}: ${moneyTxt(s.values[i] || 0, d.cur)}</div>`).join('') + (d.series.length > 1 ? `<div class="faint">Total ${moneyTxt(sum(d.series, s => s.values[i]), d.cur)}</div>` : '');
      tip.style.left = ((P.l + (i + .5) * bw) / d._geo.w * 100) + '%'; tip.style.top = '20px'; tip.classList.add('on'); return;
    }
    const { X, Y } = d._geo; const main = d.series[0].points.length ? d.series[0] : d.series.find(s => s.points.length);
    let best = null, bd = 1e9; for (const p of main.points) { const dd = Math.abs(X(p.x) - mx); if (dd < bd) { bd = dd; best = p; } }
    if (!best) return;
    const xs = X(best.x); svg.querySelector('.hl').setAttribute('x1', xs); svg.querySelector('.hl').setAttribute('x2', xs); svg.querySelector('.hl').setAttribute('opacity', 1);
    let rows = '', topY = 1e9;
    d.series.forEach((s, i) => {
      let p = null; for (const q of s.points) if (q.x <= best.x + 1) p = q; // value at or before x (step-friendly)
      const c = $(`.hd[data-i="${i}"]`, svg);
      if (p) { const y = Y(p.y); topY = Math.min(topY, y); c.setAttribute('cx', xs); c.setAttribute('cy', y); c.setAttribute('opacity', 1); rows += `<div><span style="color:${s.color}">●</span> ${esc(s.name)}: ${moneyTxt(p.y, d.cur)}</div>`; }
      else c.setAttribute('opacity', 0);
    });
    tip.innerHTML = `<b>${fmtDate(localDate(new Date(best.x)))}</b>${rows}`;
    tip.style.left = Math.min(85, Math.max(15, xs / d._geo.w * 100)) + '%'; tip.style.top = Math.max(10, topY - 8) + 'px'; tip.classList.add('on');
  };
}
function donut(items, cur, center) {
  const tot = sum(items, i => i.v); if (!(tot > 0)) return '<p class="faint">Nothing to show yet.</p>';
  const R = 52, Cc = 2 * Math.PI * R; let off = 0;
  let svg = `<svg viewBox="0 0 140 140" width="150" height="150"><circle cx="70" cy="70" r="${R}" fill="none" stroke="var(--field)" stroke-width="10"/>`;
  items.forEach((it, i) => { const f = it.v / tot, len = Math.max(0, f * Cc - (items.length > 1 ? 2 : 0)); svg += `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${it.color || PALETTE[i % PALETTE.length]}" stroke-width="10" stroke-dasharray="${len} ${Cc - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)" style="transition:stroke-dasharray .8s"/>`; off += f * Cc; });
  svg += `<text x="70" y="66" text-anchor="middle" fill="var(--ink-3)" font-size="10" font-weight="600">${esc(center?.[0] || 'TOTAL')}</text><text class="money" x="70" y="83" text-anchor="middle" fill="var(--ink)" font-size="14" font-weight="500">${esc(center?.[1] ?? compact(tot, cur))}</text></svg>`;
  return `<div class="donut-wrap"><div class="chart">${svg}</div><div class="donut-list">${items.map((it, i) => `<div><i style="background:${it.color || PALETTE[i % PALETTE.length]}"></i><span>${esc(it.label)}</span><b class="num">${(it.v / tot * 100).toFixed(1)}%</b></div>`).join('')}</div></div>`;
}
function spark(vals, color) {
  if (!vals || vals.length < 2) return '<svg class="spark"></svg>';
  const mn = Math.min(...vals), mx = Math.max(...vals), w = 84, h = 30;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1) * w).toFixed(1)},${(h - 3 - (v - mn) / (mx - mn || 1) * (h - 6)).toFixed(1)}`).join(' ');
  const c = color || (vals[vals.length - 1] >= vals[0] ? 'var(--pos)' : 'var(--neg)');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

/* ================= the garden (the twist) =================
   Every holding is a potted plant. Purely visual: every number shown elsewhere is unchanged.
   · size    = its share of your portfolio's value
   · colour  = green and upright while it's in profit, orange and drooping at a loss (a flower at +10% or more)
   · pot     = blue for a US stock, gold for crypto
   · watering = months in a row you added money
   · level   = total pesos you have put in (rewards the habit, not market luck) */
const LEVELS = [[0, 'Seed'], [10000, 'Sprout'], [50000, 'Seedling'], [100000, 'Sapling'], [200000, 'Young tree'], [350000, 'Grove'], [500000, 'Forest'], [1e6, 'Old-growth']];
function hashN(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }
const monthKey = d => d.slice(0, 7);
function prevMonth(k) { let [y, m] = k.split('-').map(Number); m--; if (!m) { m = 12; y--; } return `${y}-${pad2(m)}`; }

function gardenStats(P = portfolio()) {
  const funded = P.fundPHP;
  let li = 0; LEVELS.forEach(([t], i) => { if (funded >= t) li = i; });
  const next = LEVELS[li + 1];
  const lvl = { i: li, name: LEVELS[li][1], next: next ? { at: next[0], name: next[1], need: next[0] - funded, pct: (funded - LEVELS[li][0]) / (next[0] - LEVELS[li][0]) * 100 } : null };
  // watering streak: consecutive months with at least one funding entry
  const months = new Set([...S.fundStocks, ...S.fundCrypto].map(f => monthKey(f.date)));
  const cm = monthKey(today()); const watered = months.has(cm);
  let k = watered ? cm : prevMonth(cm), streak = 0; while (months.has(k)) { streak++; k = prevMonth(k); }
  const last12 = []; k = cm; for (let i = 0; i < 12; i++) { last12.unshift(months.has(k)); k = prevMonth(k); }
  // badges
  const open = [...P.st.open, ...P.cr.open];
  const buys = [...S.stocks, ...S.crypto].filter(t => t.type === 'buy');
  const oldest = buys.length ? buys.reduce((a, t) => t.date < a ? t.date : a, '9999') : null;
  const daysHeld = oldest ? (Date.now() - parseDate(oldest).getTime()) / 864e5 : 0;
  const sn = S.snapshots.filter(s => s.c > 0);
  const stormIdx = sn.findIndex(s => s.v / s.c - 1 <= -0.10);
  const badges = [
    { e: '🌱', t: 'First seed', d: 'Make your first buy', got: buys.length > 0 },
    { e: '💧', t: '3-month streak', d: 'Fund 3 months in a row', got: streak >= 3 },
    { e: '🌼', t: 'Five plants', d: 'Hold 5 or more assets', got: open.length >= 5 },
    { e: '🌗', t: 'Two gardens', d: 'Hold both stocks and crypto', got: P.st.open.length > 0 && P.cr.open.length > 0 },
    { e: '🫐', t: 'First harvest', d: 'Receive a dividend', got: (S.dividends || []).length > 0 },
    { e: '⛈️', t: 'Weathered a storm', d: 'Keep going after being down 10%', got: stormIdx >= 0 && stormIdx < sn.length - 1 && open.length > 0 },
    { e: '🌳', t: 'Patient gardener', d: 'Hold for 6 months', got: daysHeld >= 182 && open.length > 0 },
  ];
  return { lvl, streak, watered, last12, badges, funded };
}

function plantsFrom(P) {
  const r = P.fx?.rate;
  const mk = (p, kind) => {
    const v = kind === 'stocks' ? (ok(p.value) ? p.value : p.cost) * (r || 1) : (ok(p.value) ? p.value : p.cost);
    return { kind, key: p.key, sym: p.sym, v, upl: p.uplPct };
  };
  const all = [...P.st.open.map(p => mk(p, 'stocks')), ...P.cr.open.map(p => mk(p, 'crypto'))].filter(p => p.v > 0).sort((a, b) => b.v - a.v);
  const tot = all.reduce((a, p) => a + p.v, 0) || 1;
  all.forEach(p => p.share = p.v / tot * 100);
  return all;
}
// health in plain words, from the holding's profit/loss %
function plantMood(upl) {
  if (!ok(upl)) return { k: 'unknown', w: 'No price yet' };
  if (upl >= 10) return { k: 'bloom', w: 'Blooming' };
  if (upl >= 0) return { k: 'up', w: 'Growing' };
  if (upl > -10) return { k: 'down', w: 'Wilting' };
  return { k: 'dry', w: 'Very dry' };
}
// one potted sprout (the app logo), drawn in an 80×80 box.
// size = share of your portfolio · colour and droop = profit or loss · pot = stock (blue) or crypto (gold)
function potSVG(p, maxV) {
  const s = .45 + .55 * Math.sqrt(p.v / maxV), m = plantMood(p.upl).k;
  const top = 60 - (12 + 34 * s), k = .9 + .75 * s;
  const droop = m === 'dry' ? 58 : m === 'down' ? 30 : 0;
  const bend = m === 'dry' ? 7 : m === 'down' ? 3 : 0;
  const c1 = { bloom: 'var(--leaf)', up: 'var(--leaf)', down: 'var(--autumn)', dry: 'var(--autumn-2)', unknown: 'var(--ink-3)' }[m];
  const c2 = { bloom: 'var(--leaf-2)', up: 'var(--leaf-2)', down: 'var(--autumn-2)', dry: 'var(--autumn-2)', unknown: 'var(--ink-3)' }[m];
  const tx = 40 + bend, f = n => n.toFixed(1);
  let g = `<path d="M40 61Q40 ${f(top + 14)} ${f(tx)} ${f(top)}" stroke="${m === 'dry' ? 'var(--autumn-2)' : 'var(--leaf-2)'}" stroke-width="${f(2 + s)}" fill="none" stroke-linecap="round"/>`;
  g += `<path d="M0 0C0 -6 -4 -9.5 -10 -9.5c0 6 4 9.5 10 9.5z" fill="${c2}" transform="translate(${f(tx - bend * .3)} ${f(top + 3 * k)}) rotate(${-droop}) scale(${f(k)})"/>`;
  g += `<path d="M0 0c0-5 3.5-8.5 10-8.5 0 5.5-3.8 8.5-10 8.5z" fill="${c1}" transform="translate(${f(tx)} ${f(top)}) rotate(${droop}) scale(${f(k)})"/>`;
  if (m === 'bloom') g += `<circle cx="${f(tx)}" cy="${f(top - 3)}" r="${f(3.2 + s)}" fill="var(--sun)"/><circle cx="${f(tx)}" cy="${f(top - 3)}" r="${f(1.3 + s * .4)}" fill="#8A5A12"/>`;
  const pot = `<path d="M24 60h32l-3.5 17a2 2 0 0 1-2 1.6h-21a2 2 0 0 1-2-1.6z" fill="var(--${p.kind === 'stocks' ? 'stock' : 'crypto'})"/><rect x="22" y="57" width="36" height="6" rx="2" fill="var(--${p.kind === 'stocks' ? 'stock' : 'crypto'})"/>`;
  return `<svg viewBox="0 0 80 80" aria-hidden="true"><g class="sway${m === 'dry' || m === 'unknown' ? ' still' : ''}" style="--delay:${(-hashN(p.key) * 5).toFixed(1)}s">${g}</g>${pot}</svg>`;
}
function gardenBed(plants, { decor = false } = {}) {
  if (!plants.length) return `<div class="bed-empty">Nothing planted yet. Add a buy and your first plant appears here.</div>`;
  const maxV = Math.max(...plants.map(p => p.v), 1);
  return `<div class="bed">${plants.map((p, i) => {
    const mood = plantMood(p.upl), inner = `${potSVG(p, maxV)}<b>${esc(p.sym.slice(0, 6))}</b><span class="${cls(p.upl)}">${ok(p.upl) ? pct(p.upl) : '—'}</span>`;
    return decor ? `<div class="pot" style="--i:${i}">${inner}</div>`
      : `<button class="pot" style="--i:${i}" data-action="holding" data-kind="${p.kind}" data-key="${esc(p.key)}" aria-label="${esc(p.sym)}, ${p.kind === 'stocks' ? 'stock' : 'crypto'}, ${mood.w}, ${ok(p.upl) ? pct(p.upl) : 'no price'}, ${p.share.toFixed(0)}% of your portfolio">${inner}</button>`;
  }).join('')}</div>`;
}

function gardenCard(P) {
  const gs = gardenStats(P), plants = plantsFrom(P), L = gs.lvl;
  const got = gs.badges.filter(b => b.got).length;
  const up = plants.filter(p => ok(p.upl) && p.upl >= 0).length, down = plants.filter(p => ok(p.upl) && p.upl < 0).length;
  const summary = !plants.length ? 'Each thing you own becomes a plant.'
    : `${plants.length} plant${plants.length === 1 ? '' : 's'} · <span class="pos">${up} growing</span> · <span class="neg">${down} wilting</span>`;
  const mn = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'], cm = +today().slice(5, 7);
  const months = gs.last12.map((on, i) => ({ on, l: mn[(cm - 12 + i + 12) % 12] }));
  return `<section class="garden-card">
    <div class="garden-head"><h2>Your garden</h2><span class="garden-sum">${summary}</span></div>
    ${gardenBed(plants)}
    ${plants.length ? `<div class="garden-key">
      <span><b>Bigger plant</b> = more of your money</span>
      <span><b class="pos">Green</b> = up · <b class="neg">orange, drooping</b> = down · <b>flower</b> = up 10%+</span>
      <span><i style="background:var(--stock)"></i>stock pot · <i style="background:var(--crypto)"></i>crypto pot · tap a plant to open it</span>
    </div>` : ''}
    <div class="water">
      <div class="water-t"><b>💧 ${gs.streak ? `Watered ${gs.streak} month${gs.streak === 1 ? '' : 's'} in a row` : 'Not watered this month'}</b><span>Watering = adding money. ${gs.watered ? 'This month is done.' : 'Add funding this month to keep it going.'}</span></div>
      <div class="months" aria-label="Months you added money, last 12 months">${months.map(m => `<span class="${m.on ? 'on' : ''}"><i></i>${m.l}</span>`).join('')}</div>
    </div>
    <div class="level" title="Your level grows with the total money you put in"><span>Level ${L.i + 1} · <b>${L.name}</b></span><span class="track"><i data-w="${L.next ? Math.max(2, Math.min(100, L.next.pct)).toFixed(1) : 100}"></i></span><span>${L.next ? `<span class="money num">${moneyTxt(L.next.need, 'PHP', 0)}</span> more funding to ${L.next.name}` : "Max level"}</span></div>
    <div class="quest" aria-label="Badges, ${got} of ${gs.badges.length} earned">${gs.badges.map(b => `<span class="badge ${b.got ? 'got' : ''}" title="${esc(b.d)}${b.got ? ' — earned' : ''}"><span class="e">${b.e}</span>${esc(b.t)}</span>`).join('')}</div>
  </section>`;
}

// little celebration: rain for funding, leaves for a buy, coins for a level-up or dividend
function celebrate(type = 'drop', n = 34) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const layer = document.createElement('div'); layer.className = 'fx-layer'; layer.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i'); el.className = type;
    el.style.left = (Math.random() * 100) + '%';
    el.style.setProperty('--d', (Math.random() * .6).toFixed(2) + 's');
    el.style.setProperty('--t', (type === 'drop' ? .9 + Math.random() * .5 : 1.6 + Math.random() * 1.2).toFixed(2) + 's');
    el.style.setProperty('--x', type === 'drop' ? '-12px' : ((Math.random() - .5) * 160).toFixed(0) + 'px');
    el.style.setProperty('--r', type === 'drop' ? '0deg' : ((Math.random() - .5) * 720).toFixed(0) + 'deg');
    if (type === 'drop') el.style.transform = 'rotate(8deg)';
    layer.appendChild(el);
  }
  document.body.appendChild(layer); setTimeout(() => layer.remove(), 3400);
}
// call after saving a change: celebrates, and announces a level-up
function cheer(type, levelBefore) {
  celebrate(type);
  const L = gardenStats().lvl;
  if (levelBefore != null && L.i > levelBefore) setTimeout(() => { celebrate('coin', 46); toast(`Level up! Your garden is now a ${L.name} 🌿`); }, 700);
}

/* ================= views ================= */
let tab = 'dashboard', perfPeriod = '3M', newsCat = 'us', newsTopic = 'all', newsSort = 'top', fundFilter = 'all';
let openSheetSym = null, openSheetCoin = null;
const TITLES = { dashboard: 'Home', stocks: 'US Stocks', crypto: 'Crypto', funding: 'Funding', news: 'Market News' };

const TAB_ORDER = ['dashboard', 'stocks', 'crypto', 'funding', 'news'];
let lastDockSlot = -1;
function bumpAnim(el, clsName) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.classList.remove(clsName);
  void el.offsetWidth;
  el.classList.add(clsName);
  el.addEventListener('animationend', () => el.classList.remove(clsName), { once: true });
}
function renderDock(animate = true) {
  const ind = $('#dockInd'), links = $$('#tabs a');
  const slot = Math.max(0, TAB_ORDER.indexOf(tab));
  links.forEach((a, i) => {
    if (i === slot) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (!ind) return;
  const first = lastDockSlot === -1;
  if (first || !animate) ind.classList.add('no-anim');
  ind.style.transform = `translateX(${slot * 100}%)`;
  if (first || !animate) { void ind.offsetWidth; ind.classList.remove('no-anim'); }
  if (!first && lastDockSlot !== slot && animate) {
    bumpAnim(ind, 'morph');
    bumpAnim(links[slot], 'pop');
  }
  lastDockSlot = slot;
}

function render(animate = true) {
  chartDefs = {}; chartSeq = 0;
  document.body.classList.toggle('masked', !!S.settings.hide);
  renderDock(animate);
  $('#pageTitle').textContent = TITLES[tab];
  $('#banner').innerHTML = S.mode === 'demo' ? `<div class="banner"><b>Demo data</b> These holdings and deposits are made up so you can look around. Prices and news are real.<button class="btn btn-sm" data-action="reset-demo">Clear demo &amp; start my own</button></div>` : '';
  const v = $('#view');
  const scroll = window.scrollY;
  v.innerHTML = ({ dashboard: viewDashboard, stocks: () => viewAssets('stocks'), crypto: () => viewAssets('crypto'), funding: viewFunding, news: viewNews })[tab]();
  if (animate) { v.classList.remove('view-in'); void v.offsetWidth; v.classList.add('view-in'); } else window.scrollTo(0, scroll);
  mountCharts(); updateStatus();
  requestAnimationFrame(() => requestAnimationFrame(() => $$('.level .track i').forEach(i => i.style.width = i.dataset.w + '%')));
}

function welcome() {
  const decor = [['VOO', 'stocks', 1, 6], ['BTC', 'crypto', .6, 14], ['NVDA', 'stocks', .45, -4], ['SOL', 'crypto', .25, -15]].map(([sym, kind, v, upl]) => ({ key: sym, sym, kind, v, upl, share: 0 }));
  return `<div class="welcome"><div class="hero">
    ${gardenBed(decor, { decor: true })}
    <div class="eyebrow">Welcome</div>
    <h2>Grow a garden out of your investments.</h2>
    <p>Every stock and coin you own becomes a potted plant. The more money in it, the bigger it grows. It stays green while it's up and turns orange and droops when it's down. Adding money each month is watering. Track US stocks in USD (GoTrade), crypto in pesos, and every peso you put in.</p>
    <p class="note">Your entries stay saved on this device only — nothing is uploaded, and no one else who opens this link can see them.</p>
    <div class="welcome-actions">
      <button class="btn btn-primary" data-action="start-fresh">Start my tracker<small>Empty, ready for your entries</small></button>
      <button class="btn" data-action="load-demo">Explore demo<small>Made-up holdings, real prices</small></button>
      <button class="btn" data-action="import">Restore backup<small>From a backup file</small></button>
    </div></div>
    <p class="note">Tip: on your phone, add this page to your Home Screen to use it like an app — even offline.</p></div>`;
}

function viewDashboard() {
  const P = portfolio();
  if (!P.hasAny && S.mode !== 'personal') return welcome();
  const { st, cr, fx } = P;
  const fxNote = fx ? `USD→PHP <b class="num">₱${fx.rate.toFixed(4)}</b> · ${esc(fx.label)}` : '<b>No USD→PHP rate yet</b> — add a GoTrade funding entry or go online so combined totals can be shown.';
  const sShare = ok(P.sV) && ok(P.cV) && P.value > 0 ? P.sV / P.value * 100 : null;
  const partial = st.missing || cr.missing;
  // performance
  const days = { '1W': 7, '1M': 30, '3M': 91, '6M': 182, 'YTD': null, 'ALL': Infinity }[perfPeriod];
  const from = perfPeriod === 'YTD' ? new Date(new Date().getFullYear(), 0, 1).getTime() : days === Infinity ? 0 : Date.now() - days * 864e5;
  const snaps = S.snapshots.filter(s => parseDate(s.d).getTime() >= from);
  let perf;
  if (snaps.length >= 2) {
    perf = chartSlot({ type: 'line', uid: 'perf', cur: 'PHP', h: 230, label: 'Portfolio value over time', series: [
      { name: 'Value', color: 'var(--accent)', area: true, points: snaps.map(s => ({ x: parseDate(s.d).getTime(), y: s.v })) },
      { name: 'Cost basis', color: 'var(--ink-3)', dash: true, step: true, width: 1.6, points: snaps.map(s => ({ x: parseDate(s.d).getTime(), y: s.c })) }] });
  } else {
    const fs = fundingSeries().filter(p => p.x >= from || perfPeriod === 'ALL');
    perf = (fs.length ? chartSlot({ type: 'line', uid: 'perf', cur: 'PHP', h: 230, zero: true, label: 'Cumulative funding', series: [{ name: 'Total funded', color: 'var(--teal)', area: true, step: true, points: fs }] }) : '<div class="empty"><p>No history yet.</p></div>')
      + `<p class="note"><b>Value history starts ${S.snapshots.length ? 'from ' + fmtDate(S.snapshots[0].d) : 'today'}.</b> The app saves one value per day while you use it, so this chart fills in over time. Until then it shows your cumulative funding.</p>`;
  }
  const allocItems = [
    ...st.open.map(p => ({ label: p.sym + ' · stock', v: ok(p.value) && fx ? p.value * fx.rate : 0 })),
    ...cr.open.map(p => ({ label: p.sym + ' · crypto', v: p.value || 0 })),
  ].filter(i => i.v > 0).sort((a, b) => b.v - a.v);
  const top = allocItems.slice(0, 7); if (allocItems.length > 7) top.push({ label: 'Others', v: sum(allocItems.slice(7), i => i.v), color: '#64748B' });

  const act = [
    ...S.stocks.map(t => ({ d: t.date, ts: t.ts, html: actRow(t, 'stocks') })), ...S.crypto.map(t => ({ d: t.date, ts: t.ts, html: actRow(t, 'crypto') })),
    ...S.fundStocks.map(f => ({ d: f.date, ts: f.ts, html: fundRow(f, 'stocks') })), ...S.fundCrypto.map(f => ({ d: f.date, ts: f.ts, html: fundRow(f, 'crypto') })),
  ].sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : (b.ts || 0) - (a.ts || 0)).slice(0, 8);

  return `
  <section class="hero">
    <div class="hero-top"><div>
      <div class="eyebrow">Total value · PHP</div>
      <div class="big num money" data-count="${ok(P.value) ? P.value : ''}">${ok(P.value) ? moneyTxt(P.value, 'PHP', 2) : '—'}</div>
      <div class="sub">${ok(P.upl) ? chip(P.upl, `<span class="money">${moneyTxt(P.upl, 'PHP', 2).replace(/^(?!−)/, P.upl > 0 ? '+' : '')}</span> (${pct(P.uplPct)})`) + ' <span>unrealized</span>' : '<span>Value unavailable' + (partial ? ' — some prices are missing' : fx ? '' : ' — no USD→PHP rate') + '</span>'}
        ${ok(P.day) ? `· <span class="${cls(P.day)}">${money(P.day, 'PHP', { sign: true })} today</span>` : ''}</div>
    </div>
    ${fx ? `<span class="faint num" style="font-size:12px" title="${esc(fx.label)}">₱${fx.rate.toFixed(2)} / $1 · ${esc(fx.short)}</span>` : '<span class="tag cached">No FX rate</span>'}</div>
    <div class="alloc-bar" aria-label="Allocation">${sShare != null ? `<i style="flex-grow:${sShare};background:var(--stock)"></i><i style="flex-grow:${100 - sShare};background:var(--crypto)"></i>` : ''}</div>
    <div class="legend"><span><i style="background:var(--stock)"></i>US stocks ${sShare != null ? sShare.toFixed(1) + '%' : ''} · ${ok(P.sV) ? money(P.sV, 'PHP', { dec: 0 }) : '—'}</span><span><i style="background:var(--crypto)"></i>Crypto ${sShare != null ? (100 - sShare).toFixed(1) + '%' : ''} · ${ok(P.cV) ? money(P.cV, 'PHP', { dec: 0 }) : '—'}</span></div>
    <div class="hero-stats">
      <div><div class="eyebrow">Invested (cost)</div><div class="v">${money(P.cost, 'PHP', { dec: 0 })}</div></div>
      <div><div class="eyebrow">Total P/L</div><div class="v ${cls(P.totalPL)}">${money(P.totalPL, 'PHP', { sign: true, dec: 0 })}</div><div class="faint" style="font-size:12px">${pct(P.totalPLPct)} · incl. sold &amp; dividends</div></div>
      <div><div class="eyebrow">Funding put in</div><div class="v">${money(P.fundPHP, 'PHP', { dec: 0 })}</div></div>
      <div><div class="eyebrow">Cash at brokers (est.)</div><div class="v">${ok(P.cashPHP) ? money(P.cashPHP, 'PHP', { dec: 0 }) : '<span class="faint" title="Funding records are missing or incomplete, so cash can\'t be estimated">—</span>'}</div></div>
    </div>
  </section>
  ${gardenCard(P)}
  <p class="note">${fxNote}. US stocks stay in USD and crypto in PHP on their own tabs; only this combined view converts. Funding is money you put in — it is never counted as profit.</p>

  <div class="grid g2 section">
    <div class="card"><div class="card-h"><h2>Performance</h2>
      <div class="seg" role="group" aria-label="Period">${['1W', '1M', '3M', '6M', 'YTD', 'ALL'].map(p => `<button data-action="period" data-v="${p}" aria-pressed="${p === perfPeriod}">${p}</button>`).join('')}</div></div>
      ${perf}</div>
    <div class="card"><div class="card-h"><h2>Allocation</h2><span class="faint" style="font-size:12px">by current value, PHP</span></div>${donut(top, 'PHP')}</div>
  </div>

  <div class="grid g2 section">
    ${summaryCard(st, 'stocks')}${summaryCard(cr, 'crypto')}
  </div>

  <div class="card section"><div class="card-h"><h2>Recent activity</h2></div>
    ${act.length ? `<div class="list">${act.map(a => a.html).join('')}</div>` : '<div class="empty"><p>No transactions or funding yet.</p></div>'}
  </div>`;
}

function summaryCard(b, kind) {
  const c = b.cur, label = kind === 'stocks' ? 'US Stocks · GoTrade' : 'Crypto';
  return `<a class="card card-link" href="#${kind}">
    <div class="card-h"><h2><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--${kind === 'stocks' ? 'stock' : 'crypto'});margin-right:8px"></span>${label}</h2><span class="faint" style="display:inline-flex;align-items:center;gap:4px;font-size:12px">${c}<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg></span></div>
    <div class="grid g2" style="gap:12px">
      <div class="stat"><div class="eyebrow">Market value</div><div class="v">${money(b.value, c)}</div><div class="s">${b.open.length} holding${b.open.length === 1 ? '' : 's'}${b.missing ? ` · <span class="neg">${b.missing} without price</span>` : ''}</div></div>
      <div class="stat"><div class="eyebrow">Unrealized P/L</div><div class="v ${cls(b.upl)}">${money(b.upl, c, { sign: true })}</div><div class="s ${cls(b.upl)}">${pct(b.uplPct)}</div></div>
      <div class="stat"><div class="eyebrow">Today</div><div class="v ${cls(b.day)}" style="font-size:17px">${money(b.day, c, { sign: true })}</div><div class="s ${cls(b.day)}">${pct(b.dayPct)}</div></div>
      <div class="stat"><div class="eyebrow">Invested (cost)</div><div class="v" style="font-size:17px">${money(b.cost, c)}</div><div class="s">Realized ${money(b.realized, c, { sign: true })}${b.income ? ` · dividends ${money(b.income, c, { sign: true })}` : ''}</div></div>
    </div></a>`;
}

function avatar(p, kind) {
  const sym = esc((p.sym || '?').slice(0, 5));
  const img = kind === 'crypto' && (p.image || S.coins[p.coin]?.image || C.cryptoQ[p.coin]?.image);
  return `<span class="avatar" style="background:${kind === 'crypto' ? 'var(--card-2);color:var(--ink);border:1px solid var(--line-2)' : hashColor(p.sym || '?')};position:relative">${sym.length > 4 ? sym.slice(0, 4) : sym}${img ? `<img src="${esc(img)}" alt="" loading="lazy" style="position:absolute;inset:0;background:var(--card-2)" onerror="this.remove()">` : ''}</span>`;
}
function actRow(t, kind) {
  const c = kind === 'stocks' ? 'USD' : 'PHP', tot = t.qty * t.price + (t.type === 'buy' ? 1 : -1) * (+t.fee || 0);
  return `<div class="li click" data-action="edit-tx" data-kind="${kind}" data-id="${t.id}"><span class="ic ${t.type}">${t.type === 'buy' ? 'BUY' : 'SELL'}</span>
    <div class="mid"><b>${esc(t.sym)} <span class="faint" style="display:inline;font-weight:500">· ${kind === 'stocks' ? 'stock' : 'crypto'}</span></b><span>${qtyFmt(t.qty)} @ ${moneyTxt(t.price, c)} · ${fmtDate(t.date)}</span></div>
    <div class="end"><b class="${t.type === 'buy' ? '' : 'pos'}">${money(tot, c)}</b><span>${t.src === 'import' ? '<span class="tag imported">imported</span>' : ''}</span></div></div>`;
}
function fundRow(f, kind) {
  return `<div class="li click" data-action="edit-fund" data-kind="${kind}" data-id="${f.id}"><span class="ic ${kind === 'stocks' ? 'fund' : 'cfund'}"><svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg></span>
    <div class="mid"><b>Funded ${kind === 'stocks' ? 'GoTrade' : 'crypto'}</b><span>${fmtDate(f.date)}${f.notes ? ' · ' + esc(f.notes) : ''}</span></div>
    <div class="end"><b>${money(f.php, 'PHP')}</b><span>${kind === 'stocks' ? (f.usd > 0 ? `→ ${money(f.usd, 'USD')} ` : '<span class="tag cached">USD not entered</span> ') : ''}${f.src === 'import' ? '<span class="tag imported">imported</span>' : ''}</span></div></div>`;
}

function viewAssets(kind) {
  const b = assetBook(kind), c = b.cur, isS = kind === 'stocks';
  const st = isS ? C.status.stocks : C.status.crypto;
  const labels = b.open.map(p => quoteLabel(p.q));
  const worst = labels.find(l => l.cls === 'none') || labels.find(l => l.cls === 'cached') || labels.find(l => l.cls === 'delayed') || labels[0];
  const srcLine = !b.open.length ? '' : `<div class="row-meta" style="margin:-4px 0 14px"><span class="tag ${worst.cls}">${worst.text}</span><span>${esc(worst.long)}</span>${st?.error ? `<span class="neg">· ${esc(st.error)}</span>` : ''}</div>`;
  const keyHint = isS && !S.settings.finnhubKey && b.open.some(p => !p.q) ? `<div class="warn-box" style="margin-bottom:14px">Some tickers aren't in the free delayed price list. Add a free Finnhub key in <a href="#" data-action="settings">Settings</a> to get real-time prices for any US stock.</div>` : '';
  const holdings = b.open.map(p => {
    const l = quoteLabel(p.q);
    return `<button class="hold" data-action="holding" data-kind="${kind}" data-key="${esc(p.key)}">
      ${avatar(p, kind)}
      <div class="nm"><b>${esc(p.sym)}</b><span>${esc(p.name || '')}</span><span class="num">${qtyFmt(p.qty)} ${isS ? 'sh' : esc(p.sym)} · avg ${moneyTxt(p.avg, c)}</span></div>
      ${spark(p.q?.spark)}
      <div class="col hide-m"><b class="num">${ok(p.price) ? moneyTxt(p.price, c) : '—'}</b><span class="${cls(p.q?.changePct)}">${p.q ? pct(p.q.changePct) : ''}</span> <span class="tag ${l.cls}" style="margin-left:4px">${l.text}</span></div>
      <div class="col"><b>${money(p.value, c)}</b><span class="${cls(p.upl)} num">${ok(p.upl) ? `<span class="money">${moneyTxt(p.upl, c).replace(/^(?!−)/, p.upl > 0 ? '+' : '')}</span> · ${pct(p.uplPct)}` : '<span class="faint">no price</span>'}</span></div>
    </button>`;
  }).join('');
  const alloc = b.open.filter(p => ok(p.value) && p.value > 0).map(p => ({ label: `${p.sym}`, v: p.value }));
  const txs = [...(isS ? S.stocks : S.crypto)].sort(byDate).reverse();
  return `
  <div class="grid g4">
    <div class="card stat"><div class="eyebrow">Market value</div><div class="v">${money(b.value, c)}</div><div class="s">${b.open.length} open position${b.open.length === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="eyebrow">Unrealized P/L</div><div class="v ${cls(b.upl)}">${money(b.upl, c, { sign: true })}</div><div class="s ${cls(b.upl)}">${pct(b.uplPct)} on ${moneyTxt(b.cost, c)} cost</div></div>
    <div class="card stat"><div class="eyebrow">Today</div><div class="v ${cls(b.day)}">${money(b.day, c, { sign: true })}</div><div class="s ${cls(b.day)}">${pct(b.dayPct)}${isS ? '' : ' · 24h'}</div></div>
    <div class="card stat"><div class="eyebrow">${isS ? 'Cash in GoTrade (est.)' : 'Cash at broker (est.)'}</div><div class="v">${b.cash == null ? '<span class="faint">—</span>' : b.cash < -0.005 ? '<span class="faint">—</span>' : money(Math.abs(b.cash) < 0.005 ? 0 : b.cash, c)}</div><div class="s">${b.usdMissing ? `${b.usdMissing} deposit${b.usdMissing === 1 ? ' is' : 's are'} missing the USD received` : b.cash == null ? 'Add funding to estimate' : b.cash < -0.005 ? '<span class="neg">Buys exceed recorded funding</span>' : isS ? 'Funding − buys + sells + dividends' : 'Funding − buys + sells'} · realized ${money(b.realized, c, { sign: true })}</div></div>
  </div>

  <div class="section"><div class="section-h"><h2>Holdings</h2>
    <button class="btn btn-primary" data-action="add-tx" data-kind="${kind}"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>${isS ? 'Add stock trade' : 'Add crypto trade'}</button></div>
    ${srcLine}${keyHint}
    ${b.open.length ? `<div class="holdings">${holdings}</div>` : `<div class="card empty"><h3>No ${isS ? 'stocks' : 'coins'} yet</h3><p>${isS ? 'Search a ticker and record a buy — or enter your current GoTrade position with its average price.' : 'Pick a coin and record a buy — or enter what you hold now with your average price in pesos.'}</p><button class="btn btn-primary" data-action="add-tx" data-kind="${kind}">${isS ? 'Add a stock' : 'Add a coin'}</button></div>`}
  </div>

  ${b.open.length ? `<div class="grid g2 section">
    <div class="card"><div class="card-h"><h2>Allocation</h2><span class="faint" style="font-size:12px">${c}</span></div>${donut(alloc, c)}</div>
    <div class="card"><div class="card-h"><h2>Gain / loss by holding</h2></div>${plBars(b.open, c)}</div></div>` : ''}

  ${b.closed.length ? `<div class="card section"><div class="card-h"><h2>Closed positions</h2><span class="faint" style="font-size:12px">realized P/L</span></div><div class="list">${b.closed.map(p => `<div class="li click" data-action="holding" data-kind="${kind}" data-key="${esc(p.key)}">${avatar(p, kind)}<div class="mid"><b>${esc(p.sym)}</b><span>${esc(p.name || '')}</span></div><div class="end"><b class="${cls(p.realized)}">${money(p.realized, c, { sign: true })}</b><span>${p.costSold > 0 ? pct(p.realized / p.costSold * 100) : ''}</span></div></div>`).join('')}</div></div>` : ''}

  ${isS ? dividendsCard() : ''}

  <div class="card section"><div class="card-h"><h2>Transactions</h2><span class="faint" style="font-size:12px">${txs.length} total · tap to edit</span></div>
    ${txs.length ? `<div class="list mob-only">${txs.map(t => actRow(t, kind)).join('')}</div><div class="table-wrap desk-only"><table class="tbl"><thead><tr><th>Date</th><th>Type</th><th>${isS ? 'Ticker' : 'Coin'}</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Fee</th><th class="r">Total</th></tr></thead><tbody>
      ${txs.map(t => `<tr data-action="edit-tx" data-kind="${kind}" data-id="${t.id}"><td>${fmtDate(t.date)}</td><td><span class="chip ${t.type === 'buy' ? 'pos' : 'neg'}">${t.type.toUpperCase()}</span>${t.src === 'import' ? ' <span class="tag imported">imported</span>' : ''}</td><td><b>${esc(t.sym)}</b></td><td class="r num">${qtyFmt(t.qty)}</td><td class="r">${money(t.price, c)}</td><td class="r">${+t.fee ? money(+t.fee, c) : '<span class="faint">—</span>'}</td><td class="r">${money(t.qty * t.price + (t.type === 'buy' ? 1 : -1) * (+t.fee || 0), c)}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty"><p>No transactions yet.</p></div>'}
  </div>`;
}

function dividendsCard() {
  const D = [...(S.dividends || [])].sort(byDate).reverse();
  const gross = sum(D, d => d.amount), tax = sum(D, d => d.tax || 0);
  return `<div class="card section"><div class="card-h"><h2>Dividends</h2><button class="btn btn-sm" data-action="add-div"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Add dividend</button></div>
    ${D.length ? `<div class="kv" style="grid-template-columns:repeat(3,1fr)"><div><span>Received</span><b>${money(gross, 'USD')}</b></div><div><span>Tax withheld</span><b>${money(-tax, 'USD')}</b></div><div><span>Net</span><b class="pos">${money(gross - tax, 'USD', { sign: true })}</b></div></div>
    <div class="list">${D.map(d => `<div class="li click" data-action="edit-div" data-id="${d.id}"><span class="ic buy">DIV</span><div class="mid"><b>${esc(d.sym)}</b><span>${fmtDate(d.date)}${d.notes ? ' · ' + esc(d.notes) : ''}</span></div><div class="end"><b class="pos">${money(d.amount - (d.tax || 0), 'USD', { sign: true })}</b><span>${d.tax ? `${moneyTxt(d.amount, 'USD')} − ${moneyTxt(d.tax, 'USD')} tax` : ''}${d.src === 'import' ? ' <span class="tag imported">imported</span>' : ''}</span></div></div>`).join('')}</div>
    <p class="note">Dividends count toward your total profit and your estimated GoTrade cash. They don't change your average cost.</p>`
    : '<p class="faint" style="margin:0;font-size:13.5px">No dividends recorded. When GoTrade pays one, add the amount and the tax withheld.</p>'}</div>`;
}

function divForm(existing) {
  const d0 = existing || { date: today(), sym: '', amount: '', tax: '', notes: '' };
  const held = [...new Set(S.stocks.map(t => t.sym))].sort();
  const html = `<form class="form" novalidate>
    ${field('Date paid', inp('date', `type="date" value="${d0.date}" max="${today()}"`))}
    ${field('Ticker', `<input class="input" name="sym" list="divSyms" value="${esc(d0.sym)}" placeholder="e.g. VOO" autocapitalize="characters" autofocus><datalist id="divSyms">${held.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`)}
    <div class="frow">${field('Dividend (before tax)', pre('$', 'amount', `inputmode="decimal" placeholder="0.00" value="${d0.amount}"`))}${field('Tax withheld', pre('$', 'tax', `inputmode="decimal" placeholder="0.00" value="${d0.tax || ''}"`))}</div>
    <div class="calc-box" id="net"></div>
    ${field('Notes', `<input class="input" name="notes" value="${esc(d0.notes || '')}" placeholder="optional">`)}
    <div class="err" id="err"></div>
    <div class="form-actions">${existing ? '<button type="button" class="btn btn-danger left" data-del>Delete</button>' : ''}<button type="button" class="btn btn-ghost" data-action="close-sheet">Cancel</button><button class="btn btn-primary" type="submit">${existing ? 'Save changes' : 'Add dividend'}</button></div>
  </form>`;
  openSheet(existing ? 'Edit dividend' : 'Add dividend', html, sh => {
    const f = $('form', sh);
    const net = () => { const a = num(f.amount.value), t = num(f.tax.value) || 0; $('#net', sh).innerHTML = `<span>You keep</span><b class="num">${ok(a) ? moneyTxt(a - t, 'USD') : '—'}</b>`; };
    f.amount.addEventListener('input', net); f.tax.addEventListener('input', net); net();
    sh.addEventListener('click', e => { if (e.target.closest('[data-del]')) armDelete(e.target.closest('[data-del]'), () => { S.dividends = S.dividends.filter(x => x.id !== existing.id); save(); closeSheet(); render(false); toast('Dividend deleted'); }); });
    f.addEventListener('submit', e => {
      e.preventDefault(); const err = m => $('#err', sh).textContent = m;
      const a = num(f.amount.value), t = f.tax.value ? num(f.tax.value) : 0, sym = f.sym.value.trim().toUpperCase(), date = f.date.value;
      if (!date || date > today()) return err('Pick a date that isn\'t in the future.');
      if (!/^[A-Z.\-]{1,8}$/.test(sym)) return err('Enter the ticker, like VOO.');
      if (!(a > 0)) return err('Enter the dividend amount.');
      if (!(t >= 0) || t > a) return err('Tax must be between zero and the dividend.');
      const rec = { id: existing?.id || uid(), ts: existing?.ts || Date.now(), date, sym, amount: a, tax: t, notes: f.notes.value.trim(), src: existing?.src };
      S.dividends = existing ? S.dividends.map(x => x.id === rec.id ? rec : x) : [...(S.dividends || []), rec];
      markPersonal(); save(); closeSheet(); render(false); toast(existing ? 'Dividend updated' : 'Dividend added — a berry appeared 🫐');
      if (!existing) cheer('coin');
    });
  });
}

function plBars(list, c) {
  const rows = list.filter(p => ok(p.upl)); if (!rows.length) return '<p class="faint">Needs current prices.</p>';
  const mx = Math.max(...rows.map(p => Math.abs(p.upl)), 1e-9);
  return `<div class="list">${rows.sort((a, b) => b.upl - a.upl).map(p => `<div class="li" style="gap:10px"><b style="width:56px;font-size:13px">${esc(p.sym)}</b>
    <div style="flex:1;height:10px;background:var(--field);border-radius:6px;position:relative;overflow:hidden"><i style="position:absolute;top:0;bottom:0;${p.upl >= 0 ? 'left:50%' : 'right:50%'};width:${Math.abs(p.upl) / mx * 50}%;background:var(--${p.upl >= 0 ? 'pos' : 'neg'});border-radius:6px"></i></div>
    <span class="${cls(p.upl)} num" style="width:110px;text-align:right;font-size:13px;font-weight:600">${money(p.upl, c, { sign: true })}</span></div>`).join('')}</div>`;
}

function fundingSeries(which = 'all') {
  const f = [...(which !== 'crypto' ? S.fundStocks : []), ...(which !== 'stocks' ? S.fundCrypto : [])].sort(byDate);
  let acc = 0; const pts = [];
  for (const x of f) { acc += x.php; const t = parseDate(x.date).getTime(); if (pts.length && pts[pts.length - 1].x === t) pts[pts.length - 1].y = acc; else pts.push({ x: t, y: acc }); }
  if (pts.length) pts.push({ x: Math.max(Date.now(), pts[pts.length - 1].x), y: acc });
  return pts;
}

function viewFunding() {
  const phpS = sum(S.fundStocks, f => f.php), usdS = sum(S.fundStocks, f => f.usd), phpC = sum(S.fundCrypto, f => f.php);
  const avg = avgFundRate();
  // monthly buckets
  const all = [...S.fundStocks.map(f => ({ ...f, k: 's' })), ...S.fundCrypto.map(f => ({ ...f, k: 'c' }))];
  let monthly = '';
  if (all.length) {
    const first = parseDate(all.map(f => f.date).sort()[0]); const now = new Date();
    const cats = [], vs = [], vc = [];
    for (let d = new Date(first.getFullYear(), first.getMonth(), 1); d <= now; d.setMonth(d.getMonth() + 1)) {
      const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
      cats.push({ short: MONTHS[d.getMonth()] + (d.getMonth() === 0 || !cats.length ? " '" + String(d.getFullYear()).slice(2) : ''), long: `${MONTHS[d.getMonth()]} ${d.getFullYear()}` });
      vs.push(sum(all.filter(f => f.k === 's' && f.date.startsWith(key)), f => f.php)); vc.push(sum(all.filter(f => f.k === 'c' && f.date.startsWith(key)), f => f.php));
    }
    const n = Math.min(cats.length, 24), sl = a => a.slice(-n);
    monthly = chartSlot({ type: 'bars', cur: 'PHP', h: 220, label: 'Monthly funding', cats: sl(cats), series: [{ name: 'US stocks', color: 'var(--stock)', values: sl(vs) }, { name: 'Crypto', color: 'var(--crypto)', values: sl(vc) }] })
      + (cats.length > 24 ? '<p class="note">Showing the last 24 months.</p>' : '');
  }
  const cum = all.length ? chartSlot({ type: 'line', uid: 'cum', cur: 'PHP', h: 220, zero: true, label: 'Cumulative funding', series: [
    { name: 'Total', color: 'var(--teal)', area: true, step: true, points: fundingSeries('all') },
    { name: 'US stocks', color: 'var(--stock)', step: true, width: 1.6, points: fundingSeries('stocks') },
    { name: 'Crypto', color: 'var(--crypto)', step: true, width: 1.6, points: fundingSeries('crypto') }] }) : '';
  const rows = [...(fundFilter !== 'crypto' ? S.fundStocks.map(f => ({ f, k: 'stocks' })) : []), ...(fundFilter !== 'stocks' ? S.fundCrypto.map(f => ({ f, k: 'crypto' })) : [])]
    .sort((a, b) => a.f.date < b.f.date ? 1 : a.f.date > b.f.date ? -1 : (b.f.ts || 0) - (a.f.ts || 0));
  return `
  <div class="grid g4">
    <div class="card stat"><div class="eyebrow">PHP → US stocks</div><div class="v">${money(phpS, 'PHP')}</div><div class="s">${S.fundStocks.length} deposit${S.fundStocks.length === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="eyebrow">USD received in GoTrade</div><div class="v">${money(usdS, 'USD')}</div><div class="s">${avg ? `avg ₱${avg.rate.toFixed(4)} per $1` : 'no USD amounts yet'}${S.fundStocks.some(f => !(f.usd > 0)) ? ` · <span class="neg">${S.fundStocks.filter(f => !(f.usd > 0)).length} missing USD</span>` : ''}</div></div>
    <div class="card stat"><div class="eyebrow">PHP → crypto</div><div class="v">${money(phpC, 'PHP')}</div><div class="s">${S.fundCrypto.length} deposit${S.fundCrypto.length === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="eyebrow">Total contributed</div><div class="v">${money(phpS + phpC, 'PHP')}</div><div class="s">all funding, in pesos</div></div>
  </div>
  <div class="section" style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn btn-primary" data-action="add-fund" data-kind="stocks"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Fund GoTrade (PHP → USD)</button>
    <button class="btn" data-action="add-fund" data-kind="crypto"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Fund crypto (PHP)</button>
  </div>
  ${all.length ? `<div class="grid g2 section">
    <div class="card"><div class="card-h"><h2>Monthly funding</h2><div class="legend"><span><i style="background:var(--stock)"></i>US stocks</span><span><i style="background:var(--crypto)"></i>Crypto</span></div></div>${monthly}</div>
    <div class="card"><div class="card-h"><h2>Cumulative contributions</h2></div>${cum}</div></div>` : ''}
  <div class="card section"><div class="card-h"><h2>Funding history</h2>
    <div class="seg" role="group" aria-label="Filter">${[['all', 'All'], ['stocks', 'US stocks'], ['crypto', 'Crypto']].map(([k, l]) => `<button data-action="fund-filter" data-v="${k}" aria-pressed="${fundFilter === k}">${l}</button>`).join('')}</div></div>
    ${rows.length ? `<div class="list mob-only">${rows.map(({ f, k }) => fundRow(f, k)).join('')}</div><div class="table-wrap desk-only"><table class="tbl"><thead><tr><th>Date</th><th>For</th><th class="r">PHP</th><th class="r">USD received</th><th class="r">Rate</th><th>Notes</th></tr></thead><tbody>
    ${rows.map(({ f, k }) => `<tr data-action="edit-fund" data-kind="${k}" data-id="${f.id}"><td>${fmtDate(f.date)}</td><td><span class="tag" style="color:var(--${k === 'stocks' ? 'stock' : 'crypto'})">${k === 'stocks' ? 'GoTrade' : 'Crypto'}</span>${f.src === 'import' ? ' <span class="tag imported">imported</span>' : ''}</td><td class="r">${money(f.php, 'PHP')}</td><td class="r">${k === 'stocks' ? (f.usd > 0 ? money(f.usd, 'USD') : '<span class="tag cached">not entered</span>') : '<span class="faint">—</span>'}</td><td class="r num">${k === 'stocks' && f.usd > 0 ? '₱' + (f.php / f.usd).toFixed(4) : '<span class="faint">—</span>'}</td><td class="muted" style="white-space:normal;min-width:120px">${esc(f.notes || '')}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty"><h3>No funding yet</h3><p>Every time you send pesos to GoTrade or your crypto broker, record it here. For GoTrade, enter the pesos you sent and the exact dollars that arrived — the app works out your real conversion rate.</p></div>'}
  </div>`;
}

// ---------- news ----------
const TOPICS = {
  us: [['all', 'All'], ['mine', 'My stocks'], ['fed', 'Fed & rates'], ['earn', 'Earnings'], ['tech', 'Tech & AI'], ['econ', 'Economy'], ['energy', 'Energy']],
  crypto: [['all', 'All'], ['mine', 'My coins'], ['btc', 'Bitcoin'], ['eth', 'Ethereum'], ['reg', 'Regulation'], ['etf', 'ETFs'], ['alt', 'Altcoins']],
};
const TOPIC_RX = {
  fed: /\b(fed|fomc|powell|rate (cut|hike)s?|interest rates?|treasur(y|ies)|yields?|inflation|cpi|pce)\b/i,
  earn: /\b(earnings|revenue|guidance|quarterly|q[1-4]|eps|profit|results)\b/i,
  tech: /\b(ai|a\.i\.|nvidia|apple|microsoft|alphabet|google|meta|amazon|tesla|chips?|semiconductors?|tech|software|openai)\b/i,
  econ: /\b(jobs|payrolls|unemployment|gdp|economy|economic|recession|tariffs?|trade war|consumer|retail sales|housing)\b/i,
  energy: /\b(oil|crude|opec|energy|natural gas|brent|wti)\b/i,
  btc: /\b(bitcoin|btc)\b/i, eth: /\b(ethereum|eth|ether)\b/i,
  reg: /\b(sec|regulat\w*|law|bill|congress|lawsuit|court|ban|tax\w*|cftc|policy|senate|license)\b/i,
  etf: /\betfs?\b/i, alt: /\b(solana|sol|xrp|ripple|doge\w*|cardano|ada|altcoins?|memecoins?|bnb|toncoin|avalanche|polkadot|shib\w*)\b/i,
};
const MOVER_RX = /\b(fed|rate|inflation|cpi|jobs|earnings|sec|etf|tariff|recession|record|plunge|surge|soar|rally|sell-?off|crash|slump|tumble|jump|all-time high|guidance|downgrade|upgrade|approval|hack)\w*/gi;
function holdingRx(cat) {
  const terms = [];
  if (cat === 'us') for (const p of positions(S.stocks, stockKey).list.filter(p => p.qty > 0)) { terms.push(p.sym.replace('-', '.')); const w = (p.name || '').split(/[\s,.]+/)[0]; if (w && w.length > 2 && !/^(the|inc|class|ishares|vanguard|spdr|invesco)$/i.test(w)) terms.push(w); }
  else for (const p of positions(S.crypto, coinKey).list.filter(p => p.qty > 0)) { terms.push(p.sym); if (p.name) terms.push(p.name); }
  return terms.length ? new RegExp(`\\b(${terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i') : null;
}
function viewNews() {
  const N = C.news; const hx = holdingRx(newsCat);
  let items = (N?.items || []).filter(a => a.cat === newsCat).map(a => {
    const text = a.title + ' ' + a.summary; const tags = [];
    for (const [k, l] of TOPICS[newsCat].slice(2)) if (TOPIC_RX[k].test(text)) tags.push(l);
    const mine = hx ? hx.test(text) : false; const movers = (text.match(MOVER_RX) || []).length;
    return { ...a, tags, mine, score: (mine ? 3 : 0) + Math.min(3, movers) };
  });
  if (newsTopic === 'mine') items = items.filter(a => a.mine);
  else if (newsTopic !== 'all') items = items.filter(a => TOPIC_RX[newsTopic].test(a.title + ' ' + a.summary));
  if (newsSort === 'top') items.sort((a, b) => ((b.date || 0) + b.score * 3 * 3600e3) - ((a.date || 0) + a.score * 3 * 3600e3));
  const feeds = (N?.feeds || []).filter(f => f.cat === newsCat || f.cat === 'all');
  const body = !N ? (navigator.onLine ? '<div class="card empty"><h3>Loading headlines…</h3></div>' : '<div class="card empty"><h3>You\'re offline</h3><p>News needs a connection. It will load when you\'re back online.</p></div>')
    : !items.length ? `<div class="card empty"><h3>No matching articles</h3><p>${newsTopic === 'mine' ? (hx ? 'None of the latest headlines mention your holdings.' : 'Add holdings to see news about them.') : 'Try another topic, or refresh.'}</p></div>`
    : `<div class="news-list">${items.slice(0, 60).map(a => `<a class="article" href="${esc(a.link)}" target="_blank" rel="noopener noreferrer">
        <div class="meta"><b>${esc(a.source)}</b><span>·</span><time datetime="${a.date ? new Date(a.date).toISOString() : ''}" title="${a.date ? esc(new Date(a.date).toLocaleString()) : ''}">${a.date ? `${ago(a.date)} · ${fmtStamp(a.date)}` : 'date not given'}</time></div>
        <h3>${esc(a.title)}</h3>${a.summary ? `<p>${esc(a.summary)}</p>` : ''}
        ${a.mine || a.tags.length ? `<div class="tags">${a.mine ? `<span class="tag imported">${newsCat === 'us' ? 'Your stock' : 'Your coin'}</span>` : ''}${a.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}</a>`).join('')}</div>`;
  return `
  <div class="section-h" style="margin-top:0">
    <div class="seg" role="group" aria-label="Category"><button data-action="news-cat" data-v="us" aria-pressed="${newsCat === 'us'}">US stock market</button><button data-action="news-cat" data-v="crypto" aria-pressed="${newsCat === 'crypto'}">Crypto</button></div>
    <span style="margin-left:auto"></span>
    <div class="seg" role="group" aria-label="Sort"><button data-action="news-sort" data-v="top" aria-pressed="${newsSort === 'top'}" title="Recent stories, boosted when they mention your holdings or market-moving topics">Top</button><button data-action="news-sort" data-v="latest" aria-pressed="${newsSort === 'latest'}">Latest</button></div>
  </div>
  <div class="chips" style="margin-bottom:14px">${TOPICS[newsCat].map(([k, l]) => `<button data-action="news-topic" data-v="${k}" aria-pressed="${newsTopic === k}">${l}</button>`).join('')}</div>
  ${body}
  <div class="note">Headlines and summaries come straight from each publisher's feed${N?.fetchedAt ? ` · checked ${fmtStamp(N.fetchedAt)}` : ''}. Tap an article to read it on the publisher's site.</div>
  <div class="src-status">${feeds.map(f => `<span class="tag ${f.ok ? 'live' : 'cached'}" title="${esc(f.ok ? `${f.count} articles${f.via === 'snapshot' && f.at ? ', snapshot ' + fmtStamp(f.at) : ''}` : 'Unavailable: ' + (f.error || ''))}">${f.ok ? '✓' : '✕'} ${esc(f.source)}${f.ok ? '' : ' unavailable'}</span>`).join('')}</div>`;
}

/* ================= sheets (forms) ================= */
let sheetCloseT = null;
function openSheet(title, html, onMount) {
  closeSheet(true);
  $('#sheet-root').innerHTML = `<div class="scrim" data-action="close-sheet"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grip"></div><div class="sheet-h"><h2>${esc(title)}</h2><button class="icon-btn" data-action="close-sheet" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>${html}</div>`;
  document.body.style.overflow = 'hidden';
  const sh = $('#sheet-root .sheet');
  // swipe down on grip or sheet header to dismiss on mobile
  let dragY0 = null, dragDy = 0, dragT0 = 0;
  const onDown = e => {
    if (innerWidth > 760 || e.button > 0 || e.target.closest('button,a,input')) return;
    if (!e.target.closest('.grip,.sheet-h')) return;
    dragY0 = e.clientY; dragDy = 0; dragT0 = Date.now();
    sh.style.transition = 'none';
    sh.setPointerCapture?.(e.pointerId);
  };
  const onMove = e => {
    if (dragY0 == null) return;
    dragDy = Math.max(0, e.clientY - dragY0);
    sh.style.transform = `translate3d(0,${dragDy}px,0)`;
  };
  const onUp = () => {
    if (dragY0 == null) return;
    const fast = dragDy > 36 && Date.now() - dragT0 < 220;
    dragY0 = null;
    if (dragDy > 95 || fast) { sh.style.transition = ''; closeSheet(); }
    else { sh.style.transition = 'transform .28s var(--spring)'; sh.style.transform = ''; setTimeout(() => { if (sh.isConnected) sh.style.transition = ''; }, 300); }
  };
  sh.addEventListener('pointerdown', onDown);
  sh.addEventListener('pointermove', onMove);
  sh.addEventListener('pointerup', onUp);
  sh.addEventListener('pointercancel', onUp);
  onMount?.(sh);
  setTimeout(() => $('#sheet-root .sheet [autofocus]')?.focus(), 60);
}
function closeSheet(silent) {
  clearTimeout(sheetCloseT); sheetCloseT = null;
  const root = $('#sheet-root');
  openSheetSym = openSheetCoin = null;
  if (silent || !root.innerHTML || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.innerHTML = ''; document.body.style.overflow = ''; return;
  }
  const sh = $('.sheet', root), sc = $('.scrim', root);
  if (!sh) { root.innerHTML = ''; document.body.style.overflow = ''; return; }
  sh.classList.add('closing'); sc?.classList.add('closing');
  sheetCloseT = setTimeout(() => { root.innerHTML = ''; document.body.style.overflow = ''; sheetCloseT = null; }, 190);
}
const field = (label, inner, hint) => `<label class="field"><span>${label}</span>${inner}${hint ? `<small>${hint}</small>` : ''}</label>`;
const inp = (name, attrs = '') => `<input class="input" name="${name}" ${attrs}>`;
const pre = (sym, name, attrs = '') => `<div class="prefix"><i>${sym}</i>${inp(name, attrs)}</div>`;
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return localDate(d); };
const trimDec = (v, d) => ok(v) ? v.toFixed(d).replace(/\.?0+$/, '') : '';
function dateFieldHTML(val) {
  const td = today(), yd = yesterday(), isTd = val === td, isYd = val === yd, custom = !isTd && !isYd;
  return `<div class="field"><span>Date</span>
    <div class="quick-pills" role="group" aria-label="Date">
      <button type="button" data-dp="today" aria-pressed="${isTd}">Today</button>
      <button type="button" data-dp="yesterday" aria-pressed="${isYd}">Yesterday</button>
      <button type="button" data-dp="pick" aria-pressed="${custom}">${custom ? fmtDate(val) : 'Pick date'}</button>
    </div>
    <div data-dp-wrap ${custom ? '' : 'hidden'} style="margin-top:4px">${inp('date', `type="date" value="${val}" max="${td}" required`)}</div>
  </div>`;
}
function bindDatePills(sh, f) {
  const sync = mode => {
    const td = today(), yd = yesterday();
    if (mode === 'today') f.date.value = td;
    else if (mode === 'yesterday') f.date.value = yd;
    const v = f.date.value, isTd = v === td, isYd = v === yd, pickOpen = mode === 'pick' || (!isTd && !isYd);
    $('[data-dp="today"]', sh)?.setAttribute('aria-pressed', String(isTd && mode !== 'pick'));
    $('[data-dp="yesterday"]', sh)?.setAttribute('aria-pressed', String(isYd && mode !== 'pick'));
    const pb = $('[data-dp="pick"]', sh);
    if (pb) { pb.setAttribute('aria-pressed', String(pickOpen)); pb.textContent = !isTd && !isYd && v ? fmtDate(v) : 'Pick date'; }
    const wrap = $('[data-dp-wrap]', sh);
    if (wrap) wrap.hidden = !pickOpen;
    if (mode === 'pick') setTimeout(() => f.date.focus(), 20);
  };
  sh.addEventListener('click', e => { const b = e.target.closest('[data-dp]'); if (b) sync(b.dataset.dp); });
  f.date.addEventListener('change', () => sync());
}

function txForm(kind, existing, preset) {
  const isS = kind === 'stocks', c = isS ? 'USD' : 'PHP', cs = CUR[c];
  const t = existing || { type: preset?.type || 'buy', date: today(), qty: '', price: '', fee: '', notes: '' };
  let pick = existing ? { sym: t.sym, name: t.name, coin: t.coin, image: t.image } : preset?.pick || null;
  const book = assetBook(kind);
  const heldPicks = book.open.slice(0, 8).map(p => ({ sym: p.sym, name: p.name, coin: p.coin, image: p.image }));
  const quickPicks = isS ? heldPicks : [...heldPicks, ...POPULAR_COINS.filter(x => !heldPicks.some(h => h.coin === x.coin)).slice(0, Math.max(0, 6 - heldPicks.length))];
  const initAmt = existing ? trimDec(t.qty * t.price + (t.type === 'buy' ? (+t.fee || 0) : -(+t.fee || 0)), 2) : '';
  const hasExtra = !!(existing && (+t.fee > 0 || t.notes));
  const quickAmts = isS ? [25, 50, 100, 200] : [1000, 2500, 5000, 10000];
  const availCash = ok(book.cash) && book.cash >= (isS ? 1 : 10) ? book.cash : null;

  const html = `<form class="form" novalidate>
    <div class="seg" role="group" aria-label="Type" style="align-self:flex-start"><button type="button" data-t="buy" aria-pressed="${t.type === 'buy'}">Buy</button><button type="button" data-t="sell" aria-pressed="${t.type === 'sell'}">Sell</button></div>
    <div class="field"><span>${isS ? 'Stock' : 'Coin'}</span>
      <div id="pickBox"></div>
      <div id="searchBox" hidden>
        ${quickPicks.length ? `<div class="quick-pills" style="margin-bottom:6px">${quickPicks.map(p => `<button type="button" data-pick='${esc(JSON.stringify(p))}'>${esc(p.sym)}</button>`).join('')}</div>` : ''}
        <input class="input" name="q" placeholder="${isS ? 'Search ticker or company (e.g. VOO, Apple)' : 'Search coin (e.g. BTC, Solana)'}" autocomplete="off" autocapitalize="characters" spellcheck="false">
        <div class="results" id="results" style="margin-top:8px"></div>
      </div>
    </div>
    <div class="field amt-hero">
      <div class="field-head"><span id="amtLbl">${t.type === 'buy' ? (isS ? 'Dollars spent (USD)' : 'Pesos spent (PHP)') : `Total received (${c})`}</span></div>
      ${pre(cs, 'amount', `inputmode="decimal" placeholder="0.00" value="${initAmt}"`)}
      <div class="quick-pills" id="amtPills">
        ${quickAmts.map(v => `<button type="button" data-amt="${v}">${cs}${v.toLocaleString('en-US')}</button>`).join('')}
        ${availCash ? `<button type="button" data-amt="${trimDec(availCash, 2)}" id="cashPill">Use cash (${moneyTxt(availCash, c, isS ? 2 : 0)})</button>` : ''}
      </div>
    </div>
    <div class="frow">
      <label class="field"><div class="field-head"><span>${isS ? 'Shares' : 'Quantity'}</span><span class="auto-tag" id="qtyTag" hidden>auto</span></div>${inp('qty', `inputmode="decimal" placeholder="0.00" value="${t.qty}"`)}</label>
      <label class="field"><div class="field-head"><span>Price per ${isS ? 'share' : 'coin'}</span><span class="auto-tag" id="pxTag" hidden>auto</span></div>${pre(cs, 'price', `inputmode="decimal" placeholder="0.00" value="${t.price}"`)}</label>
    </div>
    <div class="calc-box" id="calc"></div>
    ${dateFieldHTML(t.date)}
    <button type="button" class="extra-toggle" id="extraToggle" aria-expanded="${hasExtra}">${hasExtra ? '− Hide fee & note' : '+ Add fee or note (optional)'}</button>
    <div class="extra-box" id="extraBox" ${hasExtra ? '' : 'hidden'}>
      <div class="frow">${field(`Fee (${c})`, pre(cs, 'fee', `inputmode="decimal" placeholder="0" value="${t.fee || ''}"`))}${field('Notes', `<input class="input" name="notes" value="${esc(t.notes || '')}" placeholder="optional">`)}</div>
    </div>
    <div class="err" id="err"></div>
    <div class="form-actions">${existing ? `<button type="button" class="btn btn-danger left" data-del>Delete</button>` : ''}<button type="button" class="btn btn-ghost" data-action="close-sheet">Cancel</button><button class="btn btn-primary" type="submit">${existing ? 'Save changes' : 'Add trade'}</button></div>
  </form>`;

  openSheet(existing ? 'Edit trade' : isS ? 'US stock trade' : 'Crypto trade', html, sh => {
    const f = $('form', sh);
    let type = t.type;
    let qtyManual = !!existing, priceManual = !!existing;
    let currentQ = null;

    bindDatePills(sh, f);
    const setTag = (id, text) => { const el = $(id, sh); if (!el) return; el.textContent = text || ''; el.hidden = !text; };

    const updateSummary = () => {
      const q = num(f.qty.value), p = num(f.price.value), fee = num(f.fee.value) || 0;
      const tot = ok(q) && ok(p) ? q * p + (type === 'buy' ? fee : -fee) : num(f.amount.value);
      const desc = isS ? `${qtyFmt(q)} sh${pick ? ' of ' + esc(pick.sym) : ''}` : `${qtyFmt(q)} ${esc(pick?.sym || 'units')}`;
      $('#amtLbl', sh).textContent = type === 'buy' ? (isS ? 'Dollars spent (USD)' : 'Pesos spent (PHP)') : `Total received (${c})`;
      const cp = $('#cashPill', sh); if (cp) cp.hidden = type !== 'buy';
      if (ok(q) && q > 0 && ok(tot) && tot > 0) {
        $('#calc', sh).innerHTML = `<span>${type === 'buy' ? 'Buying' : 'Selling'} <b class="num">${desc}</b></span><b class="num">${moneyTxt(tot, c)}</b>`;
      } else {
        $('#calc', sh).innerHTML = `<span>${type === 'buy' ? 'Total cost' : 'You receive'}</span><b class="num">${ok(tot) && tot > 0 ? moneyTxt(tot, c) : '—'}</b>`;
      }
    };

    const recalcFromAmount = () => {
      const a = num(f.amount.value), p = num(f.price.value), q = num(f.qty.value), fee = num(f.fee.value) || 0;
      const net = ok(a) ? (type === 'buy' ? a - fee : a + fee) : NaN;
      if (ok(net) && net > 0) {
        if (qtyManual && ok(q) && q > 0) {
          f.price.value = trimDec(net / q, decimalsFor(net / q) + 2);
          priceManual = false;
          setTag('#pxTag', 'auto'); setTag('#qtyTag', '');
        } else if (ok(p) && p > 0) {
          f.qty.value = trimDec(net / p, 8);
          setTag('#qtyTag', 'auto');
        }
      } else if (!f.amount.value.trim() && !qtyManual) {
        f.qty.value = ''; setTag('#qtyTag', '');
      }
      updateSummary();
    };

    const applyCurrentPrice = (qObj, { force = false } = {}) => {
      currentQ = qObj || null;
      if (!qObj || !ok(qObj.price) || !(qObj.price > 0)) return;
      if (!force && (priceManual || existing)) return;
      f.price.value = trimDec(qObj.price, decimalsFor(qObj.price));
      priceManual = false;
      setTag('#pxTag', quoteLabel(qObj).text.toLowerCase());
      recalcFromAmount();
    };

    const renderPriceLine = qObj => {
      const el = $('#pickPrice', sh); if (!el) return;
      if (qObj && ok(qObj.price)) {
        const l = quoteLabel(qObj);
        el.innerHTML = `Current ${moneyTxt(qObj.price, c)} <span class="tag ${l.cls}">${l.text}</span> <a href="#" data-useprice="${qObj.price}" style="white-space:nowrap">use current</a>`;
      } else {
        el.textContent = 'No live price — enter shares or fill price';
      }
    };

    const showPick = ({ focusAmt = false } = {}) => {
      $('#pickBox', sh).innerHTML = pick ? `<div class="picked">${avatar(pick, kind)}<div class="grow"><b>${esc(pick.sym)}</b> <span class="muted">${esc(pick.name || '')}</span><div class="faint" style="font-size:12px" id="pickPrice"></div></div>${existing ? '' : '<button type="button" class="btn btn-sm" data-change>Change</button>'}</div>` : '';
      $('#searchBox', sh).hidden = !!pick;
      if (pick) {
        if (isS) openSheetSym = pick.sym; else openSheetCoin = pick.coin;
        const q = isS ? C.stockQ[pick.sym] || (C.snap?.quotes?.[pick.sym] && { price: C.snap.quotes[pick.sym].price, kind: 'delayed', source: 'Delayed snapshot', fetchedAt: C.snap.generatedAt }) : C.cryptoQ[pick.coin];
        const el = $('#pickPrice', sh);
        if (q) { renderPriceLine(q); applyCurrentPrice(q); }
        else {
          el.textContent = navigator.onLine ? 'Fetching price…' : 'No price (offline)';
          fetchOnePrice(kind, pick).then(q2 => { if (el.isConnected) { renderPriceLine(q2); if (q2) applyCurrentPrice(q2); } });
        }
        if (focusAmt) setTimeout(() => f.amount.focus(), 30);
      } else {
        currentQ = null;
        if (!existing && !priceManual) { f.price.value = ''; setTag('#pxTag', ''); }
        if (!existing && !qtyManual) { f.qty.value = ''; setTag('#qtyTag', ''); }
        updateSummary();
        setTimeout(() => f.q.focus(), 30);
      }
    };
    showPick({ focusAmt: !!pick && !existing });
    updateSummary();

    f.amount.addEventListener('input', recalcFromAmount);
    f.qty.addEventListener('input', () => {
      qtyManual = !!f.qty.value.trim();
      setTag('#qtyTag', '');
      const q = num(f.qty.value), a = num(f.amount.value), p = num(f.price.value), fee = num(f.fee.value) || 0;
      if (ok(q) && q > 0) {
        if (ok(a) && a > 0) {
          const net = type === 'buy' ? a - fee : a + fee;
          if (net > 0) { f.price.value = trimDec(net / q, decimalsFor(net / q) + 2); priceManual = false; setTag('#pxTag', 'auto'); }
        } else if (ok(p) && p > 0) {
          f.amount.value = trimDec(q * p + (type === 'buy' ? fee : -fee), 2);
        }
      }
      updateSummary();
    });
    f.price.addEventListener('input', () => {
      priceManual = !!f.price.value.trim();
      setTag('#pxTag', '');
      const p = num(f.price.value), a = num(f.amount.value), q = num(f.qty.value), fee = num(f.fee.value) || 0;
      if (ok(p) && p > 0) {
        if (ok(a) && a > 0 && !qtyManual) {
          const net = type === 'buy' ? a - fee : a + fee;
          if (net > 0) { f.qty.value = trimDec(net / p, 8); setTag('#qtyTag', 'auto'); }
        } else if (ok(q) && q > 0) {
          f.amount.value = trimDec(q * p + (type === 'buy' ? fee : -fee), 2);
        }
      }
      updateSummary();
    });
    f.fee.addEventListener('input', recalcFromAmount);

    sh.addEventListener('click', e => {
      const tb = e.target.closest('[data-t]'); if (tb) { type = tb.dataset.t; $$('[data-t]', sh).forEach(b => b.setAttribute('aria-pressed', b === tb)); recalcFromAmount(); }
      const ab = e.target.closest('[data-amt]'); if (ab) { f.amount.value = ab.dataset.amt; recalcFromAmount(); f.amount.focus(); }
      if (e.target.closest('#extraToggle')) {
        const box = $('#extraBox', sh), btn = $('#extraToggle', sh);
        const open = box.hidden; box.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        btn.textContent = open ? '− Hide fee & note' : '+ Add fee or note (optional)';
      }
      if (e.target.closest('[data-change]')) { pick = null; qtyManual = false; priceManual = false; showPick(); }
      const up = e.target.closest('[data-useprice]'); if (up) { e.preventDefault(); qtyManual = false; applyCurrentPrice(currentQ || { price: +up.dataset.useprice, kind: 'live', source: '', fetchedAt: Date.now() }, { force: true }); }
      const rb = e.target.closest('[data-pick]'); if (rb) { pick = JSON.parse(rb.dataset.pick); qtyManual = false; priceManual = false; showPick({ focusAmt: true }); }
      if (e.target.closest('[data-del]')) armDelete(e.target.closest('[data-del]'), () => { const list = isS ? S.stocks : S.crypto; const i = list.findIndex(x => x.id === existing.id); const backup = list[i]; list.splice(i, 1); const err = positions(list, isS ? stockKey : coinKey).error; if (err) { list.splice(i, 0, backup); showErr(`Can't delete: a later sell of ${err.tx.sym} on ${fmtDate(err.tx.date)} would exceed what you hold.`); return; } save(); closeSheet(); render(false); toast('Trade deleted'); });
    });

    const showErr = m => { $('#err', sh).textContent = m; };
    let timer;
    f.q?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search(kind, f.q.value.trim(), $('#results', sh)), 250); });
    f.q?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#results button', sh)?.click(); } });
    f.addEventListener('submit', e => {
      e.preventDefault(); showErr('');
      if (!pick) return showErr(`Choose a ${isS ? 'stock' : 'coin'} first.`);
      const q = num(f.qty.value), p = num(f.price.value), fee = f.fee.value ? num(f.fee.value) : 0, date = f.date.value;
      if (!date) return showErr('Pick a date.');
      if (date > today()) return showErr('The date can\'t be in the future.');
      if (!(q > 0)) return showErr(ok(num(f.amount.value)) ? `Enter the ${isS ? 'shares or fill price' : 'quantity or fill price'} (no live price was available).` : 'Enter the amount spent or quantity above zero.');
      if (!(p > 0)) return showErr('Enter the price per ' + (isS ? 'share' : 'coin') + ' (or the total amount).');
      if (!(fee >= 0)) return showErr('Fee must be zero or more.');
      const rec = { id: existing?.id || uid(), ts: existing?.ts || Date.now(), date, type, sym: pick.sym.toUpperCase(), name: pick.name || '', qty: q, price: p, fee: fee || 0, notes: f.notes.value.trim(), src: existing?.src };
      if (!isS) { rec.coin = pick.coin; rec.image = pick.image; S.coins[pick.coin] = { sym: rec.sym, name: rec.name, image: pick.image }; }
      const list = isS ? S.stocks : S.crypto; const trial = existing ? list.map(x => x.id === rec.id ? rec : x) : [...list, rec];
      const err = positions(trial, isS ? stockKey : coinKey).error;
      if (err) return showErr(`That would sell more ${err.tx.sym} than you held on ${fmtDate(err.tx.date)} (${qtyFmt(err.held)} held then).`);
      if (isS) S.stocks = trial; else S.crypto = trial;
      markPersonal(); save(); closeSheet(); render(false); toast(existing ? 'Trade updated' : type === 'buy' ? `${rec.sym} planted — a new leaf 🌱` : `Sell of ${rec.sym} added`);
      if (!existing && type === 'buy') cheer('leaf');
      refreshAll();
    });
  });
}

async function fetchOnePrice(kind, pick) {
  if (!navigator.onLine) return null;
  try {
    if (kind === 'crypto') { await refreshCrypto(); return C.cryptoQ[pick.coin] || null; }
    await refreshStocks(); return C.stockQ[pick.sym] || null;
  } catch { return null; }
}

async function search(kind, q, box) {
  if (!q) { box.innerHTML = ''; return; }
  const row = r => `<button type="button" data-pick='${esc(JSON.stringify(r))}'>${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ''}<b>${esc(r.sym)}</b><span>${esc(r.name || '')}</span></button>`;
  if (kind === 'crypto') {
    const local = POPULAR_COINS.filter(p => p.sym.toLowerCase().startsWith(q.toLowerCase()) || p.name.toLowerCase().includes(q.toLowerCase()));
    box.innerHTML = local.map(p => row(p)).join('') || (navigator.onLine ? '<span class="faint" style="padding:8px">Searching…</span>' : '');
    if (!navigator.onLine) { if (!local.length) box.innerHTML = '<span class="faint" style="padding:8px">Coin search needs a connection.</span>'; return; }
    try {
      const j = await getJSON(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(q)}`);
      const res = j.coins.slice(0, 12).map(c => ({ coin: c.id, sym: c.symbol.toUpperCase(), name: c.name, image: c.large, thumb: c.thumb }));
      box.innerHTML = res.length ? res.map(row).join('') : '<span class="faint" style="padding:8px">No coins found.</span>';
    } catch (e) { if (!local.length) box.innerHTML = `<span class="faint" style="padding:8px">Search unavailable (${esc(e.message)}).</span>`; }
    return;
  }
  const Q = q.toUpperCase(), ql = q.toLowerCase();
  const uni = Object.values(C.snap?.quotes || {}).map(x => ({ sym: x.sym, name: x.name }));
  let res = uni.filter(x => x.sym.startsWith(Q) || x.name.toLowerCase().includes(ql)).sort((a, b) => (b.sym === Q) - (a.sym === Q) || a.sym.length - b.sym.length).slice(0, 10);
  const key = S.settings.finnhubKey.trim();
  box.innerHTML = res.map(row).join('') + (/^[A-Z.\-]{1,6}$/.test(Q) && !res.some(r => r.sym === Q) ? row({ sym: Q, name: key ? 'Use this ticker' : 'Use this ticker (needs Finnhub key for prices if not in the free list)' }) : '');
  if (key && navigator.onLine) {
    try {
      const j = await getJSON(`https://finnhub.io/api/v1/search?q=${encodeURIComponent(q)}&exchange=US&token=${encodeURIComponent(key)}`);
      const more = (j.result || []).filter(r => r.type === 'Common Stock' || r.type === 'ETP' || r.type === 'ADR' || !r.type).filter(r => !r.symbol.includes('.') || /\.[AB]$/.test(r.symbol))
        .map(r => ({ sym: r.symbol.replace('.', '-'), name: r.description })).filter(r => !res.some(x => x.sym === r.sym)).slice(0, 10);
      res = [...res, ...more];
      box.innerHTML = res.map(row).join('') || row({ sym: Q, name: 'Use this ticker' });
    } catch { }
  }
}

function fundForm(kind, existing) {
  const isS = kind === 'stocks', f0 = existing || { date: today(), php: '', usd: '', notes: '' };
  const html = `<form class="form" novalidate>
    <div class="field amt-hero">
      <div class="field-head"><span>Pesos you sent (PHP)</span></div>
      ${pre('₱', 'php', `inputmode="decimal" placeholder="0.00" value="${f0.php}" autofocus`)}
      <div class="quick-pills">${[5000, 10000, 15000, 20000].map(v => `<button type="button" data-php="${v}">₱${v.toLocaleString('en-US')}</button>`).join('')}</div>
      <small>${isS ? 'Log the pesos first — never auto-converted since GoTrade uses its own rate.' : 'Your crypto broker works in pesos, so this is all you need.'}</small>
    </div>
    ${isS ? field('Dollars received in GoTrade (optional)', pre('$', 'usd', `inputmode="decimal" placeholder="Add once GoTrade confirms" value="${f0.usd ?? ''}"`), 'Leave blank for now if not settled yet — you can tap this entry later to add the exact USD GoTrade credited.') + '<div class="calc-box" id="rate"></div>' : ''}
    ${dateFieldHTML(f0.date)}
    ${field('Notes', `<input class="input" name="notes" value="${esc(f0.notes || '')}" placeholder="optional — e.g. via GCash">`)}
    <div class="err" id="err"></div>
    <div class="form-actions">${existing ? '<button type="button" class="btn btn-danger left" data-del>Delete</button>' : ''}<button type="button" class="btn btn-ghost" data-action="close-sheet">Cancel</button><button class="btn btn-primary" type="submit">${existing ? 'Save changes' : 'Add funding'}</button></div>
  </form>`;
  openSheet(existing ? 'Edit funding' : isS ? 'Fund GoTrade' : 'Fund crypto', html, sh => {
    const f = $('form', sh);
    bindDatePills(sh, f);
    const rate = () => { if (!isS) return; const p = num(f.php.value), u = num(f.usd.value); $('#rate', sh).innerHTML = `<span>Your GoTrade rate</span><b class="num">${p > 0 && u > 0 ? `₱${(p / u).toFixed(4)} per $1` : 'Enter USD when settled'}</b>${C.fx && p > 0 && u > 0 ? `<span class="faint" style="width:100%;font-size:12px">Market rate now ₱${C.fx.rate.toFixed(2)} — you paid ${((p / u / C.fx.rate - 1) * 100).toFixed(2)}% ${p / u >= C.fx.rate ? 'above' : 'below'} it (fees + spread)</span>` : ''}`; };
    f.php.addEventListener('input', rate); f.usd?.addEventListener('input', rate); rate();
    sh.addEventListener('click', e => {
      const pb = e.target.closest('[data-php]'); if (pb) { f.php.value = pb.dataset.php; rate(); f.php.focus(); }
      if (e.target.closest('[data-del]')) armDelete(e.target.closest('[data-del]'), () => { const L = isS ? S.fundStocks : S.fundCrypto; L.splice(L.findIndex(x => x.id === existing.id), 1); save(); closeSheet(); render(false); toast('Funding deleted'); });
    });
    f.addEventListener('submit', e => {
      e.preventDefault(); const err = m => $('#err', sh).textContent = m;
      const php = num(f.php.value), usd = isS ? num(f.usd.value) : null, date = f.date.value;
      if (!date || date > today()) return err('Pick a date that isn\'t in the future.');
      if (!(php > 0)) return err('Enter the pesos you sent.');
      if (isS && f.usd.value.trim() && !(usd > 0)) return err('Enter the dollars that arrived in GoTrade, or leave it blank.');
      if (isS && usd > 0 && (php / usd < 20 || php / usd > 120)) return err(`That works out to ₱${(php / usd).toFixed(2)} per $1, which looks off — check both amounts.`);
      const rec = { id: existing?.id || uid(), ts: existing?.ts || Date.now(), date, php, notes: f.notes.value.trim(), src: existing?.src };
      if (isS) rec.usd = usd > 0 ? usd : null;
      const L = isS ? S.fundStocks : S.fundCrypto;
      if (!existing && L.some(x => x.date === date && Math.abs(x.php - php) < 0.005 && (!isS || Math.abs((x.usd || 0) - (usd || 0)) < 0.005)) && !f.dataset.dupOk) { f.dataset.dupOk = 1; return err('An identical entry already exists for that date. Tap “Add funding” again if this is a second deposit.'); }
      const lv0 = gardenStats().lvl.i;
      if (existing) L[L.findIndex(x => x.id === existing.id)] = rec; else L.push(rec);
      markPersonal(); save(); closeSheet(); render(false); toast(existing ? 'Funding updated' : 'Funding added — garden watered 💧');
      if (!existing) cheer('drop', lv0);
    });
  });
}

function armDelete(btn, fn) {
  if (btn.classList.contains('armed')) return fn();
  btn.classList.add('armed'); const t = btn.textContent; btn.textContent = 'Tap again to delete';
  setTimeout(() => { if (btn.isConnected) { btn.classList.remove('armed'); btn.textContent = t; } }, 4000);
}

function holdingSheet(kind, key) {
  const b = assetBook(kind), p = b.list.find(x => x.key === key); if (!p) return;
  const c = b.cur, isS = kind === 'stocks', l = quoteLabel(p.q);
  if (isS) openSheetSym = p.sym; else openSheetCoin = p.coin;
  const sp = p.q?.spark?.length > 1 && (!isS || p.q.sparkT?.length === p.q.spark.length) ? chartSlot({ type: 'line', uid: 'hs', cur: c, h: 150, label: 'Recent price', series: [{ name: 'Price', color: 'var(--accent)', area: true, points: p.q.spark.map((y, i, a) => ({ x: p.q.sparkT?.length === a.length ? p.q.sparkT[i] * 1000 : (p.q.time || Date.now()) - (a.length - 1 - i) * 864e5 * 7 / (a.length - 1), y })) }] }) : '';
  const html = `<div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">${avatar(p, kind)}<div><b style="font-size:18px">${ok(p.price) ? moneyTxt(p.price, c) : '—'}</b> <span class="${cls(p.q?.changePct)}">${p.q ? pct(p.q.changePct) : ''}</span><div class="row-meta"><span class="tag ${l.cls}">${l.text}</span>${esc(l.long)}</div></div></div>
    ${sp ? sp + `<p class="note" style="margin-top:2px">${isS ? 'Last ~month of daily closes (shared snapshot)' : 'Last 7 days (CoinGecko)'}</p>` : ''}
    <div class="kv">
      <div><span>${isS ? 'Shares' : 'Quantity'}</span><b class="num">${qtyFmt(p.qty)}</b></div>
      <div><span>Average cost</span><b>${money(p.avg, c)}</b></div>
      <div><span>Invested (cost)</span><b>${money(p.cost, c)}</b></div>
      <div><span>Market value</span><b>${money(p.qty > 0 ? p.value : 0, c)}</b></div>
      <div><span>Unrealized P/L</span><b class="${cls(p.upl)}">${money(p.upl, c, { sign: true })} <small>${pct(p.uplPct)}</small></b></div>
      <div><span>Today</span><b class="${cls(p.day)}">${money(p.day, c, { sign: true })}</b></div>
      <div><span>Realized P/L</span><b class="${cls(p.realized)}">${money(p.realized, c, { sign: true })}</b></div>
      ${isS ? `<div><span>Dividends (net)</span><b class="pos">${money(sum((S.dividends || []).filter(d => d.sym === p.sym), d => d.amount - (d.tax || 0)), c, { sign: true })}</b></div>` : ''}
      <div><span>Share of ${isS ? 'stocks' : 'crypto'}</span><b>${ok(p.value) && b.value > 0 ? (p.value / b.value * 100).toFixed(1) + '%' : '—'}</b></div>
    </div>
    <div class="form-actions" style="justify-content:flex-start;margin:0 0 14px"><button class="btn btn-primary" data-hs="buy">Buy more</button>${p.qty > 0 ? '<button class="btn" data-hs="sell">Sell</button>' : ''}<button class="btn btn-danger" data-hs="remove" style="margin-left:auto">Remove ${isS ? 'stock' : 'coin'}</button></div>
    <h3 style="font-size:14px;margin:6px 0 4px">Trades</h3><div class="list">${[...p.txs].sort(byDate).reverse().map(t => actRow(t, kind)).join('')}</div>`;
  openSheet(`${p.sym} · ${p.name || ''}`, html, sh => {
    mountCharts();
    sh.addEventListener('click', e => {
      const a = e.target.closest('[data-hs]'); if (!a) return;
      const pk = { sym: p.sym, name: p.name, coin: p.coin, image: p.image };
      if (a.dataset.hs === 'remove') return armDelete(a, () => { if (isS) S.stocks = S.stocks.filter(t => t.sym !== p.sym); else S.crypto = S.crypto.filter(t => t.coin !== p.coin); save(); closeSheet(); render(false); toast(`${p.sym} and its ${p.txs.length} trade${p.txs.length === 1 ? '' : 's'} removed`); });
      txForm(kind, null, { type: a.dataset.hs, pick: pk });
    });
  });
}

function settingsSheet() {
  const s = S.settings, avg = avgFundRate();
  const html = `<div class="form">
    <div class="set-row"><div><b>Theme</b><small>Auto, light, dark or your own colors</small></div><button class="btn btn-sm" data-action="open-theme">Edit theme</button></div>
    <div class="set-group"><h3>US stock prices</h3>
      <p class="note" style="margin-top:0">Without a key, prices come from a free shared snapshot of ${Object.keys(C.snap?.quotes || {}).length || '~150'} popular US stocks and ETFs, refreshed about every 30 minutes (delayed). For real-time prices on any US ticker, get a free key at <a href="https://finnhub.io/register" target="_blank" rel="noopener">finnhub.io</a> and paste it here. The key is stored only on this device and never included in backups.</p>
      <div style="display:flex;gap:8px"><input class="input" id="fhKey" type="password" autocomplete="off" spellcheck="false" placeholder="Finnhub API key (optional)" value="${esc(s.finnhubKey)}"><button class="btn" data-set="save-key">Save</button></div>
      <div class="err" id="keyMsg" style="color:var(--ink-2)"></div>
    </div>
    <div class="set-group"><h3>USD → PHP for combined totals</h3>
      <div class="seg" style="flex-wrap:wrap"><button data-fx="live" aria-pressed="${s.fxMode === 'live'}">Market rate</button><button data-fx="avg" aria-pressed="${s.fxMode === 'avg'}" ${avg ? '' : 'disabled title="Add GoTrade funding first"'}>My GoTrade avg</button><button data-fx="manual" aria-pressed="${s.fxMode === 'manual'}">Manual</button></div>
      <div style="display:flex;gap:8px;margin-top:8px" ${s.fxMode === 'manual' ? '' : 'hidden'} id="fxManualRow"><div class="prefix" style="flex:1"><i>₱</i><input class="input" id="fxManual" inputmode="decimal" value="${s.fxManual ?? ''}" placeholder="e.g. 58.50"></div><button class="btn" data-set="save-fx">Save</button></div>
      <p class="note">Now using: ${fxRate() ? `₱${fxRate().rate.toFixed(4)} — ${esc(fxRate().label)}` : 'no rate available'}${avg ? ` · Your average GoTrade rate: ₱${avg.rate.toFixed(4)}` : ''}</p>
    </div>
    <div class="set-group"><h3>Your data</h3>
      <p class="note" style="margin-top:0"><b>Saved only on this device</b>, in this browser's private storage. Nothing you enter is uploaded, and people who open the same link see only their own data. Clearing the browser's site data or uninstalling the app erases it — keep a backup.</p>
      <div class="kv"><div><span>Stock trades</span><b>${S.stocks.length}</b></div><div><span>Crypto trades</span><b>${S.crypto.length}</b></div><div><span>Funding entries</span><b>${S.fundStocks.length + S.fundCrypto.length}</b></div><div><span>Daily values saved</span><b>${S.snapshots.length}</b></div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" data-set="export"><svg viewBox="0 0 24 24"><path d="M12 4v12M6 10l6 6 6-6M5 20h14"/></svg>Export backup</button>
        <button class="btn" data-set="import"><svg viewBox="0 0 24 24"><path d="M12 20V8M6 14l6-6 6 6M5 4h14"/></svg>Import backup</button>
        ${S.mode === 'demo' ? '<button class="btn" data-action="reset-demo">Reset demo data</button>' : '<button class="btn" data-action="load-demo">Load demo data</button>'}
      </div>
      <div style="margin-top:12px"><button class="btn btn-danger" data-set="erase">Erase everything on this device</button></div>
    </div>
    <div class="set-group"><h3>Sources</h3><p class="note" style="margin-top:0">Crypto prices: CoinGecko (PHP). US stocks: Finnhub (real-time, with your key) or the shared delayed snapshot (Yahoo Finance data collected by GitHub Actions). USD→PHP: ExchangeRate-API. News: CNBC (Economy, Finance, Investing, Earnings), MarketWatch Markets, CoinDesk, Cointelegraph, The Block, Decrypt${s.finnhubKey ? ', Finnhub' : ''}. This is a tracking tool — it never places trades.</p></div>
  </div>`;
  openSheet('Settings & your data', html, sh => {
    sh.addEventListener('click', async e => {
      const fx = e.target.closest('[data-fx]'); if (fx) { S.settings.fxMode = fx.dataset.fx; save(); render(false); settingsSheet(); return; }
      const a = e.target.closest('[data-set]'); if (!a) return;
      const act = a.dataset.set;
      if (act === 'save-key') {
        const k = $('#fhKey', sh).value.trim(); const msg = $('#keyMsg', sh);
        if (!k) { S.settings.finnhubKey = ''; save(); msg.textContent = 'Key removed — using the delayed snapshot.'; return; }
        msg.textContent = 'Checking key…';
        try { const j = await getJSON(`https://finnhub.io/api/v1/quote?symbol=AAPL&token=${encodeURIComponent(k)}`); if (!(j.c > 0)) throw new Error('no price returned'); S.settings.finnhubKey = k; save(); msg.innerHTML = '<span class="pos">Key works — real-time prices on.</span>'; refreshAll({ news: true }); }
        catch (e2) { msg.innerHTML = `<span class="neg">Key not accepted (${esc(e2.message)}). Not saved.</span>`; }
      }
      if (act === 'save-fx') { const v = num($('#fxManual', sh).value); if (!(v > 20 && v < 120)) return toast('Enter a rate like 58.50'); S.settings.fxManual = v; save(); render(false); settingsSheet(); }
      if (act === 'export') exportBackup();
      if (act === 'import') importBackup();
      if (act === 'erase') armDelete(a, async () => { const keepLook = S.settings.look; S = defaults(); S.settings.look = keepLook; await save(); closeSheet(); tab = 'dashboard'; location.hash = '#dashboard'; render(); toast('Everything on this device was erased'); });
    });
  });
}

/* ================= backup ================= */
function backupObject() {
  const { finnhubKey, ...settings } = S.settings;
  return { app: APP_ID, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), mode: S.mode, data: { settings, stocks: S.stocks, crypto: S.crypto, fundStocks: S.fundStocks, fundCrypto: S.fundCrypto, dividends: S.dividends || [], snapshots: S.snapshots, coins: S.coins } };
}
async function exportBackup() {
  const name = `invest-tracker-backup-${today()}.json`;
  const blob = new Blob([JSON.stringify(backupObject(), null, 1)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: 'Investment tracker backup' }); return toast('Backup shared'); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Backup downloaded: ' + name);
}
function validateBackup(j) {
  if (!j || j.app !== APP_ID || !j.data) throw new Error('This isn\'t an investment tracker backup.');
  const d = j.data, arr = k => { if (d[k] != null && !Array.isArray(d[k])) throw new Error(`Bad backup: ${k}`); return d[k] || []; };
  const tx = (t, k) => { if (!t.date || !t.sym || !(+t.qty > 0) || !(+t.price >= 0) || !['buy', 'sell'].includes(t.type) || (k === 'crypto' && !t.coin)) throw new Error(`Bad ${k} trade in backup (${t.sym || '?'} ${t.date || ''})`); return { ...t, qty: +t.qty, price: +t.price, fee: +t.fee || 0, id: t.id || uid() }; };
  const stocks = arr('stocks').map(t => tx(t, 'stocks')), crypto = arr('crypto').map(t => tx(t, 'crypto'));
  const fundStocks = arr('fundStocks').map(f => { if (!f.date || !(+f.php > 0) || (f.usd != null && !(+f.usd > 0))) throw new Error('Bad GoTrade funding entry in backup'); return { ...f, php: +f.php, usd: f.usd == null ? null : +f.usd, id: f.id || uid() }; });
  const dividends = arr('dividends').map(x => { if (!x.date || !x.sym || !(+x.amount > 0) || !(+(x.tax || 0) >= 0)) throw new Error('Bad dividend in backup'); return { ...x, amount: +x.amount, tax: +x.tax || 0, id: x.id || uid() }; });
  const fundCrypto = arr('fundCrypto').map(f => { if (!f.date || !(+f.php > 0)) throw new Error('Bad crypto funding entry in backup'); return { ...f, php: +f.php, id: f.id || uid() }; });
  for (const [L, k] of [[stocks, stockKey], [crypto, coinKey]]) { const e = positions(L, k).error; if (e) throw new Error(`Backup sells more ${e.tx.sym} than held on ${e.tx.date}`); }
  return { stocks, crypto, fundStocks, fundCrypto, dividends, snapshots: arr('snapshots'), coins: d.coins || {}, settings: d.settings || {} };
}
function importBackup() {
  const inpEl = document.createElement('input'); inpEl.type = 'file'; inpEl.accept = '.json,application/json';
  inpEl.onchange = async () => {
    const file = inpEl.files[0]; if (!file) return;
    let d; try { d = validateBackup(JSON.parse(await file.text())); } catch (e) { return toast(e.message.startsWith('Unexpected') ? 'That file isn\'t valid JSON.' : e.message); }
    const has = S.stocks.length + S.crypto.length + S.fundStocks.length + S.fundCrypto.length;
    openSheet('Restore this backup?', `<p>The file has <b>${d.stocks.length}</b> stock trades, <b>${d.crypto.length}</b> crypto trades, <b>${d.fundStocks.length + d.fundCrypto.length}</b> funding entries and <b>${d.dividends.length}</b> dividends.</p>
      ${has ? `<div class="warn-box">This replaces what's on this device now (${has} entries${S.mode === 'demo' ? ', demo data' : ''}). Export a backup first if you want to keep them.</div>` : ''}
      <div class="form-actions"><button class="btn btn-ghost" data-action="close-sheet">Cancel</button><button class="btn btn-primary" id="doRestore">Restore</button></div>`, sh => {
      $('#doRestore', sh).onclick = async () => {
        const keep = { finnhubKey: S.settings.finnhubKey };
        S = { ...defaults(), ...d, mode: 'personal', settings: { ...defaults().settings, ...d.settings, ...keep } };
        await save(); markPersonal(); closeSheet(); applyLook(S.settings.look); render(); toast('Backup restored'); refreshAll();
      };
    });
  };
  inpEl.click();
}

/* ================= demo ================= */
async function loadDemo() {
  toast('Loading demo…');
  const ids = ['bitcoin', 'ethereum', 'solana'];
  if (navigator.onLine) {
    await loadSnapshot();
    try { const j = await getJSON(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=php`); for (const id of ids) if (j[id]?.php && !C.cryptoQ[id]) C.cryptoQ[id] = { price: j[id].php, kind: 'live', source: 'CoinGecko', fetchedAt: Date.now() }; } catch { }
  }
  const d = n => localDate(new Date(Date.now() - n * 864e5));
  const sp = (sym, f, fallback) => { const q = C.snap?.quotes?.[sym]?.price || C.stockQ[sym]?.price; return +((q || fallback) * f).toFixed(2); };
  const cp = (id, f, fallback) => { const q = C.cryptoQ[id]?.price; return +((q || fallback) * f).toPrecision(6); };
  const D = defaults(); D.mode = 'demo'; D.settings = { ...S.settings };
  const T = (o) => ({ id: uid(), ts: Date.now() + Math.random(), fee: 0, notes: 'demo', ...o });
  const fx = C.fx?.rate || 58;
  D.fundStocks = [[230, 15000, .985], [180, 10000, .99], [120, 20000, .99], [60, 12000, .992], [20, 8000, .99]].map(([n, php, k]) => T({ date: d(n), php, usd: +(php / fx * k).toFixed(2), notes: 'demo deposit' }));
  D.fundCrypto = [[200, 10000], [140, 5000], [75, 8000], [30, 5000]].map(([n, php]) => T({ date: d(n), php, notes: 'demo deposit' }));
  D.stocks = [
    T({ date: d(225), type: 'buy', sym: 'VOO', name: 'Vanguard S&P 500 ETF', qty: 0.35, price: sp('VOO', 0.86, 560) }),
    T({ date: d(178), type: 'buy', sym: 'AAPL', name: 'Apple Inc.', qty: 0.5, price: sp('AAPL', 0.82, 300) }),
    T({ date: d(118), type: 'buy', sym: 'NVDA', name: 'NVIDIA Corp.', qty: 1.6, price: sp('NVDA', 0.9, 170) }),
    T({ date: d(90), type: 'buy', sym: 'TSLA', name: 'Tesla Inc.', qty: 0.3, price: sp('TSLA', 1.08, 400) }),
    T({ date: d(58), type: 'buy', sym: 'VOO', name: 'Vanguard S&P 500 ETF', qty: 0.25, price: sp('VOO', 0.95, 600) }),
    T({ date: d(40), type: 'sell', sym: 'TSLA', name: 'Tesla Inc.', qty: 0.3, price: sp('TSLA', 1.15, 430) }),
    T({ date: d(18), type: 'buy', sym: 'MSFT', name: 'Microsoft Corp.', qty: 0.2, price: sp('MSFT', 0.97, 450) }),
  ];
  D.crypto = [
    T({ date: d(198), type: 'buy', coin: 'bitcoin', sym: 'BTC', name: 'Bitcoin', qty: 0.0016, price: cp('bitcoin', 0.88, 3000000) }),
    T({ date: d(139), type: 'buy', coin: 'ethereum', sym: 'ETH', name: 'Ethereum', qty: 0.03, price: cp('ethereum', 1.05, 180000) }),
    T({ date: d(74), type: 'buy', coin: 'solana', sym: 'SOL', name: 'Solana', qty: 0.6, price: cp('solana', 0.92, 9000) }),
    T({ date: d(28), type: 'buy', coin: 'bitcoin', sym: 'BTC', name: 'Bitcoin', qty: 0.0008, price: cp('bitcoin', 0.97, 3000000) }),
  ];
  for (const t of D.crypto) D.coins[t.coin] = { sym: t.sym, name: t.name };
  S = D;
  // illustrative value history so the chart has something to show (demo only; ends at today's real value)
  const P = portfolio(), endRatio = ok(P.value) && P.cost > 0 ? P.value / P.cost : 1;
  const costAt = n => { const day = d(n); return sum(positions(D.stocks.filter(t => t.date <= day), stockKey).list, p => p.cost) * fx + sum(positions(D.crypto.filter(t => t.date <= day), coinKey).list, p => p.cost); };
  const walk = []; let w = 1;
  for (let n = 230; n >= 1; n--) { const c = costAt(n); if (!c) continue; w = Math.max(.85, Math.min(1.3, w * (1 + Math.sin(n / 9) * .005 + (Math.random() - .5) * .016))); walk.push({ n, c, w }); }
  const last = walk.length ? walk[walk.length - 1].w : 1;
  for (const { n, c, w: wi } of walk) { const t = 1 - n / 230; D.snapshots.push({ d: d(n), v: +(c * wi * Math.pow(endRatio / last, t)).toFixed(2), c: +c.toFixed(2), demo: true }); }
  save(); render(); toast('Demo loaded — prices are real, holdings are made up'); refreshAll();
}

/* ================= theme (same editor as Money Tracker) ================= */
const LS_LOOK = 'investtrack.look';
const PRESETS = [
  { n: 'Sand', bg: '#F1EBE1', ink: '#2A251F', accent: '#2A251F' },
  { n: 'Sage', bg: '#E8EDE3', ink: '#1F2A1D', accent: '#4D6B43' },
  { n: 'Blush', bg: '#F7E9E6', ink: '#2F2220', accent: '#B4574F' },
  { n: 'Ocean', bg: '#E5EEF3', ink: '#182833', accent: '#2C6E91' },
  { n: 'Lilac', bg: '#ECE8F4', ink: '#25203A', accent: '#6A55A8' },
  { n: 'Mocha', bg: '#241C17', ink: '#F0E4D6', accent: '#D69A5E' },
  { n: 'Forest', bg: '#151C17', ink: '#E2EBDF', accent: '#8BBE7A' },
  { n: 'Midnight', bg: '#12161F', ink: '#E3E8F2', accent: '#86A8F7' },
];
const HEX = /^#[0-9a-f]{6}$/i;
function lum(h) { const n = parseInt(h.slice(1), 16); const c = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; }
function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
function normLook(l) {
  l = l && typeof l === 'object' ? l : {};
  const mode = ['auto', 'light', 'dark', 'custom'].includes(l.mode) ? l.mode : 'auto';
  const p = PRESETS[0];
  return { mode, bg: HEX.test(l.bg) ? l.bg : p.bg, ink: HEX.test(l.ink) ? l.ink : p.ink, accent: HEX.test(l.accent) ? l.accent : p.accent };
}
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function setMetaTag(name, val) {
  document.querySelectorAll('meta[name="' + name + '"]').forEach(m => m.remove());
  const m = document.createElement('meta'); m.name = name; m.content = val;
  document.head.appendChild(m);
}
function syncSystemBars(l) {
  const dark = l.mode === 'dark' || (l.mode === 'custom' && lum(l.bg) < .18) || (l.mode === 'auto' && darkMQ.matches);
  const bg = l.mode === 'custom' ? l.bg : (dark ? '#1B1815' : '#F1EBE1');
  const r = document.documentElement;
  r.style.colorScheme = dark ? 'dark' : 'light';
  r.style.backgroundColor = bg;
  if (document.body) document.body.style.backgroundColor = bg;
  setMetaTag('color-scheme', dark ? 'dark' : 'light');
  setMetaTag('theme-color', bg);
}
function applyLook(l) {
  l = normLook(l); const r = document.documentElement;
  const custom = ['--c-bg', '--c-ink', '--c-accent', '--c-on-accent'];
  if (l.mode === 'custom') {
    r.setAttribute('data-look', 'custom');
    r.style.setProperty('--c-bg', l.bg); r.style.setProperty('--c-ink', l.ink); r.style.setProperty('--c-accent', l.accent);
    r.style.setProperty('--c-on-accent', contrast(l.accent, '#FFFFFF') >= contrast(l.accent, '#141414') ? '#FFFFFF' : '#141414');
    r.setAttribute('data-base', lum(l.bg) < .18 ? 'dark' : 'light');
  } else {
    custom.forEach(p => r.style.removeProperty(p)); r.removeAttribute('data-base');
    r.setAttribute('data-look', l.mode === 'dark' || (l.mode === 'auto' && darkMQ.matches) ? 'dark' : 'light');
  }
  try { localStorage.setItem(LS_LOOK, JSON.stringify(l)); } catch (e) {}
  syncSystemBars(l);
}
function setLook(patch) { S.settings.look = normLook({ ...normLook(S.settings.look), ...patch }); applyLook(S.settings.look); save(); renderTheme(); }
let themeOpen = false;
function renderTheme() {
  const panel = $('#themePanel'), l = normLook(S.settings.look);
  panel.hidden = !themeOpen; $('#themeBtn').setAttribute('aria-expanded', String(themeOpen));
  if (!themeOpen) return;
  $$('[data-mode]', panel).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === l.mode)));
  $('#tpHint').textContent = { auto: 'Follows your phone or computer: light by day, dark if your device is in dark mode.', light: 'Light beige, always.', dark: 'Warm dark, always. Easier on the eyes at night.', custom: 'Pick a preset, then fine-tune the colors.' }[l.mode];
  $('#tpCustom').hidden = l.mode !== 'custom';
  if (l.mode === 'custom') {
    $('#tpSwatches').innerHTML = PRESETS.map(p => `<button type="button" class="sw" data-preset="${p.n}" aria-pressed="${p.bg.toLowerCase() === l.bg.toLowerCase() && p.accent.toLowerCase() === l.accent.toLowerCase()}" style="--a:${p.bg};--b:${p.accent}"><i></i>${p.n}</button>`).join('');
    for (const [id, k] of [['#cBg', 'bg'], ['#cInk', 'ink'], ['#cAccent', 'accent']]) if (document.activeElement !== $(id)) $(id).value = l[k];
    $('#tpWarn').hidden = contrast(l.bg, l.ink) >= 4.5;
  }
}
function toggleTheme(open = !themeOpen) { themeOpen = open; renderTheme(); }
(() => {
  const panel = $('#themePanel');
  panel.addEventListener('click', e => {
    const m = e.target.closest('[data-mode]'); if (m) return setLook({ mode: m.dataset.mode });
    const p = e.target.closest('[data-preset]'); if (p) { const x = PRESETS.find(q => q.n === p.dataset.preset); if (x) setLook({ mode: 'custom', bg: x.bg, ink: x.ink, accent: x.accent }); }
  });
  panel.addEventListener('input', e => { const k = e.target.dataset.k; if (k && HEX.test(e.target.value)) setLook({ [k]: e.target.value }); });
  document.addEventListener('pointerdown', e => { if (themeOpen && !e.target.closest('#themePanel,#themeBtn')) toggleTheme(false); });
  darkMQ.addEventListener?.('change', () => { if (normLook(S.settings.look).mode === 'auto') applyLook(S.settings.look); });
})();

/* ================= quick-add popover ================= */
let addPopOpen = false;
function toggleAddPop(open = !addPopOpen) {
  addPopOpen = open;
  const pop = $('#addPop'), btn = $('#dockAdd');
  if (!pop || !btn) return;
  pop.classList.toggle('open', open);
  pop.setAttribute('aria-hidden', String(!open));
  if (open) pop.removeAttribute('inert'); else pop.setAttribute('inert', '');
  btn.setAttribute('aria-expanded', String(open));
  if (open) toggleTheme(false);
}
document.addEventListener('pointerdown', e => { if (addPopOpen && !e.target.closest('#addPop,#dockAdd')) toggleAddPop(false); });

/* ================= events ================= */
document.addEventListener('click', e => {
  const a = e.target.closest('[data-action]'); if (!a) return;
  const act = a.dataset.action;
  if (a.tagName === 'A' && a.getAttribute('href') === '#') e.preventDefault();
  if (act !== 'add-pop-toggle') toggleAddPop(false);
  switch (act) {
    case 'add-pop-toggle': toggleAddPop(); break;
    case 'refresh': refreshAll({ manual: true }); break;
    case 'toggle-hide': S.settings.hide = !S.settings.hide; save(); render(false); toast(S.settings.hide ? 'Amounts hidden' : 'Amounts shown'); break;
    case 'settings': toggleTheme(false); settingsSheet(); break;
    case 'theme': toggleTheme(); break;
    case 'theme-close': toggleTheme(false); break;
    case 'open-theme': closeSheet(); scrollTo(0, 0); setTimeout(() => toggleTheme(true), 60); break;
    case 'close-sheet': closeSheet(); break;
    case 'period': perfPeriod = a.dataset.v; render(false); break;
    case 'fund-filter': fundFilter = a.dataset.v; render(false); break;
    case 'news-cat': newsCat = a.dataset.v; newsTopic = 'all'; render(false); break;
    case 'news-topic': newsTopic = a.dataset.v; render(false); break;
    case 'news-sort': newsSort = a.dataset.v; render(false); break;
    case 'add-tx': txForm(a.dataset.kind); break;
    case 'edit-tx': { const L = a.dataset.kind === 'stocks' ? S.stocks : S.crypto; const t = L.find(x => x.id === a.dataset.id); if (t) txForm(a.dataset.kind, t); break; }
    case 'add-fund': fundForm(a.dataset.kind); break;
    case 'edit-fund': { const L = a.dataset.kind === 'stocks' ? S.fundStocks : S.fundCrypto; const f = L.find(x => x.id === a.dataset.id); if (f) fundForm(a.dataset.kind, f); break; }
    case 'holding': holdingSheet(a.dataset.kind, a.dataset.key); break;
    case 'add-div': divForm(); break;
    case 'edit-div': { const d = (S.dividends || []).find(x => x.id === a.dataset.id); if (d) divForm(d); break; }
    case 'start-fresh': S.mode = 'personal'; markPersonal(); save(); render(); toast('Ready — add your first funding or trade'); break;
    case 'load-demo': closeSheet(); loadDemo(); break;
    case 'reset-demo': { const th = S.settings; S = defaults(); S.settings = { ...th }; save(); closeSheet(); location.hash = '#dashboard'; render(); toast('Demo data cleared'); break; }
    case 'import': importBackup(); break;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && addPopOpen) { toggleAddPop(false); $('#dockAdd')?.focus(); }
  else if (e.key === 'Escape' && themeOpen) { toggleTheme(false); $('#themeBtn').focus(); }
  else if (e.key === 'Escape' && $('#sheet-root').innerHTML) closeSheet();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('g[role="button"]')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
});
window.addEventListener('hashchange', () => { toggleAddPop(false); const t = location.hash.slice(1); if (TITLES[t] && t !== tab) { tab = t; closeSheet(); render(); window.scrollTo(0, 0); if (t === 'news' && (!C.news || Date.now() - C.news.fetchedAt > 10 * 60e3)) refreshAll({ news: true }); } });
let rz, wasNarrow = innerWidth < 640; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { const nw = innerWidth < 640; if (nw !== wasNarrow && tab === 'dashboard') { wasNarrow = nw; render(false); } else mountCharts(); }, 150); });
window.addEventListener('online', () => { updateStatus(); refreshAll(); });
window.addEventListener('offline', updateStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (C.status.lastAt || 0) > 60e3) refreshAll(); });

let toastT;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }

/* ================= boot ================= */
(async function boot() {
  try {
    const saved = await store.get('state'); if (saved) S = { ...defaults(), ...saved, settings: { ...defaults().settings, ...saved.settings } };
    const cache = await store.get('cache'); if (cache) C = { ...C, ...cache, status: { ...(cache.status || {}), lastAt: cache.status?.lastAt } };
  } catch (e) { console.warn('storage unavailable', e); toast('This browser is blocking storage — entries won\'t be saved.'); }
  if (!S.settings.look) { try { S.settings.look = normLook(JSON.parse(localStorage.getItem(LS_LOOK) || 'null')); } catch (e) { S.settings.look = normLook(); } }
  applyLook(S.settings.look);
  const t = location.hash.slice(1); if (TITLES[t]) tab = t;
  render();
  refreshAll({ news: tab === 'news' });
  setInterval(() => { if (!document.hidden) refreshAll(); }, 2 * 60e3);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
