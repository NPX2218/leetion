/**
 * LeetCode profile card, 30-day heatmap, and the cleaner problem header
 * (Dec 2026, ideas taken from screenshots of another extension, built from scratch).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup, fakeChrome, fixedDate, runInPage, runScraper, gqlQuestion, FakeElement } from "./harness.mjs";

const NOW = "2026-12-18T15:00:00Z";
const NOW_MS = Date.parse(NOW);
const HOUR = 60 * 60 * 1000;
const SETTINGS = { notionApiKey: "secret_test", notionDatabaseId: "db-test" };
const plain = (x) => JSON.parse(JSON.stringify(x));

/** submissionCalendar key for a UTC day in Dec 2026 (or another month). */
const day = (d, m = 11, y = 2026) => String(Date.UTC(y, m, d) / 1000);

const PROBLEM = {
  number: 1,
  title: "Two Sum",
  difficulty: "Easy",
  acceptanceRate: "58.2%",
  scrapedTags: ["Array", "Hash Table"],
  code: "x",
  language: "Python3",
  url: "https://leetcode.com/problems/two-sum/",
  examples: [],
  constraints: [],
};

const FOUND = {
  signedIn: true,
  username: "neel",
  avatar: "https://assets.leetcode.com/users/neel/avatar.png",
  calendar: { [day(18)]: 2, [day(17)]: 1, [day(16)]: 12, [day(10)]: 4 },
};

/**
 * Boots the popup on a LeetCode tab. `found` is what the injected profile
 * lookup returns; `problem` what the problem scraper returns.
 */
async function boot({ found = FOUND, problem = PROBLEM, sync = {}, local = {}, existing = { exists: false }, tabUrl = "https://leetcode.com/problems/two-sum/" } = {}) {
  const chrome = fakeChrome({ sync: { ...SETTINGS, ...sync }, local, tabUrl });
  chrome.executeScriptResult = (opts) =>
    opts.func.name === "fetchLeetCodeProfileFromPage" ? [{ result: found }] : [{ result: problem }];
  chrome.onSendMessage = async (msg) => (msg.action === "checkExisting" ? existing : {});
  const p = loadPopup({ chrome, Date: fixedDate(NOW) });
  // These start hidden in popup.html; the fake DOM doesn't read the HTML.
  for (const id of ["tags-container", "profile-chip", "profile-card", "stats-modal"]) p.el(id).classList.add("hidden");
  await p.boot();
  return p;
}

const profileCalls = (p) => p.chromeFake.executeScriptCalls.filter((c) => c.func.name === "fetchLeetCodeProfileFromPage");
const hidden = (p, id) => p.el(id).classList.contains("hidden");
const cells = (p) => p.el("heatmap").children;
const cached = (p) => p.chromeFake.storage.sync.store.leetcodeProfile && plain(p.chromeFake.storage.sync.store.leetcodeProfile);

// ------------------------------------------------------------------ problem header

describe("problem header", () => {
  test("H1: scraper asks GraphQL for stats and reads the acceptance rate", async () => {
    const { data, fetches } = await runScraper({
      fetch: gqlQuestion({ questionFrontendId: "1", title: "Two Sum", difficulty: "Easy", topicTags: [], stats: JSON.stringify({ acRate: "58.2%" }) }),
    });
    assert.match(fetches[0].body.query, /\bstats\b/);
    assert.equal(data.acceptanceRate, "58.2%");
  });

  test("H2: broken stats JSON leaves acceptance empty but keeps the rest", async () => {
    const { data } = await runScraper({ fetch: gqlQuestion({ questionFrontendId: "1", title: "Two Sum", difficulty: "Easy", topicTags: [], stats: "{oops" }) });
    assert.equal(data.acceptanceRate, null);
    assert.equal(data.title, "Two Sum");
  });

  test("H3: meta line reads 'Easy · 58.2% acceptance'", async () => {
    const p = await boot();
    assert.equal(p.el("problem-number").textContent, "1.");
    assert.equal(p.el("problem-difficulty").textContent, "Easy");
    assert.equal(p.el("problem-meta-extra").textContent, " · 58.2% acceptance");
  });

  test("H4: saved problems add their attempts ('3 attempts', '1 attempt')", async () => {
    let p = await boot({ existing: { exists: true, pageId: "pg", attempts: 3 } });
    assert.equal(p.el("problem-meta-extra").textContent, " · 58.2% acceptance · 3 attempts");
    p = await boot({ existing: { exists: true, pageId: "pg", attempts: 1 } });
    assert.equal(p.el("problem-meta-extra").textContent, " · 58.2% acceptance · 1 attempt");
  });

  test("H5: no acceptance and no attempts -> just the difficulty", async () => {
    const p = await boot({ problem: { ...PROBLEM, acceptanceRate: null } });
    assert.equal(p.el("problem-meta-extra").textContent, "");
  });

});

