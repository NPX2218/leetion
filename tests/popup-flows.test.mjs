// Tests for the popup UI flows in popup.js: boot, save, existing-entry
// lookup, snapshots, form persistence and small helpers. The real popup.js
// runs against a fake DOM + fake chrome (see harness.mjs).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup, fakeChrome, fixedDate } from "./harness.mjs";

const SETTINGS = { notionApiKey: "secret_test", notionDatabaseId: "db-test" };

const problem = (over = {}) => ({
  number: 1,
  title: "Two Sum",
  difficulty: "Easy",
  code: "def twoSum(self, nums, target):\n    pass",
  language: "Python3",
  url: "https://leetcode.com/problems/two-sum/",
  scrapedTags: [],
  questionContent: "Given nums, return indices.\n\nExample 1:\nInput: nums = [2,7]\nOutput: [0,1]",
  examples: [{ number: 1, input: "nums = [2,7]", output: "[0,1]", explanation: null }],
  constraints: ["2 <= nums.length"],
  ...over,
});

/**
 * Boots the real popup on a LeetCode tab whose scrape returns `data`.
 * `existing` is what background answers to checkExisting; `onSave` to saveToNotion.
 */
async function boot({ data = problem(), sync = { ...SETTINGS }, local = {}, tabUrl, existing = { exists: false }, onSave = { success: true, pageId: "page-new" }, reply = {}, Date } = {}) {
  const chrome = fakeChrome({ sync, local, tabUrl });
  chrome.executeScriptResult = typeof data === "function" ? data : [{ result: data }];
  chrome.onSendMessage = async (msg) => {
    if (msg.action in reply) return structuredClone(reply[msg.action]);
    if (msg.action === "checkExisting") return typeof existing === "function" ? existing(msg) : existing;
    if (msg.action === "saveToNotion") return typeof onSave === "function" ? onSave(msg) : onSave;
    return {};
  };
  const p = loadPopup({ chrome, Date });
  await p.boot();
  return p;
}

const NOTION_ENTRY = {
  exists: true,
  pageId: "page-old",
  tags: ["Graphs"],
  expertise: "Low",
  remark: "from notion",
  notes: "notion notes",
  altMethods: ["BFS", "DFS"],
  done: true,
  attempts: 3,
  timeComplexity: "O(V+E)",
  spaceComplexity: "O(V)",
  hasQuestion: true,
};

const sentActions = (p, action) => p.chromeFake.sent.filter((m) => m.action === action);
const hidden = (p, id) => p.el(id).classList.contains("hidden");

