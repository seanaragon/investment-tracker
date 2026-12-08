// Builds the shared, public market data the app reads when it has no live price key:
//   data/quotes.json  delayed US stock prices for a fixed list of popular tickers (universe.txt)
//   data/news.json    latest headlines from US-market and crypto news feeds
// It runs on GitHub Actions every 30 minutes (.github/workflows/market-data.yml) and is published
// to the "data" branch. It never reads or writes anyone's portfolio: the ticker list is a fixed public list.
// Usage: node scripts/fetch-market.mjs [outDir]   (default: ./data)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || join(here, "..", "data");
mkdirSync(out, { recursive: true });
const UA = "Mozilla/5.0 (compatible; investment-tracker-data/1.0)";

async function get(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

async function pool(items, n, fn) {
  const res = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k]).catch(e => ({ error: String(e.message || e) })); } }));
  return res;
}

// ---------- quotes ----------
const universe = readFileSync(join(here, "universe.txt"), "utf8").split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#"))
  .map(l => { const [sym, ...name] = l.split(/\s+/); return { sym: sym.toUpperCase(), name: name.join(" ") }; });

async function quote({ sym, name }) {
  const txt = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1mo&interval=1d`);
  const j = JSON.parse(txt).chart?.result?.[0];
  if (!j) throw new Error("no data");
  const m = j.meta, raw = j.indicators?.quote?.[0]?.close || [], ts = j.timestamp || [];
  const pairs = raw.map((v, i) => [ts[i], v]).filter(([t, v]) => v != null && t), closes = pairs.map(p => p[1]);
  const price = m.regularMarketPrice, prev = m.chartPreviousClose != null && closes.length < 2 ? m.chartPreviousClose : closes.length >= 2 ? closes[closes.length - 2] : m.chartPreviousClose;
  if (typeof price !== "number") throw new Error("no price");
  return { sym, name: name || m.longName || m.shortName || sym, price, prevClose: prev ?? null, change: prev ? price - prev : null, changePct: prev ? (price - prev) / prev * 100 : null,
    time: m.regularMarketTime ? m.regularMarketTime * 1000 : null, spark: closes.slice(-22).map(v => +v.toFixed(4)), sparkT: pairs.slice(-22).map(p => p[0]) };
}

const quotes = {}; const qErr = [];
const qres = await pool(universe, 4, quote);
qres.forEach((r, k) => { if (r && !r.error) quotes[universe[k].sym] = r; else qErr.push(universe[k].sym); });
writeFileSync(join(out, "quotes.json"), JSON.stringify({ generatedAt: Date.now(), source: "Yahoo Finance (delayed)", count: Object.keys(quotes).length, failed: qErr, quotes }));
console.log(`quotes: ${Object.keys(quotes).length} ok, ${qErr.length} failed`);

// ---------- news ----------
const FEEDS = [
  { cat: "us", source: "CNBC Markets & Economy", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258" },
  { cat: "us", source: "CNBC Finance", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664" },
  { cat: "us", source: "CNBC Investing", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839069" },
  { cat: "us", source: "CNBC Earnings", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839135" },
  { cat: "us", source: "MarketWatch Markets", url: "https://feeds.content.dowjones.io/public/rss/mw_marketpulse" },
  { cat: "crypto", source: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/" },
  { cat: "crypto", source: "Cointelegraph", url: "https://cointelegraph.com/rss" },
  { cat: "crypto", source: "The Block", url: "https://www.theblock.co/rss.xml" },
  { cat: "crypto", source: "Decrypt", url: "https://decrypt.co/feed" },
];

const ent = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…" };
function decode(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ent[e.toLowerCase()] ?? m);
}
const strip = s => decode(decode(s || "")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
function tag(block, name) { const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i")); return m ? m[1] : ""; }

function parse(xml, feed) {
  const items = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(m => m[0]);
  return items.map(b => {
    const title = strip(tag(b, "title"));
    let link = strip(tag(b, "link")) || strip(tag(b, "guid"));
    const date = Date.parse(strip(tag(b, "pubDate")) || strip(tag(b, "dc:date")));
    let summary = strip(tag(b, "description"));
    if (summary.length > 320) summary = summary.slice(0, 300).replace(/\s+\S*$/, "") + "…";
    return { title, link, date: isNaN(date) ? null : date, summary, source: feed.source, cat: feed.cat };
  }).filter(a => a.title && /^https?:\/\//.test(a.link));
}

const status = []; let articles = [];
for (const f of FEEDS) {
  try { const a = parse(await get(f.url), f); articles.push(...a.slice(0, 30)); status.push({ source: f.source, cat: f.cat, ok: true, count: a.length }); }
  catch (e) { status.push({ source: f.source, cat: f.cat, ok: false, error: String(e.message || e) }); }
}
const seen = new Set();
const key = a => a.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 80);
articles = articles.sort((a, b) => (b.date || 0) - (a.date || 0)).filter(a => { const k = key(a), u = a.link.split("?")[0]; if (seen.has(k) || seen.has(u)) return false; seen.add(k); seen.add(u); return true; });
writeFileSync(join(out, "news.json"), JSON.stringify({ generatedAt: Date.now(), feeds: status, articles: articles.slice(0, 200) }));
console.log("news:", status.map(s => `${s.source}=${s.ok ? s.count : "FAIL " + s.error}`).join(", "));
