/**
 * RigIndex — Interactive Desktop PC & Laptop Finder (zero-dependency ES module).
 */

import {
  CATEGORIES,
  CATEGORY_ORDER,
  SITE_CONFIG,
  VERIFICATION_META,
  WEIGHT_PRESETS,
} from "./config.js";
import {
  DEFAULT_FILTERS,
  DEFAULT_WEIGHTS,
  attachScores,
  computeCompareSummary,
  exportSystemsCsv,
  filterSystems,
  pickFeaturedSystems,
} from "./scoring.mjs";

const STORAGE_KEYS = {
  theme: "rigindex_theme_v1",
  compare: "rigindex_compare_v1",
  weights: "rigindex_weights_v1",
  preset: "rigindex_preset_v1",
  viewMode: "rigindex_viewmode_v1",
};

const state = {
  dataset: null,
  reference: null,
  scored: [],
  view: "picks",
  viewMode: "cards", // "cards" | "table"
  scatterMetric: "fit",
  preset: "balanced",
  weights: { ...DEFAULT_WEIGHTS },
  filters: { ...DEFAULT_FILTERS, categories: [], retailers: [], brands: [] },
  compareIds: [],
  drawerId: null,
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtMoney(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
}

function fmtStorage(gb) {
  if (!gb) return "—";
  return gb >= 1000 ? `${+(gb / 1000).toFixed(1)}TB` : `${gb}GB`;
}

function fmtShortDate(iso) {
  if (!iso) return "—";
  return String(iso).slice(0, 10);
}

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
}

function loadSavedState() {
  try {
    const theme = localStorage.getItem(STORAGE_KEYS.theme);
    if (theme === "dark" || theme === "light") {
      document.documentElement.dataset.theme = theme;
    } else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
      document.documentElement.dataset.theme = "dark";
    }
    const cmp = JSON.parse(localStorage.getItem(STORAGE_KEYS.compare) || "[]");
    if (Array.isArray(cmp)) state.compareIds = cmp.slice(0, 3);

    const preset = localStorage.getItem(STORAGE_KEYS.preset);
    if (preset && WEIGHT_PRESETS[preset]) {
      state.preset = preset;
      state.weights = { ...WEIGHT_PRESETS[preset].weights };
    } else {
      const w = JSON.parse(localStorage.getItem(STORAGE_KEYS.weights) || "null");
      if (w && typeof w === "object") state.weights = { ...DEFAULT_WEIGHTS, ...w };
    }
    const vm = localStorage.getItem(STORAGE_KEYS.viewMode);
    if (vm === "cards" || vm === "table") state.viewMode = vm;
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEYS.compare, JSON.stringify(state.compareIds));
    localStorage.setItem(STORAGE_KEYS.weights, JSON.stringify(state.weights));
    localStorage.setItem(STORAGE_KEYS.preset, state.preset);
    localStorage.setItem(STORAGE_KEYS.viewMode, state.viewMode);
  } catch {
    // Ignore storage errors
  }
}

function updateThemeIcon() {
  const isDark = document.documentElement.dataset.theme === "dark";
  const icon = document.getElementById("themeIcon");
  if (icon) icon.textContent = isDark ? "☀" : "☾";
}

// ---------------------------------------------------------------------------
// URL State Sync (bookmarkable filters & views)
// ---------------------------------------------------------------------------