describe("popup boot", () => {
  test("P1: non-LeetCode tab shows the not-leetcode view and never injects the scraper", async () => {
    const p = await boot({ tabUrl: "https://example.com/" });
    assert.equal(hidden(p, "view-not-leetcode"), false);
    assert.equal(hidden(p, "view-main"), true);
    assert.equal(p.chromeFake.lastExecuteScript, undefined);
  });

  test("P2: LeetCode tab injects extractProblemDataFromPage into the MAIN world of the active tab", async () => {
    const p = await boot();
    const call = p.chromeFake.executeScriptCalls.find((c) => c.func === p.extractProblemDataFromPage);
    assert.ok(call, "scraper was injected");
    assert.equal(call.world, "MAIN");
    assert.deepEqual({ ...call.target }, { tabId: 1 });
    assert.equal(hidden(p, "view-main"), false);
  });

  test("P3: leetcode.cn tabs count as LeetCode", async () => {
    const p = await boot({ tabUrl: "https://leetcode.cn/problems/two-sum/" });
    assert.equal(hidden(p, "view-main"), false);
    assert.ok(p.chromeFake.lastExecuteScript);
  });

  test("P4: scraped problem is shown: 'N.', title, difficulty, language, escaped code", async () => {
    const p = await boot({ data: problem({ number: 42, title: "Trapping Rain Water", difficulty: "Hard", language: "C++", code: "if (a < b && c > d) {}" }) });
    assert.equal(p.el("problem-number").textContent, "42.");
    assert.equal(p.el("problem-title").textContent, "Trapping Rain Water");
    assert.equal(p.el("problem-difficulty").textContent, "Hard");
    assert.equal(p.el("problem-difficulty").className, "difficulty-text hard");
    assert.equal(p.el("code-language").textContent, "C++");
    assert.equal(p.el("code-preview").innerHTML, "if (a &lt; b &amp;&amp; c &gt; d) {}");
    assert.equal(hidden(p, "code-filled"), false);
    assert.equal(hidden(p, "code-empty"), true);
  });

  test("P5: question preview escapes HTML, shows first example and caps constraints at 2 + 'more'", async () => {
    const p = await boot({ data: problem({ questionContent: "Use <b>tags</b> here.\nExample 1: ...", constraints: ["a", "b", "c", "d"] }) });
    const html = p.el("question-preview").innerHTML;
    assert.match(html, /Use &lt;b&gt;tags&lt;\/b&gt; here\./);
    assert.match(html, /Input: nums = \[2,7\]/);
    assert.match(html, /\+2 more\.\.\./);
    assert.doesNotMatch(html, /<b>tags/);
  });

  test("P6: no code scraped -> code empty state shown", async () => {
    const p = await boot({ data: problem({ code: null }) });
    assert.equal(hidden(p, "code-empty"), false);
    assert.equal(hidden(p, "code-filled"), true);
  });

  test("P7: no settings -> main view still loads, but no checkExisting call to Notion", async () => {
    const p = await boot({ sync: {} });
    assert.equal(hidden(p, "view-main"), false);
    assert.equal(p.el("problem-title").textContent, "Two Sum");
    assert.equal(sentActions(p, "checkExisting").length, 0);
  });

  test("P8: saved settings fill the settings form; review intervals default to 1/7/21 (issue #4)", async () => {
    const p = await boot();
    assert.equal(p.el("input-api-key").value, "secret_test");
    assert.equal(p.el("input-database-id").value, "db-test");
    assert.deepEqual(["low", "medium", "high"].map((l) => p.el(`input-interval-${l}`).value), [1, 7, 21]);
  });

  test("P9: REGRESSION GUARD (Dec 2026, 'Loading problem...' reports): executeScript throwing shows the can't-read message", async () => {
    const p = await boot({
      data: () => {
        throw new Error("Cannot access contents of the page");
      },
    });
    assert.equal(p.el("problem-title").textContent, "Couldn't read this problem. Press refresh or reload the page.");
  });

  test("P10: REGRESSION GUARD (Dec 2026): scrape returning no title shows the can't-read message", async () => {
    const p = await boot({ data: problem({ number: null, title: null }) });
    assert.equal(p.el("problem-title").textContent, "Couldn't read this problem. Press refresh or reload the page.");
  });

  test("P11: REGRESSION GUARD (Dec 2026): executeScript returning nothing shows the can't-read message", async () => {
    const p = await boot({ data: () => [] });
    assert.equal(p.el("problem-title").textContent, "Couldn't read this problem. Press refresh or reload the page.");
  });

  test("P12: refresh button re-runs the scrape and shows the new data", async () => {
    let n = 0;
    const p = await boot({ data: () => [{ result: problem({ title: ++n === 1 ? "Two Sum" : "Two Sum II" }) }] });
    await p.el("btn-refresh-code").click();
    assert.equal(p.el("problem-title").textContent, "Two Sum II");
  });
});

