#!/usr/bin/env node
// Pull the Vinted closet into data/catalog.json — the product master for this site.
//
// Why a build-time snapshot rather than a live call from the page: Vinted sits behind
// DataDome, and any request made from a visitor's browser (or from nginx on their behalf)
// would eventually be challenged or blocked. A visitor would then see an empty shop. So
// the network call happens here, on this machine, at publish time, and the site itself
// only ever reads a JSON file that is already on disk. Vinted can rate-limit us and the
// site stays up serving the last good snapshot.
//
// Two endpoints, because neither one alone is enough:
//
//   /api/v2/wardrobe/<user>/items  — the whole closet as JSON: title, price, size, brand,
//                                    condition, every photo URL, favourite count. Fast,
//                                    96 items per page. But NO description and NO category.
//   /items/<id>-<slug>  (HTML)     — carries a schema.org Product in a <script type=
//                                    "application/ld+json">, which does have description,
//                                    category and colour. The JSON twin of this
//                                    (/api/v2/items/<id>) is blocked; the HTML is not.
//
// Neither is fetched from here any more (25 Dec 2026). Vinted answers Node with a robot check,
// so scripts/vinted-capture.js reads both in Claude's browser and scripts/vinted-import.mjs
// saves the result as .vinted-capture.json, which is all this script reads. Item pages are
// read ONCE per listing and cached in enrich-cache.json. Photos still download from here:
// they come from Vinted's image host, which answers normally.
//
// NO CAPTURE, NO CHANGE. A missing, old, partial, empty or suddenly halved closet leaves the
// catalogue exactly as it was and exits 0, so the rest of the site still publishes. Holiday
// mode answers with an empty closet, and on 15 Dec 2026 that marked all 183 pieces sold.
//
//   node scripts/sync-vinted.mjs
//
// Run it before build-images.mjs, which turns the photos this downloads into the
// responsive variants the markup actually serves.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const IMG_DIR = path.join(ROOT, "images");

const USER_ID = "3166447071";
const CAPTURE = path.join(ROOT, ".vinted-capture.json");
const HOST = "https://www.vinted.cz";

// Vinted mirrors every listing across its national storefronts — vinted.es/items/<id>
// serves the same item as vinted.cz/items/<id>. Storing all three now means the Spanish
// shop is a template change later, not a re-sync.
const STOREFRONTS = {
  cz: "https://www.vinted.cz",
  es: "https://www.vinted.es",
  com: "https://www.vinted.com",
  uk: "https://www.vinted.co.uk",
};

// A capture older than this describes yesterday's closet.
const MAX_AGE_H = 20;

async function readJson(file, fallback) {
  const p = path.join(DATA_DIR, file);
  if (!existsSync(p)) return fallback;
  return JSON.parse(await readFile(p, "utf8"));
}

async function writeJson(file, value) {
  await writeFile(path.join(DATA_DIR, file), JSON.stringify(value, null, 2) + "\n");
}

/* ---------------------------------------------------------------- capture ---- */

// Why this capture must not be applied, or "" when it is good.
function refuse(capture, previousCount, now = Date.now()) {
  if (!capture?.items) return "no closet capture on disk";
  const hours = (now - Date.parse(capture.closetAt)) / 36e5;
  if (!(hours < MAX_AGE_H)) return `the last closet capture is ${Math.round(hours)} hours old`;
  if (capture.items.length !== capture.total) return `partial capture: ${capture.items.length} of ${capture.total} listings`;
  const live = capture.items.filter((i) => !i.is_hidden && !i.is_draft && !i.is_closed).length;
  if (!live) return "the closet is empty (holiday mode?)";
  if (live < previousCount / 2) return `the closet fell from ${previousCount} listings to ${live}`;
  return "";
}

// The schema.org Product, breadcrumbs and condition of one item page. `html` is the handful of
// fragments vinted-capture.js kept, not the whole page.
function parseDetail(html) {
  const blocks = html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g);
  // ld.category is a flattened two-level string that drops every level in between. The full
  // path is what the site's taxonomy is built from, and Vinted renders it as markup only.
  const out = { description: "", vintedCategory: "", colorRaw: "", crumbs: [], condition: "" };
  for (const [, raw] of blocks) {
    try {
      const ld = JSON.parse(raw);
      if (ld["@type"] === "Product") {
        out.description = (ld.description || "").trim();
        out.vintedCategory = ld.category || "";
        out.colorRaw = ld.color || "";
      }
    } catch {
      // A malformed block is not worth aborting a run over.
    }
  }
  out.crumbs = crumbs(html);
  out.condition = condition(html);
  return out;
}

