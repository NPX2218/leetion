import { test } from "node:test";
import assert from "node:assert/strict";
import { loadBackground, fakeNotion, loadPopup, runScraper, gqlQuestion } from "./harness.mjs";

test("H1: harness loads background.js and routes a message", async () => {
  const notion = fakeNotion();
  const bg = loadBackground({ fetch: notion.fetch });
  const r = await bg.send("verifyConnection", { apiKey: "k", databaseId: "db1" });
  assert.equal(r.success, true);
  assert.equal(r.databaseName, "My LeetCode DB");
});

test("H2: harness loads popup.js and boots", async () => {
  const p = loadPopup();
  assert.equal(typeof p.saveToNotion, "function");
  await p.boot();
  assert.ok(p.get("problemData"));
});

test("H3: harness runs the injected scraper", async () => {
  const { data } = await runScraper({ fetch: gqlQuestion({ questionFrontendId: "1", title: "Two Sum", difficulty: "Easy", topicTags: [] }) });
  assert.equal(data.number, 1);
});
