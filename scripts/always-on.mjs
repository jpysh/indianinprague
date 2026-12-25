// The bags that are always for sale here -> the item shape build-shop.mjs renders.
//
// Kept out of data/catalog.json for the same reason as Govinda: sync-vinted.mjs rewrites that
// file wholesale. `replaces` is every Vinted listing of the same prints; callers drop those, so
// a print has one card. Reads the raw catalogue and archive only to add up favourites.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const read = (root, f, fallback) => {
  const p = path.join(root, f);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : fallback;
};

export function alwaysOn(root) {
  const cfg = read(root, "data/always-on.json", { bags: [] });
  const listed = [
    ...read(root, "data/catalog.json", { items: [] }).items,
    ...read(root, "data/archive.json", { items: [] }).items,
  ];
  const likes = new Map(listed.map((i) => [String(i.id), i.favourites || 0]));
  const items = cfg.bags.map((b) => ({
    id: `tote-${b.slug}`,
    vendor: "Guldaar",
    alwaysOn: true,
    title: `${b.name} Quilted Cotton Tote Bag`,
    description: `${b.line} ${cfg.description}`,
    // Same euro-in-both-fields convention as vendor-items.mjs: data-price filters on it.
    priceEur: cfg.priceEur,
    priceCzk: cfg.priceEur,
    brand: "",
    category: "Tote Bags",
    subcategory: "",
    condition: { en: "New without tags" },
    color: { en: b.color },
    size: "", sizeGroup: "",
    favourites: b.vinted.reduce((n, id) => n + (likes.get(id) || 0), 0),
    reserved: false,
    sold: false,
    inStock: b.inStock !== false,
    photo: b.photos[0],
    photos: b.photos,
  })).sort((a, b) => b.favourites - a.favourites);
  return { items, replaces: new Set(cfg.bags.flatMap((b) => b.vinted)) };
}

// Any other tote from Vinted, sold ones included, sits on the tote shelf and not in Fashion
// (owner, 25 Dec 2026). Its stored category stays "Fashion": the sync owns that field.
export const onToteShelf = (i) =>
  i.category === "Tote Bags" ||
  (i.category === "Fashion" && !i.vendor && (i.vintedCategory === "Women Tote bags" || /\btote\b/i.test(i.title || "")));
