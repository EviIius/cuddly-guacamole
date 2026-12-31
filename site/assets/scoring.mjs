/**
 * RigIndex — Pure ES module for scoring, filtering, sorting, comparing, and exporting PC & Laptop systems.
 * Used identically in the browser (app.js) and in Node.js automated tests (site/test_app.mjs).
 */

export const DEFAULT_WEIGHTS = { gaming: 30, work: 30, value: 25, flex: 15 };

export const DEFAULT_FILTERS = {
  device_type: "all",       // "all" | "desktop" | "laptop"
  categories: [],           // array of category IDs
  retailers: [],            // array of retailer IDs
  brands: [],               // array of brand names
  cpu_brand: "all",         // "all" | "AMD" | "Intel" | "Apple" | "Qualcomm"
  gpu_brand: "all",         // "all" | "NVIDIA" | "AMD" | "Apple" | "Intel" | "Qualcomm"
  min_vram: 0,              // 0, 8, 12, 16, 24, 32
  min_ram: 0,               // 0, 16, 24, 32, 48, 64
  min_storage: 0,           // 0, 512, 1000, 2000
  min_price: null,
  max_price: null,
  in_stock_only: false,
  on_sale_only: false,
  dedicated_gpu_only: false,
  upgradeable_only: false,
  oled_only: false,
  search: "",
  sort: "fit_desc",
};

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, v));
}

export function isDedicatedGpu(system) {
  const kind = system.gpu?.kind || "";
  return kind === "desktop_dgpu" || kind === "laptop_dgpu";
}

export function isOledDisplay(system) {
  const panel = system.specs?.display?.panel || "";
  return /oled/i.test(panel);
}

/**
 * Effective GPU performance index on the unified scale (Desktop RTX 5060 = 100, Desktop RTX 5090 = 325).
 * Adjusts mobile dGPUs smoothly for chassis TGP relative to the reference wattage.
 */
export function effectiveGpuPerf(system) {
  const base = Number(system.gpu?.perf || 0);
  if (!base) return 0;
  if (system.gpu?.kind === "laptop_dgpu" && system.specs?.gpu_tgp_w && system.gpu?.ref_tgp) {
    const ratio = clamp(system.specs.gpu_tgp_w / system.gpu.ref_tgp, 0.55, 1.05);
    // Power scaling is sub-linear (~0.45 exponent)
    return Math.round(base * Math.pow(ratio, 0.45) * 10) / 10;
  }
  return base;
}

/**
 * Effective VRAM GB: discrete VRAM for NVIDIA/AMD dGPUs, or usable GPU pool (~65% of unified memory) for Apple Pro/Max/Ultra.
 */
export function effectiveVramGb(system) {
  if (system.gpu?.vram && system.gpu.vram > 0) {
    return system.gpu.vram;
  }
  if (system.gpu?.unified && system.specs?.ram_gb) {
    return Math.round(system.specs.ram_gb * 0.65);
  }
  return 0;
}

/**
 * Compute transparent 0-100 sub-scores (gaming, work, value, flex, fit) for a single system.
 */
