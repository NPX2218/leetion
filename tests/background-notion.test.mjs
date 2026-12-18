/**
 * End-to-end Notion flows in background.js: every test goes through the real
 * chrome.runtime.onMessage listener (bg.send) or a real chrome event listener,
 * against the stateful fake Notion in harness.mjs. Assertions are on fake
 * Notion state (outline/pages) and the request log, not on internals.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadBackground, fakeNotion, fakeChrome, fixedDate, resp } from "./harness.mjs";

// Local noon, so localDateString() is 2026-12-18 in any timezone.
const NOW = "2026-12-18T12:00:00";
const TODAY = "2026-12-18";
const SNAP_TS = new Date(NOW).getTime();

// Every column ensureDatabaseSchema knows about (pins DATABASE_SCHEMA's names).
const ALL_COLUMNS = [
  "Question", "S No.", "Level", "Tag", "My Expertise", "Done", "Date (of first attempt)", "Question Link",
  "Remark", "Alternative Method Tags", "Spaced Repetition", "Time Complexity", "Space Complexity", "Attempts",
  "Review Step",
];
const FULL_SCHEMA = Object.fromEntries(ALL_COLUMNS.map((c) => [c, { type: "x" }]));

// Blocks as a page would hold them (create-payload shape; the fake adds ids + plain_text).
const rt = (t) => (t ? [{ type: "text", text: { content: t } }] : []);
const H2 = (t) => ({ type: "heading_2", heading_2: { rich_text: rt(t) } });
const H3 = (t) => ({ type: "heading_3", heading_3: { rich_text: rt(t) } });
const P = (t) => ({ type: "paragraph", paragraph: { rich_text: rt(t) } });
const BUL = (t) => ({ type: "bulleted_list_item", bulleted_list_item: { rich_text: rt(t) } });
const NUM = (t) => ({ type: "numbered_list_item", numbered_list_item: { rich_text: rt(t) } });
const CODE = (t, language = "python", caption = "Python3") => ({ type: "code", code: { rich_text: rt(t), language, caption: rt(caption) } });

const snap = (code, language = "Python3") => ({ language, code, timestamp: SNAP_TS });

function setup({ schema = FULL_SCHEMA, sync = {}, fetch } = {}) {
  const notion = fakeNotion({ schema });
  const chrome = fakeChrome({ sync });
  const bg = loadBackground({ fetch: fetch ? fetch(notion) : notion.fetch, chrome, Date: fixedDate(NOW) });
  // Results are built in the vm realm; copy them so deepStrictEqual compares shape only.
  const send = bg.send;
  bg.send = async (...a) => plain(await send(...a));
  return { notion, chrome, bg };
}

const save = (bg, problem, extra = {}) =>
  bg.send("saveToNotion", { apiKey: "secret_test", databaseId: "db1", spacedRepetitionDays: 7, problem, ...extra });

const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

/** Wraps the fake so database queries paginate like real Notion (start_cursor / has_more). */
const paginatedQueries = (notion) => async (url, options = {}) => {
  if (!/\/query$/.test(url) || options.method !== "POST") return notion.fetch(url, options);
  const body = options.body ? JSON.parse(options.body) : {};
  const { page_size: size = 100, start_cursor, ...rest } = body;
  const all = await (await notion.fetch(url, { ...options, body: JSON.stringify(rest) })).json();
  const start = Number(start_cursor || 0);
  const next = start + size < all.results.length ? String(start + size) : null;
  return resp(200, { results: all.results.slice(start, start + size), has_more: !!next, next_cursor: next });
};

// ---------------------------------------------------------------- saveToNotion: create