function readUrlState() {
  const rawHash = (window.location.hash || "#picks").replace(/^#/, "");
  const [viewPart, queryPart] = rawHash.split("?");
  if (["picks", "browse", "deals", "compare", "benchmarks"].includes(viewPart)) {
    state.view = viewPart;
  }
  if (!queryPart) return;
  const params = new URLSearchParams(queryPart);
  const f = state.filters;
  if (params.get("type")) f.device_type = params.get("type");
  if (params.get("cat")) f.categories = params.get("cat").split(",").filter(Boolean);
  if (params.get("retailer")) f.retailers = params.get("retailer").split(",").filter(Boolean);
  if (params.get("brand")) f.brands = params.get("brand").split(",").filter(Boolean);
  if (params.get("cpu")) f.cpu_brand = params.get("cpu");
  if (params.get("gpu")) f.gpu_brand = params.get("gpu");
  if (params.get("ram")) f.min_ram = Number(params.get("ram")) || 0;
  if (params.get("ssd")) f.min_storage = Number(params.get("ssd")) || 0;
  if (params.get("vram")) f.min_vram = Number(params.get("vram")) || 0;
  if (params.get("min")) f.min_price = Number(params.get("min"));
  if (params.get("max")) f.max_price = Number(params.get("max"));
  if (params.get("q")) f.search = params.get("q");
  if (params.get("sort")) f.sort = params.get("sort");
  f.in_stock_only = params.get("stock") === "1";
  f.on_sale_only = params.get("sale") === "1";
  f.dedicated_gpu_only = params.get("dgpu") === "1";
  f.upgradeable_only = params.get("upg") === "1";
  f.oled_only = params.get("oled") === "1";
  if (params.get("compare")) {
    state.compareIds = params.get("compare").split(",").filter(Boolean).slice(0, 3);
  }
}

function buildShareHash() {
  const params = new URLSearchParams();
  const f = state.filters;
  if (f.device_type !== "all") params.set("type", f.device_type);
  if (f.categories.length) params.set("cat", f.categories.join(","));
  if (f.retailers.length) params.set("retailer", f.retailers.join(","));
  if (f.brands.length) params.set("brand", f.brands.join(","));
  if (f.cpu_brand !== "all") params.set("cpu", f.cpu_brand);
  if (f.gpu_brand !== "all") params.set("gpu", f.gpu_brand);
  if (f.min_ram) params.set("ram", String(f.min_ram));
  if (f.min_storage) params.set("ssd", String(f.min_storage));
  if (f.min_vram) params.set("vram", String(f.min_vram));
  if (f.min_price != null && f.min_price !== "") params.set("min", String(f.min_price));
  if (f.max_price != null && f.max_price !== "") params.set("max", String(f.max_price));
  if (f.search.trim()) params.set("q", f.search.trim());
  if (f.sort !== "fit_desc") params.set("sort", f.sort);
  if (f.in_stock_only) params.set("stock", "1");
  if (f.on_sale_only) params.set("sale", "1");
  if (f.dedicated_gpu_only) params.set("dgpu", "1");
  if (f.upgradeable_only) params.set("upg", "1");
  if (f.oled_only) params.set("oled", "1");
  if (state.view === "compare" && state.compareIds.length) {
    params.set("compare", state.compareIds.join(","));
  }
  const qs = params.toString();
  return `#${state.view}${qs ? "?" + qs : ""}`;
}

function syncUrlQuietly() {
  const target = buildShareHash();
  if (window.location.hash !== target) {
    history.replaceState(null, "", target);
  }
}

// ---------------------------------------------------------------------------
// Data Scoring & Helpers
// ---------------------------------------------------------------------------

function recomputeScores() {
  if (!state.dataset) return;
  state.scored = attachScores(state.dataset.systems, state.weights);
}

function getSystemById(id) {
  return state.scored.find((s) => s.id === id) || null;
}

function retailerInfo(rkey) {
  return state.reference?.retailers?.[rkey] || { name: rkey, short: rkey, color: "#0f6b75", url: "#" };
}

function categoryInfo(ckey) {
  return CATEGORIES[ckey] || { label: ckey, short: ckey, device_type: "desktop" };
}

function toggleCompare(id) {
  const idx = state.compareIds.indexOf(id);
  if (idx >= 0) {
    state.compareIds.splice(idx, 1);
    showToast("Removed from Compare");
  } else {
    if (state.compareIds.length >= 3) {
      showToast("Compare supports up to 3 systems — remove one first");
      return;
    }
    state.compareIds.push(id);
    showToast(`Added to Compare (${state.compareIds.length}/3)`);
  }
  saveState();
  updateCompareBadge();
  renderCurrentView();
  if (state.drawerId === id) renderDrawer(id);
}

function updateCompareBadge() {
  const badge = document.getElementById("navCompareBadge");
  if (badge) badge.textContent = String(state.compareIds.length);
}

// ---------------------------------------------------------------------------
// Shared System Card Markup
// ---------------------------------------------------------------------------

function renderSystemCard(sys, slotLabel = null) {
  const specs = sys.specs || {};
  const cat = categoryInfo(sys.category);
  const bestStore = retailerInfo(sys.best_retailer);
  const vMeta = VERIFICATION_META[sys.best_verification] || VERIFICATION_META.unverified;
  const inCompare = state.compareIds.includes(sys.id);

  const secondarySpecLabel = sys.device_type === "desktop" ? "Cooling / PSU" : "Display / Weight";
  const secondarySpecVal =
    sys.device_type === "desktop"
      ? [specs.cooling, specs.psu_w ? `${specs.psu_w}W` : null, specs.display ? `${specs.display.size}" ${specs.display.panel}` : null]
          .filter(Boolean)
          .join(" · ") || sys.form_factor
      : [
          specs.display ? `${specs.display.size}" ${specs.display.panel}` : null,
          specs.weight_lb ? `${specs.weight_lb} lb` : null,
        ]
          .filter(Boolean)
          .join(" · ") || sys.form_factor;

  const extraOffers = (sys.offers || []).filter((o) => o.retailer !== sys.best_retailer);
  const extraOffersHtml = extraOffers.length
    ? `<div class="card-offers-extra">
        ${extraOffers
          .map((o) => {
            const ri = retailerInfo(o.retailer);
            return `<a class="offer-mini-link" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">
              Also ${esc(ri.short)} <span class="mono">${fmtMoney(o.price)}</span> &nearr;
            </a>`;
          })
          .join("")}
      </div>`
    : "";

  const vramText =
    sys.gpu?.vram > 0
      ? `${sys.gpu.vram}GB`
      : sys.gpu?.unified
      ? "Unified"
      : "iGPU";

  return `
    <article class="sys-card" data-sys-id="${esc(sys.id)}">
      ${
        slotLabel
          ? `<div class="card-slot-label"><span>${esc(slotLabel)}</span><span class="mono">Fit ${sys.scores.fit}</span></div>`
          : ""
      }
      <div class="card-meta-row">
        <span class="pill ${sys.device_type === "desktop" ? "desktop" : "laptop"}">${sys.device_type === "desktop" ? "Desktop" : "Laptop"}</span>
        <span class="pill">${esc(cat.short)}</span>
        ${sys.badge ? `<span class="pill badge-highlight">${esc(sys.badge)}</span>` : ""}
        ${sys.on_sale ? `<span class="pill sale">-${Math.round(sys.savings_pct)}% · Save ${fmtMoney(sys.savings_usd)}</span>` : ""}
        ${!sys.in_stock ? `<span class="pill oos">Out of Stock</span>` : ""}
      </div>

      <div class="card-title-row">
        <h3 class="card-title" data-action="detail" data-id="${esc(sys.id)}">${esc(sys.name)}</h3>
        <div class="card-subtitle">${esc(sys.brand)} · ${esc(sys.form_factor)}${sys.year ? ` · ${sys.year}` : ""}</div>
      </div>

      <div class="card-price-row">
        <div class="price-stack">
          <span class="price-main">${fmtMoney(sys.best_price)}</span>
          ${sys.best_regular_price ? `<span class="price-reg">${fmtMoney(sys.best_regular_price)}</span>` : ""}
        </div>
        <div class="price-store">
          <strong>${esc(bestStore.short)}</strong>
          <span class="pill ${esc(vMeta.tone)}" title="${esc(vMeta.desc)}">${esc(vMeta.short)}</span>
        </div>
      </div>

      <div class="spec-grid">
        <div class="spec-cell">
          <span class="spec-k">Processor</span>
          <span class="spec-v" title="${esc(specs.cpu_key)}">${esc(specs.cpu_key)}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Graphics (${esc(vramText)})</span>
          <span class="spec-v" title="${esc(specs.gpu_key)}">${esc(specs.gpu_key)}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Memory / Storage</span>
          <span class="spec-v mono">${specs.ram_gb}GB · ${fmtStorage(specs.storage_gb)}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">${esc(secondarySpecLabel)}</span>
          <span class="spec-v" title="${esc(secondarySpecVal)}">${esc(secondarySpecVal)}</span>
        </div>
      </div>

      <div class="score-strip">
        <div class="score-mini">
          <div class="score-mini-head"><span>Fit</span><span class="score-mini-val">${sys.scores.fit}</span></div>
          <div class="score-bar-track"><div class="score-bar-fill fit" style="width:${sys.scores.fit}%"></div></div>
        </div>
        <div class="score-mini">
          <div class="score-mini-head"><span>Game</span><span class="score-mini-val">${sys.scores.gaming}</span></div>
          <div class="score-bar-track"><div class="score-bar-fill gaming" style="width:${sys.scores.gaming}%"></div></div>
        </div>
        <div class="score-mini">
          <div class="score-mini-head"><span>Work</span><span class="score-mini-val">${sys.scores.work}</span></div>
          <div class="score-bar-track"><div class="score-bar-fill work" style="width:${sys.scores.work}%"></div></div>
        </div>
        <div class="score-mini">
          <div class="score-mini-head"><span>Value</span><span class="score-mini-val">${sys.scores.value}</span></div>
          <div class="score-bar-track"><div class="score-bar-fill value" style="width:${sys.scores.value}%"></div></div>
        </div>
      </div>

      ${extraOffersHtml}

      <div class="card-actions">
        <a class="btn btn-primary" href="${esc(sys.best_url)}" target="_blank" rel="noopener noreferrer">
          ${esc(bestStore.short)} &nearr;
        </a>
        <button class="btn" type="button" data-action="detail" data-id="${esc(sys.id)}">Specs</button>
        <button class="btn ${inCompare ? "is-active" : ""}" type="button" data-action="compare" data-id="${esc(sys.id)}" title="Add or remove from side-by-side comparison">
          ${inCompare ? "✓ Cmp" : "+ Cmp"}
        </button>
      </div>
    </article>
  `;
}

// ---------------------------------------------------------------------------
// View 1: Top Picks & Quick Jump
// ---------------------------------------------------------------------------

function renderPicksView() {
  const s = state.dataset.summary;
  const heroStats = document.getElementById("heroStats");
  heroStats.innerHTML = `
    <div class="stat-cell"><div class="stat-value">${s.total_systems}</div><div class="stat-label">Verified Systems</div></div>
    <div class="stat-cell"><div class="stat-value">${s.desktops} / ${s.laptops}</div><div class="stat-label">Desktops / Laptops</div></div>
    <div class="stat-cell"><div class="stat-value">${s.retailers_count}</div><div class="stat-label">US Retailers</div></div>
    <div class="stat-cell"><div class="stat-value">${s.on_sale_systems}</div><div class="stat-label">Active Sales</div></div>
  `;

  // Quick category chips
  const quickCats = document.getElementById("quickCategories");
  quickCats.innerHTML =
    `<span class="quick-row-label">By Config</span>` +
    CATEGORY_ORDER.map((ckey) => {
      const count = s.categories?.[ckey] || 0;
      if (!count) return "";
      const c = categoryInfo(ckey);
      return `<button class="jump-chip" type="button" data-jump-cat="${esc(ckey)}">${esc(c.label)} <span class="chip-count">${count}</span></button>`;
    }).join("");

  // Quick retailer chips
  const quickRets = document.getElementById("quickRetailers");
  const rStats = Object.values(state.dataset.retailer_status || {})
    .filter((r) => r.total_offers > 0)
    .sort((a, b) => b.total_offers - a.total_offers);
  quickRets.innerHTML =
    `<span class="quick-row-label">By Retailer</span>` +
    rStats
      .map(
        (r) =>
          `<button class="jump-chip" type="button" data-jump-retailer="${esc(r.id)}">${esc(r.short)} <span class="chip-count">${r.total_offers}</span></button>`
      )
      .join("");

  // Scoring preset bar
  const presetBar = document.getElementById("picksPresetBar");
  presetBar.innerHTML =
    `<span class="preset-bar-label">Scoring Focus:</span>` +
    Object.values(WEIGHT_PRESETS)
      .map(
        (p) =>
          `<button class="preset-btn ${state.preset === p.id ? "active" : ""}" type="button" data-preset="${esc(p.id)}">${esc(p.label)}</button>`
      )
      .join("");

  // Category Leaders
  const featured = pickFeaturedSystems(state.scored);
  document.getElementById("featuredGrid").innerHTML = featured
    .map((f) => renderSystemCard(f.system, f.slot))
    .join("");

  // Biggest Active Discounts (top 6 by savings_usd)
  const topSales = [...state.scored]
    .filter((sys) => sys.on_sale && sys.in_stock)
    .sort((a, b) => b.savings_usd - a.savings_usd || b.savings_pct - a.savings_pct)
    .slice(0, 6);
  document.getElementById("topSalesGrid").innerHTML = topSales
    .map((sys) => renderSystemCard(sys, `Save ${fmtMoney(sys.savings_usd)} (${Math.round(sys.savings_pct)}% off)`))
    .join("");
}

// ---------------------------------------------------------------------------
// View 2: Browse All (Multi-facet Filter Rail + Cards / Dense Table)
// ---------------------------------------------------------------------------

function buildFilterFacetLists() {
  const systems = state.scored;

  // Categories
  const catCounts = {};
  for (const s of systems) catCounts[s.category] = (catCounts[s.category] || 0) + 1;
  document.getElementById("categoryFilterList").innerHTML = CATEGORY_ORDER.filter((c) => catCounts[c]).map((ckey) => {
    const c = categoryInfo(ckey);
    const checked = state.filters.categories.includes(ckey) ? "checked" : "";
    return `
      <label class="check-item">
        <span class="check-item-left">
          <input type="checkbox" data-filter-cat="${esc(ckey)}" ${checked}>
          <span>${esc(c.label)}</span>
        </span>
        <span class="check-count">${catCounts[ckey]}</span>
      </label>`;
  }).join("");

  // Retailers
  const rStats = Object.values(state.dataset.retailer_status || {})
    .filter((r) => r.total_offers > 0)
    .sort((a, b) => b.total_offers - a.total_offers);
  document.getElementById("retailerFilterList").innerHTML = rStats
    .map((r) => {
      const checked = state.filters.retailers.includes(r.id) ? "checked" : "";
      return `
      <label class="check-item">
        <span class="check-item-left">
          <input type="checkbox" data-filter-retailer="${esc(r.id)}" ${checked}>
          <span>${esc(r.name)}</span>
        </span>
        <span class="check-count">${r.total_offers}</span>
      </label>`;
    })
    .join("");

  // Brands
  const brandCounts = {};
  for (const s of systems) brandCounts[s.brand] = (brandCounts[s.brand] || 0) + 1;
  const sortedBrands = Object.keys(brandCounts).sort((a, b) => brandCounts[b] - brandCounts[a] || a.localeCompare(b));
  document.getElementById("brandFilterList").innerHTML = sortedBrands
    .map((b) => {
      const checked = state.filters.brands.includes(b) ? "checked" : "";
      return `
      <label class="check-item">
        <span class="check-item-left">
          <input type="checkbox" data-filter-brand="${esc(b)}" ${checked}>
          <span>${esc(b)}</span>
        </span>
        <span class="check-count">${brandCounts[b]}</span>
      </label>`;
    })
    .join("");
}

function syncFilterControlsFromState() {
  const f = state.filters;
  document.getElementById("searchInput").value = f.search || "";
  document.querySelectorAll("#deviceTypeSeg .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.device === f.device_type);
  });
  document.getElementById("minPriceInput").value = f.min_price ?? "";
  document.getElementById("maxPriceInput").value = f.max_price ?? "";
  document.querySelectorAll("#pricePresets .mini-chip").forEach((btn) => {
    btn.classList.toggle("active", Number(f.max_price) === Number(btn.dataset.max));
  });
  document.getElementById("minRamSelect").value = String(f.min_ram || 0);
  document.getElementById("minStorageSelect").value = String(f.min_storage || 0);
  document.getElementById("minVramSelect").value = String(f.min_vram || 0);
  document.getElementById("cpuBrandSelect").value = f.cpu_brand || "all";
  document.getElementById("gpuBrandSelect").value = f.gpu_brand || "all";
  document.getElementById("flagInStock").checked = !!f.in_stock_only;
  document.getElementById("flagOnSale").checked = !!f.on_sale_only;
  document.getElementById("flagDedicatedGpu").checked = !!f.dedicated_gpu_only;
  document.getElementById("flagUpgradeable").checked = !!f.upgradeable_only;
  document.getElementById("flagOled").checked = !!f.oled_only;
  document.getElementById("sortSelect").value = f.sort || "fit_desc";

  document.getElementById("viewCardsBtn").classList.toggle("active", state.viewMode === "cards");
  document.getElementById("viewTableBtn").classList.toggle("active", state.viewMode === "table");

  // Weights
  const wMap = [
    ["wGaming", "wGamingVal", state.weights.gaming],
    ["wWork", "wWorkVal", state.weights.work],
    ["wValue", "wValueVal", state.weights.value],
    ["wFlex", "wFlexVal", state.weights.flex],
  ];
  for (const [id, valId, val] of wMap) {
    document.getElementById(id).value = String(val);
    document.getElementById(valId).textContent = String(val);
  }
}