// ------------------------------------------------------------------ tags + notes (declutter, Dec 2026)

const tagChips = (p) => p.el("tag-summary").children.map((c) => c.textContent);
const tagBtn = (tag) => Object.assign(new FakeElement(), { dataset: { tag } });

describe("tags under the problem title", () => {
  test("T1: LeetCode topics become the saved tags, shown as chips; button says 'Edit tags'", async () => {
    const p = await boot();
    assert.deepEqual(tagChips(p), ["Arrays", "Hashing"]);
    assert.equal(p.el("btn-edit-tags").textContent, "Edit tags");
  });

  test("T2: at most 4 chips plus '+N' that lists the rest on hover", async () => {
    const p = await boot({ problem: { ...PROBLEM, scrapedTags: ["Array", "Stack", "Tree", "Heap (Priority Queue)", "Greedy", "Math", "Sorting"] } });
    assert.deepEqual(tagChips(p), ["Arrays", "Stack", "Trees", "Greedy", "+2"]);
    assert.equal(p.el("tag-summary").children[4].title, "Math, Sorting");
  });

  test("T3: no topic maps to a tag -> no chips, button says 'Add tags'", async () => {
    const p = await boot({ problem: { ...PROBLEM, scrapedTags: ["Simulation"] } });
    assert.deepEqual(tagChips(p), []);
    assert.equal(p.el("btn-edit-tags").textContent, "Add tags");
  });

  test("T4: the button opens the full picker ('Done') and closes it again", async () => {
    const p = await boot();
    await p.el("btn-edit-tags").click();
    assert.equal(p.el("tags-container").classList.contains("hidden"), false);
    assert.equal(p.el("btn-edit-tags").textContent, "Done");
    await p.el("btn-edit-tags").click();
    assert.equal(p.el("tags-container").classList.contains("hidden"), true);
    assert.equal(p.el("btn-edit-tags").textContent, "Edit tags");
  });

  test("T5: picking or unpicking a tag in the picker updates the chips", async () => {
    const p = await boot();
    p.get("toggleTag")(tagBtn("Greedy"));
    assert.deepEqual(tagChips(p), ["Arrays", "Hashing", "Greedy"]);
    p.get("toggleTag")(tagBtn("Arrays"));
    assert.deepEqual(tagChips(p), ["Hashing", "Greedy"]);
  });

  test("T6: tags saved in Notion or in the half-filled form show up too, without repeats", async () => {
    const p = await boot({ local: { form_state_1: { tags: ["Trees", "Arrays"] } } });
    assert.deepEqual(tagChips(p), ["Arrays", "Hashing", "Trees"]);
    p.get("populateExistingData")({ tags: ["Matrix", "Trees"] });
    assert.deepEqual(tagChips(p), ["Arrays", "Hashing", "Trees", "Matrix"]);
  });
});

describe("notes card", () => {
  test("U1: remark and alternative methods stay folded when empty", async () => {
    const p = await boot();
    assert.notEqual(p.el("notes-more").open, true);
  });

  test("U2: a remark restored from the half-filled form unfolds them", async () => {
    const p = await boot({ local: { form_state_1: { remark: "monotonic stack" } } });
    assert.equal(p.el("input-remark").value, "monotonic stack");
    assert.equal(p.el("notes-more").open, true);
  });

  test("U4: notes box grows to fit its text, on typing and when restored", async () => {
    const p = await boot({ local: { form_state_1: { notes: "long" } } });
    const notes = p.el("input-notes");
    assert.match(notes.style.height, /px$/, "sized once the saved notes are put back");
    notes.scrollHeight = 180;
    await notes.dispatch("input");
    assert.equal(notes.style.height, "180px");
  });

  test("U3: alternative methods saved in Notion unfold them", async () => {
    const p = await boot();
    p.get("populateExistingData")({ altMethods: ["Brute force"] });
    assert.equal(p.el("notes-more").open, true);
  });
});

// ------------------------------------------------------------------ summarizeCalendar

