#!/usr/bin/env node
/**
 * RigIndex — Node.js test suite verifying systems.json schema, direct retailer URLs,
 * Desktop vs Laptop scoring sanity, multi-facet filters, comparisons, and CSV export.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_FILTERS,
  DEFAULT_WEIGHTS,
  attachScores,
  computeCompareSummary,
  exportSystemsCsv,
  filterSystems,
  pickFeaturedSystems,
} from "./assets/scoring.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const systemsData = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "systems.json"), "utf8"));
const refData = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "reference.json"), "utf8"));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log("Running RigIndex frontend & dataset tests...");

test("systems.json has valid summary, desktops, laptops, and all 12 retailers", () => {
  assert.ok(systemsData.systems.length >= 60, "Expected at least 60 systems");
  assert.ok(systemsData.summary.desktops >= 40, "Expected broad desktop catalog");
  assert.ok(systemsData.summary.laptops >= 20, "Expected broad laptop catalog");
  assert.equal(systemsData.summary.total_systems, systemsData.systems.length);
  assert.equal(systemsData.summary.retailers_count, 12, "All 12 retailers should be represented");
  assert.ok(systemsData.daily_log.length >= 1, "Daily log should have at least 1 entry");
});

test("every offer has a real direct https:// product URL (no search/category placeholder links)", () => {
  const bannedSubstrings = ["/search?", "/s?k=", "google.com/search", "example.com"];
  for (const sys of systemsData.systems) {
    assert.ok(sys.best_price > 0, `Missing price on ${sys.id}`);
    assert.ok(sys.offers.length >= 1, `Missing offers on ${sys.id}`);
    for (const off of sys.offers) {
      assert.ok(off.url.startsWith("https://"), `Non-HTTPS URL on ${sys.id}: ${off.url}`);
      for (const bad of bannedSubstrings) {
        assert.ok(!off.url.includes(bad), `Placeholder/search URL detected on ${sys.id}: ${off.url}`);
      }
      assert.ok(refData.retailers[off.retailer], `Unknown retailer ${off.retailer} on ${sys.id}`);
    }
  }
});

const scored = attachScores(systemsData.systems, DEFAULT_WEIGHTS);

test("unified Desktop vs Laptop GPU & gaming scoring ranks tiers accurately", () => {
  const byId = Object.fromEntries(scored.map((s) => [s.id, s]));
  const rtx5090Desktop = byId["powerspec-g915-5090"];
  const rtx5070TiDesktop = byId["powerspec-g763-5070ti"];
  const rtx5080Laptop = byId["msi-stealth-a16-5080"];
  const rtx5060Laptop = byId["asus-tuf-a16-5060"];
  const officeIgpu = byId["powerspec-b687-14400"];

  assert.ok(rtx5090Desktop.scores.gaming > rtx5070TiDesktop.scores.gaming, "Desktop 5090 > Desktop 5070 Ti");
  assert.ok(rtx5070TiDesktop.scores.eff_gpu_perf > rtx5080Laptop.scores.eff_gpu_perf, "Desktop 5070 Ti > Slim Laptop 5080");
  assert.ok(rtx5080Laptop.scores.gaming > rtx5060Laptop.scores.gaming, "Laptop 5080 > Laptop 5060");
  assert.ok(rtx5060Laptop.scores.gaming > officeIgpu.scores.gaming, "Laptop 5060 > Integrated Office Desktop");

  for (const s of scored) {
    for (const k of ["gaming", "work", "value", "flex", "fit"]) {
      assert.ok(s.scores[k] >= 1 && s.scores[k] <= 100, `Out-of-range ${k} score on ${s.id}: ${s.scores[k]}`);
    }
  }
});

test("multi-facet filters accurately isolate desktops, laptops, retailers, specs, and search", () => {
  const desktops = filterSystems(scored, { ...DEFAULT_FILTERS, device_type: "desktop" }, refData.retailers);
  assert.equal(desktops.length, systemsData.summary.desktops);
  assert.ok(desktops.every((s) => s.device_type === "desktop"));

  const laptops = filterSystems(scored, { ...DEFAULT_FILTERS, device_type: "laptop" }, refData.retailers);
  assert.equal(laptops.length, systemsData.summary.laptops);
  assert.ok(laptops.every((s) => s.device_type === "laptop"));

  const mcUnder2500 = filterSystems(
    scored,
    { ...DEFAULT_FILTERS, retailers: ["microcenter"], max_price: 2500, sort: "price_asc" },
    refData.retailers
  );
  assert.ok(mcUnder2500.length >= 5, "Expected multiple Micro Center systems under $2500");
  assert.ok(mcUnder2500.every((s) => s.best_price <= 2500 && s.retailer_list.includes("microcenter")));
  for (let i = 1; i < mcUnder2500.length; i++) {
    assert.ok(mcUnder2500[i].best_price >= mcUnder2500[i - 1].best_price, "price_asc sort order broken");
  }

  const targetOnly = filterSystems(scored, { ...DEFAULT_FILTERS, retailers: ["target"] }, refData.retailers);
  assert.ok(targetOnly.length >= 3, "Expected Target systems");

  const neweggOnly = filterSystems(scored, { ...DEFAULT_FILTERS, retailers: ["newegg"] }, refData.retailers);
  assert.ok(neweggOnly.length >= 4, "Expected Newegg systems");

  const oledLaptops = filterSystems(scored, { ...DEFAULT_FILTERS, oled_only: true }, refData.retailers);
  assert.ok(oledLaptops.length >= 6, "Expected OLED laptops");

  const searchHit = filterSystems(scored, { ...DEFAULT_FILTERS, search: "9800X3D 5070 Ti" }, refData.retailers);
  assert.ok(searchHit.length >= 2, "Expected token search to match 9800X3D + 5070 Ti rigs");
});

test("featured category picks, Desktop vs Laptop compare summary, and CSV export work cleanly", () => {
  const featured = pickFeaturedSystems(scored);
  assert.equal(featured.length, 8, "Expected 8 featured category slots");

  const byId = Object.fromEntries(scored.map((s) => [s.id, s]));
  const cmp = computeCompareSummary([byId["powerspec-g763-5070ti"], byId["msi-stealth-a16-5080"]]);
  assert.equal(cmp.cheapest_id, "powerspec-g763-5070ti");
  assert.equal(cmp.fastest_gpu_id, "powerspec-g763-5070ti");

  const csv = exportSystemsCsv(scored.slice(0, 5), refData.retailers);
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 6, "CSV should have header + 5 rows");
  assert.ok(lines[0].includes("Direct URL"));
  assert.ok(lines[1].includes("https://"));
});

console.log(`All ${passed} tests passed!`);