describe("saveToNotion create", () => {
  test("N1: creates only the missing schema columns in one PATCH", async () => {
    const { notion, bg } = setup({ schema: { Question: { type: "title" }, "S No.": { type: "number" }, Level: { type: "select" } } });
    await save(bg, { number: 1, title: "Two Sum" });
    const patches = notion.requests("PATCH", /^databases\/db1$/);
    assert.equal(patches.length, 1);
    assert.deepEqual(Object.keys(patches[0].body.properties).sort(), ALL_COLUMNS.filter((c) => !["Question", "S No.", "Level"].includes(c)).sort());
  });

  test("N2: no schema PATCH when every column already exists", async () => {
    const { notion, bg } = setup();
    const r = await save(bg, { number: 1, title: "Two Sum" });
    assert.equal(r.success, true);
    assert.equal(notion.requests("PATCH", /^databases\//).length, 0);
  });

  test("N3: schema check failure does not block the save", async () => {
    const { notion, bg } = setup();
    notion.failWhen((r) => r.endpoint === "databases/db1", 403, { code: "restricted_resource", message: "nope" });
    const r = await save(bg, { number: 1, title: "Two Sum" });
    assert.equal(r.success, true);
    assert.equal(notion.pages().length, 1);
  });

  test("N4: page gets the right properties and Question -> Solution(s) -> Notes content", async () => {
    const { notion, bg } = setup();
    const r = await save(bg, {
      number: 1,
      title: "Two Sum",
      url: "https://leetcode.com/problems/two-sum/",
      difficulty: "Easy",
      tags: ["Array", "Hash Table"],
      expertise: "High",
      remark: "classic",
      altMethods: "Brute Force, Two Pointers",
      done: true,
      timeComplexity: "O(n)",
      spaceComplexity: "O(n)",
      attempts: 2,
      saveQuestion: true,
      questionContent: { content: "full text", description: "Find two numbers.", examples: [{ number: 1, input: "[2,7]", output: "[0,1]" }], constraints: ["2 <= n"] },
      snapshots: [snap("def twoSum(): pass")],
      code: "editor code",
      language: "Python3",
      notes: "use a map",
    });
    assert.deepEqual(r, { success: true, pageId: notion.pages()[0].id, updated: false, contentUpdated: true, attempts: 1 });

    const props = notion.page(r.pageId).properties;
    assert.equal(props.Question.title[0].text.content, "Two Sum");
    assert.deepEqual(props["S No."], { number: 1 });
    assert.deepEqual(props["Question Link"], { url: "https://leetcode.com/problems/two-sum/" });
    assert.deepEqual(props.Tag.multi_select, [{ name: "Array" }, { name: "Hash Table" }]);
    assert.equal(props.Level.select.name, "Easy");
    assert.equal(props["My Expertise"].select.name, "High");
    assert.equal(props.Remark.rich_text[0].text.content, "classic");
    assert.deepEqual(props["Alternative Method Tags"].multi_select, [{ name: "Brute Force" }, { name: "Two Pointers" }]);
    assert.deepEqual(props.Done, { checkbox: true });
    assert.deepEqual(props["Date (of first attempt)"], { date: { start: TODAY } });
    assert.equal(props["Time Complexity"].select.name, "O(n)");
    assert.equal(props["Space Complexity"].select.name, "O(n)");
    assert.deepEqual(props.Attempts, { number: 1 }, "a new page starts at 1, whatever the popup sent");
    assert.deepEqual(props["Spaced Repetition"], { date: { start: "2026-12-25" } });

    const out = notion.outline(r.pageId);
    assert.equal(out[0], "## Question");
    assert.equal(out[1], "Find two numbers.");
    assert.ok(out.includes("### Examples") && out.includes("### Constraints") && out.includes("- 2 <= n"));
    const sol = out.indexOf("## Solution(s)");
    assert.match(out[sol + 1], /^### Python3 - Solution 1 \(/);
    assert.equal(out[sol + 2], "```python\ndef twoSum(): pass```");
    assert.deepEqual(out.slice(-2), ["## Notes", "use a map"]);
    assert.ok(!out.join("\n").includes("editor code"), "editor code is a preview, snapshots win");
  });

  test("N5: no Spaced Repetition property when days is 0", async () => {
    const { notion, bg } = setup();
    const r = await save(bg, { number: 1, title: "Two Sum" }, { spacedRepetitionDays: 0 });
    assert.equal(notion.page(r.pageId).properties["Spaced Repetition"], undefined);
  });

  test("N6: >100 blocks: first 100 in POST pages, rest appended in order", async () => {
    const { notion, bg } = setup();
    const notes = Array.from({ length: 150 }, (_, i) => `- item ${i}`).join("\n");
    const r = await save(bg, { number: 1, title: "Big", notes });
    const [post] = notion.requests("POST", /^pages$/);
    assert.equal(post.body.children.length, 100);
    const appends = notion.requests("PATCH", /\/children$/);
    assert.equal(appends.length, 1);
    assert.equal(appends[0].body.children.length, 51);
    const out = notion.outline(r.pageId);
    assert.equal(out.length, 151);
    assert.equal(out[0], "## Notes");
    assert.equal(out[150], "- item 149");
  });
});

// ---------------------------------------------------------------- saveToNotion: update

describe("saveToNotion update", () => {
  test("N7: properties PATCHed on the existing page, no first-attempt date overwrite", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { "Date (of first attempt)": { date: { start: "2025-01-01" } } } });
    const r = await save(bg, { number: 1, title: "Two Sum", tags: ["Array"], done: true }, { existingPageId: id });
    assert.equal(r.success, true);
    assert.equal(r.updated, true);
    const [patch] = notion.requests("PATCH", new RegExp(`^pages/${id}$`));
    assert.equal(patch.body.properties["Date (of first attempt)"], undefined);
    assert.deepEqual(notion.page(id).properties["Date (of first attempt)"], { date: { start: "2025-01-01" } });
    assert.deepEqual(notion.page(id).properties.Tag.multi_select, [{ name: "Array" }]);
  });

  test("N8: no snapshots, no notes, no saveQuestion -> page content untouched", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Solution(s)"), CODE("saved")] });
    const before = notion.outline(id);
    const r = await save(bg, { number: 1, title: "Two Sum", code: "editor code", language: "Python3", snapshots: [] }, { existingPageId: id });
    assert.deepEqual({ ...r, contentUpdated: !!r.contentUpdated }, { success: true, pageId: id, updated: true, contentUpdated: false });
    assert.deepEqual(notion.outline(id), before);
    assert.equal(notion.requests("DELETE").length, 0);
    assert.equal(notion.requests("PATCH", /\/children$/).length, 0);
  });

  test("N9: with snapshots -> Solution(s) replaced", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Solution(s)"), H3("Python3 - Solution 1 (old)"), CODE("old code")] });
    const r = await save(bg, { number: 1, title: "Two Sum", snapshots: [snap("new code")] }, { existingPageId: id });
    assert.equal(r.contentUpdated, true);
    const out = notion.outline(id);
    assert.equal(out[0], "## Solution(s)");
    assert.match(out[1], /^### Python3 - Solution 1 \(/);
    assert.equal(out[2], "```python\nnew code```");
    assert.equal(out.length, 3);
  });

  test("N10: saveQuestion + both headings -> existing Question blocks are kept, not rewritten", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Question"), P("old question text"), H2("Solution(s)"), CODE("old code"), H2("Notes"), P("n")] });
    const questionIds = notion.page(id).blocks.slice(0, 2).map((b) => b.id);
    await save(bg, { number: 1, title: "T", saveQuestion: true, questionContent: { content: "NEW question text" }, snapshots: [snap("new code")], notes: "n2" }, { existingPageId: id });
    const deleted = notion.requests("DELETE").map((r) => r.endpoint.replace("blocks/", ""));
    assert.ok(questionIds.every((q) => !deleted.includes(q)), "Question blocks not deleted");
    const out = notion.outline(id);
    assert.deepEqual(out.slice(0, 3), ["## Question", "old question text", "## Solution(s)"]);
    assert.ok(!out.includes("NEW question text"));
    assert.ok(out.includes("```python\nnew code```") && !out.includes("```python\nold code```"));
    assert.deepEqual(out.slice(-2), ["## Notes", "n2"]);
  });

  test("N11: long page (>100 blocks) is read with pagination; Question section kept intact", async () => {
    const { notion, bg } = setup();
    const filler = Array.from({ length: 120 }, (_, i) => P(`q line ${i}`));
    const id = notion.addPage({ blocks: [H2("Question"), ...filler, H2("Solution(s)"), CODE("old code")] });
    await save(bg, { number: 1, title: "T", saveQuestion: true, questionContent: { content: "x" }, snapshots: [snap("new code")] }, { existingPageId: id });
    const gets = notion.requests("GET", new RegExp(`^blocks/${id}/children`));
    assert.ok(gets.some((g) => g.endpoint.includes("start_cursor=100")), "second page fetched");
    assert.equal(notion.requests("DELETE").length, 2, "only Solution(s) heading + old code deleted");
    const out = notion.outline(id);
    assert.equal(out.length, 1 + 120 + 3);
    assert.equal(out[120], "q line 119");
    assert.equal(out[out.length - 1], "```python\nnew code```");
  });

  test("N12: long page without Question -> every block (all pages of them) replaced", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Solution(s)"), ...Array.from({ length: 130 }, (_, i) => CODE(`c${i}`))] });
    await save(bg, { number: 1, title: "T", snapshots: [snap("new code")] }, { existingPageId: id });
    assert.equal(notion.requests("DELETE").length, 131);
    assert.equal(notion.outline(id).length, 3);
  });
});