describe("popup saveToNotion", () => {
  test("P13: no settings -> error status and settings view, nothing sent", async () => {
    const p = await boot({ sync: {} });
    await p.el("btn-save").click();
    assert.equal(p.el("save-status").textContent, "Configure Notion settings first");
    assert.ok(p.el("save-status").classList.contains("status-error"));
    assert.equal(hidden(p, "view-settings"), false);
    assert.equal(hidden(p, "view-main"), true);
    assert.equal(sentActions(p, "saveToNotion").length, 0);
  });

  test("P14: no problem title -> 'No problem data' error, nothing sent", async () => {
    const p = await boot({ data: problem({ title: null }) });
    await p.el("btn-save").click();
    assert.equal(p.el("save-status").textContent, "No problem data. Try refreshing.");
    assert.ok(p.el("save-status").classList.contains("status-error"));
    assert.equal(sentActions(p, "saveToNotion").length, 0);
  });

  test("P15: success sends exactly one saveToNotion message with the full payload", async () => {
    const p = await boot({
      data: problem({ scrapedTags: ["Array", "Hash Table"], code: "x\u00A0=\u200B1" }),
      local: {
        form_state_1: { notes: "my notes", remark: "tricky", altMethods: "brute force", timeComplexity: "O(n)", spaceComplexity: "O(1)", done: true, expertise: "High" },
        snapshots_1: [{ id: "s1", code: "old", language: "Python3", timestamp: 1, label: "Solution 1" }],
      },
    });
    p.el("input-save-question").checked = true;
    await p.el("btn-save").click();

    const saves = sentActions(p, "saveToNotion");
    assert.equal(saves.length, 1);
    const d = saves[0].data;
    assert.equal(d.apiKey, "secret_test");
    assert.equal(d.databaseId, "db-test");
    assert.equal(d.existingPageId, null);
    assert.equal(d.spacedRepetitionDays, 21, "High expertise -> High interval default");
    assert.deepEqual(d.problem, {
      number: 1,
      title: "Two Sum",
      difficulty: "Easy",
      code: "x =1",
      language: "Python3",
      url: "https://leetcode.com/problems/two-sum/",
      tags: ["Arrays", "Hashing"],
      expertise: "High",
      reviewStep: undefined, // expertise mode: the ladder column is left alone
      notes: "my notes",
      remark: "tricky",
      altMethods: "brute force",
      done: true,
      timeComplexity: "O(n)",
      spaceComplexity: "O(1)",
      countAttempt: true,
      snapshots: [{ id: "s1", code: "old", language: "Python3", timestamp: 1, label: "Solution 1" }],
      saveQuestion: true,
      questionContent: {
        content: problem().questionContent,
        description: "Given nums, return indices.",
        examples: problem().examples,
        constraints: problem().constraints,
      },
    });
  });

  test("P16: ONE-TIME MIGRATION - an old stored 30 (the box's starting value) becomes 1/7/21 and the old key is removed", async () => {
    const p = await boot({ sync: { ...SETTINGS, spacedRepetitionDays: 30 } });
    assert.deepEqual(["low", "medium", "high"].map((l) => p.el(`input-interval-${l}`).value), [1, 7, 21]);
    assert.equal("spacedRepetitionDays" in p.chromeFake.storage.sync.store, false);
    assert.equal("reviewIntervals" in p.chromeFake.storage.sync.store, false, "defaults aren't written, so later default changes reach them");
    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[0].data.spacedRepetitionDays, 7);
  });

  test("P16b: ONE-TIME MIGRATION - any other old number (including 0) seeds all three levels", async () => {
    for (const days of [14, 0]) {
      const p = await boot({ sync: { ...SETTINGS, spacedRepetitionDays: days } });
      assert.deepEqual(JSON.parse(JSON.stringify(p.chromeFake.storage.sync.store.reviewIntervals)), { Low: days, Medium: days, High: days });
      assert.equal("spacedRepetitionDays" in p.chromeFake.storage.sync.store, false);
      await p.el("btn-save").click();
      assert.equal(sentActions(p, "saveToNotion")[0].data.spacedRepetitionDays, days);
    }
  });

  test("P17: description is the full content when there's no 'Example' heading", async () => {
    const p = await boot({ data: problem({ questionContent: "Just a statement." }) });
    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[0].data.problem.questionContent.description, "Just a statement.");
  });

  test("P18: new page -> 'Saved to Notion!', button flips to Update, quick actions appear, next save updates that page", async () => {
    const p = await boot();
    await p.el("btn-save").click();
    assert.equal(p.el("save-status").textContent, "Saved to Notion!");
    assert.ok(p.el("save-status").classList.contains("status-success"));
    assert.match(p.el("btn-save").innerHTML, /Update in Notion/);
    assert.equal(p.el("btn-save").disabled, false);
    assert.equal(hidden(p, "card-quick-actions"), false);

    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[1].data.existingPageId, "page-new");
  });

  test("P19: update responses show the right status text", async () => {
    for (const [resp, text] of [
      [{ success: true, updated: true, contentUpdated: true }, "Updated with new code/notes!"],
      [{ success: true, updated: true, contentUpdated: false }, "Updated properties (code/notes preserved)"],
    ]) {
      const p = await boot({ existing: { exists: true, pageId: "page-old" }, onSave: resp });
      await p.el("btn-save").click();
      assert.equal(p.el("save-status").textContent, text);
      assert.equal(sentActions(p, "saveToNotion")[0].data.existingPageId, "page-old");
    }
  });

  test("P20: failure response shows its error, keeps the Save label and the persisted form state", async () => {
    const p = await boot({ local: { form_state_1: { notes: "keep me" } }, onSave: { success: false, error: "Notion says no" } });
    await p.el("btn-save").click();
    assert.equal(p.el("save-status").textContent, "Notion says no");
    assert.ok(p.el("save-status").classList.contains("status-error"));
    assert.match(p.el("btn-save").innerHTML, /Save to Notion/);
    assert.equal(p.el("btn-save").disabled, false);
    assert.ok(p.chromeFake.storage.local.store.form_state_1);
  });

  test("P21: failure without an error message says 'Failed'; a thrown sendMessage says 'Error connecting to Notion'", async () => {
    const a = await boot({ onSave: { success: false } });
    await a.el("btn-save").click();
    assert.equal(a.el("save-status").textContent, "Failed");

    const b = await boot({
      onSave: () => {
        throw new Error("Extension context invalidated");
      },
    });
    await b.el("btn-save").click();
    assert.equal(b.el("save-status").textContent, "Error connecting to Notion");
    assert.equal(b.el("btn-save").disabled, false);
  });

  test("P22: success clears the persisted form state for that problem only", async () => {
    const p = await boot({ local: { form_state_1: { notes: "draft" }, form_state_2: { notes: "other" } } });
    await p.el("btn-save").click();
    assert.equal("form_state_1" in p.chromeFake.storage.local.store, false);
    assert.ok(p.chromeFake.storage.local.store.form_state_2);
  });
});

