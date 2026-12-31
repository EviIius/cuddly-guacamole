#!/usr/bin/env python3
"""Unit and data-integrity test suite for RigIndex scraper and catalog."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scraper.scrape import (  # noqa: E402
    CATALOG_PATH,
    OUTPUT_PATH,
    REFERENCE_PATH,
    SEED_DIR,
    Robots,
    build_systems_dataset,
    detect_block,
    load_observations,
    merge_history,
    parse_jsonld_price,
    parse_meta_price,
    parse_next_data_price,
    parse_price_value,
    parse_retailer_html,
)


class TestRobotsParser(unittest.TestCase):
    def test_wildcards_and_longest_match(self) -> None:
        robots_txt = """
        User-agent: *
        Disallow: /cart
        Disallow: /search*
        Allow: /search/public$
        Disallow: /product/*/private
        Allow: /product/
        Crawl-delay: 2
        """
        rob = Robots(robots_txt)
        self.assertEqual(rob.crawl_delay, 2.0)
        self.assertFalse(rob.allowed("https://example.com/cart/checkout"))
        self.assertFalse(rob.allowed("https://example.com/search?q=pc"))
        self.assertTrue(rob.allowed("https://example.com/search/public"))
        self.assertFalse(rob.allowed("https://example.com/search/public/extra"))
        self.assertTrue(rob.allowed("https://example.com/product/12345/desktop"))
        self.assertFalse(rob.allowed("https://example.com/product/12345/private"))


class TestRetailerParsers(unittest.TestCase):
    def test_price_parsing(self) -> None:
        self.assertEqual(parse_price_value("$2,399.99"), 2399.99)
        self.assertEqual(parse_price_value(1899), 1899.0)
        self.assertIsNone(parse_price_value("$4.99"))  # below system range
        self.assertIsNone(parse_price_value(True))

    def test_jsonld_abt_and_list_price(self) -> None:
        html = """
        <html><head>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Product",
          "name": "Apple Mac mini M6",
          "offers": {
            "@type": "Offer",
            "price": "1044.00",
            "availability": "https://schema.org/InStock",
            "priceSpecification": {
              "@type": "UnitPriceSpecification",
              "priceType": "https://schema.org/ListPrice",
              "price": "1099.00"
            }
          }
        }
        </script>
        </head><body></body></html>
        """
        parsed = parse_jsonld_price(html, retailer="abt")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed["price"], 1044.0)
        self.assertEqual(parsed["regular_price"], 1099.0)
        self.assertTrue(parsed["in_stock"])

    def test_lenovo_zero_inventory_override(self) -> None:
        html = """
        <html><head>
        <meta name="inventory" content="0" />
        <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Lenovo Legion Tower 5i",
          "offers": {
            "@type": "Offer",
            "price": "3299.99",
            "availability": "https://schema.org/InStock"
          }
        }
        </script>
        </head><body><span>Est Value $3,619.99</span></body></html>
        """
        parsed = parse_jsonld_price(html, retailer="lenovo")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed["price"], 3299.99)
        self.assertEqual(parsed["regular_price"], 3619.99)
        self.assertFalse(parsed["in_stock"])

    def test_next_data_walmart(self) -> None:
        html = """
        <script id="__NEXT_DATA__" type="application/json">
        {"props":{"pageProps":{"initialData":{"data":{"product":{
          "availabilityStatus": "OUT_OF_STOCK",
          "priceInfo": {"currentPrice": {"price": 1099.0}, "wasPrice": {"price": 1349.99}}
        }}}}}}
        </script>
        """
        parsed = parse_next_data_price(html)
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed["price"], 1099.0)
        self.assertEqual(parsed["regular_price"], 1349.99)
        self.assertFalse(parsed["in_stock"])

    def test_meta_fallback_and_block_detection(self) -> None:
        html = """
        <html><head>
        <meta property="product:price:amount" content="3999.99">
        <meta property="product:availability" content="in stock">
        </head><body><button>Add to Cart</button></body></html>
        """
        parsed = parse_meta_price(html, retailer="razer")
        self.assertEqual(parsed["price"], 3999.99)
        self.assertTrue(parsed["in_stock"])

        parsed2 = parse_retailer_html(html, retailer="razer")
        self.assertEqual(parsed2["price"], 3999.99)

        self.assertEqual(detect_block("<html><title>Just a moment...</title></html>", 200), "bot-challenge")
        self.assertEqual(detect_block("<html>Robot or human?</html>", 200), "bot-challenge")
        self.assertEqual(detect_block("<html>ok</html>", 403), "HTTP 403")
        self.assertIsNone(detect_block(html, 200))


class TestMergeAndRetention(unittest.TestCase):
    def test_history_append_dedup_and_cap(self) -> None:
        h = merge_history([["2026-12-30", 1200.0], ["2026-12-31", 1199.0]], "2026-12-31", 1150.0)
        self.assertEqual(h, [["2026-12-30", 1200.0], ["2026-12-31", 1150.0]])
        h2 = merge_history(h, "2027-01-01", 1125.0, max_days=2)
        self.assertEqual(h2, [["2026-12-31", 1150.0], ["2027-01-01", 1125.0]])

    def test_graceful_price_retention_on_block(self) -> None:
        ref = json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))
        cat = {
            "systems": [
                {
                    "id": "demo-pc",
                    "name": "Demo Gaming PC",
                    "brand": "PowerSpec",
                    "device_type": "desktop",
                    "category": "gaming_tower",
                    "form_factor": "Mid Tower",
                    "year": 2026,
                    "specs": {
                        "cpu_key": "AMD Ryzen 7 9800X3D",
                        "gpu_key": "RTX 5070 Ti (Desktop)",
                        "ram_gb": 32,
                        "storage_gb": 2000,
                    },
                    "offers": [
                        {
                            "retailer": "microcenter",
                            "sku": "123456",
                            "url": "https://www.microcenter.com/product/123456/demo",
                        }
                    ],
                }
            ]
        }
        day1 = build_systems_dataset(
            catalog=cat,
            reference=ref,
            observations={
                ("demo-pc", "microcenter"): {
                    "system_id": "demo-pc",
                    "retailer": "microcenter",
                    "ok": True,
                    "price": 2399.99,
                    "regular_price": 2599.99,
                    "in_stock": True,
                    "verification_method": "search-index",
                    "checked_at": "2026-12-31T12:00:00Z",
                }
            },
            snapshot_date="2026-12-31",
            run_mode="offline",
        )
        self.assertEqual(day1["systems"][0]["best_price"], 2399.99)
        self.assertTrue(day1["systems"][0]["on_sale"])

        # Day 2: retailer blocks cloud runner — price must be retained!
        day2 = build_systems_dataset(
            catalog=cat,
            reference=ref,
            existing=day1,
            live_results={
                ("demo-pc", "microcenter"): {
                    "ok": False,
                    "status": 403,
                    "error": "HTTP 403",
                    "blocked": True,
                }
            },
            snapshot_date="2027-01-01",
            run_mode="live",
        )
        sys2 = day2["systems"][0]
        self.assertEqual(sys2["best_price"], 2399.99)
        self.assertEqual(sys2["offers"][0]["fetch_status"], "retained-blocked")
        self.assertEqual(len(sys2["history"]), 2)
        self.assertEqual(day2["daily_log"][-1]["blocked"], 1)
        self.assertEqual(day2["daily_log"][-1]["offers_retained"], 1)


class TestRepositoryDataIntegrity(unittest.TestCase):
    def test_catalog_reference_seed_and_systems_consistency(self) -> None:
        ref = json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))
        cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        seed_files = sorted(SEED_DIR.glob("observations-*.json"))
        self.assertTrue(seed_files, "Expected at least one seed observation file")
        obs_map, _ = load_observations(seed_files)

        seen_ids: set[str] = set()
        for s in cat["systems"]:
            sid = s["id"]
            self.assertNotIn(sid, seen_ids, f"Duplicate system id: {sid}")
            seen_ids.add(sid)
            self.assertIn(s["device_type"], ("desktop", "laptop"))
            self.assertIn(s["specs"]["cpu_key"], ref["cpus"])
            self.assertIn(s["specs"]["gpu_key"], ref["gpus"])
            self.assertTrue(s["offers"], f"System {sid} has no offers")
            for o in s["offers"]:
                self.assertIn(o["retailer"], ref["retailers"])
                parsed = urlsplit(o["url"])
                self.assertEqual(parsed.scheme, "https", f"Non-HTTPS URL: {o['url']}")
                self.assertTrue(parsed.netloc, f"Missing host: {o['url']}")
                self.assertIn((sid, o["retailer"]), obs_map, f"Missing seed observation for {(sid, o['retailer'])}")

        if OUTPUT_PATH.exists():
            ds = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
            self.assertEqual(ds["summary"]["total_systems"], len(cat["systems"]))
            self.assertGreater(ds["summary"]["desktops"], 0)
            self.assertGreater(ds["summary"]["laptops"], 0)
            for s in ds["systems"]:
                self.assertIsNotNone(s["best_price"], f"System {s['id']} has null best_price")
                self.assertGreater(len(s["history"]), 0, f"System {s['id']} has empty history")


if __name__ == "__main__":
    unittest.main(verbosity=2)