// ---------------------------------------------------------------- REGRESSION GUARDS: solution wipe

describe("custom title column + readable column errors", () => {
  test("N59: a database whose title column is 'Name' gets the title there, not in 'Question'", async () => {
    const { notion, bg } = setup({ schema: { Name: { type: "title" } } });
    const r = await save(bg, { number: 1, title: "Two Sum" });
    assert.equal(r.success, true);
    const props = notion.page(r.pageId).properties;
    assert.equal(props.Name.title[0].text.content, "Two Sum");
    assert.equal("Question" in props, false);
  });

  test("N60: the schema PATCH never tries to add a second title column", async () => {
    const { notion, bg } = setup({ schema: { Name: { type: "title" } } });
    await save(bg, { number: 1, title: "Two Sum" });
    const [patch] = notion.requests("PATCH", /^databases\/db1$/);
    assert.equal("Question" in patch.body.properties, false);
    assert.ok("S No." in patch.body.properties);
  });

  test("N61: updates also write the title to the custom column", async () => {
    const { notion, bg } = setup({ schema: { Problem: { type: "title" } } });
    const id = notion.addPage({ properties: { Problem: { title: [] } } });
    await save(bg, { number: 1, title: "Two Sum", snapshots: [], notes: "" }, { existingPageId: id });
    assert.equal(notion.page(id).properties.Problem.title[0].text.content, "Two Sum");
  });

  test("N62: non-column errors (401) are passed through unchanged", async () => {
    const { notion, bg } = setup();
    notion.failWhen((r) => r.endpoint === "pages", 401, { code: "unauthorized", message: "API token is invalid." });
    assert.equal((await save(bg, { number: 1, title: "T" })).error, "API token is invalid.");
  });
});