describe("popup checkExistingEntry", () => {

  test("P23: asks background with the problem number and saved credentials", async () => {
    const p = await boot();
    const [msg] = sentActions(p, "checkExisting");
    assert.deepEqual(msg.data, { apiKey: "secret_test", databaseId: "db-test", problemNumber: 1 });
  });

  test("P24: no local draft -> form is filled from Notion and the next save carries it", async () => {
    const p = await boot({ existing: NOTION_ENTRY });
    assert.equal(p.el("input-remark").value, "from notion");
    assert.equal(p.el("input-notes").value, "notion notes");
    assert.equal(p.el("input-alt-methods").value, "BFS, DFS");
    assert.equal(p.el("input-done").checked, true);
    assert.equal(p.el("input-time-complexity").value, "O(V+E)");
    assert.equal(p.el("input-space-complexity").value, "O(V)");
    assert.equal(p.el("input-save-question").checked, true);
    assert.equal(p.el("save-status").textContent, "Found existing entry - will update on save");
    assert.equal(hidden(p, "card-quick-actions"), false);

    await p.el("btn-save").click();
    const d = sentActions(p, "saveToNotion")[0].data;
    assert.equal(d.existingPageId, "page-old");
    assert.deepEqual(d.problem.tags, ["Graphs"]);
    assert.equal(d.problem.expertise, "Low");
    assert.equal(d.problem.countAttempt, true);
  });

  test("P25: local draft wins over Notion values", async () => {
    const p = await boot({
      existing: NOTION_ENTRY,
      local: { form_state_1: { notes: "local notes", remark: "local remark", timeComplexity: "O(1)", expertise: "High", done: false } },
    });
    assert.equal(p.el("input-notes").value, "local notes");
    assert.equal(p.el("input-remark").value, "local remark");
    assert.equal(p.el("input-time-complexity").value, "O(1)");
    assert.equal(p.el("input-alt-methods").value, "");
    assert.equal(p.el("input-done").checked, false);
    await p.el("btn-save").click();
    const d = sentActions(p, "saveToNotion")[0].data;
    assert.equal(d.problem.expertise, "High");
    assert.deepEqual(d.problem.tags, []);
  });

  test("P26: hasQuestion false leaves the save-question toggle off", async () => {
    const p = await boot({ existing: { ...NOTION_ENTRY, hasQuestion: false } });
    assert.equal(p.el("input-save-question").checked, false);
  });

  test("P27: local draft without a saveQuestion field still turns the toggle on when Notion has the question", async () => {
    const p = await boot({ existing: NOTION_ENTRY, local: { form_state_1: { notes: "x" } } });
    assert.equal(p.el("input-save-question").checked, true);
  });

  test("P28: entry not found -> no status and the save creates a new page", async () => {
    const p = await boot({ existing: { exists: false } });
    assert.equal(p.el("save-status").textContent, "");
    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[0].data.existingPageId, null);
  });
});

