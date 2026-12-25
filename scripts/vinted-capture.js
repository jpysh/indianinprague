/* Reads the shop's own Vinted closet from inside a normal browser tab.
 *
 * Paste this whole file into the Browser pane's JavaScript tool, on a tab open at
 * https://www.vinted.cz/member/3166447071, with ONE of these calls as the last line:
 *
 *   await closet()                 every live listing with every photo, and the seller rating
 *   await details(["123", ...])    description, category, colour and condition of new listings
 *   soldStart(["123", ...])        slow background read of sold listings' photos; then, later:
 *   soldResult()                   progress, or the result once it has finished
 *
 * The answer is longer than a tool may print, so it is saved to a file, whole. Give that file
 * to scripts/vinted-import.mjs. Any answer from Vinted other than the page asked for (a robot
 * check, a rate limit) throws: stop there and tell the owner. Never try to get past one. */
var pause = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
// Short answers would be printed instead of saved, and then have to be retyped by hand.
var pack = function (o) { o.vintedCapture = 1; o.at = new Date().toISOString(); return JSON.stringify(o).padEnd(150000); };
async function read(url, json) {
  var r = await fetch(url, { headers: { Accept: json ? "application/json" : "text/html" } });
  if (r.status === 404 && !json) return null;
  if (!r.ok) throw new Error("Vinted answered HTTP " + r.status + " for " + url + " - stop here");
  return json ? r.json() : r.text();
}
async function closet() {
  var items = [], user = "3166447071", total = null;
  for (var p = 1; ; p++) {
    var j = await read("/api/v2/wardrobe/" + user + "/items?page=" + p + "&per_page=96", true);
    items = items.concat(j.items);
    total = j.pagination.total_entries;
    if (p >= j.pagination.total_pages) break;
    await pause(2000);
  }
  var u = (await read("/api/v2/users/" + user, true)).user;
  var pick = function (o, keys) { var n = {}; keys.split(" ").forEach(function (k) { n[k] = o[k]; }); return n; };
  return pack({
    total: total,
    user: pick(u, "feedback_count hide_feedback feedback_reputation positive_feedback_count neutral_feedback_count negative_feedback_count followers_count given_item_count"),
    items: items.map(function (i) {
      var n = pick(i, "id title path brand size favourite_count is_reserved is_hidden is_draft is_closed");
      n.price = { amount: i.price.amount };
      n.photos = i.photos.map(function (p) { return pick(p, "is_main is_hidden full_size_url url"); });
      return n;
    }),
  });
}
// Only the fragments sync-vinted.mjs parses, not the 1.6 MB page around them.
async function details(ids) {
  var out = {};
  for (var id of ids) {
    var h = await read("/items/" + id);
    if (h) out[id] = (h.match(/<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g) || [])
      .concat(h.match(/<a\s+href="[^"]*"[^>]*data-testid="breadcrumb"[^>]*>[\s\S]*?<\/a>/g) || [])
      .concat(h.match(/itemProp="status"[\s\S]{0,400}/) || []).join("\n");
    await pause(3000);
  }
  return pack({ details: out });
}
// {gone:true} when the page no longer exists; otherwise whether it is closed, and its photos.
function soldPage(id, h) {
  if (!h) return { gone: true };
  var u = h.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  var at = u.search(new RegExp('"item_id":"?' + id + '"?,"photos":\\['));
  if (at < 0) return { unread: true };
  var s = u.indexOf("[", at), d = 0, e = s;
  for (; e < u.length; e++) { if (u[e] === "[") d++; if (u[e] === "]" && !--d) break; }
  return {
    closed: /"is_closed":true,$/.test(u.slice(at - 20, at)),
    photos: JSON.parse(u.slice(s, e + 1)).map(function (p) { return { is_main: p.is_main, url: p.url }; }),
  };
}
// Every 12 seconds: at 3 seconds Vinted answered 429 after 76 pages (25 Dec 2026).
function soldStart(ids) {
  var job = window.soldJob = { total: ids.length, sold: {}, error: null, finished: false };
  (async function () {
    try {
      for (var id of ids) { job.sold[id] = soldPage(id, await read("/items/" + id)); await pause(12000); }
    } catch (e) { job.error = String(e); }
    job.finished = true;
  })();
  return "started " + ids.length;
}
function soldResult() {
  var j = window.soldJob;
  return j.finished ? pack({ sold: j.sold, error: j.error }) : Object.keys(j.sold).length + "/" + j.total;
}