describe("saveToNotion update: Attempts (issue #3)", () => {
  const props = { number: 1, title: "Two Sum", snapshots: [], notes: "" };

  test("N55: issue #3 - countAttempt reads the current Attempts from Notion and adds 1", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { "S No.": { number: 1 }, Attempts: { number: 5 } } });
    const r = await save(bg, { ...props, countAttempt: true, attempts: 1 }, { existingPageId: id });
    assert.equal(r.attempts, 6);
    assert.deepEqual(notion.page(id).properties.Attempts, { number: 6 });
  });

  test("N56: issue #3 - an edit made directly in Notion is kept (no stale popup value)", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { Attempts: { number: 2 } } });
    notion.page(id).properties.Attempts = { number: 10 }; // user edits Notion after the popup opened
    await save(bg, { ...props, countAttempt: true }, { existingPageId: id });
    assert.deepEqual(notion.page(id).properties.Attempts, { number: 11 });
  });

  test("N57: issue #3 - empty Attempts on an old page counts as 0 -> 1", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage();
    await save(bg, { ...props, countAttempt: true }, { existingPageId: id });
    assert.deepEqual(notion.page(id).properties.Attempts, { number: 1 });
  });

  test("N58: issue #3 - without countAttempt (second save in the same popup) Attempts is untouched", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { Attempts: { number: 4 } } });
    await save(bg, { ...props, countAttempt: false, attempts: 1 }, { existingPageId: id });
    assert.deepEqual(notion.page(id).properties.Attempts, { number: 4 });
    assert.equal(notion.requests("GET", new RegExp(`^pages/${id}$`)).length, 0);
  });
});

describe("saveToNotion update: REGRESSION GUARDS (Dec 2026 solution wipe, prepareSmartUpdate/keepExistingSolutions)", () => {
  const savedPage = (notion, extra = []) =>
    notion.addPage({ blocks: [H2("Solution(s)"), H3("Python3 - Solution 1 (Dec 1, 2026)"), CODE("saved code"), H2("Notes"), P("old note"), ...extra] });

  test("N13: REGRESSION GUARD (Dec 2026 solution wipe) - notes-only update from a second device keeps saved solutions, ignores editor code", async () => {
    const { notion, bg } = setup();
    const id = savedPage(notion);
    await save(bg, { number: 1, title: "T", snapshots: [], code: "editor code", language: "Python3", notes: "new note" }, { existingPageId: id });
    assert.deepEqual(notion.outline(id), ["## Solution(s)", "### Python3 - Solution 1 (Dec 1, 2026)", "```python\nsaved code```", "## Notes", "new note"]);
  });

  test(
    "N14: REGRESSION GUARD (Dec 2026 solution wipe) - carried-over code blocks keep their caption",
    async () => {
      const { notion, bg } = setup();
      const id = savedPage(notion);
      await save(bg, { number: 1, title: "T", snapshots: [], notes: "new note" }, { existingPageId: id });
      const code = notion.page(id).blocks.find((b) => b.type === "code");
      assert.equal(code.code.caption?.[0]?.text?.content ?? code.code.caption?.[0]?.plain_text, "Python3");
    },
  );

  test("N15: REGRESSION GUARD (Dec 2026 solution wipe) - question-only snapshot keeps saved solutions", async () => {
    const { notion, bg } = setup();
    const id = savedPage(notion);
    await save(bg, { number: 1, title: "T", snapshots: [{ type: "question", timestamp: SNAP_TS }], code: "editor code", language: "Python3", notes: "new note" }, { existingPageId: id });
    const out = notion.outline(id);
    assert.deepEqual(out, ["## Solution(s)", "### Python3 - Solution 1 (Dec 1, 2026)", "```python\nsaved code```", "## Notes", "new note"]);
  });

  test("N16: REGRESSION GUARD (Dec 2026 solution wipe) - real snapshots still replace saved solutions", async () => {
    const { notion, bg } = setup();
    const id = savedPage(notion);
    await save(bg, { number: 1, title: "T", snapshots: [snap("fresh code", "Java")], code: "editor code", language: "Java", notes: "old note" }, { existingPageId: id });
    const out = notion.outline(id).join("\n");
    assert.ok(out.includes("```java\nfresh code```"));
    assert.ok(!out.includes("saved code") && !out.includes("editor code"));
  });

  test("N17: REGRESSION GUARD (Dec 2026 solution wipe) - Question -> Solution(s) -> Notes order kept when question is added", async () => {
    const { notion, bg } = setup();
    const id = savedPage(notion);
    // No editor code, so the new content has no Solution(s) section: kept one must go before Notes.
    await save(bg, { number: 1, title: "T", snapshots: [], code: "", saveQuestion: true, questionContent: { content: "Q text" }, notes: "new note" }, { existingPageId: id });
    assert.deepEqual(notion.outline(id), ["## Question", "Q text", "## Solution(s)", "### Python3 - Solution 1 (Dec 1, 2026)", "```python\nsaved code```", "## Notes", "new note"]);
  });

  test("N18: REGRESSION GUARD (Dec 2026 solution wipe) - order kept when Question already exists (preserve-question path)", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Question"), P("Q"), H2("Solution(s)"), CODE("saved code"), H2("Notes"), P("old")] });
    await save(bg, { number: 1, title: "T", snapshots: [], code: "editor code", language: "Python3", saveQuestion: true, questionContent: { content: "Q" }, notes: "new" }, { existingPageId: id });
    assert.deepEqual(notion.outline(id), ["## Question", "Q", "## Solution(s)", "```python\nsaved code```", "## Notes", "new"]);
  });

  test("N19: REGRESSION GUARD (Dec 2026 solution wipe) - page without Solution(s) + no snapshots still saves editor code (backwards compat)", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ blocks: [H2("Notes"), P("old")] });
    await save(bg, { number: 1, title: "T", snapshots: [], code: "editor code", language: "Python3", notes: "new" }, { existingPageId: id });
    assert.deepEqual(notion.outline(id), ["## Solution(s)", "```python\neditor code```", "## Notes", "new"]);
  });
});