describe("popup snapshots", () => {
  test("P29: snapshot button stores cleaned code under snapshots_<number> and updates the count", async () => {
    const p = await boot({ data: problem({ number: 7, code: "a\u00A0=\u200B1·" }), Date: fixedDate("2026-12-18T10:00:00Z") });
    await p.el("btn-snapshot").click();
    const stored = p.chromeFake.storage.local.store.snapshots_7;
    assert.deepEqual(stored, [{ id: String(Date.parse("2026-12-18T10:00:00Z")), code: "a =1 ", language: "Python3", timestamp: Date.parse("2026-12-18T10:00:00Z"), label: "Solution 1" }]);
    assert.equal(p.el("snapshot-count").textContent, "1");
    assert.equal(p.el("save-status").textContent, "Solution saved!");
  });

  test("P30: same code twice is rejected", async () => {
    const p = await boot();
    await p.el("btn-snapshot").click();
    await p.el("btn-snapshot").click();
    assert.equal(p.chromeFake.storage.local.store.snapshots_1.length, 1);
    assert.equal(p.el("save-status").textContent, "This exact code is already saved");
  });

  test("P31: no code -> 'No code to snapshot', nothing stored", async () => {
    const p = await boot({ data: problem({ code: null }) });
    await p.el("btn-snapshot").click();
    assert.equal(p.el("save-status").textContent, "No code to snapshot");
    assert.equal("snapshots_1" in p.chromeFake.storage.local.store, false);
  });

  test("P32: existing snapshots load on boot, new ones are numbered after them and all go in the save payload", async () => {
    const old = { id: "old", code: "v1 code", language: "Python3", timestamp: 1, label: "Solution 1" };
    const q = { id: "question_1", type: "question", code: "# 1. Two Sum", language: "markdown", timestamp: 1, label: "Problem Statement" };
    const p = await boot({ local: { snapshots_1: [q, old] } });
    assert.equal(p.el("snapshot-count").textContent, "2");
    await p.el("btn-snapshot").click();
    const stored = p.chromeFake.storage.local.store.snapshots_1;
    assert.equal(stored.length, 3);
    assert.equal(stored[2].label, "Solution 2"); // question snapshot doesn't count
    await p.el("btn-save").click();
    assert.deepEqual(
      sentActions(p, "saveToNotion")[0].data.problem.snapshots.map((s) => s.id),
      ["question_1", "old", stored[2].id],
    );
  });

  test("P33: deleteSnapshot removes it from storage and the count", async () => {
    const a = { id: "a", code: "aaa", language: "Python3", timestamp: 1, label: "Solution 1" };
    const b = { id: "b", code: "bbb", language: "Python3", timestamp: 2, label: "Solution 2" };
    const p = await boot({ local: { snapshots_1: [a, b] } });
    await p.deleteSnapshot("a");
    assert.deepEqual(p.chromeFake.storage.local.store.snapshots_1.map((s) => s.id), ["b"]);
    assert.equal(p.el("snapshot-count").textContent, "1");
    assert.equal(p.el("save-status").textContent, "Deleted");
  });

  test("P34: empty snapshot list renders the empty message", async () => {
    const p = await boot();
    assert.match(p.el("snapshots-list").innerHTML, /No solutions saved yet/);
    assert.equal(p.el("snapshot-count").textContent, "0");
  });
});

