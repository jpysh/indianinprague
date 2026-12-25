#!/usr/bin/env node
// Translate the full product descriptions that the detail sheet shows.
//
//   node scripts/translate-desc.mjs            # spend spare DeepL quota on what is missing or stale
//   node scripts/translate-desc.mjs --dry      # report the gap, call nothing, write nothing
//   node scripts/translate-desc.mjs --max 200000 --lang de,fr
//   node scripts/translate-desc.mjs --reserve 100000   # DeepL characters to leave on the keys
//   node scripts/translate-desc.mjs --export <dir> [--after N]
//     batch files for Claude: the queue beyond the N characters DeepL can still reach
//   node scripts/translate-desc.mjs --import <batch.json> <answer.json>
//     validate Claude's answer {id: text} and store it, all or nothing
//   node scripts/translate-desc.mjs --check    # offline self-test of the validation
//
// Order: always-on pieces, live Vinted, sold Vinted, Govinda. DeepL takes the front. Claude
// (owner decision, 25 Dec 2026) takes only what DeepL will not reach; its entries carry
// via: "claude-sonnet-5-6" and are kept until the English changes.
// Claude never translates Govinda (owner, 25 Dec 2026): DeepL or their Czech original, else English.
// Czech for Govinda pieces is their own original text, taken from translations.json.
//
// Before anything is sent, a DeepL text of the same English already held in
// data/i18n/<lang>.json (translate.mjs) is copied in, over a Claude text too: never pay twice.
//
// Source: wardrobe/desc/<id>.txt, written by build-shop.mjs (run that first).
// Store:  data/i18n/desc/<lang>.json  {id: {src: hash-of-English, text}}  — committed.
// Output: wardrobe/desc/<lang>/<id>.txt, which shop.js fetches on pages in that language.
//
// Kept apart from translate.mjs on purpose: the site-string store is keyed by page copy, and
// these texts appear on no page, so they would only be pruned as orphans there.
// Quota behaves as in translate.mjs: running out stops the run, exits 0, and the rest stay
// English-less (the sheet keeps the translated short text) until the next run.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { LANGS, CODES, ROOT, hash } from "./i18n.mjs";

const argv = process.argv.slice(2);
const flag = (n, d = null) => { const i = argv.indexOf(n); return i === -1 ? d : argv[i + 1]; };
const DRY = argv.includes("--dry");
const MAX = Number(flag("--max", Infinity));
const RESERVE = Number(flag("--reserve", 100000));
const ONLY = flag("--lang") ? flag("--lang").split(",") : CODES;
const BATCH_TEXTS = 40, BATCH_CHARS = 25000;
const VIA = "claude-sonnet-5-6";

const SRC = path.join(ROOT, "wardrobe/desc");
const STORE = path.join(ROOT, "data/i18n/desc");
const json = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d);
const KEEP = json(path.join(ROOT, "data/i18n/glossary.json")).keepInline ?? [];