// ---------------------------------------------------------------- checkExisting

describe("checkExisting", () => {
  const check = (bg, problemNumber = 1) => bg.send("checkExisting", { apiKey: "secret_test", databaseId: "db1", problemNumber });

  test("N20: not found -> {exists:false}; no problemNumber -> no request", async () => {
    const { notion, bg } = setup();
    assert.deepEqual(await check(bg, 1), { exists: false });
    const [q] = notion.requests("POST", /query$/);
    assert.deepEqual(q.body, { filter: { property: "S No.", number: { equals: 1 } }, page_size: 1 });
    const before = notion.log.length;
    assert.deepEqual(await check(bg, null), { exists: false });
    assert.equal(notion.log.length, before);
  });

  test("N21: found -> all fields, notes parsed from the Notes section, hasQuestion", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({
      properties: {
        "S No.": { number: 1 },
        Tag: { multi_select: [{ name: "Array" }] },
        "My Expertise": { select: { name: "Medium" } },
        Remark: { rich_text: [{ plain_text: "tricky" }] },
        "Alternative Method Tags": { multi_select: [{ name: "DP" }] },
        Done: { checkbox: true },
        "Time Complexity": { select: { name: "O(n)" } },
        "Space Complexity": { select: { name: "O(1)" } },
        Attempts: { number: 3 },
      },
      blocks: [H2("Question"), P("q"), H2("Solution(s)"), CODE("code"), H2("Notes"), P("line1"), BUL("b"), NUM("n")],
    });
    const r = await check(bg);
    assert.equal(r.exists, true);
    assert.equal(r.pageId, id);
    assert.deepEqual(r.tags, ["Array"]);
    assert.equal(r.expertise, "Medium");
    assert.equal(r.remark, "tricky");
    assert.deepEqual(r.altMethods, ["DP"]);
    assert.equal(r.done, true);
    assert.equal(r.notes, "line1\n- b\n1. n");
    assert.equal(r.timeComplexity, "O(n)");
    assert.equal(r.spaceComplexity, "O(1)");
    assert.equal(r.attempts, 3);
    assert.equal(r.hasQuestion, true);
  });

  test("N22: defaults when properties are missing (attempts 1, no question)", async () => {
    const { notion, bg } = setup();
    notion.addPage({ properties: { "S No.": { number: 1 } }, blocks: [H2("Solution(s)"), CODE("c")] });
    const r = await check(bg);
    assert.equal(r.exists, true);
    assert.deepEqual(r.tags, []);
    assert.equal(r.expertise, null);
    assert.equal(r.remark, "");
    assert.deepEqual(r.altMethods, []);
    assert.equal(r.done, false);
    assert.equal(r.notes, "");
    assert.equal(r.timeComplexity, "");
    assert.equal(r.spaceComplexity, "");
    assert.equal(r.attempts, 1);
    assert.equal(r.hasQuestion, false);
  });

  test("N23: query error -> {exists:false}", async () => {
    const { notion, bg } = setup();
    notion.failWhen((r) => r.endpoint.endsWith("/query"), 401, { code: "unauthorized", message: "API token is invalid." });
    assert.deepEqual(await check(bg), { exists: false });
  });

  test(
    "N24: notes on a long page (>100 blocks) are still found",
    async () => {
      const { notion, bg } = setup();
      notion.addPage({ properties: { "S No.": { number: 1 } }, blocks: [H2("Solution(s)"), ...Array.from({ length: 120 }, (_, i) => CODE(`c${i}`)), H2("Notes"), P("keep me")] });
      const r = await check(bg);
      assert.equal(r.notes, "keep me");
    },
  );
});

// ---------------------------------------------------------------- verifyConnection

