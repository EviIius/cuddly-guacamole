# RigIndex — Desktop PC & Laptop Finder

**Live Site:** [https://eviiius.github.io/cuddly-guacamole/](https://eviiius.github.io/cuddly-guacamole/)

RigIndex is a daily-refreshed, zero-dependency GitHub Pages web application that aggregates verified **Desktop PCs** and **Laptops** across every major configuration category and **12 US retailers**, scored on a single unified hardware benchmark scale with direct product links.

## What Is Tracked

- **Desktop PCs (`50` systems)**
  - **Gaming Towers**: Full & mid-tower ATX prebuilts from RTX 5050 to RTX 5090 & RX 9070 XT (PowerSpec, Lenovo Legion, ASUS ROG/TUF, MSI Codex, CyberPowerPC, iBUYPOWER, Hoengager)
  - **Workstations**: Mac Studio (M5 Ultra / M5 Max / M4 Max), Lenovo ThinkStation P3 Tiny, PowerSpec Pro
  - **Mini PCs & SFF**: Mac mini (M6 / M5 Pro / M4 Pro / M4), Lenovo ThinkCentre Tiny & IdeaCentre Mini, MSI Cubi NUC AI, BOSGAME
  - **All-in-One PCs**: Apple iMac 24" M6, HP OmniStudio 27", Lenovo IdeaCentre AIO
  - **Office & Everyday Towers**: HP OmniDesk, PowerSpec B-Series
- **Laptops (`25` systems)**
  - **Gaming Laptops**: RTX 5050 through RTX 5090 Laptop (ASUS ROG Zephyrus/Strix/TUF, Razer Blade, MSI Stealth/Raider/Cyborg, Lenovo Legion/LOQ, Acer Predator Helios Neo, Framework Laptop 16)
  - **MacBooks**: MacBook Pro 16" & 14" (M5 Max / M5 Pro / M6), MacBook Air 15" & 13" (M5), MacBook Neo
  - **Business & Ultrabooks**: Lenovo ThinkPad T14, HP EliteBook, HP OmniBook OLED, ASUS Zenbook A14
- **12 Retailers (Direct Product Links, Zero Affiliate Tracking)**
  - Micro Center, Best Buy, Newegg, Target, B&H Photo, Walmart, Amazon, Abt Electronics, Lenovo Direct, ASUS eShop, Razer Direct, Framework

## Key Features

- **Unified Desktop vs. Laptop Benchmarks**: Desktop GPUs, Laptop GPUs (TGP-adjusted), Apple Silicon GPUs, and iGPUs are mapped onto a single scale (`Desktop RTX 5060 = 100`, `Desktop RTX 5090 = 325`) so you can compare a Gaming Tower directly against a Gaming Laptop without marketing confusion.
- **Full Multi-Facet Filtering**: Filter simultaneously by Device Type (`All` / `Desktop` / `Laptop`), Configuration Category, Retailer, Price Range, Min RAM, Min SSD, Min Dedicated VRAM, CPU/GPU Brand, Manufacturer, `In Stock`, `On Sale`, `Dedicated GPU`, `Upgradeable`, `OLED`, and full-text search.
- **Cards + Dense Sortable Table + CSV Export**: Switch between visual spec cards and a power-user sortable table, copy shareable filter URLs, or export any filtered list (including direct URLs) as CSV.
- **Interactive Analytics & Side-by-Side Compare**: Explore the Price-vs-Performance scatter frontier, GPU Entry-Price Ladder, unified GPU/CPU benchmark bars, and compare up to 3 systems head-to-head.

## Daily Automation Architecture

Listings refresh automatically every day through two complementary layers:

1. **GitHub Actions Daily Refresh ([`.github/workflows/daily-refresh.yml`](.github/workflows/daily-refresh.yml))**
   - Runs daily at **11:23 UTC (~6:23 AM ET)** via `schedule` (and on demand via `workflow_dispatch`).
   - Respects `robots.txt` and per-host rate limits using Python 3.12 stdlib only (`scraper/scrape.py`).
   - Refreshes live prices from directly accessible storefronts (e.g. Abt Electronics, OEM feeds, plus Best Buy's official Products API if `BESTBUY_API_KEY` is configured as a repository secret), preserves last-verified prices and appends daily price history when cloud-gated stores block datacenter IPs, runs both test suites, commits `site/data/systems.json`, and redeploys GitHub Pages.
2. **Daily Multi-Retailer Verification Sweep (Scheduled Trigger)**
   - Runs daily at **9:00 AM ET** to refresh live browser prices and merchant-indexed prices across all 12 retailers (including bot-gated stores like Micro Center, Best Buy, Newegg, Target, and B&H without bypassing bot checks), writes a dated snapshot under `scraper/seed/observations-YYYY-MM-DD.json`, rebuilds `site/data/systems.json`, runs tests, and pushes to `main`.

## Local Usage & Adding Systems

```bash
# Rebuild site/data/systems.json offline from catalog + latest observations
python3 scraper/scrape.py --offline --observations scraper/seed/observations-2026-12-31.json

# Run polite live refresh against accessible retailers
python3 scraper/scrape.py

# Run all unit & data integrity tests
python3 -B scraper/test_scraper.py
node site/test_app.mjs

# Preview locally
python3 -m http.server -d site 8080
```

To add a new desktop or laptop:
1. Add any new CPU or GPU entry to [`site/data/reference.json`](site/data/reference.json).
2. Append the system and its direct retailer offer(s) to [`site/data/catalog.json`](site/data/catalog.json).
3. Add a verified price row to the latest observation file under `scraper/seed/` (or run `python3 scraper/scrape.py`), then run both test suites and push to `main`.

### Optional Repository Settings
- **Secret `BESTBUY_API_KEY`**: Enables direct Best Buy Products API pricing during daily GitHub Actions runs.
- **Variable `SCRAPER_RUNNER`**: Optional self-hosted runner label (defaults to `ubuntu-latest`).