describe("summarizeCalendar", () => {
  const p = loadPopup();
  const sum = (cal, now = NOW_MS) => plain(p.summarizeCalendar(cal, now));

  test("C1: last 30 UTC days, oldest first, ending today; older days ignored", () => {
    const r = sum({ [day(18)]: 2, [day(19, 10)]: 5, [day(18, 10)]: 99 });
    assert.equal(r.days.length, 30);
    assert.equal(r.endDate, "2026-12-18");
    assert.equal(r.days[29], 2);
    assert.equal(r.days[0], 5, "Nov 19 is the first of the 30 days");
    assert.equal(r.total, 7, "Nov 18 is 31 days back and left out");
  });

  test("C2: streak counts back from today", () => {
    assert.equal(sum({ [day(18)]: 1, [day(17)]: 3, [day(16)]: 1, [day(14)]: 1 }).streak, 3);
  });

  test("C3: nothing yet today -> streak from yesterday is still alive", () => {
    assert.equal(sum({ [day(17)]: 1, [day(16)]: 1 }).streak, 2);
  });

  test("C4: nothing today or yesterday -> streak 0", () => {
    assert.equal(sum({ [day(16)]: 4 }).streak, 0);
  });

  test("C5: streaks run past the 30-day window and across months", () => {
    const cal = {};
    for (let i = 0; i < 45; i++) cal[String(Date.UTC(2026, 11, 18 - i) / 1000)] = 1;
    assert.equal(sum(cal).streak, 45);
  });

  test("C6: off-midnight timestamps and string counts are added up per UTC day", () => {
    const r = sum({ [Number(day(18)) + 3600]: "2", [Number(day(18)) + 7200]: 3 });
    assert.equal(r.days[29], 5);
  });

  test("C7: LeetCode days are UTC days - 02:00 UTC on Dec 18 counts on Dec 18, like the LeetCode profile", () => {
    const r = sum({ [String(Date.UTC(2026, 11, 18, 2) / 1000)]: 1 });
    assert.equal(r.days[29], 1);
  });

  test("C8: empty or missing calendar -> 30 zeros, streak 0", () => {
    for (const cal of [{}, null, undefined]) {
      const r = sum(cal);
      assert.deepEqual(r.days, new Array(30).fill(0));
      assert.equal(r.streak, 0);
      assert.equal(r.total, 0);
    }
  });

  test("C9: year boundary - on Jan 2 the window reaches back into December", () => {
    const r = sum({ [day(31)]: 1, [day(1, 0, 2027)]: 1, [day(2, 0, 2027)]: 1 }, Date.UTC(2027, 0, 2, 12));
    assert.equal(r.endDate, "2027-01-02");
    assert.deepEqual(r.days.slice(-3), [1, 1, 1]);
    assert.equal(r.streak, 3);
  });
});

// ------------------------------------------------------------------ fetchLeetCodeProfileFromPage

