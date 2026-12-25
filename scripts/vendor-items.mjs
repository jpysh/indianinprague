// Vendor listings -> the item shape build-shop.mjs already renders.
//
// Kept OUT of data/catalog.json deliberately. That file is regenerated wholesale by
// sync-vinted.mjs, so anything merged into it is destroyed on the next sync. The two
// vendors stay separate all the way to the page, and only the grid sees them together.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const CSV = "vendors/govinda/data/listings.csv";
// Govinda's export carries HTML entities (&quot;, &#039;) that the page escaping then showed
// as text: "Telle Qu&#039;Elle Est" on a live card until 30 Oct 2026 (issue 89).
export const unentity = (s) => (s || "").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&");
const OVERRIDES = "vendors/govinda/data/overrides.json";

// Enough CSV for a file this pipeline writes itself: quoted fields with embedded commas
// and doubled quotes, which is all build-listings.mjs ever emits.
//
// Exported because build-listings.mjs reads its own previous output now, to carry retired
// rows forward. One parser, so the reader and the writer cannot disagree about quoting.
export function rows(text) {
  const out = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n") { row.push(cur); out.push(row); row = []; cur = ""; }
    else if (ch !== "\r") cur += ch;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}

export function vendorItems(root) {
  const file = path.join(root, CSV);
  if (!existsSync(file)) return [];
  // Your decisions, keyed by SKU. sold is the one the vendor cannot tell us: their stock
  // level says whether THEY have it, never whether we have promised it to someone.
  const ovFile = path.join(root, OVERRIDES);
  const overrides = existsSync(ovFile) ? JSON.parse(readFileSync(ovFile, "utf8")) : {};
  const [head, ...body] = rows(readFileSync(file, "utf8").replace(/^﻿/, ""));
  const col = Object.fromEntries(head.map((h, i) => [h, i]));

  // A GOVINDA PRODUCT WITHOUT A PHOTOGRAPH IS NOT PUBLISHED (25 Aug 2026).
  //
  // The weekly scrape can return a product hours before its photograph has been fetched and
  // composited — fetch-images.mjs and compose-images.mjs are separate steps, and a run that
  // stops between them would otherwise put a card with no picture on a shelf built entirely
  // out of full-bleed photographs. That card is worse than the product's absence: it is the
  // one thing on the page that looks broken.
  //
  // The test is the LEAD image, and it is satisfied by EITHER the scrape original or the
  // derivative built from it. The original alone was wrong (27 Aug 2026): the originals live
  // in vendors/govinda/images/, which .gitignore excludes as disposable, so the test passed
  // on this Mac and failed on every one of 1,465 rows inside Workers Builds — which has the
  // commit and nothing else. That silently emptied the vendor shelves there, build-shop.mjs
  // then deleted the now-empty category pages, and the links into them took the deploy down.
  //
  // The derivative is the honest test anyway: images/derived/ is what a card actually loads,
  // and it is committed. If neither exists there is genuinely nothing to show, which is the
  // arrival case this guard was written for — the row returns on the next run, once the
  // picture exists. It was never meant to cull anything already published.
  const hasLeadImage = (r) => {
    const sku = r[col.sku];
    // Their shop answers "no photo" with a stock "No image available" picture, named
    // cs-default-…: not a photograph (3 books carried it until 25 Dec 2026).
    const lead = r[col.images].split(" | ").filter(Boolean)[0];
    const first = lead && !/\/img\/p\/[a-z]{2}-default-/.test(lead);
    return first && (
      existsSync(path.join(root, "vendors/govinda/images", `govinda-${sku}-1.jpg`)) ||
      existsSync(path.join(root, "images/derived", `govinda-${sku}-1-400.webp`))
    );
  };

  // One card per SKU. The scrape lists a product once per shelf it sits on, so 13 SKUs came
  // through twice: same photo, slightly different titles, and the same element id on the
  // page, which broke anchors and the shop search. The last row wins, because the earlier
  // ones were the stray shelves (a poster filed under Women's clothing).
  const listed = body.filter((r) => r.length > 1 && r[col.list] === "yes" && hasLeadImage(r));
  const lastRow = new Map(listed.map((r) => [r[col.sku], r]));
  return listed
    .filter((r) => lastRow.get(r[col.sku]) === r)
    .map((r) => {
      const sku = r[col.sku];
      const photos = r[col.images]
        .split(" | ")
        .filter(Boolean)
        .map((_, n) => `images/govinda-${sku}-${n + 1}.jpg`);
      const o = overrides[sku] || {};
      // "lead": 2 promotes the second photo to the card. The vendor shoots the plain back
      // of a cushion cover first often enough that a blank pink square was the shop front
      // of ten listings. Kept here rather than in listings.csv because that file is
      // regenerated wholesale, and the filenames are index-derived so renumbering breaks.
      const lead = Number(o.lead);
      const ordered = photos[lead - 1]
        ? [photos[lead - 1], ...photos.filter((_, i) => i !== lead - 1)]
        : photos;
      return {
        id: `govinda-${sku}`,
        vendor: "Govinda",
        title: unentity(r[col.title]),
        description: unentity(r[col.description]),
        // Priced in euro only: this is retail stock, not a koruna listing converted for
        // display, and the CZK figure is the vendor's, not ours. data-price wants a number
        // for the range filter, so it carries the euro figure.
        // Number(x) || null turns a legitimate 0 into null, and card() renders a null
        // price as the word "Sold" — the convention borrowed from Vinted, where a sold
        // listing has its price stripped. Eighteen free e-books were therefore advertised
        // as sold. A blank cell is unknown; a zero is a price.
        priceEur: r[col.price_eur] === "" ? null : Number(r[col.price_eur]),
        priceCzk: r[col.price_eur] === "" ? null : Number(r[col.price_eur]),
        brand: r[col.brand],
        category: r[col.shelf],
        subcategory: r[col.subcategory],
        // New retail stock. It maps onto the existing condition filter rather than adding
        // a parallel control — "New with tags" is the value the closet already uses.
        condition: { en: "New with tags" },
        color: { en: "" },
        size: "", sizeGroup: "",
        favourites: 0,
        reserved: false,
        // A manual mark, and it outranks the vendor's stock level in one direction only:
        // restocking does not un-sell something we have already promised. Clearing it is a
        // decision, not a side effect of a sync.
        sold: !!o.sold,
        soldAt: o.sold || "",
        inStock: r[col.availability] === "in stock",
        // Govinda no longer sells it at all, as opposed to being temporarily out of stock.
        // The card cannot tell the difference and should not — both mean "not today" — but
        // the inventory dashboard can.
        retired: r[col.retired] === "yes",
        delivery: r[col.delivery],
        photo: ordered[0] || null,
        photos: ordered,
      };
    });
}
