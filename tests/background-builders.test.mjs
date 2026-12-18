/**
 * Pure builder/parser functions in background.js (no Notion traffic).
 * Sentinels: B1..Bn. Run with `npm test`.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadBackground, fixedDate } from "./harness.mjs";

// Objects built inside the vm have another realm's prototypes; deepEqual
// checks prototypes, so compare JSON-shaped copies.
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const eq = (a, b, msg) => assert.deepEqual(plain(a), plain(b), msg);
const bg = loadBackground();

/** Runs `fn` with process TZ set, restoring it after. */
function withTZ(tz, fn) {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
}

/** background.js with "now" fixed at a LOCAL wall-clock time. */
const bgAtLocal = (...parts) => loadBackground({ Date: fixedDate(new Date(...parts).toISOString()) });

const text = (b) => (b[b.type].rich_text || []).map((r) => r.text.content).join("");
const types = (blocks) => blocks.map((b) => b.type);
const OFF = { bold: false, italic: false, strikethrough: false, underline: false, code: false };
const seg = (content, ann = {}) => ({ type: "text", text: { content }, annotations: { ...OFF, ...ann } });

// API-shaped blocks (what GET blocks/{id}/children returns).
const apiBlock = (type, content, extra = {}) => ({
  id: `id-${Math.random()}`,
  type,
  [type]: { rich_text: [{ type: "text", plain_text: content, text: { content }, href: null }], ...extra },
});

// ------------------------------------------------------------------ localDateString

describe("localDateString", () => {
  test("B1: today and N days out, formatted YYYY-MM-DD with zero padding", () => {
    const ctx = bgAtLocal(2026, 0, 5, 9, 0);
    assert.equal(ctx.localDateString(), "2026-01-05");
    assert.equal(ctx.localDateString(0), "2026-01-05");
    assert.equal(ctx.localDateString(4), "2026-01-09");
  });

  test("B2: rolls over month and year boundaries", () => {
    const ctx = bgAtLocal(2026, 11, 18, 12, 0);
    assert.equal(ctx.localDateString(14), "2027-01-01");
    assert.equal(ctx.localDateString(30), "2027-01-17");
    assert.equal(ctx.localDateString(-18), "2026-11-30");
  });

  test("B3: REGRESSION GUARD (Dec 2026, UTC date bug) - 23:30 local stays today, whatever the machine TZ", () => {
    const ctx = bgAtLocal(2026, 11, 18, 23, 30);
    assert.equal(ctx.localDateString(), "2026-12-18");
    assert.equal(ctx.localDateString(1), "2026-12-19");
  });

  test("B4: REGRESSION GUARD (Dec 2026, UTC date bug) - 22:30 in Los Angeles (already Dec 19 UTC) gives Dec 18", () => {
    withTZ("America/Los_Angeles", () => {
      const ctx = loadBackground({ Date: fixedDate("2026-12-19T06:30:00Z") });
      assert.equal(new Date("2026-12-19T06:30:00Z").getDate(), 18, "TZ override took effect");
      assert.equal(ctx.localDateString(), "2026-12-18");
      assert.equal(ctx.localDateString(7), "2026-12-25");
    });
  });

  test("B5: adding days across a DST change still lands on the right calendar day", () => {
    withTZ("America/New_York", () => {
      const ctx = bgAtLocal(2027, 2, 13, 23, 30); // DST starts Mar 14 2027
      assert.equal(ctx.localDateString(1), "2027-03-14");
      assert.equal(ctx.localDateString(2), "2027-03-15");
    });
  });
});

// ------------------------------------------------------------------ buildProperties