describe("fetchLeetCodeProfileFromPage (runs in the LeetCode tab)", () => {
  const api = (...answers) => {
    let i = 0;
    return async () => ({ json: async () => answers[Math.min(i++, answers.length - 1)] });
  };
  const me = (username = "neel", isSignedIn = true) => ({ userStatus: { isSignedIn, username, avatar: `https://a/${username}.png` } });
  const cal = (c) => ({ matchedUser: { userCalendar: { submissionCalendar: JSON.stringify(c) } } });

  test("F1: leetcode.cn -> null without any request (its API lacks these fields)", async () => {
    const { result, fetches } = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { url: "https://leetcode.cn/problems/two-sum/", fetch: api({}) });
    assert.equal(result, null);
    assert.equal(fetches.length, 0);
  });

  test("F2: with a cached username it's ONE request for profile + calendar", async () => {
    const { result, fetches } = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { fetch: api({ data: { ...me(), ...cal({ [day(18)]: 2 }) } }) });
    assert.equal(fetches.length, 1);
    assert.match(fetches[0].body.query, /userStatus/);
    assert.match(fetches[0].body.query, /submissionCalendar/);
    assert.deepEqual(fetches[0].body.variables, { username: "neel" });
    assert.deepEqual(result, { signedIn: true, username: "neel", avatar: "https://a/neel.png", calendar: { [day(18)]: 2 } });
  });

  test("F3: first time (no cached username) it asks who's signed in, then for their calendar", async () => {
    const { result, fetches } = await runInPage("fetchLeetCodeProfileFromPage", [null], { fetch: api({ data: me() }, { data: cal({ [day(17)]: 1 }) }) });
    assert.equal(fetches.length, 2);
    assert.doesNotMatch(fetches[0].body.query, /matchedUser/);
    assert.deepEqual(fetches[1].body.variables, { username: "neel" });
    assert.deepEqual(result.calendar, { [day(17)]: 1 });
  });

  test("F4: switched LeetCode accounts -> calendar is fetched again for the new user", async () => {
    const { result, fetches } = await runInPage("fetchLeetCodeProfileFromPage", ["old_user"], {
      fetch: api({ data: { ...me("new_user"), ...cal({ [day(1)]: 9 }) } }, { data: cal({ [day(18)]: 1 }) }),
    });
    assert.equal(fetches.length, 2);
    assert.deepEqual(fetches[1].body.variables, { username: "new_user" });
    assert.equal(result.username, "new_user");
    assert.deepEqual(result.calendar, { [day(18)]: 1 }, "old user's calendar is not used");
  });

  test("F5: signed out -> {signedIn:false} after one request", async () => {
    const { result, fetches } = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { fetch: api({ data: { userStatus: { isSignedIn: false, username: "", avatar: null }, matchedUser: null } }) });
    assert.deepEqual(result, { signedIn: false });
    assert.equal(fetches.length, 1);
  });

  test("F6: network error or odd response -> null, so the popup keeps the cache", async () => {
    let r = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { fetch: async () => { throw new TypeError("offline"); } });
    assert.equal(r.result, null);
    r = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { fetch: api({ errors: [{ message: "nope" }] }) });
    assert.equal(r.result, null);
  });

  test("F7: sends the csrf token and a timeout like the problem lookup", async () => {
    const { fetches } = await runInPage("fetchLeetCodeProfileFromPage", ["neel"], { cookie: "csrftoken=tok123", fetch: api({ data: { ...me(), ...cal({}) } }) });
    assert.equal(fetches[0].options.headers["x-csrftoken"], "tok123");
    assert.ok(fetches[0].options.signal, "AbortSignal passed");
  });
});

// ------------------------------------------------------------------ popup: cache + card

