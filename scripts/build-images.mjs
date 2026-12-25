#!/usr/bin/env node
// Derive responsive, web-sized images from the originals in images/.
//
// The originals are straight off a camera — IMG_5564.JPG alone is 3.4 MB, and the page
// displays it in a box a few hundred pixels wide. This script writes a set of widths in
// both WebP and JPEG into images/derived/, which the markup consumes through <picture>
// with srcset, so a phone downloads roughly a hundredth of the original bytes.
//
// Idempotent: a derivative is only re-encoded when it is missing or older than its
// source, so re-running after adding one photo is cheap. Run it after adding or replacing
// anything in images/, then rebuild the container:
//
//   node scripts/build-images.mjs && docker compose up -d --build
//
// Uses ImageMagick (`magick`) and `cwebp`, both already on this host. Deliberately no npm
// dependencies — this project has no package.json and does not need one for five pages.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

const run = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "images");
const OUT_DIR = path.join(SRC_DIR, "derived");

// Widths chosen for how the images are actually laid out: the grid is 3-up on desktop
// (~400px per cell within the 1280px wrap), 2-up on tablet and 1-up on phones (~375px,
// ~750px at 2x DPR). 1600 covers the article's full-bleed use and 2x on a wide grid cell.
const WIDTHS = [400, 800, 1200, 1600];

// Product photos are only ever shown in a grid cell that tops out at 400 CSS pixels, so
// 400 (1x) and 800 (2x and better) are the whole useful range. Deriving the wider two as
// well was actively harmful rather than merely wasteful: the browser picks from srcset by
// device pixel ratio, so a DPR-3 phone computed 335px x 3 = 1005 and downloaded the 1200
// variant — 437 KB to fill a thumbnail, against 26 KB for the 400.
//
// The editorial photographs (IMG_*.JPG) keep all four: the article uses them full-bleed
// and the home page hero is 1600 wide.
const GRID_WIDTHS = [400, 800];
const isProductPhoto = (f) => /^(vinted|govinda)-/.test(f);

// Vendor originals live outside images/ and are gitignored — ~2,400 JPEGs at full size is
// not something to carry in git history. Only the derivatives ship, and they land in
// images/derived/ beside everything else, so the rest of the pipeline needs no special case.
const VENDOR_DIRS = [path.join(ROOT, "vendors", "govinda", "images")];

const QUALITY_JPEG = 80;
const QUALITY_WEBP = 78;

// Product photos are viewed at 400 CSS pixels in a grid, never full screen, so they carry
// a lower quality than the editorial photographs. Measured on the worst case in the closet
// (a fine white block print on black, over a patterned ground — about as incompressible as
// this catalog gets): 78 -> 72 costs nothing visible at thumbnail scale and takes the 800px
// variant from 216 KB to 190 KB.
//
// Worth recording what did NOT work, so nobody re-tries it: encoding WebP straight from the
// original rather than through the JPEG intermediate saved 0%, and dropping to q62 saved
// only a further 3% for a visible cost. These photographs are simply detailed.
const QUALITY_JPEG_GRID = 74;
const QUALITY_WEBP_GRID = 72;

const isSource = (f) => /\.(jpe?g)$/i.test(f);

// Photos after a listing's first are only seen in the detail sheet and its zoom viewer.
const EXTRA_WIDTH = 800;
const isExtra = (file, covers) => isProductPhoto(file) && !/-1\.jpe?g$/i.test(file) && !covers.has(`images/${file}`);

// A later photo that fronts a card or a category tile, so it needs the full set of sizes.
async function coverPhotos() {
  const json = async (f) => JSON.parse(await readFile(path.join(ROOT, f), "utf8"));
  const covers = new Set();
  for (const [sku, o] of Object.entries(await json("vendors/govinda/data/overrides.json"))) {
    if (o.lead) covers.add(`images/govinda-${sku}-${o.lead}.jpg`);
  }
  for (const pick of Object.values(await json("data/featured.json"))) if (pick?.photo) covers.add(pick.photo);
  return covers;
}