function renderActiveChips() {
  const f = state.filters;
  const chips = [];
  if (f.device_type !== "all") chips.push({ label: f.device_type === "desktop" ? "Desktops" : "Laptops", clear: "device_type" });
  f.categories.forEach((c) => chips.push({ label: categoryInfo(c).short, clear: `cat:${c}` }));
  f.retailers.forEach((r) => chips.push({ label: retailerInfo(r).short, clear: `ret:${r}` }));
  f.brands.forEach((b) => chips.push({ label: b, clear: `brand:${b}` }));
  if (f.cpu_brand !== "all") chips.push({ label: `CPU: ${f.cpu_brand}`, clear: "cpu_brand" });
  if (f.gpu_brand !== "all") chips.push({ label: `GPU: ${f.gpu_brand}`, clear: "gpu_brand" });
  if (f.min_ram) chips.push({ label: `${f.min_ram}GB+ RAM`, clear: "min_ram" });
  if (f.min_storage) chips.push({ label: `${fmtStorage(f.min_storage)}+ SSD`, clear: "min_storage" });
  if (f.min_vram) chips.push({ label: `${f.min_vram}GB+ VRAM`, clear: "min_vram" });
  if (f.min_price != null && f.min_price !== "") chips.push({ label: `Min ${fmtMoney(f.min_price)}`, clear: "min_price" });
  if (f.max_price != null && f.max_price !== "") chips.push({ label: `Max ${fmtMoney(f.max_price)}`, clear: "max_price" });
  if (f.in_stock_only) chips.push({ label: "In Stock", clear: "in_stock_only" });
  if (f.on_sale_only) chips.push({ label: "On Sale", clear: "on_sale_only" });
  if (f.dedicated_gpu_only) chips.push({ label: "Dedicated GPU", clear: "dedicated_gpu_only" });
  if (f.upgradeable_only) chips.push({ label: "Upgradeable", clear: "upgradeable_only" });
  if (f.oled_only) chips.push({ label: "OLED", clear: "oled_only" });
  if (f.search.trim()) chips.push({ label: `"${f.search.trim()}"`, clear: "search" });

  document.getElementById("activeChips").innerHTML = chips
    .map(
      (ch) =>
        `<span class="active-chip">${esc(ch.label)} <button type="button" data-clear-chip="${esc(ch.clear)}" aria-label="Remove filter">&times;</button></span>`
    )
    .join("");
}