export function scoreSystem(system, weights = DEFAULT_WEIGHTS) {
  const specs = system.specs || {};
  const cpu = system.cpu || {};
  const gpu = system.gpu || {};
  const effGpu = effectiveGpuPerf(system);

  // 1) Gaming score (0-100):
  // Log/power curve maps effGpu (10 -> 325) cleanly so RTX 5090 Desktop = ~98, RTX 5070 Ti Desktop = ~84,
  // RTX 5080 Laptop = ~77, RTX 5060 Desktop = ~64, RTX 5060 Laptop = ~59, iGPUs = 12-30.
  const gpuComponent = clamp(Math.pow(effGpu / 325, 0.62) * 82, 0, 82);
  let vramBonus = 0;
  if (isDedicatedGpu(system)) {
    const vram = gpu.vram || 0;
    if (vram >= 24) vramBonus = 8;
    else if (vram >= 16) vramBonus = 6;
    else if (vram >= 12) vramBonus = 4;
    else if (vram >= 8) vramBonus = 1;
  }
  const cpuGamingSt = clamp(((cpu.st || 90) - 75) / 85, 0, 1) * 7;
  const x3dBonus = Math.min(6, (cpu.gaming_bonus || 0) * 0.45);
  // Apple macOS gaming ecosystem penalty relative to native DirectX/Windows gaming rigs
  const platformMult = gpu.kind === "apple_gpu" ? 0.68 : 1.0;
  const gaming = Math.round(clamp((gpuComponent + vramBonus + cpuGamingSt + x3dBonus) * platformMult, 5, 100));

  // 2) Work / Productivity / Creator / AI score (0-100):
  const mtScore = clamp(Math.pow((cpu.mt || 400) / 3400, 0.68) * 46, 4, 46);
  const stScore = clamp(((cpu.st || 80) - 70) / 98, 0, 1) * 18;
  const ramGb = specs.ram_gb || 16;
  const ramScore = clamp((Math.log2(Math.max(8, ramGb)) - 3) / 3.6, 0, 1) * 18; // 8GB=0, 16GB=5, 32GB=10, 64GB=15, 96GB+=18
  const gpuCompute = clamp(Math.pow(effGpu / 325, 0.65) * 13, 0, 13);
  const storageBonus = (specs.storage_gb || 256) >= 2000 ? 5 : (specs.storage_gb || 256) >= 1000 ? 3.5 : (specs.storage_gb || 256) >= 512 ? 2 : 0.5;
  const work = Math.round(clamp(mtScore + stScore + ramScore + gpuCompute + storageBonus, 10, 100));

  // 3) Value / Deal score (0-100):
  // Combines performance-per-dollar (on a curve that doesn't unfairly crush flagships or budget mini PCs) + active discount bonus.
  const price = Number(system.best_price || 0);
  const rawPerf = Math.max(gaming, work) * 0.55 + (gaming + work) * 0.225;
  let perfPerDollarScore = 50;
  if (price > 0) {
    // Expected price baseline grows nonlinearly with perf
    const perfRatio = rawPerf / Math.pow(price / 1000, 0.58);
    // Typical perfRatio spans ~30 (ultra-premium) to ~95 (great value)
    perfPerDollarScore = clamp(((perfRatio - 26) / 66) * 86, 8, 86);
  }
  const discountBonus = clamp((system.savings_pct || 0) * 0.6, 0, 14);
  const value = Math.round(clamp(perfPerDollarScore + discountBonus, 5, 100));

  // 4) Hardware Flexibility / Spec Quality score (0-100):
  // Desktops earn points for upgradeable GPU/RAM/SSD slots, liquid cooling, PSU headroom, or whisper-quiet Apple/SFF engineering.
  // Laptops earn points for OLED/high-Hz/bright display, large battery, light weight, and upgradeability.
  let flex = 40;
  if (system.device_type === "desktop") {
    flex = 34;
    if (specs.upgradeable_gpu) flex += 24;
    if (specs.upgradeable_ram) flex += 18;
    const slots = specs.ssd_slots || 1;
    flex += Math.min(12, slots * 4);
    if ((specs.psu_w || 0) >= 850) flex += 6;
    else if ((specs.psu_w || 0) >= 650) flex += 3;
    if (specs.cooling && /liquid|aio/i.test(specs.cooling)) flex += 5;
    if (specs.display && /4\.5k|qhd|oled/i.test(specs.display.panel || "")) flex += 16;
    if (system.category === "mini_pc" && !specs.upgradeable_gpu) {
      // Compact footprint bonus for Mini PCs
      flex += 12;
      if (specs.wifi && /thunderbolt|10gbe|wi-fi 7/i.test(specs.wifi)) flex += 8;
    }
    if (system.category === "workstation" && (specs.ram_gb || 0) >= 36) flex += 14;
  } else {
    flex = 32;
    const disp = specs.display || {};
    if (/oled|mini-led|liquid retina xdr/i.test(disp.panel || "")) flex += 18;
    else if ((disp.hz || 60) >= 165) flex += 10;
    else if ((disp.nits || 300) >= 450) flex += 8;
    if ((disp.hz || 60) >= 240) flex += 6;
    else if ((disp.hz || 60) >= 120) flex += 4;
    if ((specs.battery_wh || 0) >= 90) flex += 12;
    else if ((specs.battery_wh || 0) >= 70) flex += 8;
    else if ((specs.battery_wh || 0) >= 52) flex += 5;
    if ((specs.weight_lb || 6) <= 3.1) flex += 12;
    else if ((specs.weight_lb || 6) <= 3.8) flex += 8;
    else if ((specs.weight_lb || 6) <= 4.9) flex += 4;
    if (specs.upgradeable_ram) flex += 10;
    if (specs.upgradeable_gpu) flex += 16;
    if ((specs.ssd_slots || 1) >= 2) flex += 6;
  }
  flex = Math.round(clamp(flex, 15, 100));

  // Weighted Fit composite
  const wG = Number(weights.gaming ?? 30);
  const wW = Number(weights.work ?? 30);
  const wV = Number(weights.value ?? 25);
  const wF = Number(weights.flex ?? 15);
  const wSum = wG + wW + wV + wF || 1;
  const fit = Math.round(clamp((gaming * wG + work * wW + value * wV + flex * wF) / wSum, 1, 100));

  return {
    gaming,
    work,
    value,
    flex,
    fit,
    eff_gpu_perf: effGpu,
    eff_vram_gb: effectiveVramGb(system),
    price_per_perf: price > 0 && rawPerf > 0 ? Math.round((price / rawPerf) * 10) / 10 : null,
  };
}

