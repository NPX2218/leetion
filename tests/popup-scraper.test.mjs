// Tests for popup.js extractProblemDataFromPage: the function chrome.scripting
// injects into the LeetCode tab. runScraper() serializes it with toString()
// and runs it in a fake page, so these tests also catch closure leaks.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runScraper, pageEl, gqlQuestion } from "./harness.mjs";

const TWO_SUM = { questionFrontendId: "1", title: "Two Sum", difficulty: "Easy", topicTags: [{ name: "Array" }, { name: "Hash Table" }] };
const noNetwork = async () => {
  throw new TypeError("Failed to fetch");
};

describe("scraper: GraphQL lookup", () => {
  test("S1: REGRESSION GUARD (Dec 2026, 'Loading problem...' reports from Saurav/Vicky): number/title/difficulty/tags come from GraphQL when DOM title selectors miss", async () => {
    const { data } = await runScraper({ title: "Two Sum - LeetCode", fetch: gqlQuestion(TWO_SUM) });
    assert.equal(data.number, 1);
    assert.equal(data.title, "Two Sum");
    assert.equal(data.difficulty, "Easy");
    assert.deepEqual(data.scrapedTags, ["Array", "Hash Table"]);
  });

  test("S2: REGRESSION GUARD (Dec 2026): POSTs to /graphql with the slug from the URL and an AbortSignal", async () => {
    const { fetches } = await runScraper({ url: "https://leetcode.com/problems/two-sum/", fetch: gqlQuestion(TWO_SUM) });
    assert.equal(fetches.length, 1);
    const [f] = fetches;
    assert.equal(f.url, "/graphql");
    assert.equal(f.options.method, "POST");
    assert.equal(f.options.credentials, "include");
    assert.equal(f.options.headers["Content-Type"], "application/json");
    assert.ok(f.options.signal instanceof AbortSignal);
    assert.equal(f.body.variables.titleSlug, "two-sum");
    assert.match(f.body.query, /question\(titleSlug: \$titleSlug\)/);
  });

  for (const [name, url] of [
    ["/description/", "https://leetcode.com/problems/add-two-numbers/description/"],
    ["/submissions/", "https://leetcode.com/problems/add-two-numbers/submissions/123/"],
    ["leetcode.cn", "https://leetcode.cn/problems/add-two-numbers/"],
  ]) {
    test(`S3: REGRESSION GUARD (Dec 2026): slug parsed from ${name} URL`, async () => {
      const { fetches } = await runScraper({ url, fetch: gqlQuestion(TWO_SUM) });
      assert.equal(fetches[0].body.variables.titleSlug, "add-two-numbers");
    });
  }

  test("S4: REGRESSION GUARD (Dec 2026): x-csrftoken header comes from the csrftoken cookie", async () => {
    const { fetches } = await runScraper({ cookie: "a=1; csrftoken=tok123; b=2", fetch: gqlQuestion(TWO_SUM) });
    assert.equal(fetches[0].options.headers["x-csrftoken"], "tok123");
  });

  test("S5: no x-csrftoken header without the cookie (and a look-alike cookie name does not count)", async () => {
    for (const cookie of ["", "xcsrftoken=nope"]) {
      const { fetches } = await runScraper({ cookie, fetch: gqlQuestion(TWO_SUM) });
      assert.equal("x-csrftoken" in fetches[0].options.headers, false, `cookie=${JSON.stringify(cookie)}`);
    }
  });

  test("S6: no request when the URL has no /problems/<slug>", async () => {
    const { fetches } = await runScraper({ url: "https://leetcode.com/problemset/", fetch: gqlQuestion(TWO_SUM) });
    assert.equal(fetches.length, 0);
  });
});

