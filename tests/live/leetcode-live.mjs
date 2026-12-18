/**
 * Live check against the real LeetCode (not part of `npm test`, which is offline).
 * Runs Leetion's own injected functions from popup.js - the exact code the
 * popup runs in a LeetCode tab - with real network calls, and fails loudly if
 * LeetCode changed something Leetion depends on.
 *
 * Why: LeetCode changed its page in mid-2026, the popup got stuck on
 * "Loading problem..." and uninstalls doubled for months before anyone
 * noticed (store stats, Jun-Oct 2026). A daily run of this (see
 * .github/workflows/leetcode-check.yml) catches that the same day.
 *
 * Run: npm run test:live    (optional: LEETCODE_USERNAME=<public user>)
 */
import { runInPage, runScraper } from "../harness.mjs";

const PUBLIC_USER = process.env.LEETCODE_USERNAME || "lee215";

/**
 * Real fetch for code written for a LeetCode tab: resolves "/graphql" against
 * the site and remembers every JSON answer so GraphQL errors can be checked.
 */
function siteFetch(origin, answers) {
  return async (url, options = {}) => {
    const res = await fetch(new URL(url, origin), {
      ...options,
      headers: { ...options.headers, Referer: `${origin}/`, "User-Agent": "Mozilla/5.0 (Leetion live check)" },
    });
    const body = await res.clone().json().catch(() => null);
    answers.push({ status: res.status, body });
    return res;
  };
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const expect = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
const noGraphqlErrors = (answers) => {
  for (const a of answers) {
    expect(a.status === 200, `HTTP ${a.status}`);
    if (a.body?.errors) throw new Error(`GraphQL errors: ${JSON.stringify(a.body.errors).slice(0, 300)}`);
  }
};

check("leetcode.com: problem lookup reads number, title, difficulty, tags, acceptance", async () => {
  const answers = [];
  const origin = "https://leetcode.com";
  const { data: d } = await runScraper({
    url: `${origin}/problems/two-sum/description/`,
    fetch: siteFetch(origin, answers),
  });
  noGraphqlErrors(answers);
  expect(d.number === 1, `number was ${d.number}`);
  expect(d.title === "Two Sum", `title was ${d.title}`);
  expect(d.difficulty === "Easy", `difficulty was ${d.difficulty}`);
  expect(d.scrapedTags.includes("Array"), `tags were ${JSON.stringify(d.scrapedTags)}`);
  expect(/%$/.test(d.acceptanceRate || ""), `acceptance was ${d.acceptanceRate}`);
});

check("leetcode.cn: problem lookup reads number and title", async () => {
  const answers = [];
  const origin = "https://leetcode.cn";
  const { data: d } = await runScraper({
    url: `${origin}/problems/two-sum/`,
    fetch: siteFetch(origin, answers),
  });
  noGraphqlErrors(answers);
  expect(d.number === 1, `number was ${d.number}`);
  expect(!!d.title, "no title");
});

check(`leetcode.com: profile + calendar query is still valid (user ${PUBLIC_USER})`, async () => {
  const answers = [];
  const origin = "https://leetcode.com";
  const { result } = await runInPage("fetchLeetCodeProfileFromPage", [PUBLIC_USER], {
    url: `${origin}/problems/two-sum/`,
    fetch: siteFetch(origin, answers),
  });
  noGraphqlErrors(answers);
  // Signed out here, so the popup would get {signedIn:false}; null means the query broke.
  expect(result?.signedIn === false, `expected {signedIn:false}, got ${JSON.stringify(result)}`);
  const calendar = answers[0].body?.data?.matchedUser?.userCalendar?.submissionCalendar;
  expect(typeof calendar === "string", `no submissionCalendar for ${PUBLIC_USER}`);
  JSON.parse(calendar);
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}
console.log(failed ? `\n${failed} of ${checks.length} live checks failed` : `\nall ${checks.length} live checks passed`);
process.exit(failed ? 1 : 0);