async function dimensions(file) {
  const { stdout } = await run("magick", ["identify", "-format", "%w %h", file]);
  const [w, h] = stdout.trim().split(/\s+/).map(Number);
  return { w, h };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  // [directory, filename] rather than filenames alone, because sources now come from more
  // than one place.
  const files = [
    ...(await readdir(SRC_DIR)).filter(isSource).map((f) => [SRC_DIR, f]),
    ...(await Promise.all(
      VENDOR_DIRS.map(async (d) =>
        existsSync(d) ? (await readdir(d)).filter(isSource).map((f) => [d, f]) : []),
    )).flat(),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  if (files.length === 0) {
    console.error("no source images found in images/");
    process.exit(1);
  }

  // Consumed by the HTML build step so the markup can emit correct width/height (which is
  // what stops the layout shifting as images arrive) without re-probing every file.
  //
  // It starts from the last one. A source that is not on this machine (vendor originals and
  // Vinted photos past the third are gitignored) keeps its entry, because its derivatives are
  // committed and are what ships.
  const before = JSON.parse(await readFile(path.join(OUT_DIR, "manifest.json"), "utf8").catch(() => "{}"));
  const manifest = {};
  for (const [key, entry] of Object.entries(before)) {
    if (existsSync(path.join(ROOT, entry.variants[0].webp))) manifest[key] = entry;
  }
  const covers = await coverPhotos();
  let encoded = 0;
  let skipped = 0;

  const one = async ([dir, file]) => {
    const src = path.join(dir, file);
    const key = `images/${file}`;
    const base = file.replace(/\.[^.]+$/, "");
    const extra = isExtra(file, covers);

    // A content token for the SOURCE, carried into every URL that points at its derivatives as
    // ?v= - the same device assets/*.css already uses. edge/_headers caches /images/derived/*
    // for a year as immutable, and vendor images are composited in place: the bytes behind
    // govinda-96-1.jpg changed twice while the URL stayed put, and returning visitors kept the
    // old picture (21 Aug 2026). One token per source, and it changes when the picture does.
    const token = createHash("sha1").update(await readFile(src)).digest("hex").slice(0, 8);

    // Same bytes, and every file it needs is there: nothing to do.
    const old = manifest[key];
    if (old?.v === token && old.variants.every((v) => v.jpg || extra) &&
        old.variants.every((v) => [v.jpg, v.webp].every((f) => !f || existsSync(path.join(ROOT, f))))) {
      skipped++;
      return;
    }

    const { w: srcW, h: srcH } = await dimensions(src);
    // Never upscale: a 400px-wide source gets only the 400 variant. Upscaling would cost
    // bytes and add nothing a browser could not do itself.
    const isGrid = isProductPhoto(file);
    const ladder = isGrid ? GRID_WIDTHS : WIDTHS;
    const widths = extra ? [Math.min(srcW, EXTRA_WIDTH)] : ladder.filter((w) => w <= srcW);
    if (widths.length === 0) widths.push(srcW);

    const variants = [];
    for (const w of widths) {
      const h = Math.round((srcH / srcW) * w);
      const jpg = path.join(OUT_DIR, `${base}-${w}.jpg`);
      const webp = path.join(OUT_DIR, `${base}-${w}.webp`);
      // -strip drops EXIF. That matters beyond file size: phone photos carry GPS
      // coordinates and camera serial numbers, and this is a personal site whose
      // author lives in the city being photographed.
      await run("magick", [
        src, "-auto-orient", "-strip",
        "-resize", `${w}x`,
        "-interlace", "Plane",
        "-sampling-factor", "4:2:0",
        "-quality", String(isGrid ? QUALITY_JPEG_GRID : QUALITY_JPEG),
        jpg,
      ]);
      await run("cwebp", ["-quiet", "-q", String(isGrid ? QUALITY_WEBP_GRID : QUALITY_WEBP), "-m", "6", jpg, "-o", webp]);
      encoded++;
      variants.push({ w, h, jpg: path.relative(ROOT, jpg), webp: path.relative(ROOT, webp) });
    }
    manifest[key] = { width: srcW, height: srcH, aspect: +(srcW / srcH).toFixed(4), v: token, variants };
    process.stdout.write(`${file} ${srcW}x${srcH} -> ${variants.map((v) => v.w).join(",")}\n`);
  };
  // Four at a time: a day's new photos are a few seconds, and the Mac stays usable.
  const queue = [...files];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await one(queue.shift()); }));

  // An extra photo ships as ONE file, the widest WebP. The rest go, so that every photo of
  // every piece fits in the 20,000 files a free Cloudflare deploy allows.
  let removed = 0;
  for (const [key, entry] of Object.entries(manifest)) {
    if (!isExtra(path.basename(key), covers)) continue;
    const { w, h, webp } = entry.variants.at(-1);
    for (const v of entry.variants) {
      for (const f of [v.jpg, v.webp]) {
        if (!f || f === webp) continue;
        await rm(path.join(ROOT, f), { force: true });
        removed++;
      }
    }
    entry.variants = [{ w, h, webp }];
  }

  await writeFile(
    path.join(OUT_DIR, "manifest.json"),
    JSON.stringify(Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n",
  );

  console.log(`\n${files.length} sources, ${encoded} encoded, ${skipped} already current, ${removed} surplus files removed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