describe("verifyConnection", () => {
  const verify = (bg) => bg.send("verifyConnection", { apiKey: "secret_test", databaseId: "db1" });

  test("N25: success returns the database title", async () => {
    const { notion, bg } = setup();
    assert.deepEqual(await verify(bg), { success: true, databaseName: "My LeetCode DB" });
    assert.deepEqual(notion.log.map((r) => `${r.method} ${r.endpoint}`), ["GET databases/db1"]);
  });

  test("N26: untitled database (title: []) falls back to the default name", async () => {
    // Harness gap: fakeNotion always returns a one-element title, so strip it here.
    const { bg } = setup({
      fetch: (notion) => async (url, o) => {
        const r = await notion.fetch(url, o);
        const body = await r.json();
        return resp(r.status, { ...body, title: [] });
      },
    });
    assert.deepEqual(await verify(bg), { success: true, databaseName: "User's Leetion Template" });
  });

  for (const [n, status, code, want] of [
    ["N27", 401, "unauthorized", /Invalid API key/],
    ["N28", 404, "object_not_found", /Database not found/],
    ["N29", 403, "restricted_resource", /Access denied/],
  ]) {
    test(`${n}: ${status} without a message maps to a friendly error`, async () => {
      const { notion, bg } = setup();
      notion.failWhen(() => true, status, { code });
      const r = await verify(bg);
      assert.equal(r.success, false);
      assert.match(r.error, want);
    });
  }

  for (const [n, status, body, want] of [
    ["N30", 401, { object: "error", status: 401, code: "unauthorized", message: "API token is invalid." }, /Invalid API key/],
    ["N31", 404, { object: "error", status: 404, code: "object_not_found", message: "Could not find database with ID: db1. Make sure the relevant pages and databases are shared with your integration." }, /Database not found/],
    ["N32", 403, { object: "error", status: 403, code: "restricted_resource", message: "Insufficient permissions for this endpoint." }, /Access denied/],
  ]) {
    test(
      `${n}: ${status} with Notion's real error body maps to a friendly error`,
      async () => {
        const { notion, bg } = setup();
        notion.failWhen(() => true, status, body);
        assert.match((await verify(bg)).error, want);
      },
    );
  }
});

// ---------------------------------------------------------------- updateSpacedRepetition

describe("updateSpacedRepetition", () => {
  const update = (bg, data) => bg.send("updateSpacedRepetition", { apiKey: "secret_test", ...data });

  test("N33: date = local today + days; countAttempt adds 1 to Notion's Attempts", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { Attempts: { number: 3 } } });
    assert.deepEqual(await update(bg, { pageId: id, days: 30, countAttempt: true }), { success: true, date: "2027-01-17", attempts: 4 });
    const [patch] = notion.requests("PATCH", new RegExp(`^pages/${id}$`));
    assert.deepEqual(patch.body, { properties: { "Spaced Repetition": { date: { start: "2027-01-17" } }, Attempts: { number: 4 } } });
  });

  test("N34: attempts omitted -> only the date is PATCHed", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage({ properties: { Attempts: { number: 2 } } });
    await update(bg, { pageId: id, days: 1 });
    assert.deepEqual(Object.keys(notion.requests("PATCH")[0].body.properties), ["Spaced Repetition"]);
    assert.deepEqual(notion.page(id).properties["Spaced Repetition"], { date: { start: "2026-12-19" } });
    assert.deepEqual(notion.page(id).properties.Attempts, { number: 2 });
  });

  test("N35: days 0 or undefined write a valid date (today), never 'Invalid Date'", async () => {
    const { notion, bg } = setup();
    const id = notion.addPage();
    assert.deepEqual(await update(bg, { pageId: id, days: 0 }), { success: true, date: TODAY });
    assert.deepEqual(await update(bg, { pageId: id }), { success: true, date: TODAY });
  });

  test("N36: Notion error -> {success:false, error}", async () => {
    const { bg } = setup();
    const r = await update(bg, { pageId: "missing", days: 1 });
    assert.equal(r.success, false);
    assert.equal(r.error, "Could not find page");
  });
});

// ---------------------------------------------------------------- getStats

describe("getStats", () => {
  const stats = (bg) => bg.send("getStats", { apiKey: "secret_test", databaseId: "db1" });
  const lvl = (name, sr) => ({ Level: { select: { name } }, ...(sr ? { "Spaced Repetition": { date: { start: sr } } } : {}) });

  test("N37: counts by level and due-for-review (<= local today)", async () => {
    const { notion, bg } = setup();
    notion.addPage({ properties: lvl("Easy", "2026-12-01") });
    notion.addPage({ properties: lvl("Easy", TODAY) });
    notion.addPage({ properties: lvl("Medium", "2026-12-19") });
    notion.addPage({ properties: lvl("Hard") });
    notion.addPage({ properties: {} });
    assert.deepEqual(await stats(bg), { success: true, total: 5, easy: 2, medium: 1, hard: 1, dueForReview: 2 });
  });

  test("N38: Notion error -> {success:false, error}", async () => {
    const { notion, bg } = setup();
    notion.failWhen(() => true, 401, { message: "API token is invalid." });
    assert.deepEqual(await stats(bg), { success: false, error: "API token is invalid." });
  });

  test(
    "N39: counts every problem in a database with >100 pages",
    async () => {
      const { notion, bg } = setup({ fetch: paginatedQueries });
      for (let i = 0; i < 130; i++) notion.addPage({ properties: lvl("Easy") });
      const r = await stats(bg);
      assert.equal(r.total, 130);
      assert.equal(r.easy, 130);
    },
  );
});