// Vinted's own Czech word for an attribute, learnt from listings read while the Czech page was
// still fetched separately. Conditions and colours are a short fixed list, so a new listing
// nearly always finds its words here; when it does not, the site falls back to English.
function czechWords(cache) {
  const words = { condition: {}, colorRaw: {} };
  for (const d of Object.values(cache)) {
    for (const k of Object.keys(words)) if (d[k] && d.cs?.[k] && d.cs[k] !== d[k]) words[k][d[k]] = d.cs[k];
  }
  return words;
}

// The condition, e.g. "Very good", "New without tags".
//
// Anchored on itemProp="status" — the wrapper carries data-testid="item-attributes-status"
// but so does the "Condition" LABEL that precedes the value, and the gap between them runs
// to a few hundred characters. itemProp sits on the value's own node, so it cannot pick up
// the label by accident. Class names are hashed per Vinted build and are not used.
function condition(html) {
  const m = html.match(/itemProp="status"[\s\S]{0,300}?<span[^>]*>([^<]*)/);
  return m ? m[1].trim() : "";
}

// The breadcrumb trail as rendered. Anchored on data-testid="breadcrumb" rather than the
// class names, which are hashed per build (Breadcrumbs-module-scss-module__mDt9qq__) and
// would break on any Vinted deploy.
//
// The final crumb is a brand-within-category link ("Handmade Beauty Náhrdelníky", href
// .../brand/7294168-...) — a filter, not a level of the tree — so it is dropped. Its href
// is what identifies it; the label alone is indistinguishable from a real category.
function crumbs(html) {
  const out = [];
  for (const m of html.matchAll(
    /<a\s+href="([^"]*)"[^>]*data-testid="breadcrumb"[^>]*>[\s\S]*?<span[^>]*itemProp="title"[^>]*>([^<]*)<\/span>/g
  )) {
    const href = m[1];
    const name = m[2].replace(/&amp;/g, "&").trim();
    if (!name || href.includes("/brand/")) continue;
    // /catalog/1187-doplnky?referrer=… — the numeric id is stable, the slug is localised.
    const id = Number(href.match(/\/catalog\/(\d+)-/)?.[1]) || null;
    out.push({ id, name });
  }
  return out;
}

/* ----------------------------------------------------------------- seller ---- */

// The seller's own feedback, for the trust strip on the homepage.
//
// `feedback_reputation` is a 0–1 float, NOT a star rating: 1 means every review is
// positive. Multiplying by 5 is the same arithmetic Vinted's own profile page does.
function sellerFrom(u) {
  const count = Number(u.feedback_count) || 0;
  if (!count || u.hide_feedback) return null;
  return {
    fetched: new Date().toISOString(),
    rating: Math.round(Number(u.feedback_reputation) * 50) / 10,
    count,
    positive: Number(u.positive_feedback_count) || 0,
    neutral: Number(u.neutral_feedback_count) || 0,
    negative: Number(u.negative_feedback_count) || 0,
    followers: Number(u.followers_count) || 0,
    // Sales Vinted itself counts, which is a larger and truer number than archive.json:
    // it includes everything sold before this pipeline existed.
    soldTotal: Number(u.given_item_count) || 0,
    feedbackUrl: `${HOST}/member/${USER_ID}?tab=feedback`,
  };
}

async function downloadPhoto(url, dest) {
  if (existsSync(dest)) return false;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`photo HTTP ${res.status} for ${url}`);
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return true;
}

// Every photo of a listing, main one first, as vinted-<id>-<n>.jpg. The index keeps them
// ordered and stable between runs. A photo that fails is left out today and tried again
// tomorrow; it must not cost the run.
//
// full_size_url where there is one: `url` is Vinted's "f800" rendition, which caps the LONG
// edge at 800. Sold pages offer only that. It arrives as WebP; ImageMagick goes by content,
// not by the .jpg in the name.
async function savePhotos(id, photos) {
  const ordered = photos.filter((p) => !p.is_hidden).sort((a, b) => (b.is_main ? 1 : 0) - (a.is_main ? 1 : 0));
  const paths = [];
  let fresh = 0;
  for (const [n, p] of ordered.entries()) {
    const file = `vinted-${id}-${n + 1}.jpg`;
    try {
      if (await downloadPhoto(p.full_size_url || p.url, path.join(IMG_DIR, file))) fresh++;
      paths.push(`images/${file}`);
    } catch (err) {
      console.warn(`  ⚠ ${file}: ${err.message} - will retry next run`);
    }
  }
  return { paths, fresh };
}