describe("scraper: title/number/difficulty fallbacks", () => {
  const domTitle = { '[data-cy="question-title"]': pageEl({ text: "  42. Trapping Rain Water " }) };

  test("S7: GraphQL throws -> DOM title selector", async () => {
    const { data } = await runScraper({ fetch: noNetwork, selectors: domTitle });
    assert.equal(data.number, 42);
    assert.equal(data.title, "Trapping Rain Water");
  });

  test("S8: GraphQL returns null question -> DOM title selector", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(null), selectors: domTitle });
    assert.equal(data.number, 42);
    assert.equal(data.title, "Trapping Rain Water");
  });

  test("S9: non-numeric questionFrontendId -> DOM selectors win for number and title", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion({ ...TWO_SUM, questionFrontendId: "LCP 01" }), selectors: domTitle });
    assert.equal(data.number, 42);
    assert.equal(data.title, "Trapping Rain Water");
  });

  test("S10: later title selectors are tried when earlier ones miss or don't match N. Title", async () => {
    const { data } = await runScraper({
      fetch: noNetwork,
      selectors: {
        '[data-cy="question-title"]': pageEl({ text: "no number here" }),
        'div[class*="text-title-large"]': pageEl({ text: "7. Reverse Integer" }),
      },
    });
    assert.equal(data.number, 7);
    assert.equal(data.title, "Reverse Integer");
  });

  test("S11: everything in the DOM misses -> document.title 'N. Title - LeetCode'", async () => {
    const { data } = await runScraper({ fetch: noNetwork, title: "15. 3Sum - LeetCode" });
    assert.equal(data.number, 15);
    assert.equal(data.title, "3Sum");
  });

  test(
    "S12: document.title fallback keeps hyphenated titles whole",
    async () => {
      const { data } = await runScraper({ fetch: noNetwork, title: "435. Non-overlapping Intervals - LeetCode" });
      assert.equal(data.number, 435);
      assert.equal(data.title, "Non-overlapping Intervals");
    },
  );

  test("S13: title stays null when GraphQL, DOM and document.title all fail", async () => {
    const { data } = await runScraper({ fetch: noNetwork, title: "LeetCode - The World's Leading Online Programming Learning Platform" });
    assert.equal(data.number, null);
    assert.equal(data.title, null);
    assert.equal(data.difficulty, null);
  });

  test("S14: DOM difficulty selectors are ignored when GraphQL gave a difficulty", async () => {
    const { data } = await runScraper({
      fetch: gqlQuestion(TWO_SUM),
      selectors: { 'div[class*="text-difficulty-hard"]': pageEl({ text: "Hard" }) },
    });
    assert.equal(data.difficulty, "Easy");
  });

  test("S15: DOM difficulty used when GraphQL gave none (class-named and color-named selectors)", async () => {
    const a = await runScraper({ fetch: gqlQuestion({ ...TWO_SUM, difficulty: null }), selectors: { 'div[class*="text-difficulty-medium"]': pageEl({ text: "" }) } });
    assert.equal(a.data.difficulty, "Medium");
    const b = await runScraper({ fetch: noNetwork, selectors: { 'div[class*="text-pink"]': pageEl({ text: " Hard " }) } });
    assert.equal(b.data.difficulty, "Hard");
  });
});

describe("scraper: code", () => {
  const viewLines = (lines) => ({
    ".monaco-editor .view-lines": pageEl({
      children: { ".view-line": lines.map(([top, text]) => pageEl({ innerText: text, attrs: top == null ? {} : { style: `height: 19px; top: ${top}px;` } })) },
    }),
  });

  test("S16: monaco.editor.getModels() wins and skips models with <=10 chars", async () => {
    const monaco = { editor: { getModels: () => [{ getValue: () => "0123456789" }, { getValue: () => "class Solution: pass" }, { getValue: () => "second model" }] } };
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM), monaco, selectors: viewLines([[0, "dom code"]]) });
    assert.equal(data.code, "class Solution: pass");
  });

  test("S17: no monaco -> .view-line DOM fallback sorted by style top (missing top counts as 0)", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM), selectors: viewLines([[38, "    return 1"], [19.5, "def f():"], [null, "# first"]]) });
    assert.equal(data.code, "# first\ndef f():\n    return 1");
  });

  test("S18: monaco models all too short -> DOM fallback", async () => {
    const monaco = { editor: { getModels: () => [{ getValue: () => "short" }] } };
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM), monaco, selectors: viewLines([[0, "from dom"]]) });
    assert.equal(data.code, "from dom");
  });

  test("S19: DOM fallback turns nbsp / middle dot whitespace markers into spaces and drops ZWNJ/ZWJ", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM), selectors: viewLines([[0, "a\u00A0=·1\u200C\u200D"]]) });
    assert.equal(data.code, "a = 1");
  });

  test("S20: code stays null when there's no editor", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM) });
    assert.equal(data.code, null);
  });
});

describe("scraper: language and tags", () => {
  test("S21: language read from the first matching button, ignoring other buttons", async () => {
    const { data } = await runScraper({
      fetch: gqlQuestion(TWO_SUM),
      selectors: { 'button, div[role="button"]': [pageEl({ text: "Submit" }), pageEl({ text: " C++ " }), pageEl({ text: "Java" })] },
    });
    assert.equal(data.language, "C++");
  });

  test("S22: language defaults to Python3", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM), selectors: { 'button, div[role="button"]': [pageEl({ text: "Run" })] } });
    assert.equal(data.language, "Python3");
  });

  test("S23: DOM tag links merge into GraphQL tags with dedup and a 2..29 char length filter", async () => {
    const { data } = await runScraper({
      fetch: gqlQuestion(TWO_SUM),
      selectors: {
        'a[href*="/tag/"], a[href*="/topics/"]': [
          pageEl({ text: "Array" }), // already from GraphQL
          pageEl({ text: " Sorting " }),
          pageEl({ text: "Sorting" }), // dup
          pageEl({ text: "X" }), // too short
          pageEl({ text: "A".repeat(30) }), // too long
          pageEl({ text: "   " }),
        ],
      },
    });
    assert.deepEqual(data.scrapedTags, ["Array", "Hash Table", "Sorting"]);
  });

  test("S24: DOM tags alone when GraphQL is down", async () => {
    const { data } = await runScraper({ fetch: noNetwork, selectors: { 'a[href*="/tag/"], a[href*="/topics/"]': [pageEl({ text: "Stack" })] } });
    assert.deepEqual(data.scrapedTags, ["Stack"]);
  });
});

