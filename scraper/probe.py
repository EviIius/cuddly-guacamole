#!/usr/bin/env python3
"""
Polite single-URL diagnostic probe per retailer.

Checks one catalog product URL for each retailer to see which stores respond directly
to automated HTTP requests from the current network (e.g., GitHub Actions runner vs self-hosted)
without ever bypassing bot checks or CAPTCHAs.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from scraper.scrape import (
    CATALOG_PATH,
    REFERENCE_PATH,
    PoliteFetcher,
    fetch_offer_live,
    load_json_if_exists,
    utc_now_iso,
)

PROBE_OUTPUT = Path(__file__).resolve().parent / "probe-results.json"


def run_probe(delay: float = 1.0, timeout: int = 12) -> dict[str, Any]:
    catalog = load_json_if_exists(CATALOG_PATH)
    reference = load_json_if_exists(REFERENCE_PATH)
    if not catalog or not reference:
        raise RuntimeError("Missing site/data/catalog.json or site/data/reference.json")

    sample_by_retailer: dict[str, tuple[str, dict[str, Any]]] = {}
    for sys_item in catalog["systems"]:
        for off in sys_item["offers"]:
            rkey = off["retailer"]
            if rkey not in sample_by_retailer:
                sample_by_retailer[rkey] = (sys_item["id"], off)

    fetcher = PoliteFetcher(delay=delay, timeout=timeout)
    bestbuy_key = os.environ.get("BESTBUY_API_KEY", "").strip() or None
    results: dict[str, Any] = {}

    for rkey in sorted(sample_by_retailer.keys()):
        sid, offer = sample_by_retailer[rkey]
        res = fetch_offer_live(offer, fetcher, bestbuy_api_key=bestbuy_key)
        results[rkey] = {
            "retailer_name": reference["retailers"][rkey]["name"],
            "sample_system_id": sid,
            "url": offer["url"],
            "ok": bool(res.get("ok")),
            "price": res.get("price"),
            "in_stock": res.get("in_stock"),
            "verification_method": res.get("verification_method"),
            "blocked": bool(res.get("blocked")),
            "error": res.get("error"),
        }
        tag = f"OK ${res['price']}" if res.get("ok") else f"NO ({res.get('error')})"
        print(f"PROBE {rkey:12s} -> {tag}")

    payload = {
        "probed_at": utc_now_iso(),
        "bestbuy_api_configured": bool(bestbuy_key),
        "retailers": results,
    }
    PROBE_OUTPUT.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Saved probe diagnostics to {PROBE_OUTPUT}")
    return payload


if __name__ == "__main__":
    run_probe()