describe("popup form-state persistence", () => {
  test("P35: typing in the form persists it under form_state_<number> and a new popup restores it", async () => {
    const p = await boot({ data: problem({ number: 9 }) });
    p.el("input-notes").value = "use a stack";
    p.el("input-remark").value = "watch the edge case";
    p.el("input-alt-methods").value = "recursion";
    p.el("input-time-complexity").value = "O(n)";
    p.el("input-space-complexity").value = "O(n)";
    p.el("input-done").checked = true;
    await p.el("input-notes").dispatch("input");
    await p.el("input-done").dispatch("change");

    const saved = p.chromeFake.storage.local.store.form_state_9;
    assert.equal(saved.notes, "use a stack");
    assert.equal(saved.done, true);
    assert.equal(saved.expertise, "Medium");

    const again = await boot({ data: problem({ number: 9 }), local: structuredClone(p.chromeFake.storage.local.store) });
    assert.equal(again.el("input-notes").value, "use a stack");
    assert.equal(again.el("input-remark").value, "watch the edge case");
    assert.equal(again.el("input-alt-methods").value, "recursion");
    assert.equal(again.el("input-time-complexity").value, "O(n)");
    assert.equal(again.el("input-space-complexity").value, "O(n)");
    assert.equal(again.el("input-done").checked, true);
  });

  test("P36: restored tags merge with scraped tags without duplicates", async () => {
    const p = await boot({ data: problem({ scrapedTags: ["Array"] }), local: { form_state_1: { tags: ["Arrays", "Greedy"] } } });
    await p.el("btn-save").click();
    assert.deepEqual(sentActions(p, "saveToNotion")[0].data.problem.tags, ["Arrays", "Greedy"]);
  });

  test("P37: nothing is persisted when no problem number was scraped", async () => {
    const p = await boot({ data: problem({ number: null }) });
    p.el("input-notes").value = "orphan";
    await p.el("input-notes").dispatch("blur");
    assert.deepEqual(Object.keys(p.chromeFake.storage.local.store).filter((k) => k.startsWith("form_state_")), []);
  });
});