describe("buildProperties", () => {
  const ctx = bgAtLocal(2026, 11, 18, 12, 0);

  test("B6: every field is mapped for a full problem", () => {
    const p = plain(
      ctx.buildProperties(
        {
          title: "Two Sum",
          number: 1,
          url: "https://leetcode.com/problems/two-sum/",
          tags: ["Array", "Hash Table"],
          difficulty: "Easy",
          expertise: "Medium",
          remark: "use a map",
          altMethods: "Brute Force, Sorting",
          done: true,
          timeComplexity: "O(n)",
          spaceComplexity: "O(n)",
        },
        null,
        7,
      ),
    );
    eq(p, {
      Question: { title: [{ text: { content: "Two Sum" } }] },
      "S No.": { number: 1 },
      "Question Link": { url: "https://leetcode.com/problems/two-sum/" },
      Tag: { multi_select: [{ name: "Array" }, { name: "Hash Table" }] },
      Level: { select: { name: "Easy" } },
      "My Expertise": { select: { name: "Medium" } },
      Remark: { rich_text: [{ type: "text", text: { content: "use a map" } }] },
      "Alternative Method Tags": { multi_select: [{ name: "Brute Force" }, { name: "Sorting" }] },
      Done: { checkbox: true },
      "Date (of first attempt)": { date: { start: "2026-12-18" } },
      "Time Complexity": { select: { name: "O(n)" } },
      "Space Complexity": { select: { name: "O(n)" } },
      Attempts: { number: 1 },
      "Spaced Repetition": { date: { start: "2026-12-25" } },
    });
  });

  test("B7: empty problem gives only title fallback, Done=false and first-attempt date", () => {
    eq(plain(ctx.buildProperties({}, null, 0)), {
      Question: { title: [{ text: { content: "Untitled Problem" } }] },
      Done: { checkbox: false },
      "Date (of first attempt)": { date: { start: "2026-12-18" } },
      Attempts: { number: 1 },
    });
  });

  test("B8: updating an existing page never overwrites the first-attempt date", () => {
    const p = ctx.buildProperties({ title: "X" }, "page-123", 0);
    assert.equal("Date (of first attempt)" in p, false);
  });

  test("B9: Spaced Repetition = local date + N days; omitted for 0, undefined, null, negative", () => {
    assert.equal(ctx.buildProperties({}, null, 1)["Spaced Repetition"].date.start, "2026-12-19");
    assert.equal(ctx.buildProperties({}, null, 30)["Spaced Repetition"].date.start, "2027-01-17");
    for (const days of [0, undefined, null, -3]) {
      assert.equal("Spaced Repetition" in ctx.buildProperties({}, null, days), false, `days=${days}`);
    }
  });

  test("B10: REGRESSION GUARD (Dec 2026, UTC date bug) - evening save in Los Angeles dates by local day", () => {
    withTZ("America/Los_Angeles", () => {
      const la = loadBackground({ Date: fixedDate("2026-12-19T06:30:00Z") }); // Dec 18, 22:30 PST
      const p = la.buildProperties({ title: "X" }, null, 3);
      assert.equal(p["Date (of first attempt)"].date.start, "2026-12-18");
      assert.equal(p["Spaced Repetition"].date.start, "2026-12-21");
    });
  });

  test("B11: issue #3 - a new page starts at Attempts 1; updates leave Attempts to nextAttemptCount", () => {
    assert.equal(ctx.buildProperties({}, null, 0).Attempts.number, 1);
    assert.equal(ctx.buildProperties({ attempts: 9 }, null, 0).Attempts.number, 1, "popup value is ignored");
    assert.equal("Attempts" in ctx.buildProperties({}, "page-1", 0), false);
  });

  test("B12: altMethods accepts a comma string (trimmed, blanks dropped) or an array", () => {
    const names = (p) => p["Alternative Method Tags"]?.multi_select.map((m) => m.name);
    eq(plain(names(ctx.buildProperties({ altMethods: " BFS ,DFS,, ,DP " }, null, 0))), ["BFS", "DFS", "DP"]);
    eq(plain(names(ctx.buildProperties({ altMethods: ["Two Pointers"] }, null, 0))), ["Two Pointers"]);
    assert.equal(names(ctx.buildProperties({ altMethods: " , ," }, null, 0)), undefined);
    assert.equal(names(ctx.buildProperties({ altMethods: "" }, null, 0)), undefined);
  });

  test("B13: empty tags array and number 0 produce no property", () => {
    const p = ctx.buildProperties({ tags: [], number: 0 }, null, 0);
    assert.equal("Tag" in p, false);
    assert.equal("S No." in p, false);
  });

  test("B14: a Remark over 2000 chars is split into rich_text chunks that rejoin losslessly", () => {
    const remark = ("word ".repeat(900)).trim(); // ~4500 chars
    const rt = ctx.buildProperties({ remark }, null, 0).Remark.rich_text;
    assert.ok(rt.length >= 3);
    for (const r of rt) assert.ok(r.text.content.length <= 2000);
    assert.equal(rt.map((r) => r.text.content).join(""), remark);
  });
});

