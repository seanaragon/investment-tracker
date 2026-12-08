# InvestTrack: US stocks, crypto and funding tracker

A personal investment tracker that you can install on your phone. It has five tabs: **Home**, **US Stocks** (in USD, for GoTrade), **Crypto** (in PHP), **Funding** and **Market News**.
It is a plain static site (HTML, CSS and JS, with no build step) hosted on GitHub Pages, the same way as Money Tracker.

## The twist: your portfolio is a garden

On Home, every holding is a plant. The garden is only a picture. It never changes any number.

- **Height** shows the holding's share of your portfolio value.
- **Leaves**: one per buy. Stocks grow a violet bud and crypto grows a gold flower.
- **Colour** is green while the holding is in profit and autumn orange while it is at a loss.
- **Berries** are dividends.
- **The sun** is your watering streak: months in a row with at least one funding entry.
- **Level**: from Seed up to Old-growth. It is based on total pesos put in, so it rewards the habit, not market luck.
- **Badges**: First seed, 3-month streak, Five plants, Two gardens, First harvest, Weathered a storm, Patient gardener.
- Adding funding makes it rain, a buy drops leaves, and leveling up showers coins.

## Theme

The tracker has the same look as Money Tracker. Tap the half-circle button in the header to change it:

- **Auto** follows the device.
- **Light** is the beige Sand look.
- **Dark** is a warm dark look.
- **Custom** has 8 presets (Sand, Sage, Blush, Ocean, Lilac, Mocha, Forest, Midnight) plus pickers for the background, text and button colors. It warns you when the text would be hard to read.

The theme is saved on the device and is included in backups.

## Privacy: where your data lives

- Everything you enter (trades, funding, daily values) is saved **only in your browser's own storage (IndexedDB) on that device**. Nothing is uploaded. The repository has no database and no server.
- Every phone or browser that opens the link starts with **its own empty tracker**. Friends who open the public link never see your data, and you never see theirs.
- The repository holds only the app code. **Personal data must never be committed.** `.gitignore` blocks `personal/` and `*.backup.json`.
- The only shared files are public market data (`quotes.json` and `news.json`). A GitHub Action writes them to the `data` branch. They list a fixed set of popular tickers (`scripts/universe.txt`), never anyone's holdings.
- An optional Finnhub API key is kept only on the device that entered it. It is left out of backups.

## Market data

| What | Source | Notes |
|---|---|---|
| Crypto prices (PHP) | CoinGecko public API | Live, called straight from the phone, no key |
| US stock prices, with no key | Shared snapshot built from Yahoo Finance by `.github/workflows/market-data.yml` about every 30 min | Labeled **Delayed**. Covers about 150 popular stocks and ETFs |
| US stock prices, with a key | [Finnhub](https://finnhub.io/register) free key (60 calls/min) | Labeled **Real-time**, works for any US ticker, and adds ticker search |
| USD to PHP | ExchangeRate-API (open.er-api.com) | Used only on the combined Home view, and always shown there |
| News | CNBC (Economy, Finance, Investing, Earnings) and MarketWatch Markets for US stocks; CoinDesk, Cointelegraph, The Block and Decrypt for crypto | RSS feeds, collected by the same Action. Finnhub news is added when a key is set |

Prices that are older than expected are labeled **Cached**. A missing price shows as "—" instead of a guess. If a news source fails, it is listed as unavailable.

## Deploy (GitHub Pages)

1. Create an empty public repo on GitHub, for example `investment-tracker`.
2. Push this folder to its `main` branch.
3. Go to **Settings → Pages**. Choose **Deploy from a branch**, then `main` and `/ (root)`.
4. Go to **Actions → market-data → Run workflow** once. This creates the `data` branch with prices and news. After that it runs on its own every 30 minutes.
5. Open `https://<you>.github.io/investment-tracker/`.

## Install on a phone

- **Android (Chrome):** open the link, then use **⋮ → Add to Home screen / Install app**.
- **iPhone (Safari):** open the link, then use **Share → Add to Home Screen**.

The installed app opens offline and shows your saved portfolio and funding. Prices and news refresh when you are back online.

## Backups

Go to **Settings (gear) → Your data → Export backup**. This saves a `.json` file with all your trades and funding. **Import backup** restores it on any device.
Clearing the browser's site data or uninstalling the app deletes the data on that device, so export a backup now and then.

## Calculations

- Average-cost method. A sell takes the average cost out of the cost basis, and the difference counts as realized P/L.
- Unrealized P/L = market value − cost basis of open positions.
- Funding is money you put in. It is never counted as profit. Estimated broker cash = funding − buys + sells.
- GoTrade funding stores both the PHP you sent and the USD you actually received. Your real rate is PHP ÷ USD.
- US stocks stay in USD and crypto stays in PHP. The Home tab converts stocks to PHP with a rate it always shows: the market rate, your average GoTrade rate, or a rate you enter.

## Develop

```
python -m http.server 5180          # serve the folder
node scripts/fetch-market.mjs       # build data/quotes.json + data/news.json locally (git-ignored)
node scripts/make-icons.mjs         # regenerate icons (needs Chrome)
```

When you release a change, change `CACHE` in `sw.js` so installed phones pick up the new files.