describe("scraper: question content", () => {
  const FULL = [
    "Given an array of integers nums and an integer target, return indices.",
    "",
    "Example 1:",
    "Input: nums = [2,7,11,15], target = 9",
    "Output: [0,1]",
    "Explanation: Because nums[0] + nums[1] == 9, we return [0, 1].",
    "Example 2:",
    "Input: nums = [3,2,4], target = 6",
    "Output: [1,2]",
    "",
    "Constraints:",
    "2 <= nums.length <= 10^4",
    "-10^9 <= nums[i] <= 10^9",
    "",
    "Follow-up: Can you do better than O(n^2)?",
  ].join("\n");

  const withContainer = (sel, el) => ({ fetch: gqlQuestion(TWO_SUM), selectors: { [sel]: el } });

  test("S25: description container found by any of its selectors; full text kept", async () => {
    for (const sel of ['[data-track-load="description_content"]', ".elfjS", '[class*="question-content"]', ".content__u3I1", 'div[class*="_1l1MA"]']) {
      const { data } = await runScraper(withContainer(sel, pageEl({ innerText: FULL })));
      assert.equal(data.questionContent, FULL, sel);
    }
  });

  test("S26: examples parsed with and without Explanation", async () => {
    const { data } = await runScraper(withContainer(".elfjS", pageEl({ innerText: FULL })));
    assert.deepEqual(data.examples, [
      { number: 1, input: "nums = [2,7,11,15], target = 9", output: "[0,1]", explanation: "Because nums[0] + nums[1] == 9, we return [0, 1]." },
      { number: 2, input: "nums = [3,2,4], target = 6", output: "[1,2]", explanation: null },
    ]);
  });

  test("S27: constraints parsed from text, stopping before Follow-up", async () => {
    const { data } = await runScraper(withContainer(".elfjS", pageEl({ innerText: FULL })));
    assert.deepEqual(data.constraints, ["2 <= nums.length <= 10^4", "-10^9 <= nums[i] <= 10^9"]);
  });

  test("S28: bullet-separated constraints on one line are split", async () => {
    const { data } = await runScraper(withContainer(".elfjS", pageEl({ innerText: "Do it.\nConstraints: 1 <= n • n <= 5 · k > 0" })));
    assert.deepEqual(data.constraints, ["1 <= n", "n <= 5", "k > 0"]);
  });

  test("S29: no 'Example N:' text -> examples from <pre> blocks", async () => {
    const pres = [
      pageEl({ innerText: "Input: s = \"abc\"\nOutput: 3\nExplanation: The answer\nis abc." }),
      pageEl({ innerText: "just some code" }), // skipped, index still counts
      pageEl({ innerText: "Output: 0" }),
    ];
    const { data } = await runScraper(withContainer(".elfjS", pageEl({ innerText: "Find the length.", children: { pre: pres } })));
    assert.deepEqual(data.examples, [
      { number: 1, input: 's = "abc"', output: "3", explanation: "The answer\nis abc." },
      { number: 3, input: "", output: "0", explanation: null },
    ]);
  });

  test("S30: constraints fall back to the <ul> next to the 'Constraints' header", async () => {
    const ul = { ...pageEl({ children: { li: [pageEl({ innerText: " 1 <= n <= 10 " }), pageEl({ innerText: "n is even" })] } }), tagName: "UL" };
    const header = { ...pageEl({ text: "Constraints:" }), closest: () => null, nextElementSibling: ul };
    // "Constraints:" with nothing after it -> text parse yields [] -> DOM fallback
    const container = pageEl({ innerText: "Do the thing.\nConstraints:", children: { "p, strong": [pageEl({ text: "Do the thing." }), header] } });
    const { data } = await runScraper(withContainer(".elfjS", container));
    assert.deepEqual(data.constraints, ["1 <= n <= 10", "n is even"]);
  });

  test("S31: <ul> fallback also found through the header's closest div", async () => {
    const ul = { ...pageEl({ children: { li: [pageEl({ innerText: "k >= 0" })] } }), tagName: "UL" };
    const div = pageEl({ children: { ul } });
    const header = { ...pageEl({ text: "Constraints" }), closest: (s) => (s === "div" ? div : null) };
    const container = pageEl({ innerText: "No colon here.", children: { "p, strong": [header] } });
    const { data } = await runScraper(withContainer(".elfjS", container));
    assert.deepEqual(data.constraints, ["k >= 0"]);
  });

  test("S32: no description container -> questionContent null, empty examples/constraints", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion(TWO_SUM) });
    assert.equal(data.questionContent, null);
    assert.deepEqual(data.examples, []);
    assert.deepEqual(data.constraints, []);
  });
});