function renderBrowseTable(list) {
  const sortArrow = (k) => (state.filters.sort === k ? " ↓" : "");
  return `
    <div class="table-wrap">
      <table class="spec-table">
        <thead>
          <tr>
            <th>System</th>
            <th>Type / Config</th>
            <th>CPU</th>
            <th class="sortable" data-sort="gpu_perf_desc">GPU${sortArrow("gpu_perf_desc")}</th>
            <th class="sortable" data-sort="ram_desc">RAM / SSD${sortArrow("ram_desc")}</th>
            <th class="sortable" data-sort="price_asc">Best Price${sortArrow("price_asc")}</th>
            <th class="sortable" data-sort="savings_desc">Savings${sortArrow("savings_desc")}</th>
            <th class="sortable" data-sort="fit_desc">Fit${sortArrow("fit_desc")}</th>
            <th class="sortable" data-sort="gaming_desc">Game${sortArrow("gaming_desc")}</th>
            <th class="sortable" data-sort="work_desc">Work${sortArrow("work_desc")}</th>
            <th>Direct Link</th>
            <th>Cmp</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map((s) => {
              const cat = categoryInfo(s.category);
              const ri = retailerInfo(s.best_retailer);
              const inCmp = state.compareIds.includes(s.id);
              return `
              <tr>
                <td>
                  <button class="table-name-btn" type="button" data-action="detail" data-id="${esc(s.id)}">${esc(s.name)}</button>
                  <span class="table-sub">${esc(s.brand)} · ${esc(s.form_factor)}${!s.in_stock ? " · Out of Stock" : ""}</span>
                </td>
                <td>
                  <span class="pill ${s.device_type === "desktop" ? "desktop" : "laptop"}">${s.device_type === "desktop" ? "Desktop" : "Laptop"}</span>
                  <span class="table-sub">${esc(cat.short)}</span>
                </td>
                <td>${esc(s.specs.cpu_key)}<span class="table-sub mono">${esc(s.cpu?.cores || "")}</span></td>
                <td>${esc(s.specs.gpu_key)}<span class="table-sub mono">Idx ${s.scores.eff_gpu_perf}</span></td>
                <td class="mono">${s.specs.ram_gb}GB<span class="table-sub">${fmtStorage(s.specs.storage_gb)}</span></td>
                <td class="mono">
                  <strong>${fmtMoney(s.best_price)}</strong>
                  ${s.best_regular_price ? `<span class="table-sub" style="text-decoration:line-through">${fmtMoney(s.best_regular_price)}</span>` : ""}
                </td>
                <td class="mono">${s.on_sale ? `<span class="pill sale">-${Math.round(s.savings_pct)}%</span>` : "—"}</td>
                <td class="mono"><strong>${s.scores.fit}</strong></td>
                <td class="mono">${s.scores.gaming}</td>
                <td class="mono">${s.scores.work}</td>
                <td>
                  <a class="btn btn-sm btn-primary" href="${esc(s.best_url)}" target="_blank" rel="noopener noreferrer">${esc(ri.short)} &nearr;</a>
                </td>
                <td>
                  <button class="btn btn-sm ${inCmp ? "is-active" : ""}" type="button" data-action="compare" data-id="${esc(s.id)}">${inCmp ? "✓" : "+"}</button>
                </td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderBrowseView() {
  buildFilterFacetLists();
  syncFilterControlsFromState();
  renderActiveChips();

  const filtered = filterSystems(state.scored, state.filters, state.reference.retailers);
  const desktopsCount = filtered.filter((s) => s.device_type === "desktop").length;
  const laptopsCount = filtered.filter((s) => s.device_type === "laptop").length;

  document.getElementById("resultsCount").innerHTML =
    `Showing <strong>${filtered.length}</strong> of ${state.scored.length} systems ` +
    `<span class="mono" style="font-size:0.78rem;color:var(--ink-faint)">(${desktopsCount} desktop · ${laptopsCount} laptop)</span>`;

  const container = document.getElementById("browseResults");
  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state">
        <p style="margin:0 0 12px;font-weight:600;color:var(--ink)">No systems match all active filters.</p>
        <p style="margin:0 0 16px;font-size:0.86rem">Try widening the price cap, clearing a retailer filter, or resetting filters.</p>
        <button class="btn btn-primary" type="button" id="emptyResetBtn">Reset All Filters</button>
      </div>`;
    return;
  }

  if (state.viewMode === "table") {
    container.innerHTML = renderBrowseTable(filtered);
  } else {
    container.innerHTML = `<div class="cards-grid">${filtered.map((s) => renderSystemCard(s)).join("")}</div>`;
  }
}

// ---------------------------------------------------------------------------
// View 3: Deals, Retailer Directory, Scatter Frontier & GPU Price Ladder
// ---------------------------------------------------------------------------

function renderDealsView() {
  // Retailer Directory
  const rStats = Object.values(state.dataset.retailer_status || {})
    .filter((r) => r.total_offers > 0)
    .sort((a, b) => b.total_offers - a.total_offers);

  document.getElementById("retailerDirectory").innerHTML = rStats
    .map((r) => {
      const storeSys = state.scored.filter((s) => s.retailer_list.includes(r.id));
      const minP = Math.min(...storeSys.map((s) => s.best_price).filter(Boolean));
      const saleCount = storeSys.filter((s) => s.on_sale).length;
      return `
      <div class="retailer-card">
        <div class="retailer-card-head">
          <div class="retailer-brand">
            <span class="retailer-swatch" style="background:${esc(r.color)}"></span>
            <span>${esc(r.name)}</span>
          </div>
          <span class="pill ${r.verified_live > 0 ? "live" : "indexed"}">${r.verified_live > 0 ? `${r.verified_live} live` : "Indexed"}</span>
        </div>
        <p class="retailer-note">${esc(r.note)}</p>
        <div class="retailer-metrics">
          <span><strong>${r.total_offers}</strong> listings</span>
          <span><strong>${saleCount}</strong> on sale</span>
          <span>From <strong>${fmtMoney(minP)}</strong></span>
        </div>
        <div class="retailer-actions">
          <button class="btn btn-sm btn-primary" type="button" data-jump-retailer="${esc(r.id)}">Filter ${esc(r.short)} (${r.total_offers})</button>
          <a class="btn btn-sm" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Site &nearr;</a>
        </div>
      </div>`;
    })
    .join("");

  renderScatterPlot();
  renderGpuLadder();
}

function renderScatterPlot() {
  const wrap = document.getElementById("scatterWrap");
  const tooltip = document.getElementById("scatterTooltip");
  const metric = state.scatterMetric || "fit";
  const points = state.scored.filter((s) => s.best_price != null);

  const W = 900;
  const H = 360;
  const pad = { top: 20, right: 24, bottom: 42, left: 52 };
  const maxPrice = Math.max(4000, ...points.map((p) => p.best_price)) * 1.04;
  const xScale = (price) => pad.left + (price / maxPrice) * (W - pad.left - pad.right);
  const yScale = (score) => H - pad.bottom - (score / 100) * (H - pad.top - pad.bottom);

  const xTicks = [0, 1000, 2000, 3000, 4000, 5000, 6000].filter((t) => t <= maxPrice);
  const yTicks = [0, 25, 50, 75, 100];

  const gridLines = [
    ...yTicks.map(
      (y) =>
        `<line x1="${pad.left}" y1="${yScale(y)}" x2="${W - pad.right}" y2="${yScale(y)}" stroke="var(--border)" stroke-dasharray="3,3" />` +
        `<text x="${pad.left - 8}" y="${yScale(y) + 4}" text-anchor="end" font-size="11" font-family="var(--font-mono)" fill="var(--ink-faint)">${y}</text>`
    ),
    ...xTicks.map(
      (x) =>
        `<line x1="${xScale(x)}" y1="${pad.top}" x2="${xScale(x)}" y2="${H - pad.bottom}" stroke="var(--border)" stroke-dasharray="3,3" />` +
        `<text x="${xScale(x)}" y="${H - pad.bottom + 18}" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--ink-faint)">$${x === 0 ? "0" : x / 1000 + "k"}</text>`
    ),
  ].join("");

  const dots = points
    .map((s) => {
      const cx = xScale(s.best_price);
      const cy = yScale(s.scores[metric]);
      if (s.device_type === "desktop") {
        return `<circle class="scatter-pt" data-id="${esc(s.id)}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="var(--accent)" fill-opacity="0.82" stroke="var(--surface)" stroke-width="1.4" style="cursor:pointer" />`;
      }
      const d = 5.5;
      const pts = `${cx},${cy - d} ${cx + d},${cy} ${cx},${cy + d} ${cx - d},${cy}`;
      return `<polygon class="scatter-pt" data-id="${esc(s.id)}" points="${pts}" fill="var(--amber)" fill-opacity="0.88" stroke="var(--surface)" stroke-width="1.3" style="cursor:pointer" />`;
    })
    .join("");

  const existingSvg = wrap.querySelector("svg");
  if (existingSvg) existingSvg.remove();

  const svgHtml = `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Price versus performance scatter plot">
      ${gridLines}
      <text x="${W / 2}" y="${H - 6}" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--ink-muted)">BEST VERIFIED PRICE (USD)</text>
      <text x="14" y="${H / 2}" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--ink-muted)" transform="rotate(-90 14 ${H / 2})">${metric.toUpperCase()} SCORE (0-100)</text>
      ${dots}
    </svg>`;
  wrap.insertAdjacentHTML("afterbegin", svgHtml);

  wrap.querySelectorAll(".scatter-pt").forEach((node) => {
    node.addEventListener("mouseenter", (e) => {
      const sys = getSystemById(node.dataset.id);
      if (!sys) return;
      const ri = retailerInfo(sys.best_retailer);
      tooltip.innerHTML = `
        <strong>${esc(sys.name)}</strong><br>
        <span class="mono">${fmtMoney(sys.best_price)}</span> at ${esc(ri.short)} · ${sys.device_type}<br>
        ${esc(sys.specs.gpu_key)} · ${sys.specs.ram_gb}GB<br>
        Fit ${sys.scores.fit} · Game ${sys.scores.gaming} · Work ${sys.scores.work}
      `;
      tooltip.style.display = "block";
      const rect = wrap.getBoundingClientRect();
      const left = Math.min(rect.width - 265, Math.max(8, e.clientX - rect.left + 12));
      const top = Math.max(8, e.clientY - rect.top - 72);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });
    node.addEventListener("mouseleave", () => {
      tooltip.style.display = "none";
    });
    node.addEventListener("click", () => {
      openDrawer(node.dataset.id);
    });
  });
}