export function attachScores(systems, weights = DEFAULT_WEIGHTS) {
  return systems.map((s) => ({
    ...s,
    scores: scoreSystem(s, weights),
  }));
}

export function filterSystems(scoredSystems, filters = DEFAULT_FILTERS, retailerMeta = {}) {
  const f = { ...DEFAULT_FILTERS, ...filters };
  const q = (f.search || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const filtered = scoredSystems.filter((s) => {
    const specs = s.specs || {};
    if (f.device_type !== "all" && s.device_type !== f.device_type) return false;
    if (f.categories.length > 0 && !f.categories.includes(s.category)) return false;
    if (f.brands.length > 0 && !f.brands.includes(s.brand)) return false;
    if (f.retailers.length > 0) {
      const hasRetailer = (s.offers || []).some((o) => f.retailers.includes(o.retailer));
      if (!hasRetailer) return false;
    }
    if (f.cpu_brand !== "all" && (s.cpu?.brand || "") !== f.cpu_brand) return false;
    if (f.gpu_brand !== "all" && (s.gpu?.brand || "") !== f.gpu_brand) return false;
    if (f.min_ram > 0 && (specs.ram_gb || 0) < f.min_ram) return false;
    if (f.min_storage > 0 && (specs.storage_gb || 0) < f.min_storage) return false;
    if (f.min_vram > 0) {
      const vram = s.gpu?.vram || 0;
      if (vram < f.min_vram) return false;
    }
    if (f.min_price !== null && f.min_price !== "" && Number.isFinite(Number(f.min_price))) {
      if ((s.best_price ?? Infinity) < Number(f.min_price)) return false;
    }
    if (f.max_price !== null && f.max_price !== "" && Number.isFinite(Number(f.max_price))) {
      if ((s.best_price ?? Infinity) > Number(f.max_price)) return false;
    }
    if (f.in_stock_only && !s.in_stock) return false;
    if (f.on_sale_only && !s.on_sale) return false;
    if (f.dedicated_gpu_only && !isDedicatedGpu(s)) return false;
    if (f.upgradeable_only && !(specs.upgradeable_ram || specs.upgradeable_gpu)) return false;
    if (f.oled_only && !isOledDisplay(s)) return false;

    if (tokens.length > 0) {
      const retailerNames = (s.offers || [])
        .map((o) => `${o.retailer} ${retailerMeta[o.retailer]?.name || ""} ${o.sku || ""}`)
        .join(" ");
      const haystack = [
        s.name,
        s.brand,
        s.device_type,
        s.category,
        s.form_factor,
        s.badge || "",
        specs.cpu_key,
        specs.gpu_key,
        `${specs.ram_gb}gb`,
        `${specs.storage_gb}gb`,
        specs.storage_gb >= 1000 ? `${specs.storage_gb / 1000}tb` : "",
        specs.os || "",
        specs.display?.panel || "",
        retailerNames,
        ...(s.pros || []),
      ]
        .join(" ")
        .toLowerCase();
      if (!tokens.every((t) => haystack.includes(t))) return false;
    }
    return true;
  });

  return sortSystems(filtered, f.sort);
}

export function sortSystems(list, sortKey = "fit_desc") {
  const arr = [...list];
  const num = (v, fallback = 0) => (v == null || Number.isNaN(Number(v)) ? fallback : Number(v));

  arr.sort((a, b) => {
    switch (sortKey) {
      case "price_asc":
        return num(a.best_price, 1e9) - num(b.best_price, 1e9) || b.scores.fit - a.scores.fit;
      case "price_desc":
        return num(b.best_price, -1) - num(a.best_price, -1) || b.scores.fit - a.scores.fit;
      case "savings_desc":
        return num(b.savings_usd) - num(a.savings_usd) || b.scores.value - a.scores.value;
      case "savings_pct_desc":
        return num(b.savings_pct) - num(a.savings_pct) || num(b.savings_usd) - num(a.savings_usd);
      case "gaming_desc":
        return b.scores.gaming - a.scores.gaming || num(a.best_price, 1e9) - num(b.best_price, 1e9);
      case "work_desc":
        return b.scores.work - a.scores.work || num(a.best_price, 1e9) - num(b.best_price, 1e9);
      case "value_desc":
        return b.scores.value - a.scores.value || b.scores.fit - a.scores.fit;
      case "gpu_perf_desc":
        return b.scores.eff_gpu_perf - a.scores.eff_gpu_perf || num(a.best_price, 1e9) - num(b.best_price, 1e9);
      case "ram_desc":
        return num(b.specs?.ram_gb) - num(a.specs?.ram_gb) || b.scores.work - a.scores.work;
      case "fit_desc":
      default:
        return b.scores.fit - a.scores.fit || b.scores.value - a.scores.value || num(a.best_price, 1e9) - num(b.best_price, 1e9);
    }
  });
  return arr;
}

/**
 * Pick top featured recommendations across major desktop and laptop categories.
 */
export function pickFeaturedSystems(scoredSystems) {
  const inStock = scoredSystems.filter((s) => s.in_stock && s.best_price != null);
  const pool = inStock.length ? inStock : scoredSystems;
  const pickBest = (predicate, sorter) => {
    const matches = pool.filter(predicate);
    if (!matches.length) return null;
    matches.sort(sorter);
    return matches[0];
  };

  return [
    {
      slot: "Best Overall Gaming Desktop",
      system: pickBest(
        (s) => s.category === "gaming_tower" && s.best_price <= 2800,
        (a, b) => (b.scores.gaming * 0.55 + b.scores.value * 0.45) - (a.scores.gaming * 0.55 + a.scores.value * 0.45)
      ),
    },
    {
      slot: "Flagship 4K Desktop",
      system: pickBest(
        (s) => s.category === "gaming_tower",
        (a, b) => b.scores.eff_gpu_perf - a.scores.eff_gpu_perf || a.best_price - b.best_price
      ),
    },
    {
      slot: "Best Gaming Laptop",
      system: pickBest(
        (s) => s.category === "gaming_laptop",
        (a, b) => (b.scores.gaming * 0.5 + b.scores.value * 0.5) - (a.scores.gaming * 0.5 + a.scores.value * 0.5)
      ),
    },
    {
      slot: "Best MacBook Value",
      system: pickBest(
        (s) => s.category === "macbook",
        (a, b) => (b.scores.value * 0.6 + b.scores.work * 0.4) - (a.scores.value * 0.6 + a.scores.work * 0.4)
      ),
    },
    {
      slot: "Best Mini PC / SFF",
      system: pickBest(
        (s) => s.category === "mini_pc",
        (a, b) => (b.scores.value * 0.55 + b.scores.work * 0.45) - (a.scores.value * 0.55 + a.scores.work * 0.45)
      ),
    },
    {
      slot: "Best Workstation",
      system: pickBest(
        (s) => s.category === "workstation",
        (a, b) => (b.scores.work * 0.65 + b.scores.value * 0.35) - (a.scores.work * 0.65 + a.scores.value * 0.35)
      ),
    },
    {
      slot: "Best All-in-One",
      system: pickBest(
        (s) => s.category === "all_in_one",
        (a, b) => (b.scores.value * 0.55 + b.scores.work * 0.45) - (a.scores.value * 0.55 + a.scores.work * 0.45)
      ),
    },
    {
      slot: "Best Ultrabook / Business",
      system: pickBest(
        (s) => s.category === "ultrabook" || s.category === "creator_business",
        (a, b) => (b.scores.value * 0.5 + b.scores.work * 0.5) - (a.scores.value * 0.5 + a.scores.work * 0.5)
      ),
    },
  ].filter((x) => x.system !== null);
}

/**
 * Compute side-by-side comparison metrics for 2-3 selected systems (including Desktop vs Laptop!).
 */
export function computeCompareSummary(systems) {
  if (!systems || systems.length === 0) return null;
  const bestBy = (fn, higherIsBetter = true) => {
    let bestVal = higherIsBetter ? -Infinity : Infinity;
    let bestId = null;
    for (const s of systems) {
      const v = fn(s);
      if (v == null || Number.isNaN(v)) continue;
      if ((higherIsBetter && v > bestVal) || (!higherIsBetter && v < bestVal)) {
        bestVal = v;
        bestId = s.id;
      }
    }
    return bestId;
  };
  return {
    cheapest_id: bestBy((s) => s.best_price, false),
    fastest_gpu_id: bestBy((s) => s.scores?.eff_gpu_perf, true),
    fastest_cpu_id: bestBy((s) => s.cpu?.mt, true),
    most_ram_id: bestBy((s) => s.specs?.ram_gb, true),
    best_fit_id: bestBy((s) => s.scores?.fit, true),
    best_value_id: bestBy((s) => s.scores?.value, true),
  };
}

/**
 * Build an RFC-4180 CSV string for exporting any filtered set of PCs & Laptops with direct retailer links.
 */
export function exportSystemsCsv(systems, retailerMeta = {}) {
  const esc = (v) => {
    const str = v == null ? "" : String(v);
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const headers = [
    "Name",
    "Brand",
    "Type",
    "Category",
    "Form Factor",
    "Best Price ($)",
    "Regular Price ($)",
    "Savings ($)",
    "In Stock",
    "Best Retailer",
    "CPU",
    "GPU",
    "VRAM (GB)",
    "RAM (GB)",
    "Storage (GB)",
    "OS",
    "Fit Score",
    "Gaming Score",
    "Work Score",
    "Value Score",
    "Direct URL",
  ];
  const rows = [headers.map(esc).join(",")];
  for (const s of systems) {
    const rName = retailerMeta[s.best_retailer]?.name || s.best_retailer || "";
    rows.push(
      [
        s.name,
        s.brand,
        s.device_type,
        s.category,
        s.form_factor,
        s.best_price ?? "",
        s.best_regular_price ?? "",
        s.savings_usd ?? 0,
        s.in_stock ? "Yes" : "No",
        rName,
        s.specs?.cpu_key || "",
        s.specs?.gpu_key || "",
        s.gpu?.vram || (s.gpu?.unified ? "Unified" : "Shared"),
        s.specs?.ram_gb || "",
        s.specs?.storage_gb || "",
        s.specs?.os || "",
        s.scores?.fit ?? "",
        s.scores?.gaming ?? "",
        s.scores?.work ?? "",
        s.scores?.value ?? "",
        s.best_url || "",
      ]
        .map(esc)
        .join(",")
    );
  }
  return rows.join("\n") + "\n";
}