// ---------------------------------------------------------------- install / alarms / due-review notifications

describe("onInstalled / onStartup / onAlarm -> checkDueReviews", () => {
  const SETTINGS = { notionApiKey: "secret_test", notionDatabaseId: "db1" };
  const due = (notion, start) => notion.addPage({ properties: { "Spaced Repetition": { date: { start } } } });

  test("N40: install opens onboarding and creates the hourly checkReviews alarm", async () => {
    const { chrome } = setup();
    chrome.listeners.onInstalled({ reason: "install" });
    await flush();
    assert.deepEqual(plain(chrome.created.tabs), [{ url: "chrome-extension://test/onboarding.html" }]);
    assert.deepEqual(plain(chrome.created.alarms), [{ name: "checkReviews", periodInMinutes: 60 }]);
  });

  test("N41: no onboarding tab on update or when onboarding is already complete; alarm still created", async () => {
    for (const [reason, sync] of [["update", {}], ["install", { onboardingComplete: true }]]) {
      const { chrome } = setup({ sync });
      chrome.listeners.onInstalled({ reason });
      await flush();
      assert.deepEqual(plain(chrome.created.tabs), [], `${reason}`);
      assert.equal(chrome.created.alarms.length, 1);
    }
  });

  test("N42: checkReviews alarm queries due pages with local today and notifies with the count", async () => {
    const { notion, chrome } = setup({ sync: SETTINGS });
    due(notion, "2026-12-10");
    due(notion, TODAY);
    due(notion, "2026-12-19");
    chrome.listeners.onAlarm({ name: "checkReviews" });
    await flush();
    const [q] = notion.requests("POST", /^databases\/db1\/query$/);
    assert.deepEqual(q.body, { page_size: 100, filter: { property: "Spaced Repetition", date: { on_or_before: TODAY } } });
    assert.equal(chrome.created.notifications.length, 1);
    const [id, opts] = chrome.created.notifications[0];
    assert.equal(id, `reviewReminder-${TODAY}`);
    assert.equal(opts.message, "You have 2 problems due for review today.");
  });

  test("N43: one due -> singular message; none due -> no notification", async () => {
    const one = setup({ sync: SETTINGS });
    due(one.notion, TODAY);
    one.chrome.listeners.onAlarm({ name: "checkReviews" });
    await flush();
    assert.equal(one.chrome.created.notifications[0][1].message, "You have 1 problem due for review today.");

    const none = setup({ sync: SETTINGS });
    due(none.notion, "2026-12-19");
    none.chrome.listeners.onAlarm({ name: "checkReviews" });
    await flush();
    assert.equal(none.chrome.created.notifications.length, 0);
  });

  test("N44: other alarm names and missing settings make no Notion request", async () => {
    const a = setup({ sync: SETTINGS });
    a.chrome.listeners.onAlarm({ name: "somethingElse" });
    await flush();
    assert.equal(a.notion.log.length, 0);

    const b = setup();
    b.chrome.listeners.onAlarm({ name: "checkReviews" });
    await flush();
    assert.equal(b.notion.log.length, 0);
  });

  test("N45: onStartup checks due reviews; a Notion error is swallowed", async () => {
    const { notion, chrome } = setup({ sync: SETTINGS });
    due(notion, TODAY);
    chrome.listeners.onStartup();
    await flush();
    assert.equal(chrome.created.notifications.length, 1);

    const bad = setup({ sync: SETTINGS });
    bad.notion.failWhen(() => true, 401, { message: "nope" });
    bad.chrome.listeners.onStartup();
    await flush();
    assert.equal(bad.chrome.created.notifications.length, 0);
  });
});

// ---------------------------------------------------------------- notionRequest retry matrix