const URLS = /(?:https?:\/\/|www\.)[^\s)]*[^\s).,;]/g;
// What a translation by Claude has to keep. "" when it passes. It cannot catch an added
// claim; the length bound is the only proxy for that.
const WORDS = {
  fr: "le la les des et est une pour avec du", de: "der die das und ist ein eine mit für von",
  it: "il la di e un una per con del che", es: "el la de y un una con para del que",
  pl: "i w z na do jest się oraz dla od", cs: "a v z na je se s pro ze k",
};
const count = (t, re) => (t.match(re) || []).length;
const sorted = (t, re) => (t.match(re) || []).sort().join(" ");
export function validate(en, out, lang) {
  if (typeof out !== "string" || !out.trim()) return "empty";
  en = clean("", en); // a few sold pieces carry entities in the English itself
  if (out.length < en.length * 0.6 || out.length > en.length * 1.9 + 20) return `length ${out.length} against ${en.length}`;
  if (out.includes("—") && !en.includes("—")) return "em dash";
  if (sorted(en, /\d+/g) !== sorted(out, /\d+/g)) return `numbers: ${sorted(en, /\d+/g)} / ${sorted(out, /\d+/g)}`;
  if (sorted(en, URLS) !== sorted(out, URLS)) return "URLs changed";
  for (const s of new Set(en.match(/\b(?:XXS|XS|XL|XXL|XXXL|[2-5]XL|S\/M|M\/L|L\/XL)\b/g) || []))
    if (!out.includes(s)) return `size ${s} lost`;
  for (const k of KEEP) if (en.includes(k) && !out.includes(k)) return `brand ${k} lost`;
  if (en.replace(/#\S+/g, "").trim().length < 20) return ""; // hashtags only: nothing to read
  const cyr = count(out, /\p{Script=Cyrillic}/gu);
  // Links and hashtags stay Latin whatever the language, so they are not counted.
  if (lang === "ru") return cyr > count(out.replace(URLS, "").replace(/#\S+/g, ""), /\p{Script=Latin}/gu) ? "" : "not Russian";
  if (cyr && !/\p{Script=Cyrillic}/u.test(en)) return "Cyrillic in a Latin-script language";
  if (out.length < 100) return out === en ? "left in English" : "";
  const words = out.toLowerCase().match(/\p{L}+/gu) || [];
  const hits = (list) => { const set = new Set(list.split(" ")); return words.filter((w) => set.has(w)).length; };
  return hits(WORDS[lang]) > hits("the and with of is this from your are it") ? "" : `does not read as ${lang}`;
}

// DeepL, sent a batch as HTML, can return entities (the sheet shows them as typed) and has
// translated the slugs inside URLs. Both are undone here, at no quota.
const ENTITY = { "&#x27;": "'", "&#39;": "'", "&quot;": '"', "&lt;": "<", "&gt;": ">", "&amp;": "&" };
export function clean(en, out) {
  const t = out.replace(/&(?:#x27|#39|quot|lt|gt|amp);/g, (m) => ENTITY[m]);
  const urls = en.match(URLS) || [];
  if ((t.match(URLS) || []).length !== urls.length) return t;
  let i = 0;
  return t.replace(URLS, () => urls[i++]);
}
const govinda = (id) => id.startsWith("govinda-");
const claudeRefusal = (id) => (govinda(id) ? "Govinda is never translated by Claude" : "");

// Owner, 25 Dec 2026: Claude translates nothing until the owner asks for it in so many words.
if ((argv.includes("--export") || argv.includes("--import")) && !argv.includes("--owner-asked")) {
  console.error("Claude translation is switched off (owner, 25 Dec 2026). Missing texts wait for DeepL.");
  process.exit(1);
}

if (argv.includes("--check")) {
  assert.ok(claudeRefusal("govinda-1"));
  assert.equal(claudeRefusal("10001568911"), "");
  const en = "Cotton kurta from Guldaar Bazaar, size XL, 110 cm long, soft and light. Wash at 30 degrees. It is comfortable and easy to wear every day.";
  const de = "Baumwoll-Kurta von Guldaar Bazaar, Größe XL, 110 cm lang, weich und leicht. Bei 30 Grad waschen. Sie ist bequem und im Alltag gut zu tragen.";
  assert.equal(validate(en, de, "de"), "");
  for (const bad of ["", en, de.replace("110", "100"), de.replace("XL", "L"), de.replace("Guldaar Bazaar", "Basar"), de + " —", de + " https://x.de"])
    assert.ok(validate(en, bad, "de"), "accepted: " + bad);
  assert.ok(validate(en, de, "ru"));
  assert.equal(clean("It's here: https://a.cz/items/1-shirt", "l&#x27;ici https://a.cz/articoli/1-camicia"), "l'ici https://a.cz/items/1-shirt");
  console.log("ok");
  process.exit(0);
}

mkdirSync(STORE, { recursive: true });
const english = new Map(readdirSync(SRC).filter((f) => f.endsWith(".txt")).sort()
  .map((f) => [f.slice(0, -4), readFileSync(path.join(SRC, f), "utf8")]));
const stores = new Map(CODES.map((l) => [l, json(path.join(STORE, l + ".json"), {})]));
const current = (lang, id) => stores.get(lang)[id]?.src === hash(english.get(id));
const put = (lang, id, text, via) => { stores.get(lang)[id] = { src: hash(english.get(id)), text: clean(english.get(id), text), ...(via && { via }) }; };
for (const [lang, have] of stores)
  for (const [id, e] of Object.entries(have)) if (e.via === VIA && govinda(id)) delete have[id];
for (const [lang, have] of stores)
  for (const [id, e] of Object.entries(have)) if (!e.via && english.has(id) && current(lang, id)) e.text = clean(english.get(id), e.text);

// Store first, then the files shop.js fetches: current entries only. Entries for ids not in
// today's build stay in the store, so a piece that returns is not paid for twice.
// Only the languages named, so two imports for different languages cannot overwrite each other.
function save(langs = CODES) {
  if (DRY) return;
  for (const lang of langs) {
    const have = stores.get(lang);
    writeFileSync(path.join(STORE, lang + ".json"), JSON.stringify(have) + "\n");
    const dir = path.join(SRC, lang);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const id of english.keys()) if (current(lang, id)) writeFileSync(path.join(dir, id + ".txt"), have[id].text);
  }
}

if (argv.includes("--import")) {
  const i = argv.indexOf("--import");
  const batch = json(argv[i + 1]), answer = json(argv[i + 2]);
  assert.ok(batch && answer && CODES.includes(batch.lang), "usage: --import <batch.json> <answer.json>");
  const bad = [];
  for (const [id, en] of Object.entries(batch.items)) {
    const why = claudeRefusal(id) || (english.get(id) !== en ? "English changed since the export" : validate(en, answer[id], batch.lang));
    if (why) bad.push(`${id}: ${why}`);
  }
  for (const id of Object.keys(answer)) if (!(id in batch.items)) bad.push(`${id}: not in the batch`);
  if (bad.length) { console.error(`${batch.lang}: rejected, nothing written\n  ${bad.join("\n  ")}`); process.exit(1); }
  for (const id of Object.keys(batch.items)) put(batch.lang, id, answer[id].trim(), VIA);
  save([batch.lang]);
  console.log(`${batch.lang}: ${Object.keys(batch.items).length} stored`);
  process.exit(0);
}

// Govinda is a Czech shop: its Czech is the original whose translation is our English.
// translations.json maps original -> English, so an exact match is proof it is the same text.
const tidy = (s) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const originals = new Map(Object.entries(json(path.join(ROOT, "vendors/govinda/data/translations.json"), {}))
  .filter(([cs]) => /[ěřůĚŘŮ]/.test(cs)).map(([cs, en]) => [tidy(en), tidy(cs)]));
for (const [id, en] of english)
  if (id.startsWith("govinda-") && !current("cs", id) && originals.has(tidy(en))) put("cs", id, originals.get(tidy(en)), "govinda-original");

const items = new Map(json(path.join(ROOT, "data/catalog.json")).items.map((x) => [String(x.id), x]));

// translate.mjs has often bought the full description of a Vinted piece already, live or since
// sold. Entries with `via` did not come from DeepL. The two hashes differ because the text here
// has its line breaks flattened, so the English is compared both ways.
const flat = (t) => t.replace(/\s+/g, " ").trim();
const pieces = new Map([...json(path.join(ROOT, "data/archive.json"), { items: [] }).items.map((x) => [String(x.id), x]), ...items]);
for (const lang of ONLY) {
  const bought = json(path.join(ROOT, `data/i18n/${lang}.json`), {}).entries ?? {};
  let n = 0;
  for (const [id, en] of english) {
    const raw = pieces.get(id)?.description, b = bought[`item.${id}.description`];
    if (!raw || !b || b.via || b.src !== hash(raw) || flat(raw) !== en) continue;
    if (current(lang, id) && stores.get(lang)[id].via !== VIA) continue;
    const text = clean(en, flat(b.text));
    if (validate(en, text, lang)) continue;
    put(lang, id, text);
    n++;
  }
  if (n) console.log(`${lang}: ${n} already bought from DeepL, reused`);
}

const rank = (id) => govinda(id) ? 3 : !/^\d+$/.test(id) ? 0 : items.has(id) && !items.get(id).sold ? 1 : 2;
const queue = ONLY.flatMap((lang) => [...english.keys()].filter((id) => !current(lang, id)).map((id) => ({ lang, id, rank: rank(id), n: english.get(id).length })))
  .sort((a, b) => a.rank - b.rank || ONLY.indexOf(a.lang) - ONLY.indexOf(b.lang));
for (const lang of ONLY) {
  const t = queue.filter((q) => q.lang === lang);
  console.log(`${lang}: ${t.length} to translate, ${t.reduce((n, q) => n + q.n, 0)} chars`);
}

// How much the keys can still give without touching the reserve. Unknown reads as nothing.
async function spare() {
  try {
    const { keyUsage } = await import("./deepl.mjs");
    return Math.max(0, (await keyUsage()).reduce((n, k) => n + (k.ok ? k.left : 0), 0) - RESERVE);
  } catch (e) { console.warn(`  DeepL unavailable: ${e.message}`); return 0; }
}

if (argv.includes("--export")) {
  // Beyond what DeepL reaches now plus one more month of quota.
  let reach = Number(flag("--after", NaN));
  if (Number.isNaN(reach)) reach = (await spare()) + 500000 - RESERVE;
  const out = flag("--export");
  mkdirSync(out, { recursive: true });
  let seen = 0;
  const tail = queue.filter((q) => (seen += q.n) > reach && !claudeRefusal(q.id));
  let files = 0;
  for (const lang of ONLY) {
    const t = tail.filter((q) => q.lang === lang);
    for (let i = 0; i < t.length;) {
      const part = {}; let n = 0;
      while (i < t.length && (!n || n + t[i].n <= 12000)) { n += t[i].n; part[t[i].id] = english.get(t[i++].id); }
      writeFileSync(path.join(out, `${lang}-${String(++files).padStart(3, "0")}.json`), JSON.stringify({ lang, items: part }, null, 1));
    }
  }
  console.log(`${tail.length} texts, ${tail.reduce((n, q) => n + q.n, 0)} chars for Claude in ${files} batches (DeepL reach ${reach})`);
  save();
  process.exit(0);
}

let spent = 0;
if (!DRY && queue.length) {
  const budget = Math.min(MAX, await spare());
  const { translate } = budget ? await import("./deepl.mjs") : {};
  for (let i = 0; i < queue.length;) {
    const { lang } = queue[i];
    const batch = []; let n = 0;
    while (i < queue.length && queue[i].lang === lang && batch.length < BATCH_TEXTS && n + queue[i].n <= BATCH_CHARS && spent + n + queue[i].n <= budget) { n += queue[i].n; batch.push(queue[i++].id); }
    if (!batch.length) break;
    try {
      const out = await translate(batch.map((id) => english.get(id)), { to: LANGS[lang].deepl });
      batch.forEach((id, k) => put(lang, id, out[k]));
      spent += n;
    } catch (e) { console.warn(`  ${lang}: ${e.message} — stopping, rest next run`); break; }
  }
}
save(ONLY);
console.log(DRY ? "dry run, nothing called" : `${spent} chars sent`);