describe("profile card in the popup", () => {
  test("G1: no cache -> looks up the profile in the LeetCode tab, saves it to sync, shows the card", async () => {
    const p = await boot();
    const [call] = profileCalls(p);
    assert.equal(call.world, "MAIN");
    assert.deepEqual([...call.args], [null]);
    assert.deepEqual({ ...call.target }, { tabId: 1 });

    const c = cached(p);
    assert.equal(c.username, "neel");
    assert.equal(c.streak, 3);
    assert.equal(c.total, 19);
    assert.equal(c.endDate, "2026-12-18");
    assert.equal(c.fetchedAt, NOW_MS);

    assert.equal(hidden(p, "profile-card"), false);
    assert.equal(p.el("profile-name").textContent, "neel");
    assert.equal(p.el("profile-avatar").src, FOUND.avatar);
    assert.equal(p.el("profile-sub").textContent, "19 submissions in the last 30 days");
    assert.equal(p.el("profile-streak-count").textContent, "3");
    assert.equal(p.el("profile-streak").classList.contains("cold"), false);
  });

  test("G2: fresh cache (under an hour old) -> shown, and LeetCode is NOT asked again", async () => {
    const fresh = { username: "cached_me", avatar: null, days: new Array(30).fill(0), endDate: "2026-12-18", total: 0, streak: 0, fetchedAt: NOW_MS - 10 * 60 * 1000 };
    const p = await boot({ sync: { leetcodeProfile: fresh } });
    assert.equal(profileCalls(p).length, 0);
    assert.equal(p.el("profile-name").textContent, "cached_me");
    assert.equal(p.el("profile-streak").classList.contains("cold"), true, "streak 0 is shown grayed out");
  });

  test("G3: stale cache (over an hour) -> shown at once, then refreshed with the cached username", async () => {
    const stale = { username: "neel", avatar: null, days: new Array(30).fill(0), endDate: "2026-12-17", total: 0, streak: 0, fetchedAt: NOW_MS - 2 * HOUR };
    const p = await boot({ sync: { leetcodeProfile: stale } });
    assert.deepEqual([...profileCalls(p)[0].args], ["neel"]);
    assert.equal(cached(p).fetchedAt, NOW_MS);
    assert.equal(p.el("profile-sub").textContent, "19 submissions in the last 30 days");
  });

  test("G4: signed out of LeetCode -> card hidden, synced cache left for other devices", async () => {
    const stale = { username: "neel", avatar: null, days: new Array(30).fill(1), endDate: "2026-12-17", total: 30, streak: 30, fetchedAt: NOW_MS - 2 * HOUR };
    const p = await boot({ sync: { leetcodeProfile: stale }, found: { signedIn: false } });
    assert.equal(hidden(p, "profile-card"), true);
    assert.equal(cached(p).username, "neel");
  });

  test("G5: lookup failed (offline) -> keeps showing the cached card", async () => {
    const stale = { username: "neel", avatar: null, days: new Array(30).fill(0), endDate: "2026-12-17", total: 5, streak: 1, fetchedAt: NOW_MS - 2 * HOUR };
    const p = await boot({ sync: { leetcodeProfile: stale }, found: null });
    assert.equal(hidden(p, "profile-card"), false);
    assert.equal(p.el("profile-sub").textContent, "5 submissions in the last 30 days");
    assert.equal(cached(p).fetchedAt, NOW_MS - 2 * HOUR);
  });

  test("G6: no cache and nothing found (leetcode.cn, signed out) -> no card, nothing saved", async () => {
    const p = await boot({ found: null, tabUrl: "https://leetcode.cn/problems/two-sum/" });
    assert.equal(cached(p), undefined);
    assert.equal(p.el("profile-name").textContent, "", "card never filled (it starts hidden in popup.html)");
  });

  test("K1: header chip shows the streak and avatar", async () => {
    const p = await boot();
    assert.equal(hidden(p, "profile-chip"), false);
    assert.equal(p.el("profile-chip-streak").textContent, "3");
    assert.equal(p.el("profile-chip-avatar").src, FOUND.avatar);
    assert.equal(p.el("profile-chip").classList.contains("cold"), false);
  });

  test("K2: streak 0 grays the header chip; signed out hides it", async () => {
    const zero = { username: "n", avatar: null, days: new Array(30).fill(0), endDate: "2026-12-18", total: 0, streak: 0, fetchedAt: NOW_MS };
    let p = await boot({ sync: { leetcodeProfile: zero } });
    assert.equal(p.el("profile-chip").classList.contains("cold"), true);
    p = await boot({ found: { signedIn: false } });
    assert.equal(hidden(p, "profile-chip"), true);
  });

  test("K3: clicking the header chip opens the progress modal (heatmap lives there now)", async () => {
    const p = await boot();
    await p.el("profile-chip").click();
    assert.equal(hidden(p, "stats-modal"), false);
  });

  test("G7: heatmap has 30 cells, shaded by submissions, last one marked today", async () => {
    const days = [0, 1, 2, 3, 5, 6, 9, 10, 40, ...new Array(21).fill(0)];
    const p = await boot({ sync: { leetcodeProfile: { username: "n", avatar: null, days, endDate: "2026-12-18", total: 76, streak: 0, fetchedAt: NOW_MS } } });
    const cs = cells(p);
    assert.equal(cs.length, 30);
    assert.deepEqual(cs.slice(0, 9).map((c) => c.className), [
      "heatmap-cell level-0",
      "heatmap-cell level-1",
      "heatmap-cell level-1",
      "heatmap-cell level-2",
      "heatmap-cell level-2",
      "heatmap-cell level-3",
      "heatmap-cell level-3",
      "heatmap-cell level-4",
      "heatmap-cell level-4",
    ]);
    assert.equal(cs[29].className, "heatmap-cell level-0 today");
    assert.equal(cs.filter((c) => c.className.includes("today")).length, 1);
  });

  test("G8: hovering a cell says the day and count", async () => {
    const days = [...new Array(29).fill(0), 1];
    days[0] = 4;
    const p = await boot({ sync: { leetcodeProfile: { username: "n", avatar: null, days, endDate: "2026-12-18", total: 5, streak: 1, fetchedAt: NOW_MS } } });
    assert.equal(cells(p)[29].title, "Dec 18: 1 submission");
    assert.equal(cells(p)[0].title, "Nov 19: 4 submissions");
  });

  test("G9: re-rendering replaces the heatmap instead of adding 30 more cells", async () => {
    const stale = { username: "neel", avatar: null, days: new Array(30).fill(0), endDate: "2026-12-17", total: 0, streak: 0, fetchedAt: NOW_MS - 2 * HOUR };
    const p = await boot({ sync: { leetcodeProfile: stale } }); // renders cache, then fresh data
    assert.equal(cells(p).length, 30);
  });

  test("G10: 1 submission reads singular", async () => {
    const p = await boot({ found: { ...FOUND, calendar: { [day(18)]: 1 } } });
    assert.equal(p.el("profile-sub").textContent, "1 submission in the last 30 days");
  });
});
