/**
 * RigIndex — Configuration for GitHub Pages deployment, categories, presets, and retailer labels.
 */

export const SITE_CONFIG = {
  brand: "RigIndex",
  tagline: "Desktop PC & Laptop Spec Index",
  repoOwner: "EviIius",
  repoName: "cuddly-guacamole",
  liveUrl: "https://eviiius.github.io/cuddly-guacamole/",
  workflowFile: "daily-refresh.yml",
  scheduleSummary: "Refreshed daily via GitHub Actions (6:23 AM ET) + verified multi-retailer sweep (9:00 AM ET)",
};

export const CATEGORIES = {
  gaming_tower: {
    id: "gaming_tower",
    label: "Gaming Towers",
    short: "Gaming Tower",
    device_type: "desktop",
    desc: "Full & mid-tower ATX gaming desktops with discrete desktop GPUs",
  },
  workstation: {
    id: "workstation",
    label: "Workstations",
    short: "Workstation",
    device_type: "desktop",
    desc: "Mac Studio, ThinkStation & high-core creator/AI/CAD towers",
  },
  mini_pc: {
    id: "mini_pc",
    label: "Mini PCs & SFF",
    short: "Mini PC",
    device_type: "desktop",
    desc: "Mac mini, 1L Tiny PCs & compact desk-friendly boxes",
  },
  all_in_one: {
    id: "all_in_one",
    label: "All-in-One PCs",
    short: "All-in-One",
    device_type: "desktop",
    desc: "iMac & 24\"–27\" QHD/4.5K integrated display desktops",
  },
  office_tower: {
    id: "office_tower",
    label: "Office & Everyday Towers",
    short: "Office Tower",
    device_type: "desktop",
    desc: "Quiet home-office and general productivity desktop towers",
  },
  gaming_laptop: {
    id: "gaming_laptop",
    label: "Gaming Laptops",
    short: "Gaming Laptop",
    device_type: "laptop",
    desc: "RTX 50-series portable rigs from 14\" OLED to 16\" desktop replacements",
  },
  macbook: {
    id: "macbook",
    label: "MacBooks",
    short: "MacBook",
    device_type: "laptop",
    desc: "MacBook Pro, MacBook Air & MacBook Neo on Apple Silicon",
  },
  creator_business: {
    id: "creator_business",
    label: "Business & Creator",
    short: "Business",
    device_type: "laptop",
    desc: "ThinkPad & EliteBook machines built for durability and all-day work",
  },
  ultrabook: {
    id: "ultrabook",
    label: "Ultrabooks & 2-in-1",
    short: "Ultrabook",
    device_type: "laptop",
    desc: "Thin-and-light OLED & Copilot+ laptops for travel and battery life",
  },
};

export const CATEGORY_ORDER = [
  "gaming_tower",
  "workstation",
  "mini_pc",
  "all_in_one",
  "office_tower",
  "gaming_laptop",
  "macbook",
  "creator_business",
  "ultrabook",
];

export const WEIGHT_PRESETS = {
  balanced: {
    id: "balanced",
    label: "Balanced All-Rounder",
    weights: { gaming: 30, work: 30, value: 25, flex: 15 },
  },
  gaming: {
    id: "gaming",
    label: "4K / High-FPS Gaming",
    weights: { gaming: 55, work: 15, value: 20, flex: 10 },
  },
  creator: {
    id: "creator",
    label: "Creator, Dev & AI",
    weights: { gaming: 20, work: 50, value: 15, flex: 15 },
  },
  value: {
    id: "value",
    label: "Best Deal / Value",
    weights: { gaming: 20, work: 20, value: 50, flex: 10 },
  },
  upgrade: {
    id: "upgrade",
    label: "Upgradeable / Spec Quality",
    weights: { gaming: 20, work: 25, value: 15, flex: 40 },
  },
};

export const VERIFICATION_META = {
  "browser-live": {
    label: "Live Verified",
    short: "Live",
    tone: "live",
    desc: "Price & stock directly verified on the live retailer product page.",
  },
  "retailer-html": {
    label: "Direct Feed",
    short: "Direct",
    tone: "live",
    desc: "Fetched directly from retailer structured product data via daily GitHub Actions.",
  },
  "retailer-api": {
    label: "Retailer API",
    short: "API",
    tone: "live",
    desc: "Queried directly from the retailer's official Products API.",
  },
  "search-index": {
    label: "Merchant Index",
    short: "Indexed",
    tone: "indexed",
    desc: "Verified from live merchant search metadata (store gates automated cloud bots).",
  },
  unverified: {
    label: "Pending",
    short: "Pending",
    tone: "muted",
    desc: "Awaiting next daily verification cycle.",
  },
};