describe("popup helpers", () => {
  test("P38: cleanCodeString maps exotic spaces/middle dot to spaces and strips zero-width chars", () => {
    const p = loadPopup();
    assert.equal(p.cleanCodeString("a\u00A0b\u2003c\u3000d·e\u200Bf\u200Cg\u200Dh\uFEFFi"), "a b c d efghi");
    assert.equal(p.cleanCodeString(null), "");
    assert.equal(p.cleanCodeString(""), "");
  });

  test("P39: escapeHtml escapes & < > \" and handles empty input", () => {
    const p = loadPopup();
    assert.equal(p.escapeHtml(`<a href="x">&</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
    assert.equal(p.escapeHtml(undefined), "");
  });

  test("P40: scraped LeetCode tags map to app tags (case/hyphen variants), unknown tags dropped", async () => {
    const p = await boot({ data: problem({ scrapedTags: ["Hash Table", "two-pointers", "Depth-First Search", "Breadth-First Search", "Binary Search Tree", "dp", " Matrix "] }) });
    await p.el("btn-save").click();
    assert.deepEqual(sentActions(p, "saveToNotion")[0].data.problem.tags, ["Hashing", "Two Pointers", "Graphs", "Dynamic Programming", "Matrix"]);
  });

  test("P41: complexity hint follows selected tags and empty fields", async () => {
    const p = await boot({ data: problem({ scrapedTags: ["Hash Table"] }) });
    const time = p.el("input-time-complexity");
    const hint = p.el("complexity-suggestion");

    await time.dispatch("change");
    assert.equal(hint.textContent, "💡 Hash operations are typically O(1)");
    assert.equal(hint.classList.contains("hidden"), false);

    time.value = "O(n)";
    await time.dispatch("change");
    assert.equal(hint.textContent, "💡 Hash tables use O(n) space");

    p.el("input-space-complexity").value = "O(n)";
    await time.dispatch("change");
    assert.equal(hint.classList.contains("hidden"), true);
  });

  test("P42: no relevant tags -> no complexity hint", async () => {
    const p = await boot({ data: problem({ scrapedTags: ["Math"] }) });
    await p.el("input-time-complexity").dispatch("change");
    assert.equal(p.el("complexity-suggestion").classList.contains("hidden"), true);
  });
});

describe("issue #4: review interval per expertise", () => {
  test("P43: each expertise sends its own saved interval", async () => {
    for (const [expertise, want] of [["Low", 2], ["Medium", 5], ["High", 30]]) {
      const p = await boot({
        sync: { ...SETTINGS, reviewIntervals: { Low: 2, Medium: 5, High: 30 } },
        local: { form_state_1: { expertise } },
      });
      await p.el("btn-save").click();
      assert.equal(sentActions(p, "saveToNotion")[0].data.spacedRepetitionDays, want, expertise);
    }
  });

  test("P44: ONE-TIME MIGRATION - existing per-level intervals are kept; only the old key is removed", async () => {
    const p = await boot({ sync: { ...SETTINGS, spacedRepetitionDays: 14, reviewIntervals: { Low: 1, Medium: 3, High: 9 } } });
    assert.deepEqual(JSON.parse(JSON.stringify(p.chromeFake.storage.sync.store.reviewIntervals)), { Low: 1, Medium: 3, High: 9 });
    assert.equal("spacedRepetitionDays" in p.chromeFake.storage.sync.store, false);
    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[0].data.spacedRepetitionDays, 3);
  });

  test("P45: saving settings stores reviewIntervals; blank/negative inputs fall back to defaults, 0 is kept", async () => {
    const p = await boot();
    p.el("input-interval-low").value = "0";
    p.el("input-interval-medium").value = "";
    p.el("input-interval-high").value = "-4";
    await p.saveSettings();
    assert.deepEqual(JSON.parse(JSON.stringify(p.chromeFake.storage.sync.store.reviewIntervals)), { Low: 0, Medium: 7, High: 21 });
  });

  test("P46: Revisit uses the selected expertise's interval", async () => {
    const p = await boot({
      sync: { ...SETTINGS, reviewIntervals: { Low: 2, Medium: 5, High: 30 } },
      existing: NOTION_ENTRY, // expertise Low
      reply: { updateSpacedRepetition: { success: true, attempts: 4 } },
    });
    await p.revisitProblem();
    assert.equal(sentActions(p, "updateSpacedRepetition")[0].data.days, 2);
  });
});

describe("issue #3: attempts counted once per popup session", () => {
  test("P47: first save asks background to count; later saves in the same popup don't", async () => {
    const p = await boot({ existing: NOTION_ENTRY, reply: { saveToNotion: { success: true, updated: true, attempts: 4 } } });
    await p.el("btn-save").click();
    await p.el("btn-save").click();
    const saves = sentActions(p, "saveToNotion");
    assert.deepEqual(saves.map((m) => m.data.problem.countAttempt), [true, false]);
    assert.equal(p.get("userAttemptCount"), 4, "display shows Notion's new count");
  });

  test("P48: a failed save doesn't use up the session's attempt", async () => {
    const p = await boot({ existing: NOTION_ENTRY, reply: { saveToNotion: { success: false, error: "nope" } } });
    await p.el("btn-save").click();
    await p.el("btn-save").click();
    assert.deepEqual(sentActions(p, "saveToNotion").map((m) => m.data.problem.countAttempt), [true, true]);
  });

  test("P49: Revisit counts the attempt, and a save after it doesn't count again", async () => {
    const p = await boot({ existing: NOTION_ENTRY, reply: { updateSpacedRepetition: { success: true, attempts: 4 }, saveToNotion: { success: true, updated: true } } });
    await p.revisitProblem();
    assert.equal(sentActions(p, "updateSpacedRepetition")[0].data.countAttempt, true);
    assert.equal(p.get("userAttemptCount"), 4);
    await p.el("btn-save").click();
    assert.equal(sentActions(p, "saveToNotion")[0].data.problem.countAttempt, false);
  });
});
