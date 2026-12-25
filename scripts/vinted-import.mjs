#!/usr/bin/env node
// Saves what scripts/vinted-capture.js read in the browser to .vinted-capture.json, which
// sync-vinted.mjs turns into the catalogue.
//
//   node scripts/vinted-import.mjs <file the browser tool saved its result to>
//
// Prints the ids of new listings whose item page still has to be read with details([...]).
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, ".vinted-capture.json");
const read = (f) => readFile(f, "utf8").then(JSON.parse).catch(() => ({}));

// The tool saves [{type, text}, ...], where one text is the page's string as a JSON literal
// followed by a note about where it came from.
export function unwrap(file) {
  for (const part of JSON.parse(file)) {
    const literal = /^"(?:[^"\\]|\\.)*"/.exec(part.text || "")?.[0];
    if (!literal) continue;
    const got = JSON.parse(JSON.parse(literal));
    if (got.vintedCapture === 1) return got;
  }
  throw new Error("no closet capture in that file");
}

// Merges one answer into .vinted-capture.json; returns the listings whose item page is unread.
export async function save(got) {
  const all = await read(OUT);
  if (got.items) Object.assign(all, { items: got.items, total: got.total, user: got.user, closetAt: got.at });
  if (got.details) all.details = { ...all.details, ...got.details };
  if (got.sold) all.sold = got.sold;
  await writeFile(OUT + ".part", JSON.stringify(all));
  await rename(OUT + ".part", OUT);

  const cache = await read(path.join(ROOT, "data", "enrich-cache.json"));
  console.log(`closet: ${all.items?.length ?? 0} of ${all.total ?? "?"} listings, read ${all.closetAt}`);
  return (all.items || []).map((i) => String(i.id)).filter((id) => !cache[id]?.crumbs?.length && !all.details?.[id]);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const got = unwrap(await readFile(process.argv[2], "utf8"));
  const need = await save(got);
  if (got.sold) console.log(`sold pages: ${Object.keys(got.sold).length}, still online: ${Object.values(got.sold).filter((s) => s.photos).length}${got.error ? `, stopped by: ${got.error}` : ""}`);
  console.log(need.length ? `item pages still to read:\n${JSON.stringify(need)}` : "every listing's item page is read");
}