/* --------------------------------------------------------------- currency ---- */

// The site quotes EUR first for the cross-EU audience and Kč second for the local one.
// Neither is a checkout price — Vinted converts at its own rate when the buyer pays — so
// the ECB daily reference rate is the right choice: it is the neutral published figure,
// it is free, and it needs no key. Last good value is cached so a network blip or a
// weekend (the ECB does not publish daily) never blocks a build.
async function fxRate(cached) {
  try {
    const res = await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const m = /currency=['"]CZK['"]\s+rate=['"]([\d.]+)['"]/.exec(await res.text());
    if (!m) throw new Error("no CZK rate in ECB feed");
    const rate = { czkPerEur: Number(m[1]), fetched: new Date().toISOString().slice(0, 10), source: "ECB" };
    console.log(`  ECB rate: 1 EUR = ${rate.czkPerEur} CZK`);
    return rate;
  } catch (err) {
    if (!cached) throw new Error(`no FX rate available and none cached: ${err.message}`);
    console.warn(`  ECB fetch failed (${err.message}) — reusing cached rate from ${cached.fetched}`);
    return cached;
  }
}

/* --------------------------------------------------------------- taxonomy ---- */

// Vinted is fetched with Accept-Language: en-GB — the same toggle a person flips in its
// header — so conditions, colours and categories already arrive in English and nothing
// Czech is stored. This map is therefore no longer a translation: it exists to force
// BRITISH spellings on the handful of words where Vinted ships American ones
// ("Multicolor" -> "Multicolour"). An unmapped value passes through unchanged.
function translate(map, value) {
  if (!value) return "";
  return map[value] || value;
}

// Vinted sends a compound size, "L / 40 / 12" — UK letter, EU number, US number. Nobody
// filters a shop by "L / 40 / 12", so the letter is split off and mapped. Items with no
// size at all (books, decor, most jewellery — two thirds of this closet) get an empty
// string, and the shop hides its size control on pages where nothing has one.
function sizeGroup(raw, map) {
  if (!raw) return "";
  const head = raw.split("/")[0].trim();
  if (map[head]) return map[head];
  // Only a garment size earns a place in the size filter. Vinted reuses the size field for
  // physical dimensions on non-clothing — a pendant came through as "30–38 mm" — and that
  // would appear in the dropdown as if it were something to wear.
  return /^(XX?S|S|M|L|XX?L|\d{1,2})$/i.test(head) ? head.toUpperCase() : "";
}

// Category comes back as a Czech breadcrumb string ("Bydlení Pekáče", "Ženy Šaty").
// Matching on longest prefix means one rule covers a whole branch of Vinted's tree, so
// the mapping stays small as the catalog grows.
// The same shape ld.category has — top level plus leaf, "Women Necklaces" — rebuilt from
// the breadcrumbs. Needed because a small number of item pages come back without the
// Product JSON-LD block at all (2 of 141 on 21 Aug 2026, neither reserved nor sold, and
// both fine on a retry). The breadcrumbs are rendered server-side and were present on
// both, so they are the more reliable of the two and are used as the fallback rather than
// letting the item drop to Uncategorised.
function flatten(crumbs) {
  if (!crumbs?.length) return "";
  return crumbs.length === 1 ? crumbs[0].name : `${crumbs[0].name} ${crumbs[crumbs.length - 1].name}`;
}

function categorise(vintedCategory, rules) {
  let best = null;
  for (const [prefix, category] of Object.entries(rules)) {
    if (vintedCategory.startsWith(prefix) && (!best || prefix.length > best[0].length)) {
      best = [prefix, category];
    }
  }
  return best ? best[1] : "Uncategorised";
}

/* -------------------------------------------------------------------- csv ---- */

// A spreadsheet of the whole closet, live and sold, written on every sync. Useful for the
// things a web page is bad at — reviewing prices across a category, spotting what has sat
// unsold for months, and preparing a bulk upload for the next marketplace.
//
// Excel and Numbers both assume the platform's 8-bit encoding unless told otherwise, and
// this data is full of Czech diacritics and em dashes, so the file opens with a BOM.
async function writeCsv(live, sold) {
  const cols = [
    "id", "status", "title", "category", "brand", "price_czk", "price_eur", "condition",
    "size", "colour", "favourites", "photos", "sold_at", "vinted_category", "url",
  ];
  const cell = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const row = (i, status) => [
    i.id, status, i.title, i.category, i.brand, i.priceCzk, i.priceEur, i.condition?.en,
    i.sizeGroup || i.size, i.color?.en, i.favourites, (i.photos || []).length,
    i.soldAt || "", i.vintedCategory, i.urls?.cz || "",
  ].map(cell).join(",");

  const lines = [cols.join(","), ...live.map((i) => row(i, i.reserved ? "reserved" : "available")),
    ...sold.map((i) => row(i, "sold"))];
  await writeFile(path.join(DATA_DIR, "catalog.csv"), "﻿" + lines.join("\n") + "\n");
}

/* ------------------------------------------------------------------- main ---- */

async function main() {
  await mkdir(DATA_DIR, { recursive: true });

  const taxonomy = await readJson("taxonomy.json", null);
  if (!taxonomy) throw new Error("data/taxonomy.json is missing — it maps Vinted's Czech categories onto yours");
  const overrides = await readJson("overrides.json", {});
  const previous = await readJson("catalog.json", { items: [] });
  const archive = await readJson("archive.json", { items: [] });

  // What has already been enriched, so a rerun does not refetch 500 item pages. Two
  // sources: the last published catalog, and the checkpoint file written mid-run, which
  // is what makes an interrupted cold run resumable.
  const enrichCache = await readJson("enrich-cache.json", {});
  for (const i of previous.items) {
    if (!i.needsEnrich && !(i.id in enrichCache)) {
      enrichCache[i.id] = {
        description: i.description,
        vintedCategory: i.vintedCategory,
        colorRaw: i.color?.en || "",
      };
    }
  }
  const cache = new Map(Object.entries(enrichCache));
  const capture = await readFile(CAPTURE, "utf8").then(JSON.parse).catch(() => null);

  // Photos of pieces that had already sold (vinted-capture.js, soldStart). Only ever adds.
  let soldPhotos = 0;
  for (const item of archive.items) {
    const page = capture?.sold?.[item.id];
    if (!page?.photos || page.photos.length <= (item.photos || []).length) continue;
    const { paths, fresh } = await savePhotos(item.id, page.photos);
    if (paths.length > (item.photos || []).length) { item.photos = paths; item.photo = paths[0]; }
    soldPhotos += fresh;
  }
  if (soldPhotos) {
    await writeJson("archive.json", { items: archive.items });
    console.log(`${soldPhotos} photos added to sold pieces`);
  }

  const why = refuse(capture, previous.items.length);
  if (why) {
    console.warn(`⚠ Vinted not updated: ${why}. Keeping the catalogue of ${previous.syncedAt}.`);
    return;
  }
  const raw = capture.items;
  const words = czechWords(enrichCache);

  const seller = sellerFrom(capture.user || {});
  if (seller) {
    await writeJson("seller.json", seller);
    console.log(`  ${seller.rating.toFixed(1)}★ from ${seller.count} reviews`);
  }

  console.log("fetching FX rate…");
  const rate = await fxRate(await readJson("fxrate.json", null));

  const items = [];
  let enriched = 0;
  let photos = 0;

  for (const r of raw) {
    const id = String(r.id);
    // is_hidden covers drafts and items the seller has pulled from view; they are still
    // returned by the wardrobe endpoint but must not appear in the shop.
    if (r.is_hidden || r.is_draft || r.is_closed) continue;

    const hit = cache.get(id);
    let detail = hit?.crumbs?.length ? hit : null;
    let needsEnrich = false;
    if (!detail && capture.details?.[id]) {
      detail = parseDetail(capture.details[id]);
      const cs = { condition: words.condition[detail.condition], colorRaw: words.colorRaw[detail.colorRaw] };
      if (cs.condition || cs.colorRaw) detail.cs = cs;
      if (detail.crumbs.length) enrichCache[id] = detail;
      enriched++;
    }
    if (!detail) {
      // The closet alone is enough to show the piece; the next capture reads its page.
      console.warn(`  ⚠ ${id} has no item page yet - will retry next run`);
      detail = { description: "", vintedCategory: "", colorRaw: "", crumbs: [], condition: "" };
      needsEnrich = true;
    }

    const { paths: photoPaths, fresh } = await savePhotos(id, r.photos || []);
    photos += fresh;

    const priceCzk = Number(r.price.amount);
    const category =
      overrides[id]?.category ||
      categorise(detail.vintedCategory || flatten(detail.crumbs), taxonomy.categories);

    items.push({
      id,
      title: r.title,
      priceCzk,
      priceEur: Math.round(priceCzk / rate.czkPerEur),
      brand: r.brand || "",
      size: r.size || "",
      sizeGroup: sizeGroup(r.size, taxonomy.sizes),
      // English goes through the taxonomy maps, which force Vinted's wording onto this
      // site's wording. Czech does NOT: it is Vinted's own Czech, already correct for a
      // Czech reader, and mapping it would only introduce a second vocabulary to maintain.
      // The key is absent when Czech is unknown or Vinted answered in English — an absent
      // key is what the translation layer reads as "fall back to English".
      condition: {
        en: translate(taxonomy.conditions, detail.condition),
        ...(detail.cs?.condition && detail.cs.condition !== detail.condition ? { cs: detail.cs.condition } : {}),
      },
      color: {
        en: translate(taxonomy.colors, detail.colorRaw),
        ...(detail.cs?.colorRaw && detail.cs.colorRaw !== detail.colorRaw ? { cs: detail.cs.colorRaw } : {}),
      },
      category,
      vintedCategory: detail.vintedCategory,
      // Full path from the item page's breadcrumbs, in English:
      // ["Women","Accessories","Jewellery","Necklaces"].
      crumbs: detail.crumbs || [],
      description: detail.description,
      photo: photoPaths[0] || null,
      photos: photoPaths,
      favourites: r.favourite_count || 0,
      reserved: !!r.is_reserved,
      sold: false,
      ...(needsEnrich ? { needsEnrich: true } : {}),
      featured: !!overrides[id]?.featured,
      hidden: !!overrides[id]?.hidden,
      urls: Object.fromEntries(Object.entries(STOREFRONTS).map(([k, base]) => [k, base + r.path])),
    });
  }

  // Anything that was in the last snapshot and is not in this one has left the closet —
  // sold, almost always. It drops out of the shop but is kept, because "what sells" is
  // the only inventory history this setup will ever have.
  const liveIds = new Set(items.map((i) => i.id));
  // An item that dropped out for a day and was relisted is not sold. Left in the archive it
  // rendered twice on its shelf and failed the duplicate-id guard (30 Oct 2026).
  archive.items = archive.items.filter((i) => !liveIds.has(i.id));
  const knownArchived = new Set(archive.items.map((i) => i.id));
  const soldAt = new Date().toISOString().slice(0, 10);
  let newlySold = 0;
  for (const old of previous.items) {
    if (!liveIds.has(old.id) && !knownArchived.has(old.id)) {
      // Keep everything, the outbound urls included (27 Aug 2026). They used to be
      // stripped here, on the same stale measurement that cost the sold cards their prices:
      // a sold listing was believed to 307 to a stripped page. It does not. Checked with no
      // session at all, /items/<id> answers 200 and redirects to the item's own slug URL,
      // photographs and description intact.
      archive.items.push({ ...old, sold: true, soldAt });
      newlySold++;
    }
  }

  items.sort((a, b) => Number(b.id) - Number(a.id)); // newest listing first

  await writeJson("catalog.json", { syncedAt: new Date().toISOString(), rate, count: items.length, items });
  await writeJson("archive.json", { items: archive.items });
  await writeJson("fxrate.json", rate);
  await writeJson("enrich-cache.json", enrichCache);

  const unmapped = items.filter((i) => i.category === "Uncategorised");
  const byCategory = {};
  for (const i of items) byCategory[i.category] = (byCategory[i.category] || 0) + 1;

  await writeCsv(items, archive.items);

  console.log(`\n${items.length} live items, ${enriched} enriched, ${photos} photos downloaded`);
  if (newlySold) console.log(`${newlySold} item(s) left the closet since last sync -> sold`);
  console.log(`${archive.items.length} sold item(s) total`);
  console.log(Object.entries(byCategory).map(([k, v]) => `  ${k}: ${v}`).join("\n"));

  // The maintenance model: you never categorise 500 items, you categorise the handful
  // whose Vinted branch is not in the rules yet, and each rule you add covers the branch
  // from then on.
  if (unmapped.length) {
    console.log(`\n⚠ ${unmapped.length} item(s) need a rule in data/taxonomy.json:`);
    const branches = [...new Set(unmapped.map((i) => i.vintedCategory || "(no category)"))];
    for (const b of branches.sort()) console.log(`   "${b}"`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