// ------------------------------------------------------------------ buildPageContent

describe("buildPageContent", () => {
  const TS = new Date(2026, 11, 18, 12).getTime();
  const dateLabel = new Date(TS).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

  test("B15: empty problem builds no blocks", () => {
    eq(plain(bg.buildPageContent({})), []);
  });

  test("B16: question section only when saveQuestion AND content are set", () => {
    const qc = { content: "Find two numbers.", examples: [], constraints: [] };
    eq(plain(bg.buildPageContent({ saveQuestion: false, questionContent: qc })), []);
    eq(plain(bg.buildPageContent({ saveQuestion: true, questionContent: { content: "" } })), []);
    const blocks = bg.buildPageContent({ saveQuestion: true, questionContent: qc });
    eq(types(blocks), ["heading_2", "paragraph"]);
    assert.equal(text(blocks[0]), "Question");
    assert.equal(text(blocks[1]), "Find two numbers.");
  });

  test("B17: without a description, content is trimmed at 'Example N' / 'Example:'", () => {
    const desc = (content) => text(bg.buildPageContent({ saveQuestion: true, questionContent: { content } })[1]);
    assert.equal(desc("Given nums.\n\nExample 1:\nInput: [1]"), "Given nums.");
    assert.equal(desc("Given nums. example: foo"), "Given nums.");
    assert.equal(desc("No examples here."), "No examples here.");
  });

  test("B18: a provided description wins over content", () => {
    const blocks = bg.buildPageContent({
      saveQuestion: true,
      questionContent: { content: "Long text Example 1: x", description: "Short **desc**" },
    });
    eq(plain(blocks[1].paragraph.rich_text), [seg("Short "), seg("desc", { bold: true })]);
  });

  test("B19: examples render bold label, Input/Output code, optional Explanation quote, and a spacer", () => {
    const blocks = bg.buildPageContent({
      saveQuestion: true,
      questionContent: {
        content: "Desc",
        examples: [
          { number: 1, input: "nums = [2,7]", output: "[0,1]", explanation: "2 + 7 = 9" },
          { number: 2, input: "nums = [3,3]", output: "[0,1]" },
        ],
      },
    });
    const ex = blocks.slice(2);
    eq(types(ex), [
      "heading_3",
      "paragraph", "paragraph", "code", "paragraph", "code", "paragraph", "quote", "paragraph",
      "paragraph", "paragraph", "code", "paragraph", "code", "paragraph",
    ]);
    assert.equal(text(ex[0]), "Examples");
    assert.equal(text(ex[1]), "Example 1:");
    assert.equal(ex[1].paragraph.rich_text[0].annotations.bold, true);
    assert.equal(text(ex[3]), "nums = [2,7]");
    assert.equal(ex[3].code.language, "plain text");
    assert.equal(text(ex[5]), "[0,1]");
    assert.equal(text(ex[6]), "Explanation:");
    assert.equal(text(ex[7]), "2 + 7 = 9");
    eq(plain(ex[8].paragraph.rich_text), [], "spacer is an empty paragraph");
    assert.equal(text(ex[9]), "Example 2:");
    eq(plain(ex[14].paragraph.rich_text), []);
  });

  test("B20: constraints become a 'Constraints' H3 plus one bullet each", () => {
    const blocks = bg.buildPageContent({
      saveQuestion: true,
      questionContent: { content: "Desc", constraints: ["1 <= n <= 10^4", "-10^9 <= nums[i]"] },
    });
    eq(types(blocks.slice(2)), ["heading_3", "bulleted_list_item", "bulleted_list_item"]);
    assert.equal(text(blocks[2]), "Constraints");
    eq(blocks.slice(3).map(text), ["1 <= n <= 10^4", "-10^9 <= nums[i]"]);
  });

  test("B21: snapshots become 'Solution(s)' with 'Lang - Solution N (date)' H3s and mapped code blocks", () => {
    const blocks = bg.buildPageContent({
      snapshots: [
        { language: "Python3", code: "class Solution: pass", timestamp: TS },
        { language: "C++", code: "int main(){}", timestamp: TS },
      ],
      code: "ignored editor code",
      language: "Java",
    });
    eq(types(blocks), ["heading_2", "heading_3", "code", "heading_3", "code"]);
    assert.equal(text(blocks[0]), "Solution(s)");
    assert.equal(text(blocks[1]), `Python3 - Solution 1 (${dateLabel})`);
    assert.match(text(blocks[1]), /2026/);
    assert.equal(text(blocks[2]), "class Solution: pass");
    assert.equal(blocks[2].code.language, "python");
    eq(plain(blocks[2].code.caption), [{ type: "text", text: { content: "Python3" } }]);
    assert.equal(text(blocks[3]), `C++ - Solution 2 (${dateLabel})`);
    assert.equal(blocks[4].code.language, "c++");
  });

  test("B22: LANGUAGE_MAP aliases map to Notion languages; unknown falls back to 'plain text'", () => {
    const lang = (language) => bg.buildPageContent({ snapshots: [{ language, code: "x", timestamp: TS }] })[2].code.language;
    assert.equal(lang("MySQL"), "sql");
    assert.equal(lang("PostgreSQL"), "sql");
    assert.equal(lang("Pandas"), "python");
    assert.equal(lang("React"), "javascript");
    assert.equal(lang("C#"), "c#");
    assert.equal(lang("Brainfuck"), "plain text");
    assert.equal(lang(undefined), "plain text");
  });

  test("B23: long snapshot code is split into code blocks under NOTION_TEXT_LIMIT (1900) that rejoin to the original", () => {
    const code = Array.from({ length: 300 }, (_, i) => `    line_${i} = compute(${i})  # step`).join("\n");
    const codeBlocks = bg.buildPageContent({ snapshots: [{ language: "Python3", code, timestamp: TS }] }).filter((b) => b.type === "code");
    assert.ok(codeBlocks.length > 1);
    for (const b of codeBlocks) {
      assert.ok(text(b).length <= 1900, `chunk length ${text(b).length}`);
      assert.equal(b.code.language, "python");
    }
    assert.equal(codeBlocks.map(text).join("\n"), code);
  });

  test("B24: question-type snapshots are skipped", () => {
    const blocks = bg.buildPageContent({
      snapshots: [
        { type: "question", language: "Text", code: "the question", timestamp: TS },
        { language: "Go", code: "func f() {}", timestamp: TS },
      ],
    });
    eq(types(blocks), ["heading_2", "heading_3", "code"]);
    assert.equal(text(blocks[2]), "func f() {}");
  });

  test("B25: the first real solution is numbered 1 even after a skipped question snapshot", () => {
    const blocks = bg.buildPageContent({
      snapshots: [
        { type: "question", language: "Text", code: "q", timestamp: TS },
        { language: "Go", code: "func f() {}", timestamp: TS },
      ],
    });
    assert.match(text(blocks[1]), /^Go - Solution 1 \(/);
  });

  test("B26: without snapshots, falls back to problem.code; blank code gives no Solution(s)", () => {
    const blocks = bg.buildPageContent({ snapshots: [], code: "print(1)", language: "Python" });
    eq(types(blocks), ["heading_2", "code"]);
    assert.equal(text(blocks[0]), "Solution(s)");
    assert.equal(blocks[1].code.language, "python");
    assert.equal(text(blocks[1]), "print(1)");
    eq(plain(bg.buildPageContent({ code: "  \n\t " })), []);
    assert.equal(bg.buildPageContent({ code: "x", language: "Cobol" })[1].code.language, "plain text");
  });

  test("B27: Notes section only when notes are non-blank, parsed as markdown", () => {
    eq(plain(bg.buildPageContent({ notes: "  \n \n" })), []);
    const blocks = bg.buildPageContent({ notes: "- use **hashmap**" });
    eq(types(blocks), ["heading_2", "bulleted_list_item"]);
    assert.equal(text(blocks[0]), "Notes");
    assert.equal(blocks[1].bulleted_list_item.rich_text[1].annotations.bold, true);
  });

  test("B28: sections appear in order Question, Solution(s), Notes", () => {
    const blocks = bg.buildPageContent({
      saveQuestion: true,
      questionContent: { content: "Desc" },
      snapshots: [{ language: "Java", code: "class S {}", timestamp: TS }],
      notes: "remember edge cases",
    });
    const h2 = blocks.filter((b) => b.type === "heading_2").map(text);
    eq(h2, ["Question", "Solution(s)", "Notes"]);
    assert.equal(text(blocks.at(-1)), "remember edge cases");
  });
});

// ------------------------------------------------------------------ parseNotesToBlocks

describe("parseNotesToBlocks", () => {
  test("B29: # / ## / ### become heading_1/2/3 with rich text", () => {
    const blocks = bg.parseNotesToBlocks("# One\n## Two **b**\n### Three");
    eq(types(blocks), ["heading_1", "heading_2", "heading_3"]);
    eq(blocks.map(text), ["One", "Two b", "Three"]);
    assert.equal(blocks[1].heading_2.rich_text[1].annotations.bold, true);
  });

  test("B30: '#' without a space and '####' are plain text, not headings", () => {
    const blocks = bg.parseNotesToBlocks("#tag\n#### four");
    eq(types(blocks), ["paragraph"]);
    assert.equal(text(blocks[0]), "#tag\n#### four");
  });

  test("B31: '-' and '*' bullets, '1.' and '1)' numbered items; indentation is ignored", () => {
    const blocks = bg.parseNotesToBlocks("- a\n* b\n   - c\n1. x\n12) y");
    eq(types(blocks), ["bulleted_list_item", "bulleted_list_item", "bulleted_list_item", "numbered_list_item", "numbered_list_item"]);
    eq(blocks.map(text), ["a", "b", "c", "x", "y"]);
  });

  test("B32: '*italic*' at line start is a paragraph with italic text, not a bullet", () => {
    const blocks = bg.parseNotesToBlocks("*italic line*");
    eq(types(blocks), ["paragraph"]);
    eq(plain(blocks[0].paragraph.rich_text), [seg("italic line", { italic: true })]);
  });

  test("B33: consecutive text lines group into ONE paragraph joined by \\n (lines trimmed)", () => {
    const blocks = bg.parseNotesToBlocks("first line  \n   second line\nthird");
    assert.equal(blocks.length, 1);
    assert.equal(text(blocks[0]), "first line\nsecond line\nthird");
  });

  test("B34: empty lines flush the paragraph and add an empty paragraph", () => {
    const blocks = bg.parseNotesToBlocks("a\n\nb");
    eq(types(blocks), ["paragraph", "paragraph", "paragraph"]);
    assert.equal(text(blocks[0]), "a");
    eq(plain(blocks[1].paragraph.rich_text), []);
    assert.equal(text(blocks[2]), "b");
  });

  test("B35: a list item between text lines splits them into separate paragraphs", () => {
    const blocks = bg.parseNotesToBlocks("intro\n- item\noutro");
    eq(types(blocks), ["paragraph", "bulleted_list_item", "paragraph"]);
    eq(blocks.map(text), ["intro", "item", "outro"]);
  });

  test("B36: grouped text over 2000 chars is split into several paragraphs, nothing lost", () => {
    const lines = Array.from({ length: 120 }, (_, i) => `note line number ${i} with some words`);
    const blocks = bg.parseNotesToBlocks(lines.join("\n"));
    assert.ok(blocks.length > 1);
    assert.ok(blocks.every((b) => b.type === "paragraph"));
    assert.equal(blocks.map(text).join(""), lines.join("\n"));
  });
});

// ------------------------------------------------------------------ parseRichText

describe("parseRichText", () => {
  test("B37: empty and whitespace-only give []", () => {
    eq(plain(bg.parseRichText("")), []);
    eq(plain(bg.parseRichText("   ")), []);
    eq(plain(bg.parseRichText(undefined)), []);
  });

  test("B38: plain text is one unannotated segment", () => {
    eq(plain(bg.parseRichText("hello world")), [seg("hello world")]);
  });

  test("B39: **bold**, *italic*, _italic_, ***bold italic***", () => {
    eq(plain(bg.parseRichText("**b**")), [seg("b", { bold: true })]);
    eq(plain(bg.parseRichText("*i*")), [seg("i", { italic: true })]);
    eq(plain(bg.parseRichText("_i_")), [seg("i", { italic: true })]);
    eq(plain(bg.parseRichText("***bi***")), [seg("bi", { bold: true, italic: true })]);
  });

  test("B40: mixed inline formatting keeps the surrounding plain text", () => {
    eq(plain(bg.parseRichText("use **two** *pointers* and _sort_ first")), [
      seg("use "),
      seg("two", { bold: true }),
      seg(" "),
      seg("pointers", { italic: true }),
      seg(" and "),
      seg("sort", { italic: true }),
      seg(" first"),
    ]);
  });

  test("B41: unmatched markers are kept literally", () => {
    assert.equal(bg.parseRichText("a ** b").map((r) => r.text.content).join(""), "a ** b");
    assert.equal(bg.parseRichText("**").map((r) => r.text.content).join(""), "**");
  });

  test("B42: snake_case identifiers keep their underscores", () => {
    assert.equal(bg.parseRichText("store dp_table_size here").map((r) => r.text.content).join(""), "store dp_table_size here");
  });
});

// ------------------------------------------------------------------ splitRichText

describe("splitRichText", () => {
  const contents = (rt) => rt.map((r) => r.text.content);

  test("B43: empty/null gives [], short text one chunk", () => {
    eq(plain(bg.splitRichText("")), []);
    eq(plain(bg.splitRichText(null)), []);
    eq(plain(bg.splitRichText("hi")), [{ type: "text", text: { content: "hi" } }]);
    assert.equal(bg.splitRichText("x".repeat(2000)).length, 1, "exactly 2000 fits");
  });

  test("B44: prefers breaking after a newline in the back half", () => {
    const s = "a".repeat(1500) + "\n" + "b b ".repeat(300);
    const parts = contents(bg.splitRichText(s));
    assert.equal(parts[0], "a".repeat(1500) + "\n");
    assert.equal(parts.join(""), s);
  });

  test("B45: falls back to a space, then to a hard cut at the limit", () => {
    const spaced = "a".repeat(1800) + " " + "b".repeat(500);
    assert.equal(contents(bg.splitRichText(spaced))[0], "a".repeat(1800) + " ");

    const early = "a".repeat(500) + " " + "b".repeat(3000); // only break is in the first half
    const parts = contents(bg.splitRichText(early));
    assert.equal(parts[0].length, 2000);
    assert.equal(parts.join(""), early);
  });

  test("B46: every chunk is within the limit and the chunks rejoin to the input", () => {
    const s = Array.from({ length: 400 }, (_, i) => `word${i}${i % 7 === 0 ? "\n" : " "}`).join("").repeat(3);
    const parts = contents(bg.splitRichText(s));
    assert.ok(parts.length > 1);
    for (const p of parts) assert.ok(p.length <= 2000);
    assert.equal(parts.join(""), s);
  });

  test("B47: honours a custom maxLength", () => {
    const parts = contents(bg.splitRichText("aaaa bbbb cccc", 6));
    for (const p of parts) assert.ok(p.length <= 6);
    assert.equal(parts.join(""), "aaaa bbbb cccc");
  });
});

// ------------------------------------------------------------------ createRichParagraphBlocks

describe("createRichParagraphBlocks", () => {
  test("B48: empty text gives one empty paragraph; short text one parsed paragraph", () => {
    eq(plain(bg.createRichParagraphBlocks("")), [{ object: "block", type: "paragraph", paragraph: { rich_text: [] } }]);
    const [b] = bg.createRichParagraphBlocks("**x** y");
    eq(plain(b.paragraph.rich_text), [seg("x", { bold: true }), seg(" y")]);
  });

  test("B49: text over 2000 chars splits into several paragraphs, each <= 2000, rejoining to the input", () => {
    const s = "lorem ipsum dolor ".repeat(300).trim(); // ~5400 chars
    const blocks = bg.createRichParagraphBlocks(s);
    assert.ok(blocks.length >= 3);
    for (const b of blocks) {
      assert.equal(b.type, "paragraph");
      assert.ok(text(b).length <= 2000);
    }
    assert.equal(blocks.map(text).join(""), s);
  });
});

// ------------------------------------------------------------------ splitIntoChunks

describe("splitIntoChunks", () => {
  test("B50: short text is one chunk; empty text is ['']", () => {
    eq(plain(bg.splitIntoChunks("a\nb", 100)), ["a\nb"]);
    eq(plain(bg.splitIntoChunks("", 100)), [""]);
  });

  test("B51: splits only at line boundaries, each chunk within the limit, rejoining with \\n", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`.padEnd(30, "."));
    const code = lines.join("\n");
    const chunks = bg.splitIntoChunks(code, 200);
    assert.ok(chunks.length > 1);
    for (const c of chunks) {
      assert.ok(c.length <= 200, `chunk length ${c.length}`);
      for (const l of c.split("\n")) assert.ok(lines.includes(l), "no line was cut in half");
    }
    assert.equal(chunks.join("\n"), code);
  });

  test("B52: a single line longer than the limit is still split to fit", () => {
    const chunks = bg.splitIntoChunks("x".repeat(2500), 1900);
    for (const c of chunks) assert.ok(c.length <= 1900, `chunk length ${c.length}`);
    assert.equal(chunks.join(""), "x".repeat(2500));
  });
});

// ------------------------------------------------------------------ small utilities

describe("cleanCode", () => {
  test("B53: odd spaces become spaces, zero-width chars vanish, '·' becomes a space", () => {
    assert.equal(bg.cleanCode("a\u00A0b\u2003c\u3000d"), "a b c d");
    assert.equal(bg.cleanCode("x\u200B\u200C\u200D\uFEFFy"), "xy");
    assert.equal(bg.cleanCode("if·x:"), "if x:");
  });

  test("B54: normal code is untouched; falsy gives ''", () => {
    const code = "def f(x):\n\treturn x * 2  # ok\n";
    assert.equal(bg.cleanCode(code), code);
    assert.equal(bg.cleanCode(null), "");
    assert.equal(bg.cleanCode(""), "");
  });
});

describe("parseAltMethods / extractMultiSelect / extractRichText", () => {
  test("B55: parseAltMethods returns arrays as-is and splits/trims/filters strings", () => {
    const arr = ["A", "B"];
    assert.equal(bg.parseAltMethods(arr), arr);
    eq(plain(bg.parseAltMethods(" DP , Greedy,,  ")), ["DP", "Greedy"]);
    eq(plain(bg.parseAltMethods("")), []);
  });

  test("B56: extractMultiSelect returns names, [] when missing", () => {
    eq(plain(bg.extractMultiSelect({ multi_select: [{ name: "Array" }, { name: "DP" }] })), ["Array", "DP"]);
    eq(plain(bg.extractMultiSelect(undefined)), []);
    eq(plain(bg.extractMultiSelect({})), []);
  });

  test("B57: extractRichText returns the first segment's plain_text, '' when missing", () => {
    assert.equal(bg.extractRichText({ rich_text: [{ plain_text: "hello" }] }), "hello");
    assert.equal(bg.extractRichText({ rich_text: [] }), "");
    assert.equal(bg.extractRichText(undefined), "");
  });
});

// ------------------------------------------------------------------ toCreatableBlock

describe("toCreatableBlock", () => {
  test("B58: unsupported block types return null", () => {
    for (const type of ["image", "child_page", "toggle", "table", "divider"]) {
      assert.equal(bg.toCreatableBlock({ id: "x", type, [type]: {} }), null, type);
    }
  });

  test("B59: API block becomes a creatable block: plain_text -> content, href -> link, annotations kept, ids dropped", () => {
    const out = plain(
      bg.toCreatableBlock({
        id: "blk-1",
        created_time: "2026-01-01",
        has_children: false,
        type: "paragraph",
        paragraph: {
          color: "default",
          rich_text: [
            { type: "text", plain_text: "see ", text: { content: "see" }, annotations: { bold: true }, href: null },
            { type: "text", plain_text: "docs", href: "https://x.test/" },
          ],
        },
      }),
    );
    eq(out, {
      object: "block",
      type: "paragraph",
      paragraph: {
        rich_text: [
          { type: "text", text: { content: "see ", link: null }, annotations: { bold: true } },
          { type: "text", text: { content: "docs", link: { url: "https://x.test/" } } },
        ],
      },
    });
  });

  test("B60: falls back to text.content when plain_text is absent; missing rich_text gives []", () => {
    assert.equal(bg.toCreatableBlock({ type: "quote", quote: { rich_text: [{ text: { content: "q" } }] } }).quote.rich_text[0].text.content, "q");
    eq(plain(bg.toCreatableBlock({ type: "heading_3", heading_3: {} }).heading_3.rich_text), []);
  });

  test("B61: code blocks keep their language", () => {
    const out = bg.toCreatableBlock(apiBlock("code", "print(1)", { language: "python" }));
    assert.equal(out.code.language, "python");
    assert.equal(out.code.rich_text[0].text.content, "print(1)");
  });

  test("B62: code blocks keep their caption when copied", () => {
    const out = plain(bg.toCreatableBlock(apiBlock("code", "x", { language: "python", caption: [{ type: "text", plain_text: "Python3", text: { content: "Python3" } }] })));
    assert.equal(out.code.caption?.[0]?.text?.content, "Python3");
  });
});

// ------------------------------------------------------------------ keepExistingSolutions

describe("keepExistingSolutions", () => {
  const page = () => [
    apiBlock("heading_2", "Question"),
    apiBlock("paragraph", "old question"),
    apiBlock("heading_2", "Solution(s)"),
    apiBlock("heading_3", "Python3 - Solution 1 (Dec 1, 2026)"),
    apiBlock("code", "old code", { language: "python" }),
    apiBlock("heading_2", "Notes"),
    apiBlock("paragraph", "old notes"),
  ];
  const outline = (blocks) => blocks.map((b) => `${b.type}:${text(b)}`);

  test("B63: replaces the intended Solution(s) section with the page's existing one", () => {
    const intended = bg.buildPageContent({
      saveQuestion: true,
      questionContent: { content: "new question" },
      code: "editor code",
      language: "Python3",
      notes: "new notes",
    });
    const out = bg.keepExistingSolutions(page(), 2, intended);
    eq(outline(out), [
      "heading_2:Question",
      "paragraph:new question",
      "heading_2:Solution(s)",
      "heading_3:Python3 - Solution 1 (Dec 1, 2026)",
      "code:old code",
      "heading_2:Notes",
      "paragraph:new notes",
    ]);
    assert.equal(out[4].code.language, "python");
    assert.ok(out.every((b) => !("id" in b)), "copied blocks carry no ids");
  });

  test("B64: with no Solution(s) in the new content, existing solutions go right before Notes", () => {
    const intended = bg.buildPageContent({ saveQuestion: true, questionContent: { content: "q" }, notes: "n" });
    eq(outline(bg.keepExistingSolutions(page(), 2, intended)), [
      "heading_2:Question",
      "paragraph:q",
      "heading_2:Solution(s)",
      "heading_3:Python3 - Solution 1 (Dec 1, 2026)",
      "code:old code",
      "heading_2:Notes",
      "paragraph:n",
    ]);
  });

  test("B65: with neither Solution(s) nor Notes, existing solutions are appended", () => {
    const intended = bg.buildPageContent({ saveQuestion: true, questionContent: { content: "q" } });
    eq(outline(bg.keepExistingSolutions(page(), 2, intended)).slice(2), [
      "heading_2:Solution(s)",
      "heading_3:Python3 - Solution 1 (Dec 1, 2026)",
      "code:old code",
    ]);
    eq(outline(bg.keepExistingSolutions(page(), 2, [])).length, 3);
  });

  test("B66: a Solution(s) section at the end of the page runs to the end; H3 'Notes' does not end it", () => {
    const blocks = [
      apiBlock("heading_2", "Solution(s)"),
      apiBlock("code", "a", { language: "go" }),
      apiBlock("heading_3", "Notes"),
      apiBlock("code", "b", { language: "go" }),
    ];
    eq(outline(bg.keepExistingSolutions(blocks, 0, [])), ["heading_2:Solution(s)", "code:a", "heading_3:Notes", "code:b"]);
  });

  test("B67: unsupported blocks inside the existing section are dropped, not copied", () => {
    const blocks = [
      apiBlock("heading_2", "Solution(s)"),
      { id: "img", type: "image", image: { type: "external", external: { url: "https://x.test/a.png" } } },
      apiBlock("code", "a", { language: "go" }),
    ];
    eq(outline(bg.keepExistingSolutions(blocks, 0, [])), ["heading_2:Solution(s)", "code:a"]);
  });
});