describe("notionRequest retry matrix: REGRESSION GUARD (Dec 2026 retry rewrite)", () => {
  /** Records every sleep() delay (harness setTimeout runs immediately). */
  const recordSleeps = (bg) => {
    const delays = [];
    bg.setTimeout = (fn, ms) => (delays.push(ms), fn(), 0);
    return delays;
  };

  test("N46: REGRESSION GUARD (Dec 2026) - 4xx fails on the first try", async () => {
    const { notion, bg } = setup();
    notion.failWhen((r) => r.endpoint === "pages", 400, { code: "validation_error", message: "Tag is not a property" });
    const r = await save(bg, { number: 1, title: "T" });
    assert.equal(r.success, false);
    assert.match(r.error, /^Notion rejected a column: Tag is not a property .*README/);
    assert.equal(notion.requests("POST", /^pages$/).length, 1);
  });

  test("N47: REGRESSION GUARD (Dec 2026) - 429 is retried honoring Retry-After, even for POST pages", async () => {
    const { notion, bg } = setup();
    const delays = recordSleeps(bg);
    notion.failWhen((r) => r.endpoint === "pages", 429, { code: "rate_limited" }, 2, { "Retry-After": "3" });
    const r = await save(bg, { number: 1, title: "T" });
    assert.equal(r.success, true);
    assert.equal(notion.requests("POST", /^pages$/).length, 3);
    assert.equal(notion.pages().length, 1);
    assert.deepEqual(delays, [3000, 3000]);
  });

  test("N48: REGRESSION GUARD (Dec 2026) - 429 without Retry-After waits 2s; gives up after 5 attempts with an error, not undefined", async () => {
    const { notion, bg } = setup();
    const delays = recordSleeps(bg);
    notion.failWhen((r) => r.endpoint.endsWith("/query"), 429, { code: "rate_limited", message: "Rate limited" });
    const r = await bg.send("getStats", { apiKey: "secret_test", databaseId: "db1" });
    assert.deepEqual(r, { success: false, error: "Rate limited" });
    assert.equal(notion.requests("POST", /query$/).length, 5);
    assert.deepEqual(delays, [2000, 2000, 2000, 2000]);
  });

  test("N49: REGRESSION GUARD (Dec 2026) - network error on GET retried (3 attempts max, backoff 1s/2s)", async () => {
    const ok = setup();
    const delays = recordSleeps(ok.bg);
    ok.notion.failWhen((r) => r.method === "GET", "network", null, 2);
    assert.equal((await ok.bg.send("verifyConnection", { apiKey: "k", databaseId: "db1" })).success, true);
    assert.equal(ok.notion.requests("GET").length, 3);
    assert.deepEqual(delays, [1000, 2000]);

    const down = setup();
    down.notion.failWhen((r) => r.method === "GET", "network");
    const r = await down.bg.send("verifyConnection", { apiKey: "k", databaseId: "db1" });
    assert.deepEqual(r, { success: false, error: "Failed to fetch" });
    assert.equal(down.notion.requests("GET").length, 3);
  });

  test("N50: REGRESSION GUARD (Dec 2026) - 5xx retried for /query and DELETE", async () => {
    const { notion, bg } = setup();
    notion.failWhen((r) => r.endpoint.endsWith("/query"), 502, null, 2);
    assert.equal((await bg.send("getStats", { apiKey: "k", databaseId: "db1" })).success, true);
    assert.equal(notion.requests("POST", /query$/).length, 3);

    const id = notion.addPage({ blocks: [H2("Solution(s)"), CODE("old")] });
    notion.failWhen((r) => r.method === "DELETE", 503, null, 1);
    const r = await save(bg, { number: 1, title: "T", snapshots: [snap("new")] }, { existingPageId: id });
    assert.equal(r.success, true);
    assert.equal(notion.requests("DELETE").length, 3, "2 blocks + 1 retry");
    assert.ok(!notion.outline(id).includes("```python\nold```"));
  });

  test("N51: REGRESSION GUARD (Dec 2026) - POST pages never re-sent after network error or 5xx", async () => {
    for (const status of ["network", 500]) {
      const { notion, bg } = setup();
      notion.failWhen((r) => r.endpoint === "pages", status, { message: "boom" }, 1);
      const r = await save(bg, { number: 1, title: "T" });
      assert.equal(r.success, false, String(status));
      assert.equal(notion.requests("POST", /^pages$/).length, 1, String(status));
    }
  });

  test("N52: REGRESSION GUARD (Dec 2026) - PATCH block children never re-sent after network error or 5xx", async () => {
    for (const status of ["network", 500]) {
      const { notion, bg } = setup();
      const id = notion.addPage({ blocks: [H2("Solution(s)"), CODE("old")] });
      notion.failWhen((r) => r.method === "PATCH" && r.endpoint.endsWith("/children"), status, { message: "boom" }, 1);
      const r = await save(bg, { number: 1, title: "T", snapshots: [snap("new")] }, { existingPageId: id });
      assert.equal(r.success, false, String(status));
      assert.equal(notion.requests("PATCH", /\/children$/).length, 1, String(status));
    }
  });

  test("N53: REGRESSION GUARD (Dec 2026) - non-JSON error body still gives a status-bearing error", async () => {
    const { bg } = setup({
      fetch: () => async () => ({ status: 400, ok: false, headers: { get: () => null }, json: async () => { throw new SyntaxError("Unexpected token <"); } }),
    });
    const r = await bg.send("updateSpacedRepetition", { apiKey: "k", pageId: "p", days: 1 });
    assert.equal(r.success, false);
    assert.match(r.error, /API error: 400/);
  });
});

// ---------------------------------------------------------------- routing

describe("message routing", () => {
  test("N54: unknown action -> {success:false, error}", async () => {
    const { bg } = setup();
    assert.deepEqual(await bg.send("doTheThing", {}), { success: false, error: "Unknown action: doTheThing" });
  });
});
