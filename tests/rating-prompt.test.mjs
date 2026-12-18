/**
 * Rating prompt ("Rate it" / "Send feedback") - asked once, after the 10th saved problem
 * (Dec 2026, to turn happy users into store reviews).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup, fakeChrome } from "./harness.mjs";

const SETTINGS = { notionApiKey: "secret_test", notionDatabaseId: "db-test" };
const PROBLEM = { number: 1, title: "Two Sum", difficulty: "Easy", scrapedTags: [], code: "x", language: "Python3", url: "https://leetcode.com/problems/two-sum/", examples: [], constraints: [] };

async function boot({ sync = {}, saveOk = true, userAgent } = {}) {
  const chrome = fakeChrome({ sync: { ...SETTINGS, ...sync } });
  chrome.executeScriptResult = (opts) => (opts.func.name === "fetchLeetCodeProfileFromPage" ? [{ result: null }] : [{ result: PROBLEM }]);
  chrome.onSendMessage = async (msg) =>
    msg.action === "saveToNotion" ? (saveOk ? { success: true, pageId: "pg", attempts: 1 } : { success: false, error: "nope" }) : { exists: false };
  const p = loadPopup({ chrome });
  if (userAgent) p.navigator.userAgent = userAgent;
  p.el("rating-prompt").classList.add("hidden"); // starts hidden in popup.html
  await p.boot();
  return p;
}

const store = (p) => p.chromeFake.storage.sync.store;
const shown = (p) => !p.el("rating-prompt").classList.contains("hidden");
const save = (p) => p.get("saveToNotion")();

describe("rating prompt", () => {
  test("A1: each saved problem adds 1 to saveCount; re-saving in the same popup doesn't", async () => {
    const p = await boot();
    await save(p);
    await save(p);
    assert.equal(store(p).saveCount, 1);
  });

  test("A2: not shown before the 10th save", async () => {
    const p = await boot({ sync: { saveCount: 7 } });
    await save(p);
    assert.equal(store(p).saveCount, 8);
    assert.equal(shown(p), false);
  });

  test("A3: shown right after the 10th save", async () => {
    const p = await boot({ sync: { saveCount: 9 } });
    assert.equal(shown(p), false, "not on open");
    await save(p);
    assert.equal(shown(p), true);
  });

  test("A4: a failed save doesn't count or ask", async () => {
    const p = await boot({ sync: { saveCount: 9 }, saveOk: false });
    await save(p);
    assert.equal(store(p).saveCount, 9);
    assert.equal(shown(p), false);
  });

  test("A5: 'Rate it' opens the Chrome store reviews and never asks again", async () => {
    const p = await boot({ sync: { saveCount: 9 } });
    await save(p);
    await p.el("btn-rating-yes").click();
    assert.deepEqual(p.chromeFake.created.tabs.map((t) => t.url), ["https://chromewebstore.google.com/detail/leetion/jecnakakffleikibkbkdchdipmgeahpm/reviews"]);
    assert.equal(store(p).ratingAsked, true);
    assert.equal(shown(p), false);
  });

  test("A6: on Firefox 'Rate it' opens the Firefox Add-ons reviews", async () => {
    const p = await boot({ sync: { saveCount: 9 }, userAgent: "Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/133.0" });
    await save(p);
    await p.el("btn-rating-yes").click();
    assert.equal(p.chromeFake.created.tabs[0].url, "https://addons.mozilla.org/firefox/addon/leetion/reviews/");
  });

  test("A7: 'Send feedback' opens an email to you instead of the store", async () => {
    const p = await boot({ sync: { saveCount: 9 } });
    await save(p);
    await p.el("btn-rating-no").click();
    assert.equal(p.chromeFake.created.tabs[0].url, "mailto:neelbansalx@gmail.com?subject=Leetion%20feedback");
    assert.equal(store(p).ratingAsked, true);
  });

  test("A8: x closes it for good without opening anything", async () => {
    const p = await boot({ sync: { saveCount: 9 } });
    await save(p);
    await p.el("btn-rating-close").click();
    assert.equal(p.chromeFake.created.tabs.length, 0);
    assert.equal(store(p).ratingAsked, true);
  });

  test("A9: once answered it never comes back, even past 10", async () => {
    const p = await boot({ sync: { saveCount: 25, ratingAsked: true } });
    await save(p);
    assert.equal(shown(p), false);
    assert.equal(store(p).saveCount, 26);
  });

  test("A10: ignored (popup closed without answering) -> asked again on the next save", async () => {
    const p = await boot({ sync: { saveCount: 12 } });
    await save(p);
    assert.equal(shown(p), true);
  });
});
