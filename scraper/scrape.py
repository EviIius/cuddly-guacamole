#!/usr/bin/env python3
"""
RigIndex — Polite daily price scraper and catalog builder for Desktop PCs & Laptops.

Zero external dependencies (Python 3.12 stdlib only).

Usage:
    # Build site/data/systems.json from catalog + dated seed observations (no network)
    python3 scraper/scrape.py --offline --observations scraper/seed/observations-2026-12-31.json

    # Run daily live refresh for accessible retailers, preserving last verified prices on bot-gated stores
    python3 scraper/scrape.py

    # Merge fresh daily observations on top of existing history without hitting the network
    python3 scraper/scrape.py --offline --observations scraper/seed/observations-2027-01-01.json
"""

from __future__ import annotations

import argparse
import gzip
import http.cookiejar
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "site" / "data"
SEED_DIR = ROOT_DIR / "scraper" / "seed"

CATALOG_PATH = DATA_DIR / "catalog.json"
REFERENCE_PATH = DATA_DIR / "reference.json"
OUTPUT_PATH = DATA_DIR / "systems.json"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/135.0.0.0 Safari/537.36"
)

BLOCK_PATTERNS = [
    re.compile(r"robot or human\?", re.I),
    re.compile(r"just a moment\.\.\.", re.I),
    re.compile(r"checking your browser", re.I),
    re.compile(r"cf-browser-verification|challenge-platform|turnstile", re.I),
    re.compile(r"perimeterx|px-captcha|human verification", re.I),
    re.compile(r"access denied.*reference #", re.I | re.S),
    re.compile(r"automated access to amazon data|sorry, we just need to make sure you're not a robot", re.I),
    re.compile(r"are you a human|verify you are human|captcha", re.I),
]

OUT_OF_STOCK_PATTERNS = [
    re.compile(r"\bout of stock\b", re.I),
    re.compile(r"\bsold out\b", re.I),
    re.compile(r"\btemporarily unavailable\b", re.I),
    re.compile(r"\bavailable soon\b", re.I),
    re.compile(r"\bcurrently unavailable\b", re.I),
    re.compile(r"\bdiscontinued\b", re.I),
]

