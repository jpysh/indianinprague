// Run: node scripts/test/vinted-sync.test.mjs
// The rule that matters: a closet that looks wrong must never mark anything as sold.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { unwrap } from "../vinted-import.mjs";

const src = readFileSync("scripts/sync-vinted.mjs", "utf8");
const fn = src.slice(src.indexOf("function refuse("), src.indexOf("// The schema.org Product, breadcrumbs"));
const refuse = new Function(`const MAX_AGE_H = 20; ${fn}; return refuse;`)();

const now = Date.parse("2026-12-26T07:00:00Z");
const closet = (n, more = {}) => ({ items: Array.from({ length: n }, () => ({})), total: n, closetAt: "2026-12-26T06:00:00Z", ...more });
assert.equal(refuse(closet(166), 183, now), "", "a normal day is applied");
assert.equal(refuse(closet(5), 0, now), "", "coming back from an empty catalogue is applied");
assert.match(refuse(closet(0), 183, now), /holiday/);
assert.match(refuse(closet(3, { items: [{ is_hidden: true }, { is_hidden: true }, { is_hidden: true }] }), 183, now), /holiday/);
assert.match(refuse(closet(80), 183, now), /fell from 183/);
assert.match(refuse(closet(96, { total: 166 }), 100, now), /partial/);
assert.match(refuse(closet(166, { closetAt: "2026-12-25T06:00:00Z" }), 183, now), /hours old/);
assert.match(refuse(null, 183, now), /no closet/);
assert.match(refuse({ sold: {} }, 183, now), /no closet/);

const page = JSON.stringify({ vintedCapture: 1, items: [{ title: 'A "quoted" \\ bag' }] }).padEnd(300);
const file = JSON.stringify([{ type: "text", text: JSON.stringify(page) + "\n\n(captured at origin https://vinted.cz)" }, { type: "text", text: "Tab Context" }]);
assert.equal(unwrap(file).items[0].title, 'A "quoted" \\ bag');
assert.throws(() => unwrap('[{"type":"text","text":"\\"robot check\\""}]'));
console.log("vinted sync guards ok");
