/**
 * Review schedule (Dec 2026): pick "by how well I know it" (Low/Medium/High
 * days, the default) or a 1-3-7-14-30 ladder whose step lives in Notion's
 * "Review Step" column.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup, loadBackground, fakeChrome, fakeNotion, fixedDate } from "./harness.mjs";

const NOW = "2026-12-18T15:00:00Z";
const SETTINGS = { notionApiKey: "secret_test", notionDatabaseId: "db-test" };
const LADDER = { reviewMode: "ladder" };
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

const PROBLEM = {
  number: 1,
  title: "Two Sum",
  difficulty: "Easy",
  scrapedTags: [],
  code: "x",
  language: "Python3",
  url: "https://leetcode.com/problems/two-sum/",
  examples: [],
  constraints: [],
};

async function boot({ sync = {}, existing = { exists: false } } = {}) {
  const chrome = fakeChrome({ sync: { ...SETTINGS, ...sync } });
  chrome.executeScriptResult = (opts) =>
    opts.func.name === "fetchLeetCodeProfileFromPage" ? [{ result: null }] : [{ result: PROBLEM }];
  chrome.onSendMessage = async (msg) => {
    if (msg.action === "checkExisting") return existing;
    if (msg.action === "saveToNotion") return { success: true, pageId: "pg", attempts: 1 };
    if (msg.action === "updateSpacedRepetition") return { success: true, attempts: 2 };
    return {};
  };
  const p = loadPopup({ chrome, Date: fixedDate(NOW) });
  for (const id of ["review-mode-ladder"]) p.el(id).classList.add("hidden");
  await p.boot();
  return p;
}

const sent = (p, action) => p.chromeFake.sent.filter((m) => m.action === action).map((m) => plain(m.data));
const pills = (p) => p.el("review-ladder").children.map((c) => `${c.textContent}:${c.className.replace("ladder-step", "").trim() || "-"}`);
const expertise = (p, level) => p.get("selectExpertise")({ dataset: { expertise: level }, classList: { add() {} } });

describe("nextReview", () => {
  const nextReview = (...a) => plain(loadPopup().get("nextReview")(...a));

  test("R1: default mode uses the Low/Medium/High days (1/7/21 or your own)", () => {
    assert.deepEqual(nextReview({}, "Low"), { days: 1 });
    assert.deepEqual(nextReview({}, "Medium"), { days: 7 });
    assert.deepEqual(nextReview({ reviewIntervals: { Low: 2, Medium: 5, High: 0 } }, "High"), { days: 0 });
  });

  test("R2: ladder, first save - Medium lands on step 1, High skips to step 2, Low on step 1", () => {
    const steps = [1, 3, 7, 14, 30];
    assert.deepEqual(nextReview(LADDER, "Medium", 0), { days: 1, step: 1, steps });
    assert.deepEqual(nextReview(LADDER, "High", 0), { days: 3, step: 2, steps });
    assert.deepEqual(nextReview(LADDER, "Low", 0), { days: 1, step: 1, steps });
  });

  test("R3: ladder from step 3 - Medium climbs one, High two, Low starts over", () => {
    assert.equal(nextReview(LADDER, "Medium", 3).days, 14);
    assert.equal(nextReview(LADDER, "High", 3).days, 30);
    assert.deepEqual([nextReview(LADDER, "Low", 3).step, nextReview(LADDER, "Low", 3).days], [1, 1]);
  });

  test("R4: the top step holds (30 days, step 5 of 5)", () => {
    assert.deepEqual([nextReview(LADDER, "Medium", 5).step, nextReview(LADDER, "High", 4).step], [5, 5]);
  });

  test("R5: custom steps are used; broken saved steps fall back to 1-3-7-14-30", () => {
    assert.equal(nextReview({ ...LADDER, ladderSteps: [2, 4] }, "Medium", 1).days, 4);
    assert.equal(nextReview({ ...LADDER, ladderSteps: [2, -1] }, "Medium", 1).days, 3);
    assert.equal(nextReview({ ...LADDER, ladderSteps: [] }, "Medium", 0).days, 1);
  });

  test("R6: parseLadder reads '2, 5 10'; junk falls back to the default", () => {
    const parse = (t) => plain(loadPopup().get("parseLadder")(t));
    assert.deepEqual(parse("2, 5 10"), [2, 5, 10]);
    assert.deepEqual(parse("1,3,x,0,-2,7.5,14"), [1, 3, 14]);
    assert.deepEqual(parse("abc"), [1, 3, 7, 14, 30]);
  });
});

describe("saving with a review schedule", () => {
  test("R7: default mode sends the expertise days and leaves the ladder column alone", async () => {
    const p = await boot();
    await p.get("saveToNotion")();
    const [d] = sent(p, "saveToNotion");
    assert.equal(d.spacedRepetitionDays, 7);
    assert.equal("reviewStep" in d.problem, false);
  });

  test("R8: ladder mode climbs from the step stored in Notion, and a second save lands on the same step", async () => {
    const p = await boot({ sync: LADDER, existing: { exists: true, pageId: "pg", attempts: 3, reviewStep: 2 } });
    await p.get("saveToNotion")();
    await p.get("saveToNotion")();
    const [a, b] = sent(p, "saveToNotion");
    assert.deepEqual([a.spacedRepetitionDays, a.problem.reviewStep], [7, 3]);
    assert.deepEqual([b.spacedRepetitionDays, b.problem.reviewStep], [7, 3]);
  });

  test("R9: a problem never on the ladder (no Review Step yet) starts at step 1", async () => {
    const p = await boot({ sync: LADDER, existing: { exists: true, pageId: "pg", attempts: 6, reviewStep: null } });
    await p.get("saveToNotion")();
    assert.equal(sent(p, "saveToNotion")[0].problem.reviewStep, 1);
  });

  test("R10: Revisit (reset) in ladder mode goes back to step 1 with the first step's days", async () => {
    const p = await boot({ sync: { ...LADDER, ladderSteps: [2, 6] }, existing: { exists: true, pageId: "pg", attempts: 3, reviewStep: 2 } });
    await p.get("revisitProblem")();
    const [d] = sent(p, "updateSpacedRepetition");
    assert.deepEqual([d.days, d.reviewStep], [2, 1]);
    await p.get("saveToNotion")();
    assert.equal(sent(p, "saveToNotion")[0].problem.reviewStep, 1, "a save after the reset climbs from step 0");
  });

  test("R11: Revisit in default mode keeps the expertise days and sends no step", async () => {
    const p = await boot({ existing: { exists: true, pageId: "pg", attempts: 3, expertise: "High" } });
    await p.get("revisitProblem")();
    const [d] = sent(p, "updateSpacedRepetition");
    assert.equal(d.days, 21);
    assert.equal("reviewStep" in d, false);
  });
});

describe("next review row on the card", () => {
  test("R12: default mode shows only the date line, no ladder", async () => {
    const p = await boot();
    assert.equal(p.el("review-ladder").classList.contains("hidden"), true);
    assert.equal(p.el("review-next").textContent, "Next review in 7 days · Fri, Dec 25");
  });

  test("R13: ladder mode shows every step: passed tinted, this save's step solid", async () => {
    const p = await boot({ sync: LADDER, existing: { exists: true, pageId: "pg", attempts: 4, reviewStep: 3 } });
    assert.equal(p.el("review-ladder").classList.contains("hidden"), false);
    assert.deepEqual(pills(p), ["1d:passed", "3d:passed", "7d:passed", "14d:current", "30d:-"]);
    assert.equal(p.el("review-next").textContent, "Step 4 of 5 · Next review in 14 days · Fri, Jan 1");
  });

  test("R14: picking another expertise redraws it (Low -> back to step 1, 'tomorrow')", async () => {
    const p = await boot({ sync: LADDER, existing: { exists: true, pageId: "pg", attempts: 4, reviewStep: 3 } });
    expertise(p, "Low");
    assert.deepEqual(pills(p)[0], "1d:current");
    assert.equal(p.el("review-next").textContent, "Step 1 of 5 · Next review tomorrow · Sat, Dec 19");
  });

  test("R15: 0 days -> 'No review scheduled'", async () => {
    const p = await boot({ sync: { reviewIntervals: { Low: 1, Medium: 0, High: 21 } } });
    assert.equal(p.el("review-next").textContent, "No review scheduled");
  });
});

describe("settings: review schedule", () => {
  test("R16: shows the saved mode's panel and the ladder as text", async () => {
    const p = await boot({ sync: { ...LADDER, ladderSteps: [1, 2, 4] } });
    assert.equal(p.get("settingsReviewMode"), "ladder");
    assert.equal(p.el("review-mode-ladder").classList.contains("hidden"), false);
    assert.equal(p.el("review-mode-expertise").classList.contains("hidden"), true);
    assert.equal(p.el("input-ladder-steps").value, "1, 2, 4");
  });

  test("R17: default is 'by how well I know it' with 1-3-7-14-30 ready in the ladder box", async () => {
    const p = await boot();
    assert.equal(p.get("settingsReviewMode"), "expertise");
    assert.equal(p.el("input-ladder-steps").value, "1, 3, 7, 14, 30");
  });

  test("R18: switching to Ladder and saving stores the mode and cleaned steps, and redraws the card", async () => {
    const p = await boot();
    p.get("setSettingsReviewMode")("ladder");
    p.el("input-ladder-steps").value = "2,4, 8 junk";
    await p.get("saveSettings")();
    const store = p.chromeFake.storage.sync.store;
    assert.equal(store.reviewMode, "ladder");
    assert.deepEqual(plain(store.ladderSteps), [2, 4, 8]);
    assert.equal(p.el("input-ladder-steps").value, "2, 4, 8");
    assert.equal(p.el("review-next").textContent, "Step 1 of 3 · Next review in 2 days · Sun, Dec 20");
  });
});

describe("background: Review Step column", () => {
  function setup() {
    const notion = fakeNotion({ schema: {} });
    const bg = loadBackground({ fetch: notion.fetch, chrome: fakeChrome(), Date: fixedDate(NOW) });
    return { notion, bg };
  }

  test("R19: the column is created with the others (number)", async () => {
    const { notion, bg } = setup();
    await bg.send("saveToNotion", { apiKey: "k", databaseId: "db1", spacedRepetitionDays: 1, problem: { number: 1, title: "Two Sum" } });
    const [patch] = notion.requests("PATCH", /^databases\/db1$/);
    assert.equal(patch.body.properties["Review Step"].type, "number");
  });

  test("R20: a ladder save writes Review Step; a default-mode save doesn't touch it", async () => {
    const { notion, bg } = setup();
    await bg.send("saveToNotion", { apiKey: "k", databaseId: "db1", spacedRepetitionDays: 3, problem: { number: 1, title: "A", reviewStep: 2 } });
    await bg.send("saveToNotion", { apiKey: "k", databaseId: "db1", spacedRepetitionDays: 7, problem: { number: 2, title: "B" } });
    const [a, b] = notion.pages();
    assert.deepEqual(plain(a.properties["Review Step"]), { number: 2 });
    assert.equal(b.properties["Review Step"], undefined);
  });

  test("R21: checkExisting returns the stored step (null when empty)", async () => {
    const { notion, bg } = setup();
    notion.addPage({ properties: { "S No.": { number: 1 }, "Review Step": { number: 4 } } });
    notion.addPage({ properties: { "S No.": { number: 2 } } });
    const check = (n) => bg.send("checkExisting", { apiKey: "k", databaseId: "db1", problemNumber: n });
    assert.equal((await check(1)).reviewStep, 4);
    assert.equal((await check(2)).reviewStep, null);
  });

  test("R22: Revisit's update writes the step only when one is sent", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage();
    await bg.send("updateSpacedRepetition", { apiKey: "k", pageId: id, days: 1, reviewStep: 1 });
    await bg.send("updateSpacedRepetition", { apiKey: "k", pageId: id, days: 7 });
    const [a, b] = notion.requests("PATCH").map((r) => Object.keys(r.body.properties));
    assert.deepEqual([a, b], [["Spaced Repetition", "Review Step"], ["Spaced Repetition"]]);
  });
});
