#!/usr/bin/env node
// The daily closet read, without Claude: runs scripts/vinted-capture.js from Node and saves the
// answer the way vinted-import.mjs does. publish.sh calls it before sync-vinted.mjs.
//
//   node scripts/vinted-fetch.mjs           # skipped when the closet was read in the last 12 hours
//   node scripts/vinted-fetch.mjs --force
//
// Vinted refused scripts with a robot check from 18 to 25 Dec 2026. On any refusal this stops at
// the first answer and exits 0, and the site keeps the last good closet. It never retries,
// never disguises itself and never tries to get past a check (owner rule).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { save } from "./vinted-import.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST = process.env.VINTED_HOST || "https://www.vinted.cz";
const MAX_DETAILS = 25; // new listings per run; the rest are read tomorrow

const last = await readFile(path.join(ROOT, ".vinted-capture.json"), "utf8").then(JSON.parse).catch(() => ({}));
const hours = (Date.now() - Date.parse(last.closetAt)) / 36e5;
if (hours < 12 && !process.argv.includes("--force")) {
  console.log(`closet already read ${hours.toFixed(1)} hours ago`);
  process.exit(0);
}

try {
  // The home page hands every visitor an anonymous session cookie; the closet needs it.
  const home = await fetch(HOST + "/", { signal: AbortSignal.timeout(30000) });
  if (!home.ok) throw new Error(`Vinted answered HTTP ${home.status} for the home page - stop here`);
  // Vinted clears each cookie before it sets it, so the same name comes twice: the last one counts.
  const jar = new Map(home.headers.getSetCookie().map((c) => c.split(";")[0].split(/=(.*)/s, 2)));
  const Cookie = [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");
  const visit = (url, o) => fetch(HOST + url, { headers: { ...o.headers, Cookie }, signal: AbortSignal.timeout(30000) });
  const source = await readFile(path.join(ROOT, "scripts/vinted-capture.js"), "utf8");
  const { closet, details } = new Function("fetch", source + "\nreturn { closet, details };")(visit);

  const need = await save(JSON.parse(await closet()));
  if (need.length) await save(JSON.parse(await details(need.slice(0, MAX_DETAILS))));
  if (need.length) console.log(`${Math.min(need.length, MAX_DETAILS)} of ${need.length} new item pages read`);
} catch (e) {
  console.warn(`⚠ Vinted not read by the script: ${e.message}`);
}