# Retailers known to gate cloud/headless HTTP traffic behind Cloudflare/PerimeterX/Akamai.
# We still support official APIs (e.g. BESTBUY_API_KEY) and probe mode, while flagging access tier transparently.
DEFAULT_ACCESS_TIERS = {
    "abt": "direct-html",
    "lenovo": "direct-html",
    "asus": "direct-html",
    "razer": "direct-html",
    "framework": "direct-html",
    "bestbuy": "api-or-indexed",
    "microcenter": "cloud-gated",
    "newegg": "cloud-gated",
    "target": "cloud-gated",
    "bhphoto": "cloud-gated",
    "walmart": "rate-limited",
    "amazon": "rate-limited",
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def parse_price_value(val: Any) -> float | None:
    """Parse a numeric price from float, int, or formatted currency string."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        num = float(val)
        return round(num, 2) if 10.0 <= num <= 50000.0 else None
    if isinstance(val, str):
        cleaned = val.strip().replace(",", "")
        m = re.search(r"(?<![\d.])(?:\$\s*)?(\d+(?:\.\d{1,2})?)", cleaned)
        if not m:
            return None
        try:
            num = float(m.group(1))
        except ValueError:
            return None
        return round(num, 2) if 10.0 <= num <= 50000.0 else None
    return None


def detect_block(html: str, status: int = 200) -> str | None:
    """Return a short reason if the response looks like an anti-bot challenge or block."""
    if status in (403, 429, 435, 503):
        return f"HTTP {status}"
    sample = html[:30000]
    for pat in BLOCK_PATTERNS:
        if pat.search(sample):
            return "bot-challenge"
    return None


class Robots:
    """RFC 9309-style robots.txt evaluator supporting `*` wildcards, `$` end-anchors, and longest-match."""

    def __init__(self, text: str = "", agent: str = "*") -> None:
        self.rules: list[tuple[str, str]] = []  # (directive, pattern)
        self.crawl_delay: float | None = None
        self._parse(text, agent.lower())

    def _parse(self, text: str, agent: str) -> None:
        groups: list[tuple[list[str], list[tuple[str, str]], float | None]] = []
        current_agents: list[str] = []
        current_rules: list[tuple[str, str]] = []
        current_delay: float | None = None
        seen_rule = False

        for raw_line in text.splitlines():
            line = raw_line.split("#", 1)[0].strip()
            if not line or ":" not in line:
                continue
            key, val = line.split(":", 1)
            key = key.strip().lower()
            val = val.strip()
            if key == "user-agent":
                if seen_rule and current_agents:
                    groups.append((current_agents, current_rules, current_delay))
                    current_agents = []
                    current_rules = []
                    current_delay = None
                    seen_rule = False
                current_agents.append(val.lower())
            elif key in ("allow", "disallow"):
                seen_rule = True
                if val:
                    current_rules.append((key, val))
            elif key == "crawl-delay":
                seen_rule = True
                try:
                    current_delay = float(val)
                except ValueError:
                    pass

        if current_agents:
            groups.append((current_agents, current_rules, current_delay))

        # Match most specific user-agent group first, falling back to "*"
        matched = [g for g in groups if any(a != "*" and a in agent for a in g[0])]
        if not matched:
            matched = [g for g in groups if "*" in g[0]]
        for _, rules, delay in matched:
            self.rules.extend(rules)
            if delay is not None:
                self.crawl_delay = max(self.crawl_delay or 0.0, delay)

    @staticmethod
    def _pattern_matches(pattern: str, path: str) -> bool:
        end_anchor = pattern.endswith("$")
        core = pattern[:-1] if end_anchor else pattern
        parts = [re.escape(p) for p in core.split("*")]
        regex = "^" + ".*".join(parts) + ("$" if end_anchor else "")
        return re.match(regex, path) is not None

    def allowed(self, url: str) -> bool:
        if not self.rules:
            return True
        parsed = urllib.parse.urlsplit(url)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        best_len = -1
        best_allow = True
        for directive, pattern in self.rules:
            if self._pattern_matches(pattern, path):
                plen = len(pattern)
                if plen > best_len or (plen == best_len and directive == "allow"):
                    best_len = plen
                    best_allow = directive == "allow"
        return best_allow


class PoliteFetcher:
    """Rate-limited, robots.txt-respecting HTTP client using stdlib urllib."""

    def __init__(self, delay: float = 1.5, timeout: int = 15, check_robots: bool = True) -> None:
        self.delay = delay
        self.timeout = timeout
        self.check_robots = check_robots
        self._last_hit: dict[str, float] = {}
        self._robots_cache: dict[str, Robots] = {}
        cj = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

    def _wait(self, host: str, extra_delay: float | None = None) -> None:
        wait_s = max(self.delay, extra_delay or 0.0)
        now = time.monotonic()
        prev = self._last_hit.get(host)
        if prev is not None:
            gap = wait_s - (now - prev)
            if gap > 0:
                time.sleep(min(gap, 10.0))
        self._last_hit[host] = time.monotonic()

    def _raw_get(self, url: str, headers: dict[str, str] | None = None) -> tuple[int, str, str | None]:
        req_headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
            "Accept-Encoding": "gzip, deflate",
            "Cache-Control": "no-cache",
        }
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(url, headers=req_headers)
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                status = getattr(resp, "status", 200)
                raw = resp.read()
                enc = (resp.headers.get("Content-Encoding") or "").lower()
                if "gzip" in enc:
                    try:
                        raw = gzip.decompress(raw)
                    except OSError:
                        pass
                text = raw.decode("utf-8", errors="replace")
                return status, text, None
        except urllib.error.HTTPError as e:
            body = ""
            try:
                raw = e.read()
                if raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                body = raw.decode("utf-8", errors="replace")
            except Exception:
                pass
            return e.code, body, f"HTTP {e.code}"
        except Exception as e:
            return 0, "", f"{type(e).__name__}: {e}"

    def get_robots(self, url: str) -> Robots:
        parsed = urllib.parse.urlsplit(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin in self._robots_cache:
            return self._robots_cache[origin]
        robots_url = f"{origin}/robots.txt"
        status, text, _ = self._raw_get(robots_url, headers={"Accept": "text/plain,*/*"})
        rob = Robots(text if status == 200 else "")
        self._robots_cache[origin] = rob
        return rob

    def fetch(self, url: str, headers: dict[str, str] | None = None) -> tuple[int, str, str | None]:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.netloc.lower()
        crawl_delay: float | None = None
        if self.check_robots:
            rob = self.get_robots(url)
            if not rob.allowed(url):
                return 0, "", "robots-disallowed"
            crawl_delay = rob.crawl_delay
        self._wait(host, crawl_delay)
        return self._raw_get(url, headers=headers)


# ---------------------------------------------------------------------------
# HTML / Structured Data Parsers
# ---------------------------------------------------------------------------

JSONLD_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.I | re.S,
)
NEXT_DATA_RE = re.compile(
    r'<script[^>]+id=["\']__NEXT_DATA__["\'][^>]*>(.*?)</script>',
    re.I | re.S,
)


def _iter_jsonld_objects(obj: Any):
    if isinstance(obj, dict):
        yield obj
        if "@graph" in obj and isinstance(obj["@graph"], list):
            for item in obj["@graph"]:
                yield from _iter_jsonld_objects(item)
    elif isinstance(obj, list):
        for item in obj:
            yield from _iter_jsonld_objects(item)


def _is_product_type(node: dict[str, Any]) -> bool:
    t = node.get("@type")
    if isinstance(t, str):
        return t.lower() in ("product", "individualproduct", "productmodel")
    if isinstance(t, list):
        return any(str(x).lower() in ("product", "individualproduct", "productmodel") for x in t)
    return False


def _availability_to_bool(avail: Any) -> bool | None:
    if not avail:
        return None
    s = str(avail).lower()
    if any(k in s for k in ("outofstock", "soldout", "discontinued", "unavailable")):
        return False
    if any(k in s for k in ("instock", "limitedavailability", "onlineonly", "instoreonly", "preorder", "backorder")):
        return True
    return None


def _extract_offer_fields(offer: dict[str, Any]) -> tuple[float | None, float | None, bool | None]:
    price = parse_price_value(offer.get("price") or offer.get("lowPrice"))
    regular = parse_price_value(offer.get("highPrice"))
    spec = offer.get("priceSpecification")
    specs = spec if isinstance(spec, list) else ([spec] if isinstance(spec, dict) else [])
    for ps in specs:
        if not isinstance(ps, dict):
            continue
        p = parse_price_value(ps.get("price"))
        ptype = str(ps.get("priceType") or "").lower()
        if "listprice" in ptype or "strikethrough" in ptype or "msrp" in ptype:
            if p:
                regular = p
        elif p and price is None:
            price = p
    if regular is not None and price is not None and regular <= price:
        regular = None
    in_stock = _availability_to_bool(offer.get("availability"))
    return price, regular, in_stock


def _lenovo_inventory_override(html: str, in_stock: bool | None) -> bool | None:
    """Lenovo JSON-LD frequently claims InStock even when `<meta name="inventory" content="0">`."""
    m = re.search(r'<meta[^>]+name=["\']inventory["\'][^>]+content=["\'](\d+)["\']', html, re.I)
    if not m:
        m = re.search(r'<meta[^>]+content=["\'](\d+)["\'][^>]+name=["\']inventory["\']', html, re.I)
    if m:
        return int(m.group(1)) > 0
    if re.search(r'"availability"\s*:\s*"(Available Soon|Temporarily Unavailable|Out of Stock|Sold Out)"', html, re.I):
        return False
    if re.search(r'class=["\'][^"\']*stock[^"\']*["\'][^>]*>\s*(Available Soon|Temporarily Unavailable|Out of Stock)', html, re.I):
        return False
    return in_stock


def _extract_regular_price_hint(html: str, current_price: float, retailer: str) -> float | None:
    """Look for retailer-specific strikethrough/list prices when JSON-LD only emits the sale price."""
    patterns: list[re.Pattern[str]] = []
    if retailer == "lenovo":
        patterns.extend([
            re.compile(r'"webPrice"\s*:\s*"?\$?([0-9,]+\.\d{2})"?', re.I),
            re.compile(r'Est(?:imated)?\s*Value[^$]{0,40}\$([0-9,]+\.\d{2})', re.I),
            re.compile(r'"listPrice"\s*:\s*"?\$?([0-9,]+\.\d{2})"?', re.I),
        ])
    elif retailer == "abt":
        patterns.extend([
            re.compile(r'"(?:listPrice|msrp|regularPrice|was_price)"\s*:\s*"?\$?([0-9,]+(?:\.\d{2})?)"?', re.I),
            re.compile(r'class=["\'][^"\']*(?:was_price|reg_price|strike)[^"\']*["\'][^>]*>\s*\$([0-9,]+(?:\.\d{2})?)', re.I),
        ])
    else:
        patterns.append(
            re.compile(r'"(?:listPrice|regularPrice|wasPrice|msrp)"\s*:\s*"?\$?([0-9,]+\.\d{2})"?', re.I)
        )
    for pat in patterns:
        m = pat.search(html)
        if m:
            val = parse_price_value(m.group(1))
            if val is not None and val > current_price and val <= current_price * 2.5:
                return val
    return None


def parse_jsonld_price(html: str, retailer: str = "") -> dict[str, Any] | None:
    """Extract price, regular_price, and in_stock from JSON-LD Product blocks."""
    best: dict[str, Any] | None = None
    for match in JSONLD_RE.finditer(html):
        raw = match.group(1).strip()
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        for node in _iter_jsonld_objects(data):
            if not _is_product_type(node):
                continue
            offers = node.get("offers")
            offer_list: list[dict[str, Any]] = []
            if isinstance(offers, dict):
                if isinstance(offers.get("offers"), list):
                    offer_list.extend(x for x in offers["offers"] if isinstance(x, dict))
                offer_list.append(offers)
            elif isinstance(offers, list):
                offer_list.extend(x for x in offers if isinstance(x, dict))

            for off in offer_list:
                price, regular, in_stock = _extract_offer_fields(off)
                if price is None:
                    continue
                if retailer == "lenovo":
                    in_stock = _lenovo_inventory_override(html, in_stock)
                if regular is None:
                    regular = _extract_regular_price_hint(html, price, retailer)
                candidate = {
                    "price": price,
                    "regular_price": regular,
                    "in_stock": in_stock,
                    "parser": "json-ld",
                }
                if best is None or (candidate["in_stock"] is True and best["in_stock"] is not True):
                    best = candidate
    return best


def _walk_next_data(obj: Any, found: list[dict[str, Any]]) -> None:
    if isinstance(obj, dict):
        if "priceInfo" in obj and isinstance(obj["priceInfo"], dict):
            pi = obj["priceInfo"]
            cp = pi.get("currentPrice") or {}
            wp = pi.get("wasPrice") or {}
            price = parse_price_value(cp.get("price") if isinstance(cp, dict) else cp)
            regular = parse_price_value(wp.get("price") if isinstance(wp, dict) else wp)
            if price is not None:
                avail = obj.get("availabilityStatus") or obj.get("availabilityStatusV2")
                if isinstance(avail, dict):
                    avail = avail.get("value")
                in_stock = None
                if isinstance(avail, str):
                    in_stock = avail.upper() == "IN_STOCK"
                found.append({
                    "price": price,
                    "regular_price": regular if (regular and regular > price) else None,
                    "in_stock": in_stock,
                    "parser": "next-data",
                })
        for v in obj.values():
            _walk_next_data(v, found)
    elif isinstance(obj, list):
        for item in obj:
            _walk_next_data(item, found)


def parse_next_data_price(html: str) -> dict[str, Any] | None:
    """Extract price/stock from Next.js `__NEXT_DATA__` payloads (Walmart/Target-style)."""
    m = NEXT_DATA_RE.search(html)
    if not m:
        return None
    try:
        payload = json.loads(m.group(1))
    except json.JSONDecodeError:
        return None
    found: list[dict[str, Any]] = []
    _walk_next_data(payload, found)
    return found[0] if found else None


def parse_meta_price(html: str, retailer: str = "") -> dict[str, Any] | None:
    """Fallback parser for OpenGraph/meta/microdata price tags (Razer, Framework, OEM pages)."""
    meta_patterns = [
        re.compile(r'<meta[^>]+property=["\'](?:product|og):price:amount["\'][^>]+content=["\']([^"\']+)["\']', re.I),
        re.compile(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\'](?:product|og):price:amount["\']', re.I),
        re.compile(r'itemprop=["\']price["\'][^>]+content=["\']([^"\']+)["\']', re.I),
        re.compile(r'data-price=["\'](\d{2,5}(?:\.\d{2})?)["\']', re.I),
    ]
    price = None
    for pat in meta_patterns:
        m = pat.search(html)
        if m:
            price = parse_price_value(m.group(1))
            if price is not None:
                break
    if price is None:
        return None

    in_stock: bool | None = None
    avail_m = re.search(
        r'<meta[^>]+property=["\'](?:product|og):availability["\'][^>]+content=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    if avail_m:
        in_stock = _availability_to_bool(avail_m.group(1))
    if retailer == "lenovo":
        in_stock = _lenovo_inventory_override(html, in_stock)
    if in_stock is None:
        snippet = html[:60000]
        if any(p.search(snippet) for p in OUT_OF_STOCK_PATTERNS):
            in_stock = False
        elif re.search(r"add to cart|buy now|in stock", snippet, re.I):
            in_stock = True

    regular = _extract_regular_price_hint(html, price, retailer)
    return {
        "price": price,
        "regular_price": regular,
        "in_stock": in_stock,
        "parser": "meta-fallback",
    }


def parse_retailer_html(html: str, retailer: str) -> dict[str, Any] | None:
    """Run parsers in priority order for a retailer HTML page."""
    if retailer in ("walmart", "target"):
        res = parse_next_data_price(html)
        if res:
            return res
    res = parse_jsonld_price(html, retailer=retailer)
    if res:
        return res
    res = parse_next_data_price(html)
    if res:
        return res
    return parse_meta_price(html, retailer=retailer)


def fetch_bestbuy_api(sku: str, api_key: str, fetcher: PoliteFetcher) -> dict[str, Any]:
    """Query Best Buy's official Products API when BESTBUY_API_KEY is configured."""
    if not sku or not re.fullmatch(r"\d{6,9}", str(sku)):
        return {"ok": False, "error": "non-numeric-sku"}
    url = (
        f"https://api.bestbuy.com/v1/products/{sku}.json"
        f"?apiKey={urllib.parse.quote(api_key)}"
        "&show=sku,name,regularPrice,salePrice,onSale,onlineAvailability,inStoreAvailability,url"
    )
    status, body, err = fetcher.fetch(url, headers={"Accept": "application/json"})
    if err or status != 200:
        return {"ok": False, "error": err or f"HTTP {status}"}
    try:
        data = json.loads(body)
    except json.JSONDecodeError:
        return {"ok": False, "error": "invalid-json"}
    price = parse_price_value(data.get("salePrice") or data.get("regularPrice"))
    regular = parse_price_value(data.get("regularPrice"))
    if regular is not None and price is not None and regular <= price:
        regular = None
    in_stock = bool(data.get("onlineAvailability") or data.get("inStoreAvailability"))
    if price is None:
        return {"ok": False, "error": "no-price-in-api"}
    return {
        "ok": True,
        "price": price,
        "regular_price": regular,
        "in_stock": in_stock,
        "verification_method": "retailer-api",
        "checked_at": utc_now_iso(),
    }


def fetch_offer_live(
    offer: dict[str, Any],
    fetcher: PoliteFetcher,
    bestbuy_api_key: str | None = None,
) -> dict[str, Any]:
    """Fetch a single offer politely and return a normalized result dict."""
    retailer = offer["retailer"]
    url = offer["url"]
    sku = offer.get("sku", "")

    if retailer == "bestbuy" and bestbuy_api_key:
        api_res = fetch_bestbuy_api(sku, bestbuy_api_key, fetcher)
        if api_res.get("ok"):
            return api_res

    status, html, err = fetcher.fetch(url)
    if err and status == 0:
        return {"ok": False, "status": status, "error": err, "blocked": err == "robots-disallowed"}

    block_reason = detect_block(html, status=status)
    if block_reason:
        return {"ok": False, "status": status, "error": block_reason, "blocked": True}

    if status != 200:
        return {"ok": False, "status": status, "error": err or f"HTTP {status}", "blocked": False}

    parsed = parse_retailer_html(html, retailer=retailer)
    if not parsed or parsed.get("price") is None:
        return {"ok": False, "status": status, "error": "price-not-found", "blocked": False}

    return {
        "ok": True,
        "price": parsed["price"],
        "regular_price": parsed.get("regular_price"),
        "in_stock": parsed.get("in_stock"),
        "verification_method": "retailer-html",
        "parser": parsed.get("parser"),
        "checked_at": utc_now_iso(),
    }


# ---------------------------------------------------------------------------
# Catalog Merge, History Maintenance, and Summary Computation
# ---------------------------------------------------------------------------


def load_json_if_exists(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def latest_seed_file() -> Path | None:
    if not SEED_DIR.exists():
        return None
    files = sorted(SEED_DIR.glob("observations-*.json"))
    return files[-1] if files else None


def load_observations(paths: list[Path]) -> tuple[dict[tuple[str, str], dict[str, Any]], str | None]:
    """Load one or more observation JSON files into a map keyed by (system_id, retailer)."""
    obs_map: dict[tuple[str, str], dict[str, Any]] = {}
    latest_date: str | None = None
    for p in paths:
        data = load_json_if_exists(p)
        if not data:
            raise FileNotFoundError(f"Observation file not found: {p}")
        d = data.get("date")
        if d and (latest_date is None or d > latest_date):
            latest_date = d
        for row in data.get("observations", []):
            key = (row["system_id"], row["retailer"])
            obs_map[key] = row
    return obs_map, latest_date


def merge_history(
    existing_history: list[list[Any]] | None,
    snapshot_date: str,
    best_price: float | None,
    max_days: int = 365,
) -> list[list[Any]]:
    """Append or update `[YYYY-MM-DD, price]` in sorted daily history, capped at `max_days`."""
    by_date: dict[str, float] = {}
    for entry in existing_history or []:
        if isinstance(entry, list) and len(entry) >= 2 and isinstance(entry[0], str):
            p = parse_price_value(entry[1])
            if p is not None:
                by_date[entry[0]] = p
    if best_price is not None:
        by_date[snapshot_date] = round(float(best_price), 2)
    ordered = [[d, by_date[d]] for d in sorted(by_date.keys())]
    if len(ordered) > max_days:
        ordered = ordered[-max_days:]
    return ordered


def build_systems_dataset(
    catalog: dict[str, Any],
    reference: dict[str, Any],
    existing: dict[str, Any] | None = None,
    observations: dict[tuple[str, str], dict[str, Any]] | None = None,
    live_results: dict[tuple[str, str], dict[str, Any]] | None = None,
    snapshot_date: str | None = None,
    run_mode: str = "offline",
) -> dict[str, Any]:
    """Combine catalog, hardware reference, existing data, observations, and live fetches."""
    observations = observations or {}
    live_results = live_results or {}
    snap_date = snapshot_date or utc_today()
    now_iso = utc_now_iso()

    existing_sys_map: dict[str, dict[str, Any]] = {}
    existing_offer_map: dict[tuple[str, str], dict[str, Any]] = {}
    if existing:
        for s in existing.get("systems", []):
            existing_sys_map[s["id"]] = s
            for o in s.get("offers", []):
                existing_offer_map[(s["id"], o["retailer"])] = o

    retailer_stats: dict[str, dict[str, Any]] = {}
    for rkey, rmeta in reference.get("retailers", {}).items():
        retailer_stats[rkey] = {
            "id": rkey,
            "name": rmeta["name"],
            "short": rmeta["short"],
            "domain": rmeta["domain"],
            "url": rmeta["url"],
            "color": rmeta["color"],
            "note": rmeta["note"],
            "access_tier": DEFAULT_ACCESS_TIERS.get(rkey, "direct-html"),
            "total_offers": 0,
            "priced_offers": 0,
            "in_stock_offers": 0,
            "verified_live": 0,
            "search_indexed": 0,
            "blocked_last_run": 0,
            "last_live_ok": None,
            "last_error": None,
        }

    enriched_systems: list[dict[str, Any]] = []
    offers_updated = 0
    offers_retained = 0
    live_ok_count = 0
    blocked_count = 0

    for item in catalog.get("systems", []):
        sid = item["id"]
        specs = item["specs"]
        cpu_ref = reference["cpus"].get(specs["cpu_key"])
        gpu_ref = reference["gpus"].get(specs["gpu_key"])
        if cpu_ref is None:
            raise KeyError(f"Unknown cpu_key '{specs['cpu_key']}' on system '{sid}'")
        if gpu_ref is None:
            raise KeyError(f"Unknown gpu_key '{specs['gpu_key']}' on system '{sid}'")

        enriched_offers: list[dict[str, Any]] = []
        for cat_offer in item.get("offers", []):
            rkey = cat_offer["retailer"]
            key = (sid, rkey)
            prev = existing_offer_map.get(key)
            obs = observations.get(key)
            live = live_results.get(key)

            price: float | None = prev.get("price") if prev else None
            regular_price: float | None = prev.get("regular_price") if prev else None
            in_stock: bool | None = prev.get("in_stock") if prev else None
            verification_method: str = (prev.get("verification_method") if prev else None) or "unverified"
            checked_at: str | None = prev.get("checked_at") if prev else None
            fetch_status = "retained" if price is not None else "unpriced"
            last_error: str | None = None

            # Apply observation snapshot (if provided and ok)
            if obs and obs.get("ok") and obs.get("price") is not None:
                price = round(float(obs["price"]), 2)
                regular_price = (
                    round(float(obs["regular_price"]), 2)
                    if obs.get("regular_price") is not None and float(obs["regular_price"]) > price
                    else None
                )
                in_stock = obs.get("in_stock")
                verification_method = obs.get("verification_method") or "search-index"
                checked_at = obs.get("checked_at") or now_iso
                fetch_status = "observation"
                offers_updated += 1

            # Apply live HTTP result (takes precedence when ok; otherwise gracefully retains price!)
            if live is not None:
                if live.get("ok") and live.get("price") is not None:
                    price = round(float(live["price"]), 2)
                    reg = live.get("regular_price")
                    if reg is not None and float(reg) > price:
                        regular_price = round(float(reg), 2)
                    elif regular_price is not None and regular_price <= price:
                        regular_price = None
                    if live.get("in_stock") is not None:
                        in_stock = live["in_stock"]
                    verification_method = live.get("verification_method") or "retailer-html"
                    checked_at = live.get("checked_at") or now_iso
                    fetch_status = "live"
                    last_error = None
                    offers_updated += 1
                    live_ok_count += 1
                else:
                    last_error = live.get("error") or "fetch-failed"
                    if live.get("blocked"):
                        blocked_count += 1
                        fetch_status = "retained-blocked" if price is not None else "blocked"
                        if rkey in retailer_stats:
                            retailer_stats[rkey]["blocked_last_run"] += 1
                            retailer_stats[rkey]["last_error"] = last_error
                    else:
                        fetch_status = "retained-error" if price is not None else "error"
                        if rkey in retailer_stats:
                            retailer_stats[rkey]["last_error"] = last_error
                    if price is not None:
                        offers_retained += 1
            elif fetch_status == "retained":
                offers_retained += 1

            offer_out = {
                "retailer": rkey,
                "sku": cat_offer.get("sku", ""),
                "url": cat_offer["url"],
                "note": cat_offer.get("note", ""),
                "price": price,
                "regular_price": regular_price,
                "in_stock": in_stock,
                "verification_method": verification_method,
                "checked_at": checked_at,
                "fetch_status": fetch_status,
                "last_error": last_error,
            }
            enriched_offers.append(offer_out)

            # Update per-retailer telemetry
            if rkey in retailer_stats:
                rs = retailer_stats[rkey]
                rs["total_offers"] += 1
                if price is not None:
                    rs["priced_offers"] += 1
                if in_stock is True:
                    rs["in_stock_offers"] += 1
                if verification_method in ("browser-live", "retailer-html", "retailer-api"):
                    rs["verified_live"] += 1
                    if checked_at and (rs["last_live_ok"] is None or checked_at > rs["last_live_ok"]):
                        rs["last_live_ok"] = checked_at
                elif verification_method == "search-index":
                    rs["search_indexed"] += 1

        # Select best offer: prefer lowest in-stock price, falling back to lowest priced offer
        priced = [o for o in enriched_offers if o["price"] is not None]
        in_stock_priced = [o for o in priced if o["in_stock"] is not False]
        ranked_pool = in_stock_priced if in_stock_priced else priced
        ranked_pool.sort(key=lambda o: o["price"])
        best = ranked_pool[0] if ranked_pool else None

        best_price = best["price"] if best else None
        best_regular = best["regular_price"] if best else None
        if best_regular is None and best_price is not None:
            # Check if another offer on same system has a higher regular_price reference
            regs = [o["regular_price"] for o in enriched_offers if o.get("regular_price") and o["regular_price"] > best_price]
            if regs:
                best_regular = min(regs)

        savings_usd = round(best_regular - best_price, 2) if (best_regular and best_price and best_regular > best_price) else 0.0
        savings_pct = round((savings_usd / best_regular) * 100.0, 1) if (savings_usd > 0 and best_regular) else 0.0
        on_sale = savings_usd >= 20.0

        prev_sys = existing_sys_map.get(sid)
        history = merge_history(prev_sys.get("history") if prev_sys else None, snap_date, best_price)
        hist_prices = [h[1] for h in history[-30:]]
        price_min_30d = min(hist_prices) if hist_prices else best_price
        price_max_30d = max(hist_prices) if hist_prices else best_price
        price_delta_1d = round(history[-1][1] - history[-2][1], 2) if len(history) >= 2 else 0.0

        sys_out = {
            "id": sid,
            "name": item["name"],
            "brand": item["brand"],
            "device_type": item["device_type"],
            "category": item["category"],
            "form_factor": item.get("form_factor", ""),
            "year": item.get("year"),
            "badge": item.get("badge"),
            "specs": specs,
            "cpu": cpu_ref,
            "gpu": gpu_ref,
            "pros": item.get("pros", []),
            "cons": item.get("cons", []),
            "offers": enriched_offers,
            "best_price": best_price,
            "best_regular_price": best_regular,
            "best_retailer": best["retailer"] if best else None,
            "best_url": best["url"] if best else (enriched_offers[0]["url"] if enriched_offers else None),
            "best_verification": best["verification_method"] if best else "unverified",
            "in_stock": any(o["in_stock"] is True for o in enriched_offers),
            "on_sale": on_sale,
            "savings_usd": savings_usd,
            "savings_pct": savings_pct,
            "retailer_list": sorted({o["retailer"] for o in enriched_offers}),
            "history": history,
            "price_min_30d": price_min_30d,
            "price_max_30d": price_max_30d,
            "price_delta_1d": price_delta_1d,
        }
        enriched_systems.append(sys_out)

    # Compute overall summary
    cat_counts: dict[str, int] = {}
    for s in enriched_systems:
        c = s["category"]
        cat_counts[c] = cat_counts.get(c, 0) + 1

    all_prices = [s["best_price"] for s in enriched_systems if s["best_price"] is not None]
    live_verified_offers = sum(r["verified_live"] for r in retailer_stats.values())
    search_indexed_offers = sum(r["search_indexed"] for r in retailer_stats.values())
    total_offers = sum(r["total_offers"] for r in retailer_stats.values())

    # Update rolling daily refresh log (dedup per day, keep latest 30 days)
    prev_log = list(existing.get("daily_log", [])) if existing else []
    log_by_date: dict[str, dict[str, Any]] = {
        entry["date"]: entry for entry in prev_log if isinstance(entry, dict) and entry.get("date")
    }
    log_by_date[snap_date] = {
        "date": snap_date,
        "timestamp": now_iso,
        "mode": run_mode,
        "total_systems": len(enriched_systems),
        "total_offers": total_offers,
        "offers_updated": offers_updated,
        "offers_retained": offers_retained,
        "live_ok": live_ok_count,
        "blocked": blocked_count,
    }
    daily_log = [log_by_date[d] for d in sorted(log_by_date.keys())[-30:]]

    return {
        "schema_version": 1,
        "generated_at": now_iso,
        "snapshot_date": snap_date,
        "run_mode": run_mode,
        "summary": {
            "total_systems": len(enriched_systems),
            "desktops": sum(1 for s in enriched_systems if s["device_type"] == "desktop"),
            "laptops": sum(1 for s in enriched_systems if s["device_type"] == "laptop"),
            "total_offers": total_offers,
            "in_stock_systems": sum(1 for s in enriched_systems if s["in_stock"]),
            "on_sale_systems": sum(1 for s in enriched_systems if s["on_sale"]),
            "live_verified_offers": live_verified_offers,
            "search_indexed_offers": search_indexed_offers,
            "retailers_count": sum(1 for r in retailer_stats.values() if r["total_offers"] > 0),
            "min_price": min(all_prices) if all_prices else None,
            "max_price": max(all_prices) if all_prices else None,
            "categories": cat_counts,
        },
        "retailer_status": retailer_stats,
        "daily_log": daily_log,
        "systems": enriched_systems,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="RigIndex daily PC & Laptop price scraper")
    p.add_argument("--offline", action="store_true", help="Skip live HTTP fetches and build from existing + observations")
    p.add_argument("--observations", action="append", default=[], help="Observation JSON file(s) to apply")
    p.add_argument("--save-observations", default="", help="Optional path to save live fetch results as an observation snapshot")
    p.add_argument("--retailers", default="", help="Comma-separated retailer IDs to fetch live (default: all direct-html + API)")
    p.add_argument("--all-retailers", action="store_true", help="Attempt live HTTP fetch for every retailer including cloud-gated ones")
    p.add_argument("--limit", type=int, default=0, help="Max number of live offers to fetch (0 = no limit)")
    p.add_argument("--delay", type=float, default=1.5, help="Polite per-host request delay in seconds")
    p.add_argument("--timeout", type=int, default=15, help="HTTP timeout in seconds")
    p.add_argument("--dry-run", action="store_true", help="Run without writing site/data/systems.json")
    p.add_argument("--output", default=str(OUTPUT_PATH), help="Output JSON path")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    catalog = load_json_if_exists(CATALOG_PATH)
    reference = load_json_if_exists(REFERENCE_PATH)
    if not catalog or not reference:
        print("ERROR: Missing catalog.json or reference.json under site/data/", file=sys.stderr)
        return 1

    out_path = Path(args.output)
    existing = load_json_if_exists(out_path)

    obs_paths = [Path(p) for p in args.observations]
    if not obs_paths and existing is None:
        seed = latest_seed_file()
        if seed:
            obs_paths.append(seed)

    observations, obs_date = load_observations(obs_paths) if obs_paths else ({}, None)
    live_results: dict[tuple[str, str], dict[str, Any]] = {}
    bestbuy_api_key = os.environ.get("BESTBUY_API_KEY", "").strip() or None

    if not args.offline:
        fetcher = PoliteFetcher(delay=args.delay, timeout=args.timeout)
        if args.retailers:
            target_retailers = {r.strip().lower() for r in args.retailers.split(",") if r.strip()}
        elif args.all_retailers:
            target_retailers = set(reference["retailers"].keys())
        else:
            # By default, politely check direct-html retailers + Best Buy when API key is configured
            target_retailers = {
                r for r, tier in DEFAULT_ACCESS_TIERS.items()
                if tier == "direct-html" or (r == "bestbuy" and bestbuy_api_key)
            }

        fetched_count = 0
        for item in catalog["systems"]:
            sid = item["id"]
            for offer in item["offers"]:
                rkey = offer["retailer"]
                if rkey not in target_retailers:
                    continue
                if args.limit and fetched_count >= args.limit:
                    break
                fetched_count += 1
                res = fetch_offer_live(offer, fetcher, bestbuy_api_key=bestbuy_api_key)
                live_results[(sid, rkey)] = res
                status_tag = f"${res['price']}" if res.get("ok") else f"SKIP ({res.get('error')})"
                print(f"[{fetched_count}] {rkey:12s} {sid:32s} -> {status_tag}")
            if args.limit and fetched_count >= args.limit:
                break

        if args.save_observations:
            snap_rows = []
            for item in catalog["systems"]:
                sid = item["id"]
                for offer in item["offers"]:
                    rkey = offer["retailer"]
                    res = live_results.get((sid, rkey))
                    if res and res.get("ok"):
                        snap_rows.append({
                            "system_id": sid,
                            "retailer": rkey,
                            "sku": offer.get("sku", ""),
                            "ok": True,
                            "price": res["price"],
                            "regular_price": res.get("regular_price"),
                            "in_stock": res.get("in_stock"),
                            "verification_method": res.get("verification_method", "retailer-html"),
                            "checked_at": res.get("checked_at", utc_now_iso()),
                        })
            save_path = Path(args.save_observations)
            save_path.parent.mkdir(parents=True, exist_ok=True)
            with save_path.open("w", encoding="utf-8") as f:
                json.dump(
                    {
                        "date": utc_today(),
                        "captured_at": utc_now_iso(),
                        "notes": "Automated live HTTP observation snapshot",
                        "observations": snap_rows,
                    },
                    f,
                    indent=2,
                )
            print(f"Saved {len(snap_rows)} live observations to {save_path}")

    run_mode = "offline" if args.offline else ("hybrid" if observations else "live")
    snap_date = obs_date if (args.offline and obs_date) else utc_today()

    dataset = build_systems_dataset(
        catalog=catalog,
        reference=reference,
        existing=existing,
        observations=observations,
        live_results=live_results,
        snapshot_date=snap_date,
        run_mode=run_mode,
    )

    if args.dry_run:
        print(f"Dry run complete: {dataset['summary']['total_systems']} systems, {dataset['summary']['total_offers']} offers.")
        return 0

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(dataset, f, indent=2)
        f.write("\n")

    s = dataset["summary"]
    print(
        f"Wrote {out_path} ({run_mode}, {snap_date}): "
        f"{s['total_systems']} systems ({s['desktops']} desktops, {s['laptops']} laptops), "
        f"{s['total_offers']} offers across {s['retailers_count']} retailers, "
        f"{s['on_sale_systems']} on sale."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