function renderGpuLadder() {
  const bestByGpu = new Map();
  for (const s of state.scored) {
    if (s.best_price == null) continue;
    const gkey = s.specs.gpu_key;
    const kind = s.gpu?.kind;
    if (kind === "igpu") continue; // Focus ladder on discrete & Apple Silicon GPUs
    const prev = bestByGpu.get(gkey);
    if (!prev || s.best_price < prev.best_price) {
      bestByGpu.set(gkey, s);
    }
  }
  const ordered = [...bestByGpu.entries()].sort((a, b) => (b[1].gpu?.perf || 0) - (a[1].gpu?.perf || 0));
  document.getElementById("gpuLadder").innerHTML = ordered
    .map(([gkey, s]) => {
      const ri = retailerInfo(s.best_retailer);
      return `
      <div class="ladder-row">
        <div class="ladder-gpu">
          <strong>${esc(gkey)}</strong>
          <span class="ladder-price">${fmtMoney(s.best_price)}</span>
        </div>
        <div class="ladder-sys">
          <button class="table-name-btn" style="font-size:0.78rem" type="button" data-action="detail" data-id="${esc(s.id)}">${esc(s.name)}</button>
        </div>
        <div class="ladder-sys">
          <span class="mono">GPU Idx ${s.scores.eff_gpu_perf}</span>
          <a href="${esc(s.best_url)}" target="_blank" rel="noopener noreferrer">${esc(ri.short)} &nearr;</a>
        </div>
      </div>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// View 4: Side-by-Side Compare (Desktop vs Laptop!)
// ---------------------------------------------------------------------------

function renderCompareView() {
  const container = document.getElementById("compareContent");
  const selected = state.compareIds.map(getSystemById).filter(Boolean);

  if (selected.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <p style="margin:0 0 8px;font-weight:600;color:var(--ink)">No systems selected for comparison yet.</p>
        <p style="margin:0 0 16px;font-size:0.86rem">Click <strong>+ Cmp</strong> on any Desktop or Laptop card, or try one of the head-to-head presets above.</p>
        <button class="btn btn-primary" type="button" data-goto-browse="1">Browse Systems</button>
      </div>`;
    return;
  }

  const winners = computeCompareSummary(selected);
  const allOptions = [...state.scored].sort((a, b) => a.name.localeCompare(b.name));

  const addSlotHtml =
    selected.length < 3
      ? `<th>
          <div style="font-size:0.76rem;color:var(--ink-faint);margin-bottom:6px;">Add system (${selected.length}/3)</div>
          <select class="select" id="compareAddSelect">
            <option value="">+ Choose desktop or laptop…</option>
            ${allOptions
              .filter((s) => !state.compareIds.includes(s.id))
              .map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${fmtMoney(s.best_price)})</option>`)
              .join("")}
          </select>
        </th>`
      : "";

  const rows = [
    {
      label: "Best Price",
      winId: winners.cheapest_id,
      render: (s) => {
        const ri = retailerInfo(s.best_retailer);
        return `<strong class="mono" style="font-size:1.1rem">${fmtMoney(s.best_price)}</strong>
          ${s.best_regular_price ? `<div class="mono" style="font-size:0.78rem;text-decoration:line-through;color:var(--ink-faint)">${fmtMoney(s.best_regular_price)}</div>` : ""}
          <div style="margin-top:4px"><a class="btn btn-sm btn-primary" href="${esc(s.best_url)}" target="_blank" rel="noopener noreferrer">Buy at ${esc(ri.short)} &nearr;</a></div>`;
      },
    },
    {
      label: "Device & Config",
      render: (s) => `<span class="pill ${s.device_type === "desktop" ? "desktop" : "laptop"}">${s.device_type}</span> ${esc(categoryInfo(s.category).label)}<div class="table-sub">${esc(s.form_factor)}</div>`,
    },
    {
      label: "Fit Score",
      winId: winners.best_fit_id,
      render: (s) => `<span class="mono" style="font-size:1.05rem">${s.scores.fit} / 100</span><div class="table-sub">Game ${s.scores.gaming} · Work ${s.scores.work} · Val ${s.scores.value}</div>`,
    },
    {
      label: "Processor (CPU)",
      winId: winners.fastest_cpu_id,
      render: (s) => `${esc(s.specs.cpu_key)}<div class="table-sub mono">${esc(s.cpu?.cores || "")} · MT ${s.cpu?.mt} / ST ${s.cpu?.st}</div>`,
    },
    {
      label: "Graphics (GPU)",
      winId: winners.fastest_gpu_id,
      render: (s) =>
        `${esc(s.specs.gpu_key)}<div class="table-sub mono">Unified Index: ${s.scores.eff_gpu_perf} · ${
          s.gpu?.vram > 0 ? `${s.gpu.vram}GB VRAM` : s.gpu?.unified ? "Unified Memory" : "Integrated"
        }${s.specs.gpu_tgp_w ? ` · ${s.specs.gpu_tgp_w}W TGP` : ""}</div>`,
    },
    {
      label: "Memory (RAM)",
      winId: winners.most_ram_id,
      render: (s) => `<span class="mono">${s.specs.ram_gb}GB</span> ${esc(s.specs.ram_type || "")}<div class="table-sub">${s.specs.upgradeable_ram ? "Upgradeable" : "Soldered / Unified"}</div>`,
    },
    {
      label: "Storage",
      render: (s) => `<span class="mono">${fmtStorage(s.specs.storage_gb)}</span> ${esc(s.specs.storage_type || "")}<div class="table-sub">${s.specs.ssd_slots || 1} M.2 slot(s)</div>`,
    },
    {
      label: "Upgradeability",
      render: (s) => `GPU: ${s.specs.upgradeable_gpu ? "Yes" : "No"} · RAM: ${s.specs.upgradeable_ram ? "Yes" : "No"}`,
    },
    {
      label: "Display / Cooling",
      render: (s) => {
        if (s.specs.display) {
          const d = s.specs.display;
          return `${d.size}" ${esc(d.panel)} (${esc(d.res)}, ${d.hz}Hz)${s.specs.weight_lb ? `<div class="table-sub">${s.specs.weight_lb} lb · ${s.specs.battery_wh || "—"}Wh</div>` : ""}`;
        }
        return `${esc(s.specs.cooling || "Air")} · ${s.specs.psu_w ? `${s.specs.psu_w}W PSU` : "External Brick"}`;
      },
    },
    {
      label: "Value Score",
      winId: winners.best_value_id,
      render: (s) => `<span class="mono">${s.scores.value} / 100</span>${s.on_sale ? ` <span class="pill sale">Save ${fmtMoney(s.savings_usd)}</span>` : ""}`,
    },
    {
      label: "OS & Connectivity",
      render: (s) => `${esc(s.specs.os || "—")}<div class="table-sub">${esc(s.specs.wifi || "")}</div>`,
    },
  ];

  container.innerHTML = `
    <div class="table-wrap">
      <table class="compare-table">
        <thead>
          <tr>
            <th class="row-label">Attribute</th>
            ${selected
              .map(
                (s) => `
              <th>
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                  <div>
                    <button class="table-name-btn" style="font-family:var(--font-display);font-size:0.98rem" type="button" data-action="detail" data-id="${esc(s.id)}">${esc(s.name)}</button>
                    <div class="table-sub">${esc(s.brand)}</div>
                  </div>
                  <button class="btn btn-sm btn-ghost" type="button" data-action="compare" data-id="${esc(s.id)}" aria-label="Remove from compare">&times;</button>
                </div>
              </th>`
              )
              .join("")}
            ${addSlotHtml}
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr>
              <th class="row-label">${esc(r.label)}</th>
              ${selected
                .map((s) => {
                  const win = selected.length > 1 && r.winId && r.winId === s.id;
                  return `<td class="${win ? "compare-winner" : ""}">${r.render(s)}</td>`;
                })
                .join("")}
              ${selected.length < 3 ? "<td></td>" : ""}
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;

  const addSel = document.getElementById("compareAddSelect");
  if (addSel) {
    addSel.addEventListener("change", () => {
      if (addSel.value) toggleCompare(addSel.value);
    });
  }
}

// ---------------------------------------------------------------------------
// View 5: Unified Hardware Benchmarks
// ---------------------------------------------------------------------------

function renderBenchmarksView() {
  const gpus = Object.entries(state.reference.gpus || {}).sort((a, b) => b[1].perf - a[1].perf);
  const maxGpu = gpus[0]?.[1]?.perf || 325;
  const gpuColor = (kind) => {
    if (kind === "desktop_dgpu") return "var(--accent)";
    if (kind === "laptop_dgpu") return "var(--amber)";
    if (kind === "apple_gpu") return "var(--green)";
    return "var(--ink-faint)";
  };

  document.getElementById("gpuBenchBars").innerHTML = gpus
    .map(([name, g]) => {
      const pct = Math.max(4, (g.perf / maxGpu) * 100);
      return `
      <div class="bench-row" title="${esc(g.note || name)}">
        <div class="bench-label">${esc(name)}</div>
        <div class="bench-track"><div class="bench-fill" style="width:${pct.toFixed(1)}%;background:${gpuColor(g.kind)}"></div></div>
        <div class="bench-val">${g.perf}</div>
      </div>`;
    })
    .join("");

  const cpus = Object.entries(state.reference.cpus || {})
    .sort((a, b) => b[1].mt - a[1].mt)
    .slice(0, 32);
  const maxCpu = cpus[0]?.[1]?.mt || 3400;
  const cpuColor = (c) => {
    if (c.brand === "Apple") return "var(--green)";
    if (c.platform === "both") return "var(--accent)";
    if (c.platform === "laptop") return "var(--amber)";
    return "#1e6fa3";
  };

  document.getElementById("cpuBenchBars").innerHTML = cpus
    .map(([name, c]) => {
      const pct = Math.max(6, (c.mt / maxCpu) * 100);
      return `
      <div class="bench-row" title="${esc(name)} · ${esc(c.cores)} · ST ${c.st}">
        <div class="bench-label">${esc(name)}</div>
        <div class="bench-track"><div class="bench-fill" style="width:${pct.toFixed(1)}%;background:${cpuColor(c)}"></div></div>
        <div class="bench-val">${c.mt}</div>
      </div>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Detail Slide-Over Drawer (Full Specs, All Retailer Links & Price History)
// ---------------------------------------------------------------------------

function renderHistorySvg(history) {
  if (!history || !history.length) return `<div style="font-size:0.82rem;color:var(--ink-faint)">No price history recorded yet.</div>`;
  const W = 520;
  const H = 120;
  const pad = { top: 14, right: 16, bottom: 24, left: 54 };
  const prices = history.map((h) => h[1]);
  const minP = Math.min(...prices) * 0.94;
  const maxP = Math.max(...prices) * 1.06 || 100;
  const xFor = (i) =>
    history.length === 1
      ? (pad.left + W - pad.right) / 2
      : pad.left + (i / (history.length - 1)) * (W - pad.left - pad.right);
  const yFor = (p) => H - pad.bottom - ((p - minP) / Math.max(1, maxP - minP)) * (H - pad.top - pad.bottom);

  const linePts = history.map((h, i) => `${xFor(i).toFixed(1)},${yFor(h[1]).toFixed(1)}`).join(" ");
  const dots = history
    .map(
      (h, i) =>
        `<circle cx="${xFor(i).toFixed(1)}" cy="${yFor(h[1]).toFixed(1)}" r="4" fill="var(--accent)" /><title>${esc(h[0])}: ${fmtMoney(h[1])}</title>`
    )
    .join("");

  return `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;background:var(--surface-alt);border:1px solid var(--border);border-radius:6px;">
      <line x1="${pad.left}" y1="${pad.top}" x2="${W - pad.right}" y2="${pad.top}" stroke="var(--border)" stroke-dasharray="2,2" />
      <line x1="${pad.left}" y1="${H - pad.bottom}" x2="${W - pad.right}" y2="${H - pad.bottom}" stroke="var(--border)" />
      <text x="${pad.left - 6}" y="${pad.top + 4}" text-anchor="end" font-size="10" font-family="var(--font-mono)" fill="var(--ink-faint)">${fmtMoney(Math.max(...prices))}</text>
      <text x="${pad.left - 6}" y="${H - pad.bottom}" text-anchor="end" font-size="10" font-family="var(--font-mono)" fill="var(--ink-faint)">${fmtMoney(Math.min(...prices))}</text>
      <text x="${pad.left}" y="${H - 6}" font-size="10" font-family="var(--font-mono)" fill="var(--ink-faint)">${esc(history[0][0])}</text>
      <text x="${W - pad.right}" y="${H - 6}" text-anchor="end" font-size="10" font-family="var(--font-mono)" fill="var(--ink-faint)">${esc(history[history.length - 1][0])}</text>
      ${history.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2.2" points="${linePts}" />` : ""}
      ${dots}
    </svg>
  `;
}

function openDrawer(id) {
  state.drawerId = id;
  renderDrawer(id);
  document.getElementById("detailBackdrop").classList.add("open");
}

function closeDrawer() {
  state.drawerId = null;
  document.getElementById("detailBackdrop").classList.remove("open");
}

function renderDrawer(id) {
  const s = getSystemById(id);
  if (!s) return;
  const cat = categoryInfo(s.category);
  const inCmp = state.compareIds.includes(s.id);

  document.getElementById("drawerPills").innerHTML = `
    <span class="pill ${s.device_type === "desktop" ? "desktop" : "laptop"}">${s.device_type === "desktop" ? "Desktop" : "Laptop"}</span>
    <span class="pill">${esc(cat.label)}</span>
    ${s.badge ? `<span class="pill badge-highlight">${esc(s.badge)}</span>` : ""}
    ${s.on_sale ? `<span class="pill sale">Save ${fmtMoney(s.savings_usd)} (${Math.round(s.savings_pct)}%)</span>` : ""}
  `;
  document.getElementById("drawerTitle").textContent = s.name;

  const offersHtml = (s.offers || [])
    .map((o) => {
      const ri = retailerInfo(o.retailer);
      const vm = VERIFICATION_META[o.verification_method] || VERIFICATION_META.unverified;
      return `
      <div class="offer-row">
        <div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${esc(ri.name)}</strong>
            <span class="pill ${esc(vm.tone)}">${esc(vm.label)}</span>
            ${o.in_stock === false ? `<span class="pill oos">Out of Stock</span>` : `<span class="pill live">In Stock</span>`}
          </div>
          <div class="table-sub mono" style="margin-top:3px;">
            SKU: ${esc(o.sku || "—")} · Checked ${esc(fmtShortDate(o.checked_at))}${o.note ? ` · ${esc(o.note)}` : ""}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <div style="text-align:right">
            <div class="mono" style="font-weight:700;font-size:1.08rem">${fmtMoney(o.price)}</div>
            ${o.regular_price ? `<div class="mono" style="font-size:0.75rem;color:var(--ink-faint);text-decoration:line-through">${fmtMoney(o.regular_price)}</div>` : ""}
          </div>
          <a class="btn btn-primary btn-sm" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">Open Listing &nearr;</a>
        </div>
      </div>`;
    })
    .join("");

  const sp = s.specs;
  const kvItems = [
    ["Processor", `${sp.cpu_key} (${s.cpu?.cores || ""})`],
    ["Graphics", `${sp.gpu_key} (Idx ${s.scores.eff_gpu_perf})`],
    ["Memory", `${sp.ram_gb}GB ${sp.ram_type || ""} · ${sp.upgradeable_ram ? "Upgradeable" : "Soldered/Unified"}`],
    ["Storage", `${fmtStorage(sp.storage_gb)} ${sp.storage_type || ""} (${sp.ssd_slots || 1} slot${(sp.ssd_slots || 1) > 1 ? "s" : ""})`],
    ["Form Factor", `${s.form_factor} (${s.device_type})`],
    ["OS & I/O", `${sp.os || "—"} · ${sp.wifi || ""}`],
  ];
  if (sp.cooling || sp.psu_w) {
    kvItems.push(["Cooling & PSU", `${sp.cooling || "Standard"} · ${sp.psu_w ? `${sp.psu_w}W` : "External"}`]);
  }
  if (sp.display) {
    kvItems.push([
      "Display",
      `${sp.display.size}" ${sp.display.panel} · ${sp.display.res} · ${sp.display.hz}Hz${sp.display.nits ? ` · ${sp.display.nits} nits` : ""}`,
    ]);
  }
  if (sp.battery_wh || sp.weight_lb) {
    kvItems.push(["Battery & Weight", `${sp.battery_wh ? `${sp.battery_wh}Wh` : "—"} · ${sp.weight_lb ? `${sp.weight_lb} lb` : "—"}`]);
  }
  kvItems.push(["GPU Upgradeable", sp.upgradeable_gpu ? "Yes (Standard PCIe / Modular)" : "No"]);

  document.getElementById("drawerBody").innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
      <div class="score-strip" style="flex:1;border-top:none;padding-top:0;">
        <div class="score-mini"><div class="score-mini-head"><span>Fit</span><span class="score-mini-val">${s.scores.fit}</span></div><div class="score-bar-track"><div class="score-bar-fill fit" style="width:${s.scores.fit}%"></div></div></div>
        <div class="score-mini"><div class="score-mini-head"><span>Game</span><span class="score-mini-val">${s.scores.gaming}</span></div><div class="score-bar-track"><div class="score-bar-fill gaming" style="width:${s.scores.gaming}%"></div></div></div>
        <div class="score-mini"><div class="score-mini-head"><span>Work</span><span class="score-mini-val">${s.scores.work}</span></div><div class="score-bar-track"><div class="score-bar-fill work" style="width:${s.scores.work}%"></div></div></div>
        <div class="score-mini"><div class="score-mini-head"><span>Value</span><span class="score-mini-val">${s.scores.value}</span></div><div class="score-bar-track"><div class="score-bar-fill value" style="width:${s.scores.value}%"></div></div></div>
      </div>
      <button class="btn btn-sm ${inCmp ? "is-active" : ""}" type="button" data-action="compare" data-id="${esc(s.id)}">${inCmp ? "✓ In Compare" : "+ Compare"}</button>
    </div>

    <div>
      <h3 class="drawer-section-title">Direct Retailer Listings (${s.offers.length})</h3>
      ${offersHtml}
    </div>

    <div>
      <h3 class="drawer-section-title">Technical Specifications</h3>
      <div class="detail-kv-grid">
        ${kvItems.map(([k, v]) => `<div class="detail-kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("")}
      </div>
    </div>

    ${
      s.gpu?.note
        ? `<div class="detail-kv"><span>GPU Benchmark Context</span><div style="font-size:0.83rem;margin-top:2px;">${esc(s.gpu.note)}</div></div>`
        : ""
    }

    <div class="pro-con-grid">
      <div class="pro-con-box">
        <strong style="color:var(--green)">Highlights</strong>
        <ul>${(s.pros || []).map((p) => `<li>${esc(p)}</li>`).join("") || "<li>Verified specs & pricing</li>"}</ul>
      </div>
      <div class="pro-con-box">
        <strong style="color:var(--amber)">Tradeoffs</strong>
        <ul>${(s.cons || []).map((c) => `<li>${esc(c)}</li>`).join("") || "<li>None noted</li>"}</ul>
      </div>
    </div>

    <div>
      <h3 class="drawer-section-title">Daily Price History (${s.history?.length || 0} snapshot${(s.history?.length || 0) === 1 ? "" : "s"})</h3>
      ${renderHistorySvg(s.history)}
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Freshness & Daily Automation Modal
// ---------------------------------------------------------------------------

function openFreshnessModal() {
  const ds = state.dataset;
  const rRows = Object.values(ds.retailer_status || {})
    .filter((r) => r.total_offers > 0)
    .sort((a, b) => b.total_offers - a.total_offers);

  const logRows = [...(ds.daily_log || [])].reverse().slice(0, 14);
  const actionsUrl = `https://github.com/${SITE_CONFIG.repoOwner}/${SITE_CONFIG.repoName}/actions/workflows/${SITE_CONFIG.workflowFile}`;

  document.getElementById("freshnessModalBody").innerHTML = `
    <div class="detail-kv-grid">
      <div class="detail-kv"><span>Latest Snapshot</span><strong class="mono">${esc(ds.snapshot_date)} (${esc(ds.run_mode)})</strong></div>
      <div class="detail-kv"><span>Generated At (UTC)</span><strong class="mono">${esc(ds.generated_at)}</strong></div>
      <div class="detail-kv"><span>Daily Schedule</span><strong>${esc(SITE_CONFIG.scheduleSummary)}</strong></div>
      <div class="detail-kv"><span>Catalog Coverage</span><strong class="mono">${ds.summary.total_systems} systems · ${ds.summary.total_offers} offers · ${ds.summary.live_verified_offers} live</strong></div>
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
      <a class="btn btn-primary btn-sm" href="${esc(actionsUrl)}" target="_blank" rel="noopener noreferrer">Open Daily GitHub Actions Workflow &nearr;</a>
      <a class="btn btn-sm" href="data/systems.json" target="_blank" rel="noopener">View Raw systems.json &nearr;</a>
    </div>

    <div>
      <h3 class="drawer-section-title">Per-Retailer Feed Status</h3>
      <div class="table-wrap">
        <table class="spec-table">
          <thead>
            <tr>
              <th>Retailer</th>
              <th>Offers</th>
              <th>Live</th>
              <th>Indexed</th>
              <th>Access Tier</th>
            </tr>
          </thead>
          <tbody>
            ${rRows
              .map(
                (r) => `
              <tr>
                <td><strong>${esc(r.name)}</strong></td>
                <td class="mono">${r.total_offers}</td>
                <td class="mono">${r.verified_live}</td>
                <td class="mono">${r.search_indexed}</td>
                <td class="mono">${esc(r.access_tier)}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div>
      <h3 class="drawer-section-title">Daily Refresh Log</h3>
      <div class="table-wrap">
        <table class="spec-table">
          <thead>
            <tr><th>Date</th><th>Mode</th><th>Systems</th><th>Updated</th><th>Retained</th></tr>
          </thead>
          <tbody>
            ${logRows
              .map(
                (l) => `
              <tr>
                <td class="mono">${esc(l.date)}</td>
                <td class="mono">${esc(l.mode)}</td>
                <td class="mono">${l.total_systems}</td>
                <td class="mono">${l.offers_updated}</td>
                <td class="mono">${l.offers_retained}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("freshnessBackdrop").classList.add("open");
}

function closeFreshnessModal() {
  document.getElementById("freshnessBackdrop").classList.remove("open");
}

// ---------------------------------------------------------------------------
// Navigation & Event Binding
// ---------------------------------------------------------------------------

function setView(viewName) {
  if (!["picks", "browse", "deals", "compare", "benchmarks"].includes(viewName)) viewName = "picks";
  state.view = viewName;
  document.querySelectorAll(".nav-tab").forEach((t) => t.classList.toggle("active", t.dataset.view === viewName));
  document.querySelectorAll(".view-panel").forEach((p) => p.classList.toggle("active", p.id === `view-${viewName}`));
  syncUrlQuietly();
  renderCurrentView();
}

function renderCurrentView() {
  if (!state.dataset) return;
  switch (state.view) {
    case "picks":
      renderPicksView();
      break;
    case "browse":
      renderBrowseView();
      break;
    case "deals":
      renderDealsView();
      break;
    case "compare":
      renderCompareView();
      break;
    case "benchmarks":
      renderBenchmarksView();
      break;
  }
}

function resetFilters() {
  state.filters = { ...DEFAULT_FILTERS, categories: [], retailers: [], brands: [] };
  syncUrlQuietly();
  renderBrowseView();
}

function applyPreset(presetId) {
  const p = WEIGHT_PRESETS[presetId];
  if (!p) return;
  state.preset = presetId;
  state.weights = { ...p.weights };
  saveState();
  recomputeScores();
  renderCurrentView();
}

function wireEvents() {
  // Nav tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });
  document.getElementById("brandLink").addEventListener("click", (e) => {
    e.preventDefault();
    setView("picks");
  });

  // Theme toggle
  document.getElementById("themeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(STORAGE_KEYS.theme, next);
    } catch {}
    updateThemeIcon();
  });

  // Freshness modal
  document.getElementById("freshnessBtn").addEventListener("click", openFreshnessModal);
  document.getElementById("closeFreshnessBtn").addEventListener("click", closeFreshnessModal);
  document.getElementById("freshnessBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "freshnessBackdrop") closeFreshnessModal();
  });

  // Drawer
  document.getElementById("closeDrawerBtn").addEventListener("click", closeDrawer);
  document.getElementById("detailBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "detailBackdrop") closeDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeDrawer();
      closeFreshnessModal();
    }
  });

  // Picks CTA buttons
  document.getElementById("openBrowseAllBtn").addEventListener("click", () => setView("browse"));
  document.getElementById("viewAllSalesBtn").addEventListener("click", () => {
    state.filters = { ...DEFAULT_FILTERS, categories: [], retailers: [], brands: [], on_sale_only: true, sort: "savings_desc" };
    setView("browse");
  });

  // Filter rail controls
  document.getElementById("resetFiltersBtn").addEventListener("click", resetFilters);
  document.getElementById("mobileFilterBtn").addEventListener("click", () => {
    document.getElementById("filterRail").classList.toggle("mobile-open");
  });

  document.getElementById("searchInput").addEventListener("input", (e) => {
    state.filters.search = e.target.value;
    syncUrlQuietly();
    renderBrowseView();
  });

  document.querySelectorAll("#deviceTypeSeg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filters.device_type = btn.dataset.device;
      syncUrlQuietly();
      renderBrowseView();
    });
  });

  document.getElementById("minPriceInput").addEventListener("input", (e) => {
    state.filters.min_price = e.target.value === "" ? null : Number(e.target.value);
    syncUrlQuietly();
    renderBrowseView();
  });
  document.getElementById("maxPriceInput").addEventListener("input", (e) => {
    state.filters.max_price = e.target.value === "" ? null : Number(e.target.value);
    syncUrlQuietly();
    renderBrowseView();
  });
  document.querySelectorAll("#pricePresets .mini-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cap = Number(btn.dataset.max);
      state.filters.max_price = state.filters.max_price === cap ? null : cap;
      syncUrlQuietly();
      renderBrowseView();
    });
  });

  const bindSelect = (id, key, isNum = false) => {
    document.getElementById(id).addEventListener("change", (e) => {
      state.filters[key] = isNum ? Number(e.target.value) : e.target.value;
      syncUrlQuietly();
      renderBrowseView();
    });
  };
  bindSelect("minRamSelect", "min_ram", true);
  bindSelect("minStorageSelect", "min_storage", true);
  bindSelect("minVramSelect", "min_vram", true);
  bindSelect("cpuBrandSelect", "cpu_brand", false);
  bindSelect("gpuBrandSelect", "gpu_brand", false);
  bindSelect("sortSelect", "sort", false);

  const bindFlag = (id, key) => {
    document.getElementById(id).addEventListener("change", (e) => {
      state.filters[key] = e.target.checked;
      syncUrlQuietly();
      renderBrowseView();
    });
  };
  bindFlag("flagInStock", "in_stock_only");
  bindFlag("flagOnSale", "on_sale_only");
  bindFlag("flagDedicatedGpu", "dedicated_gpu_only");
  bindFlag("flagUpgradeable", "upgradeable_only");
  bindFlag("flagOled", "oled_only");

  // Weight sliders
  const bindSlider = (id, key) => {
    document.getElementById(id).addEventListener("input", (e) => {
      state.preset = "custom";
      state.weights[key] = Number(e.target.value);
      saveState();
      recomputeScores();
      renderBrowseView();
    });
  };
  bindSlider("wGaming", "gaming");
  bindSlider("wWork", "work");
  bindSlider("wValue", "value");
  bindSlider("wFlex", "flex");

  // View mode toggle (Cards vs Table)
  document.getElementById("viewCardsBtn").addEventListener("click", () => {
    state.viewMode = "cards";
    saveState();
    renderBrowseView();
  });
  document.getElementById("viewTableBtn").addEventListener("click", () => {
    state.viewMode = "table";
    saveState();
    renderBrowseView();
  });

  // Copy Link & Export CSV
  document.getElementById("copyLinkBtn").addEventListener("click", async () => {
    const url = window.location.origin + window.location.pathname + buildShareHash();
    try {
      await navigator.clipboard.writeText(url);
      showToast("Copied filtered link to clipboard");
    } catch {
      showToast("Link updated in browser address bar");
    }
  });

  document.getElementById("exportCsvBtn").addEventListener("click", () => {
    const filtered = filterSystems(state.scored, state.filters, state.reference.retailers);
    const csv = exportSystemsCsv(filtered, state.reference.retailers);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `rigindex-systems-${state.dataset.snapshot_date}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast(`Exported ${filtered.length} systems to CSV`);
  });

  // Scatter metric switcher
  document.querySelectorAll("#scatterMetricSeg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.scatterMetric = btn.dataset.metric;
      document.querySelectorAll("#scatterMetricSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderScatterPlot();
    });
  });

  // Compare presets
  document.getElementById("presetDesktopVsLaptop").addEventListener("click", () => {
    const ids = ["powerspec-g763-5070ti", "msi-stealth-a16-5080", "lenovo-legion-pro-7i-5070ti"].filter(getSystemById);
    state.compareIds = ids;
    saveState();
    updateCompareBadge();
    renderCompareView();
  });
  document.getElementById("presetAppleMatchup").addEventListener("click", () => {
    const ids = ["mac-mini-m6-16-256", "mac-studio-m4max-36-512", "macbook-air-13-m5-16-512"].filter(getSystemById);
    state.compareIds = ids;
    saveState();
    updateCompareBadge();
    renderCompareView();
  });
  document.getElementById("clearCompareBtn").addEventListener("click", () => {
    state.compareIds = [];
    saveState();
    updateCompareBadge();
    renderCompareView();
  });

  // Delegated clicks & checkbox changes across dynamically rendered views
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-action],[data-jump-cat],[data-jump-retailer],[data-preset],[data-clear-chip],[data-sort],[data-goto-browse],#emptyResetBtn");
    if (!t) return;

    if (t.id === "emptyResetBtn") {
      resetFilters();
      return;
    }
    if (t.dataset.gotoBrowse) {
      setView("browse");
      return;
    }
    if (t.dataset.action === "detail") {
      openDrawer(t.dataset.id);
      return;
    }
    if (t.dataset.action === "compare") {
      toggleCompare(t.dataset.id);
      return;
    }
    if (t.dataset.preset) {
      applyPreset(t.dataset.preset);
      return;
    }
    if (t.dataset.jumpCat) {
      state.filters = { ...DEFAULT_FILTERS, categories: [t.dataset.jumpCat], retailers: [], brands: [] };
      setView("browse");
      return;
    }
    if (t.dataset.jumpRetailer) {
      state.filters = { ...DEFAULT_FILTERS, categories: [], retailers: [t.dataset.jumpRetailer], brands: [] };
      setView("browse");
      return;
    }
    if (t.dataset.sort) {
      state.filters.sort = t.dataset.sort;
      syncUrlQuietly();
      renderBrowseView();
      return;
    }
    if (t.dataset.clearChip) {
      const key = t.dataset.clearChip;
      const f = state.filters;
      if (key.startsWith("cat:")) f.categories = f.categories.filter((x) => x !== key.slice(4));
      else if (key.startsWith("ret:")) f.retailers = f.retailers.filter((x) => x !== key.slice(4));
      else if (key.startsWith("brand:")) f.brands = f.brands.filter((x) => x !== key.slice(6));
      else if (key === "device_type" || key === "cpu_brand" || key === "gpu_brand") f[key] = "all";
      else if (key === "min_ram" || key === "min_storage" || key === "min_vram") f[key] = 0;
      else if (key === "min_price" || key === "max_price") f[key] = null;
      else if (key === "search") f.search = "";
      else f[key] = false;
      syncUrlQuietly();
      renderBrowseView();
    }
  });

  document.getElementById("filterRail").addEventListener("change", (e) => {
    const inp = e.target;
    if (inp.dataset.filterCat) {
      const val = inp.dataset.filterCat;
      state.filters.categories = inp.checked
        ? [...new Set([...state.filters.categories, val])]
        : state.filters.categories.filter((x) => x !== val);
      syncUrlQuietly();
      renderBrowseView();
    } else if (inp.dataset.filterRetailer) {
      const val = inp.dataset.filterRetailer;
      state.filters.retailers = inp.checked
        ? [...new Set([...state.filters.retailers, val])]
        : state.filters.retailers.filter((x) => x !== val);
      syncUrlQuietly();
      renderBrowseView();
    } else if (inp.dataset.filterBrand) {
      const val = inp.dataset.filterBrand;
      state.filters.brands = inp.checked
        ? [...new Set([...state.filters.brands, val])]
        : state.filters.brands.filter((x) => x !== val);
      syncUrlQuietly();
      renderBrowseView();
    }
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
  loadSavedState();
  updateThemeIcon();
  readUrlState();
  wireEvents();

  try {
    const [sysResp, refResp] = await Promise.all([
      fetch("data/systems.json", { cache: "no-cache" }),
      fetch("data/reference.json", { cache: "no-cache" }),
    ]);
    if (!sysResp.ok || !refResp.ok) {
      throw new Error(`Failed to load data (${sysResp.status} / ${refResp.status})`);
    }
    state.dataset = await sysResp.json();
    state.reference = await refResp.json();
    recomputeScores();

    // Clean stale compare IDs
    state.compareIds = state.compareIds.filter((id) => getSystemById(id));
    updateCompareBadge();

    document.getElementById("navTotalBadge").textContent = String(state.dataset.summary.total_systems);
    document.getElementById("freshnessLabel").textContent = `Updated ${state.dataset.snapshot_date}`;

    setView(state.view);
  } catch (err) {
    document.getElementById("freshnessLabel").textContent = "Data error";
    document.getElementById("featuredGrid").innerHTML = `
      <div class="empty-state">
        <p style="color:var(--red);font-weight:600">Could not load catalog data.</p>
        <p class="mono" style="font-size:0.8rem">${esc(err.message)}</p>
      </div>`;
  }
}

init();
