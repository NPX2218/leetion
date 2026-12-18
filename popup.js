/**
 * Leetion Popup Script
 *
 * Main controller for the Chrome extension popup interface.
 * Handles UI interactions, data scraping, and communication with background script.
 *
 * @author Leetion
 * @version 1.2.0
 */

// CONFIGURATION & CONSTANTS

/**
 * Maps LeetCode tag names to our standardized tag names.
 * Used for auto-selecting tags when scraping from the problem page.
 */
const TAG_MAPPING = {
  array: "Arrays",
  "hash table": "Hashing",
  "hash-table": "Hashing",
  hashtable: "Hashing",
  "two pointers": "Two Pointers",
  "two-pointers": "Two Pointers",
  "sliding window": "Sliding Window",
  "sliding-window": "Sliding Window",
  "binary search": "Binary Search",
  "binary-search": "Binary Search",
  stack: "Stack",
  "linked list": "Linked List",
  "linked-list": "Linked List",
  tree: "Trees",
  "binary tree": "Trees",
  "binary-tree": "Trees",
  heap: "Heap",
  "priority queue": "Heap",
  "priority-queue": "Heap",
  backtracking: "Backtracking",
  graph: "Graphs",
  "depth-first search": "Graphs",
  "breadth-first search": "Graphs",
  dfs: "Graphs",
  bfs: "Graphs",
  "dynamic programming": "Dynamic Programming",
  "dynamic-programming": "Dynamic Programming",
  dp: "Dynamic Programming",
  greedy: "Greedy",
  interval: "Intervals",
  intervals: "Intervals",
  math: "Math",
  "bit manipulation": "Bit Manipulation",
  "bit-manipulation": "Bit Manipulation",
  string: "String",
  recursion: "Recursion",
  sorting: "Sorting",
  sort: "Sorting",
  matrix: "Matrix",
};

// APPLICATION STATE

/** @type {Object} Current problem data from LeetCode */
let problemData = {
  number: null,
  question: null,
  title: null,
  difficulty: null,
  code: null,
  language: null,
  url: null,
  scrapedTags: [],
  acceptanceRate: null,
  totalSubmissions: null,
  userAttempts: null,
  questionContent: null,
  examples: [],
  constraints: [],
};

/** @type {string[]} Currently selected tags */
let selectedTags = [];

/** @type {string} Current expertise level */
let selectedExpertise = "Medium";

/** @type {string|null} Existing Notion page ID */
let existingPageId = null;

/** @type {string} Current view name */
let currentView = "not-leetcode";

/** @type {string} Previous view for back navigation */
let previousView = "not-leetcode";

/** @type {number} User's attempt count for this problem */
let userAttemptCount = 0;

/** Review settings as last loaded or saved; drives the "next review" row. */
let reviewSettings = {};

/** Ladder step stored in Notion when the popup opened (0 = new or never on the ladder). */
let reviewStepAtOpen = 0;

/** Review mode picked in the Settings view, saved on "Save settings". */
let settingsReviewMode = "expertise";

/** @type {boolean} Attempts already counted in this popup session (issue #3) */
let attemptCountedThisSession = false;

/**
 * Default review interval (days) per expertise level, used until the user
 * saves their own (issue #4).
 */
const DEFAULT_REVIEW_INTERVALS = { Low: 1, Medium: 7, High: 21 };

/**
 * Days until the next review for an expertise level. 0 = don't schedule.
 * @param {{reviewIntervals?: Object}} settings
 * @param {string} expertise - "Low" | "Medium" | "High"
 */
function reviewIntervalFor(settings, expertise) {
  const saved = settings.reviewIntervals?.[expertise];
  if (Number.isFinite(saved)) return saved;
  return DEFAULT_REVIEW_INTERVALS[expertise] ?? DEFAULT_REVIEW_INTERVALS.Medium;
}

/**
 * Review schedule, picked in Settings (Dec 2026):
 *   "expertise" - next review = the Low/Medium/High days above (the default,
 *                 so nobody's dates change unless they switch).
 *   "ladder"    - climb fixed steps, 1-3-7-14-30 days by default. Each save
 *                 climbs one step from where the problem was when the popup
 *                 opened (High climbs two, Low starts over). The step is
 *                 stored in Notion's "Review Step" column so it follows the
 *                 problem across devices; repeat saves in one popup session
 *                 land on the same step.
 */
const DEFAULT_LADDER = [1, 3, 7, 14, 30];
const LADDER_CLIMB = { Low: 0, Medium: 1, High: 2 }; // 0 = back to step 1

/** The saved ladder, or the default when it's missing or broken. */
function ladderStepsFor(settings) {
  const steps = settings.ladderSteps;
  return Array.isArray(steps) && steps.length && steps.every((d) => Number.isInteger(d) && d > 0)
    ? steps
    : DEFAULT_LADDER;
}

/** "1, 3, 7" -> [1, 3, 7]; anything that isn't a positive whole number is dropped. */
function parseLadder(text) {
  const steps = String(text || "")
    .split(/[\s,]+/)
    .map(Number)
    .filter((d) => Number.isInteger(d) && d > 0);
  return steps.length ? steps : DEFAULT_LADDER;
}

/**
 * When the problem comes back, for either mode.
 * @param {Object} settings - { reviewMode, ladderSteps, reviewIntervals }
 * @param {string} expertise - "Low" | "Medium" | "High"
 * @param {number} prevStep - ladder step stored in Notion (0 = never on it)
 * @returns {{days: number, step?: number, steps?: number[]}} days 0 = no review
 */
function nextReview(settings, expertise, prevStep = 0) {
  if (settings.reviewMode !== "ladder")
    return { days: reviewIntervalFor(settings, expertise) };
  const steps = ladderStepsFor(settings);
  const climb = LADDER_CLIMB[expertise] ?? 1;
  const step = climb === 0 ? 1 : Math.min(Math.max(prevStep, 0) + climb, steps.length);
  return { days: steps[step - 1], step, steps };
}

/**
 * ONE-TIME MIGRATION (1.1.6): before per-level intervals there was a single
 * `spacedRepetitionDays` setting. 30 was the settings box's starting value and
 * got stored whenever anyone pressed Save, so 30 means "never chose" and gets
 * the new defaults; any other number seeds all three levels. The old key is
 * then removed. Safe to delete this function once 1.1.6+ has been out a while.
 */
async function migrateLegacyInterval() {
  const { spacedRepetitionDays: days, reviewIntervals } =
    await chrome.storage.sync.get(["spacedRepetitionDays", "reviewIntervals"]);
  if (days === undefined) return;
  if (!reviewIntervals && Number.isFinite(days) && days !== 30) {
    await chrome.storage.sync.set({
      reviewIntervals: { Low: days, Medium: days, High: days },
    });
  }
  await chrome.storage.sync.remove("spacedRepetitionDays");
}

// DOM ELEMENT REFERENCES

const DOM = {
  views: {
    notLeetcode: document.getElementById("view-not-leetcode"),
    settings: document.getElementById("view-settings"),
    main: document.getElementById("view-main"),
  },
  settings: {
    apiKeyInput: document.getElementById("input-api-key"),
    databaseIdInput: document.getElementById("input-database-id"),
    intervalInputs: {
      Low: document.getElementById("input-interval-low"),
      Medium: document.getElementById("input-interval-medium"),
      High: document.getElementById("input-interval-high"),
    },
    ladderInput: document.getElementById("input-ladder-steps"),
    modePanels: {
      expertise: document.getElementById("review-mode-expertise"),
      ladder: document.getElementById("review-mode-ladder"),
    },
    toggleApiKeyBtn: document.getElementById("btn-toggle-api-key"),
    toggleDbIdBtn: document.getElementById("btn-toggle-db-id"),
    saveBtn: document.getElementById("btn-save-settings"),
    status: document.getElementById("settings-status"),
    runSetupBtn: document.getElementById("btn-run-setup"),
  },
  nav: {
    settingsEmpty: document.getElementById("btn-settings-empty"),
    settingsMain: document.getElementById("btn-settings-main"),
    back: document.getElementById("btn-back"),
    drawing: document.getElementById("btn-drawing"),
  },
  problem: {
    number: document.getElementById("problem-number"),
    title: document.getElementById("problem-title"),
    difficulty: document.getElementById("problem-difficulty"),
    codePreview: document.getElementById("code-preview"),
    codeLanguage: document.getElementById("code-language"),
    refreshBtn: document.getElementById("btn-refresh-code"),
    questionPreview: document.getElementById("question-preview"),
    metaExtra: document.getElementById("problem-meta-extra"),
    tagSummary: document.getElementById("tag-summary"),
    editTagsBtn: document.getElementById("btn-edit-tags"),
    // Empty/filled state containers
    codeEmpty: document.getElementById("code-empty"),
    codeFilled: document.getElementById("code-filled"),
    questionEmpty: document.getElementById("question-empty"),
    questionFilled: document.getElementById("question-filled"),
    refreshCodeEmptyBtn: document.getElementById("btn-refresh-code-empty"),
    refreshQuestionBtn: document.getElementById("btn-refresh-question"),
    refreshQuestionEmptyBtn: document.getElementById(
      "btn-refresh-question-empty",
    ),
    saveQuestionToggle: document.getElementById("input-save-question"),
    codeDetectedIcon: document.getElementById("code-detected-icon"),
    cardCode: document.getElementById("card-code"),
  },
  profile: {
    card: document.getElementById("profile-card"),
    chip: document.getElementById("profile-chip"),
    chipAvatar: document.getElementById("profile-chip-avatar"),
    chipStreak: document.getElementById("profile-chip-streak"),
    avatar: document.getElementById("profile-avatar"),
    name: document.getElementById("profile-name"),
    sub: document.getElementById("profile-sub"),
    streak: document.getElementById("profile-streak"),
    streakCount: document.getElementById("profile-streak-count"),
    heatmap: document.getElementById("heatmap"),
  },
  snapshots: {
    btn: document.getElementById("btn-snapshot"),
    list: document.getElementById("snapshots-list"),
    count: document.getElementById("snapshot-count"),
  },
  quickActions: {
    card: document.getElementById("card-quick-actions"),
    markReview: document.getElementById("btn-mark-review"),
    revisit: document.getElementById("btn-revisit"),
  },
  complexity: {
    time: document.getElementById("input-time-complexity"),
    space: document.getElementById("input-space-complexity"),
    suggestion: document.getElementById("complexity-suggestion"),
  },
  review: {
    ladder: document.getElementById("review-ladder"),
    next: document.getElementById("review-next"),
  },
  form: {
    tagsContainer: document.getElementById("tags-container"),
    notes: document.getElementById("input-notes"),
    remark: document.getElementById("input-remark"),
    altMethods: document.getElementById("input-alt-methods"),
    more: document.getElementById("notes-more"),
    done: document.getElementById("input-done"),
  },
  rating: {
    prompt: document.getElementById("rating-prompt"),
    yes: document.getElementById("btn-rating-yes"),
    no: document.getElementById("btn-rating-no"),
    close: document.getElementById("btn-rating-close"),
  },
  save: {
    btn: document.getElementById("btn-save"),
    status: document.getElementById("save-status"),
  },
  stats: {
    modal: document.getElementById("stats-modal"),
    openBtn: document.getElementById("btn-stats"),
    closeBtn: document.getElementById("btn-close-stats"),
    content: document.getElementById("stats-content"),
    loading: document.getElementById("stats-loading"),
    error: document.getElementById("stats-error"),
    total: document.getElementById("stat-total"),
    easy: document.getElementById("stat-easy"),
    medium: document.getElementById("stat-medium"),
    hard: document.getElementById("stat-hard"),
    dueReview: document.getElementById("stat-due-review"),
  },
};

/** @type {Array} Code snapshots for current problem */
let codeSnapshots = [];

// VIEW MANAGEMENT

/**
 * Shows the specified view and hides all others.
 * @param {string} viewName - View to show ('not-leetcode', 'settings', 'main')
 */
function showView(viewName) {
  previousView = currentView;
  currentView = viewName;

  Object.values(DOM.views).forEach((view) => {
    if (view) view.classList.add("hidden");
  });

  const viewMap = {
    "not-leetcode": DOM.views.notLeetcode,
    settings: DOM.views.settings,
    main: DOM.views.main,
  };

  if (viewMap[viewName]) {
    viewMap[viewName].classList.remove("hidden");
  }
}

// INITIALIZATION

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await checkCurrentTab();
  setupEventListeners();
});

/**
 * Loads saved settings from Chrome storage.
 */
async function loadSettings() {
  try {
    await migrateLegacyInterval();
    const result = await chrome.storage.sync.get([
      "notionApiKey",
      "notionDatabaseId",
      "reviewIntervals",
      "reviewMode",
      "ladderSteps",
    ]);
    reviewSettings = result;
    setSettingsReviewMode(result.reviewMode);
    if (DOM.settings.ladderInput)
      DOM.settings.ladderInput.value = ladderStepsFor(result).join(", ");
    if (result.notionApiKey)
      DOM.settings.apiKeyInput.value = result.notionApiKey;
    if (result.notionDatabaseId)
      DOM.settings.databaseIdInput.value = result.notionDatabaseId;
    for (const [level, input] of Object.entries(DOM.settings.intervalInputs)) {
      if (input) input.value = reviewIntervalFor(result, level);
    }
    renderReviewPlan();
  } catch (error) {
    console.error("Error loading settings:", error);
  }
}

/**
 * Loads persisted form state for a problem.
 * @param {number} problemNumber - Problem number
 */
async function loadPersistedFormState(problemNumber) {
  if (!problemNumber) return;

  try {
    const key = `form_state_${problemNumber}`;
    const result = await chrome.storage.local.get([key]);
    const state = result[key];

    if (state) {
      if (state.notes) DOM.form.notes.value = state.notes;
      if (state.remark) DOM.form.remark.value = state.remark;
      if (state.altMethods) DOM.form.altMethods.value = state.altMethods;
      if (state.timeComplexity)
        DOM.complexity.time.value = state.timeComplexity;
      if (state.spaceComplexity)
        DOM.complexity.space.value = state.spaceComplexity;
      if (typeof state.done === "boolean") DOM.form.done.checked = state.done;

      if (state.expertise) {
        selectedExpertise = state.expertise;
        document.querySelectorAll(".expertise-btn").forEach((btn) => {
          btn.classList.remove(
            "selected-low",
            "selected-medium",
            "selected-high",
          );
          if (btn.dataset.expertise === state.expertise) {
            btn.classList.add(`selected-${state.expertise.toLowerCase()}`);
          }
        });
      }

      selectTags(state.tags);
      openMoreIfFilled();
      renderReviewPlan();

      console.log("Leetion: Restored form state for problem", problemNumber);
    }
  } catch (error) {
    console.error("Error loading form state:", error);
  }
}

/**
 * Persists current form state for a problem.
 */
async function persistFormState() {
  if (!problemData.number) return;

  try {
    const key = `form_state_${problemData.number}`;
    const state = {
      notes: DOM.form.notes.value,
      remark: DOM.form.remark.value,
      altMethods: DOM.form.altMethods.value,
      timeComplexity: DOM.complexity.time.value,
      spaceComplexity: DOM.complexity.space.value,
      done: DOM.form.done.checked,
      expertise: selectedExpertise,
      tags: selectedTags,
      timestamp: Date.now(),
    };

    await chrome.storage.local.set({ [key]: state });
  } catch (error) {
    console.error("Error persisting form state:", error);
  }
}

/**
 * Clears persisted form state for a problem.
 * @param {number} problemNumber - Problem number
 */
async function clearPersistedFormState(problemNumber) {
  if (!problemNumber) return;

  try {
    const key = `form_state_${problemNumber}`;
    await chrome.storage.local.remove([key]);
  } catch (error) {
    console.error("Error clearing form state:", error);
  }
}

/**
 * Checks if current tab is a LeetCode problem page.
 */
async function checkCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    const url = tab?.url || "";
    const isLeetCode =
      url.includes("leetcode.com/problems/") ||
      url.includes("leetcode.cn/problems/");

    if (isLeetCode) {
      showView("main");
      await Promise.all([scrapeProblemData(tab.id), loadProfile(tab)]);
    } else {
      showView("not-leetcode");
    }
  } catch (error) {
    console.error("Error checking tab:", error);
    showView("not-leetcode");
  }
}

// DATA SCRAPING

/**
 * Scrapes problem data from the LeetCode page.
 * @param {number} tabId - Chrome tab ID
 */
async function scrapeProblemData(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractProblemDataFromPage,
      world: "MAIN",
    });

    if (results?.[0]?.result) {
      problemData = results[0].result;
      updateProblemUI();
      autoSelectScrapedTags(problemData.scrapedTags);

      await loadSnapshots(problemData.number);
      await loadPersistedFormState(problemData.number);

      await checkExistingEntry();
    }
  } catch (error) {
    console.error("Error scraping:", error);
  }

  // Never leave "Loading problem..." on screen when the scrape failed.
  if (!problemData.title) {
    DOM.problem.title.textContent =
      "Couldn't read this problem. Press refresh or reload the page.";
  }
}

/**
 * Refreshes problem data from the page.
 */
async function refreshData() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await scrapeProblemData(tab.id);
}

/**
 * Injected function to extract problem data from page.
 * @returns {Object} Problem data
 */
async function extractProblemDataFromPage() {
  const data = {
    number: null,
    title: null,
    difficulty: null,
    code: null,
    language: null,
    url: window.location.href,
    scrapedTags: [],
    questionContent: null,
    examples: [],
    constraints: [],
  };

  // Number, title, difficulty and tags come from LeetCode's own GraphQL API,
  // keyed by the slug in the URL. Reading them from page CSS classes broke when
  // LeetCode changed its title markup (user reports, Sep-Dec 2026).
  // The DOM selectors below stay as a fallback.
  const slug = location.pathname.match(/\/problems\/([^/]+)/)?.[1];
  if (slug) {
    try {
      const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1];
      const res = await fetch("/graphql", {
        method: "POST",
        credentials: "include",
        signal: AbortSignal.timeout(5000), // slow API falls back to the DOM instead of hanging the popup
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "x-csrftoken": csrf } : {}),
        },
        body: JSON.stringify({
          query:
            "query leetionQuestion($titleSlug: String!) { question(titleSlug: $titleSlug) { questionFrontendId title difficulty topicTags { name } stats } }",
          variables: { titleSlug: slug },
        }),
      });
      const q = (await res.json())?.data?.question;
      if (q) {
        data.number = parseInt(q.questionFrontendId, 10) || null;
        data.title = q.title || null;
        data.difficulty = q.difficulty || null;
        data.scrapedTags = (q.topicTags || []).map((t) => t.name);
        try {
          data.acceptanceRate = JSON.parse(q.stats || "{}").acRate || null;
        } catch (e) {
          data.acceptanceRate = null;
        }
      }
    } catch (e) {
      console.log("Leetion: GraphQL lookup failed, using page scraping:", e);
    }
  }

  // Fallback: title/number from the page
  const titleSelectors = [
    '[data-cy="question-title"]',
    'a[href*="/problems/"][class*="text-title-large"]',
    'div[class*="text-title-large"]',
  ];

  for (const sel of data.number ? [] : titleSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      const match = el.textContent.trim().match(/^(\d+)\.\s*(.+)$/);
      if (match) {
        data.number = parseInt(match[1]);
        data.title = match[2];
        break;
      }
    }
  }

  // Fallback to document title
  if (!data.number) {
    const match = document.title.match(/^(\d+)\.\s*(.+?)(?:\s+[-|]\s+LeetCode.*)?$/);
    if (match) {
      data.number = parseInt(match[1]);
      data.title = match[2].trim();
    }
  }

  // Extract difficulty
  const diffMap = { easy: "Easy", medium: "Medium", hard: "Hard" };
  const diffSelectors = [
    'div[class*="text-difficulty-easy"]',
    'div[class*="text-difficulty-medium"]',
    'div[class*="text-difficulty-hard"]',
    'div[class*="text-olive"]',
    'div[class*="text-yellow"]',
    'div[class*="text-pink"]',
  ];

  for (const sel of data.difficulty ? [] : diffSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      const text = el.textContent.toLowerCase().trim();
      for (const [key, val] of Object.entries(diffMap)) {
        if (text.includes(key) || sel.includes(key)) {
          data.difficulty = val;
          break;
        }
      }
      if (data.difficulty) break;
    }
  }

  // Extract code via Monaco
  try {
    const models = monaco.editor.getModels();
    if (models && models.length > 0) {
      for (const model of models) {
        const value = model.getValue();
        if (value && value.length > 10) {
          data.code = value;
          console.log(
            "Leetion: Got code via monaco.editor.getModels(), length:",
            value.length,
          );
          break;
        }
      }
    }
  } catch (e) {
    console.log("Leetion: monaco.editor.getModels() failed:", e);
  }

  // Fallback: DOM scraping
  if (!data.code) {
    const linesContent = document.querySelector(".monaco-editor .view-lines");
    if (linesContent) {
      const lines = linesContent.querySelectorAll(".view-line");
      const lineData = Array.from(lines).map((line) => {
        const style = line.getAttribute("style") || "";
        const topMatch = style.match(/top:\s*([\d.]+)px/);
        const top = topMatch ? parseFloat(topMatch[1]) : 0;

        let text = line.innerText || "";
        text = text.replace(
          /[\u00A0\u1680\u180E\u2000-\u200B\u202F\u205F\u3000\uFEFF]/g,
          " ",
        );
        text = text.replace(/·/g, " ");
        text = text.replace(/[\u200B\u200C\u200D]/g, "");

        return { top, text };
      });

      lineData.sort((a, b) => a.top - b.top);
      data.code = lineData.map((l) => l.text).join("\n");
      console.log(
        "Leetion: Got code via DOM fallback (may be incomplete), lines:",
        lineData.length,
      );
    }
  }

  // Extract language
  const languages = [
    "Python3",
    "Python",
    "JavaScript",
    "TypeScript",
    "Java",
    "C++",
    "C",
    "C#",
    "Go",
    "Ruby",
    "Swift",
    "Kotlin",
    "Rust",
    "Scala",
  ];
  for (const btn of document.querySelectorAll('button, div[role="button"]')) {
    if (languages.includes(btn.textContent.trim())) {
      data.language = btn.textContent.trim();
      break;
    }
  }
  if (!data.language) data.language = "Python3";

  // Extract tags
  document
    .querySelectorAll('a[href*="/tag/"], a[href*="/topics/"]')
    .forEach((el) => {
      const t = el.textContent.trim();
      if (t && t.length > 1 && t.length < 30 && !data.scrapedTags.includes(t)) {
        data.scrapedTags.push(t);
      }
    });

  // Extract question content, examples, and constraints
  try {
    const descriptionSelectors = [
      '[data-track-load="description_content"]',
      ".elfjS",
      '[class*="question-content"]',
      ".content__u3I1",
      'div[class*="_1l1MA"]',
    ];

    let questionContainer = null;
    for (const sel of descriptionSelectors) {
      questionContainer = document.querySelector(sel);
      if (questionContainer) break;
    }

    if (questionContainer) {
      const fullText = questionContainer.innerText;
      data.questionContent = fullText;

      // Extract examples
      data.examples = [];
      const exampleRegex =
        /Example\s*(\d+):\s*\n?Input:\s*(.+?)\s*\n?Output:\s*(.+?)(?:\s*\n?Explanation:\s*(.+?))?(?=\n\s*Example|\n\s*Constraints|$)/gis;

      let match;
      while ((match = exampleRegex.exec(fullText)) !== null) {
        data.examples.push({
          number: parseInt(match[1]),
          input: match[2]?.trim(),
          output: match[3]?.trim(),
          explanation: match[4]?.trim() || null,
        });
      }

      // DOM-based fallback
      if (data.examples.length === 0) {
        const preElements = questionContainer.querySelectorAll("pre");
        preElements.forEach((pre, index) => {
          const text = pre.innerText;
          const inputMatch = text.match(/Input:\s*(.+)/);
          const outputMatch = text.match(/Output:\s*(.+)/);
          const explanationMatch = text.match(/Explanation:\s*(.+)/s);

          if (inputMatch || outputMatch) {
            data.examples.push({
              number: index + 1,
              input: inputMatch ? inputMatch[1].trim() : "",
              output: outputMatch ? outputMatch[1].trim() : "",
              explanation: explanationMatch ? explanationMatch[1].trim() : null,
            });
          }
        });
      }

      // Extract constraints
      data.constraints = [];
      const constraintsMatch = fullText.match(
        /Constraints:\s*([\s\S]*?)(?=\n\s*Follow|$)/i,
      );
      if (constraintsMatch) {
        const constraintsText = constraintsMatch[1];
        const constraintLines = constraintsText
          .split(/\n|•|·/)
          .map((c) => c.trim())
          .filter((c) => c.length > 0 && !c.match(/^\s*$/));
        data.constraints = constraintLines;
      }

      if (data.constraints.length === 0) {
        const constraintsHeader = Array.from(
          questionContainer.querySelectorAll("p, strong"),
        ).find((el) => el.textContent.includes("Constraints"));

        if (constraintsHeader) {
          const nextUl =
            constraintsHeader.closest("div")?.querySelector("ul") ||
            constraintsHeader.nextElementSibling;
          if (nextUl && nextUl.tagName === "UL") {
            data.constraints = Array.from(nextUl.querySelectorAll("li")).map(
              (li) => li.innerText.trim(),
            );
          }
        }
      }

      console.log(
        "Leetion: Extracted question content, examples:",
        data.examples.length,
        "constraints:",
        data.constraints.length,
      );
    }
  } catch (e) {
    console.log("Leetion: Error extracting question details:", e);
  }

  return data;
}

// LEETCODE PROFILE + 30-DAY HEATMAP

/*
 * The profile card (avatar, username, streak, last 30 days) is cached in
 * chrome.storage.sync so it shows instantly and follows the user's Chrome
 * sign-in to their other devices. It's refreshed from the LeetCode tab at most
 * once per PROFILE_REFRESH_MS, so opening the popup repeatedly doesn't call
 * LeetCode each time (Dec 2026 request). Streak and heatmap change daily, so
 * refreshing only every few days would show stale numbers.
 */
const PROFILE_REFRESH_MS = 60 * 60 * 1000;
const PROFILE_CACHE_KEY = "leetcodeProfile";
const HEATMAP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// Minimum submissions in a day for heatmap shades 1-4 (0 = empty cell).
const HEATMAP_LEVELS = [1, 3, 6, 10];

/**
 * Turns LeetCode's submissionCalendar ({"<unix seconds>": count}) into the
 * last 30 days (oldest first), their total, and the current streak.
 * LeetCode groups submissions by UTC day, so these days are UTC days too,
 * matching the user's LeetCode profile page.
 * The streak counts back from today, or from yesterday if nothing is in yet
 * today (the streak isn't broken until the day ends). The calendar covers the
 * last 12 months, so streaks longer than that are capped there.
 */
function summarizeCalendar(calendar, nowMs) {
  const byDay = new Map();
  for (const [seconds, count] of Object.entries(calendar || {})) {
    const day = Math.floor(Number(seconds) / 86400);
    byDay.set(day, (byDay.get(day) || 0) + (Number(count) || 0));
  }
  const today = Math.floor(nowMs / DAY_MS);
  const countOn = (day) => byDay.get(day) || 0;

  const days = [];
  for (let i = HEATMAP_DAYS - 1; i >= 0; i--) days.push(countOn(today - i));

  let streak = 0;
  for (let day = countOn(today) > 0 ? today : today - 1; countOn(day) > 0; day--)
    streak++;

  return {
    days,
    endDate: new Date(today * DAY_MS).toISOString().slice(0, 10),
    total: days.reduce((a, b) => a + b, 0),
    streak,
  };
}

/**
 * Injected into the LeetCode tab (MAIN world) by loadProfile. Asks LeetCode's
 * API who is signed in and for their submission calendar. With a cached
 * username that's one request; the first time (or after switching accounts)
 * it takes two, since the calendar query needs the username.
 * Only leetcode.com: leetcode.cn's API doesn't have these fields.
 * @returns {Promise<null|{signedIn: boolean, username?: string, avatar?: string, calendar?: Object}>}
 *   null when the request failed (keep showing the cache).
 */
async function fetchLeetCodeProfileFromPage(cachedUsername) {
  if (location.hostname !== "leetcode.com") return null;
  const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1];
  const ask = async (query, variables) => {
    const res = await fetch("/graphql", {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(5000),
      headers: {
        "Content-Type": "application/json",
        ...(csrf ? { "x-csrftoken": csrf } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
    return (await res.json())?.data;
  };
  const calendarField =
    "matchedUser(username: $username) { userCalendar { submissionCalendar } }";
  const whoAmI = "userStatus { isSignedIn username avatar }";

  try {
    const data = cachedUsername
      ? await ask(`query leetionProfile($username: String!) { ${whoAmI} ${calendarField} }`, { username: cachedUsername })
      : await ask(`query leetionProfile { ${whoAmI} }`, {});
    const me = data?.userStatus;
    if (!me) return null;
    if (!me.isSignedIn) return { signedIn: false };

    let calendarJson = data.matchedUser?.userCalendar?.submissionCalendar;
    if (me.username !== cachedUsername) {
      const again = await ask(`query leetionCalendar($username: String!) { ${calendarField} }`, { username: me.username });
      calendarJson = again?.matchedUser?.userCalendar?.submissionCalendar;
    }
    return {
      signedIn: true,
      username: me.username,
      avatar: me.avatar || null,
      calendar: JSON.parse(calendarJson || "{}"),
    };
  } catch (e) {
    console.log("Leetion: profile lookup failed:", e);
    return null;
  }
}

/**
 * Shows the cached profile right away, then refreshes it from the LeetCode tab
 * when the cache is missing or older than PROFILE_REFRESH_MS.
 */
async function loadProfile(tab) {
  let cached = null;
  try {
    cached = (await chrome.storage.sync.get([PROFILE_CACHE_KEY]))[PROFILE_CACHE_KEY] || null;
    if (cached) renderProfile(cached);
    if (cached && Date.now() - cached.fetchedAt < PROFILE_REFRESH_MS) return;

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: fetchLeetCodeProfileFromPage,
      args: [cached?.username || null],
      world: "MAIN",
    });
    const found = results?.[0]?.result;
    if (!found || typeof found.signedIn !== "boolean") return;
    if (!found.signedIn) {
      // Signed out on this browser: hide the card, but leave the synced cache
      // alone so other devices still show it.
      renderProfile(null);
      return;
    }
    const now = Date.now();
    const profile = {
      username: found.username,
      avatar: found.avatar,
      ...summarizeCalendar(found.calendar, now),
      fetchedAt: now,
    };
    await chrome.storage.sync.set({ [PROFILE_CACHE_KEY]: profile });
    renderProfile(profile);
  } catch (error) {
    console.error("Error loading LeetCode profile:", error);
  }
}

/** Fills the profile card, or hides it when there's no profile. */
function renderProfile(profile) {
  const P = DOM.profile;
  P.card.classList.toggle("hidden", !profile);
  P.chip?.classList.toggle("hidden", !profile);
  if (!profile) return;

  P.name.textContent = profile.username;
  if (profile.avatar) P.avatar.src = P.chipAvatar.src = profile.avatar;
  P.sub.textContent = `${profile.total} submission${profile.total === 1 ? "" : "s"} in the last ${profile.days.length} days`;
  P.streakCount.textContent = String(profile.streak);
  P.streak.classList.toggle("cold", profile.streak === 0);
  P.chipStreak.textContent = String(profile.streak);
  P.chip.classList.toggle("cold", profile.streak === 0);

  P.heatmap.replaceChildren();
  const endMs = Date.parse(`${profile.endDate}T00:00:00Z`);
  profile.days.forEach((count, i) => {
    const daysAgo = profile.days.length - 1 - i;
    const cell = document.createElement("div");
    const level = HEATMAP_LEVELS.filter((min) => count >= min).length;
    cell.className = `heatmap-cell level-${level}${daysAgo === 0 ? " today" : ""}`;
    const label = new Date(endMs - daysAgo * DAY_MS).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    cell.title = `${label}: ${count} submission${count === 1 ? "" : "s"}`;
    P.heatmap.appendChild(cell);
  });
}

/**
 * Auto-selects tags based on scraped data.
 * @param {string[]} scrapedTags - Tags from page
 */
function autoSelectScrapedTags(scrapedTags) {
  selectTags(
    (scrapedTags || []).map((tag) => TAG_MAPPING[tag.toLowerCase().trim()]),
  );
}

/** Adds tags to the selection (skipping blanks and repeats) and redraws the chips. */
function selectTags(tags) {
  for (const tag of tags || []) {
    if (!tag || selectedTags.includes(tag)) continue;
    selectedTags.push(tag);
    document.querySelector(`[data-tag="${tag}"]`)?.classList.add("selected");
  }
  renderTagSummary();
}

/** Notes grows with its text (no drag handle); CSS caps it and scrolls after that. */
function fitNotes() {
  const box = DOM.form.notes;
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight}px`;
}

/** Remark and alternative methods sit folded under Notes; unfold when they have text. */
function openMoreIfFilled() {
  fitNotes();
  if (DOM.form.more && (DOM.form.remark.value || DOM.form.altMethods.value))
    DOM.form.more.open = true;
}

// UI UPDATES

/**
 * Updates UI with problem data.
 */
function updateProblemUI() {
  if (problemData.number)
    DOM.problem.number.textContent = `${problemData.number}.`;
  if (problemData.title) DOM.problem.title.textContent = problemData.title;

  if (problemData.difficulty) {
    DOM.problem.difficulty.textContent = problemData.difficulty;
    DOM.problem.difficulty.className =
      "difficulty-text " + problemData.difficulty.toLowerCase();
  }
  renderProblemMeta();

  // Handle CODE empty/filled states
  if (problemData.code) {
    DOM.problem.codeEmpty?.classList.add("hidden");
    DOM.problem.codeFilled?.classList.remove("hidden");
    DOM.problem.codeDetectedIcon?.classList.remove("hidden");
    DOM.problem.cardCode?.classList.remove("expanded"); // Collapse if code found

    const escaped = problemData.code
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    DOM.problem.codePreview.innerHTML = escaped;
  } else {
    DOM.problem.codeEmpty?.classList.remove("hidden");
    DOM.problem.codeFilled?.classList.add("hidden");
    DOM.problem.codeDetectedIcon?.classList.add("hidden");
    DOM.problem.cardCode?.classList.add("expanded"); // Expand if no code found
  }

  if (problemData.language)
    DOM.problem.codeLanguage.textContent = problemData.language;

  // Handle QUESTION empty/filled states
  if (problemData.questionContent) {
    DOM.problem.questionEmpty?.classList.add("hidden");
    DOM.problem.questionFilled?.classList.remove("hidden");

    // Display formatted question
    let html = "";

    // Get description (before examples)
    const descEnd = problemData.questionContent.indexOf("Example");
    const description =
      descEnd > 0
        ? problemData.questionContent.substring(0, descEnd).trim()
        : problemData.questionContent.substring(0, 300).trim();

    html += `<span class="section-label">Problem</span>`;
    html += `<div>${escapeHtml(description).substring(0, 200)}${description.length > 200 ? "..." : ""}</div>`;

    // Add first example if available
    if (problemData.examples?.length > 0) {
      const ex = problemData.examples[0];
      html += `<span class="section-label">Example</span>`;
      html += `<div class="example">`;
      html += `<div class="example-io">Input: ${escapeHtml(ex.input)}</div>`;
      html += `<div class="example-io">Output: ${escapeHtml(ex.output)}</div>`;
      html += `</div>`;
    }

    // Add constraints preview
    if (problemData.constraints?.length > 0) {
      html += `<span class="section-label">Constraints</span>`;
      problemData.constraints.slice(0, 2).forEach((c) => {
        html += `<span class="constraint">${escapeHtml(c)}</span>`;
      });
      if (problemData.constraints.length > 2) {
        html += `<span class="constraint" style="color: var(--text-tertiary)">+${problemData.constraints.length - 2} more...</span>`;
      }
    }

    DOM.problem.questionPreview.innerHTML = html;
  } else {
    DOM.problem.questionEmpty?.classList.remove("hidden");
    DOM.problem.questionFilled?.classList.add("hidden");
  }

  // Update problem stats if available
}

/**
 * Cleans code of Unicode artifacts.
 * @param {string} code - Raw code
 * @returns {string} Cleaned code
 */
function cleanCodeString(code) {
  if (!code) return "";
  return code
    .replace(/[\u00A0\u1680\u180E\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
    .replace(/·/g, " ");
}

/**
 * Escapes HTML special characters.
 * @param {string} text - Raw text
 * @returns {string} Escaped text
 */
function escapeHtml(text) {
  if (!text) return "";
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Populates form with existing entry data.
 * @param {Object} data - Existing data
 */
function populateExistingData(data) {
  selectTags(data.tags);

  if (data.expertise) {
    selectedExpertise = data.expertise;
    document.querySelectorAll(".expertise-btn").forEach((btn) => {
      btn.classList.remove("selected-low", "selected-medium", "selected-high");
      if (btn.dataset.expertise === data.expertise) {
        btn.classList.add(`selected-${data.expertise.toLowerCase()}`);
      }
    });
  }

  if (data.remark) DOM.form.remark.value = data.remark;
  if (data.notes) DOM.form.notes.value = data.notes;
  if (data.altMethods?.length)
    DOM.form.altMethods.value = data.altMethods.join(", ");
  DOM.form.done.checked = data.done || false;
  openMoreIfFilled();
  renderReviewPlan();
}

// NOTION INTEGRATION

/**
 * Checks if problem exists in Notion.
 */
async function checkExistingEntry() {
  const settings = await chrome.storage.sync.get([
    "notionApiKey",
    "notionDatabaseId",
  ]);
  if (
    !settings.notionApiKey ||
    !settings.notionDatabaseId ||
    !problemData.number
  )
    return;

  try {
    const response = await chrome.runtime.sendMessage({
      action: "checkExisting",
      data: {
        apiKey: settings.notionApiKey,
        databaseId: settings.notionDatabaseId,
        problemNumber: problemData.number,
      },
    });

    if (response?.exists) {
      existingPageId = response.pageId;

      const formStateKey = `form_state_${problemData.number}`;
      const localState = await chrome.storage.local.get([formStateKey]);
      const hasLocalState = !!localState[formStateKey];

      if (!hasLocalState) {
        populateExistingData(response);
      }

      updateSaveButton(true);

      DOM.quickActions.card?.classList.remove("hidden");

      if (response.attempts) {
        userAttemptCount = response.attempts;
        updateAttemptDisplay();
      }
      reviewStepAtOpen = Number.isFinite(response.reviewStep) ? response.reviewStep : 0;
      renderReviewPlan();

      if (!hasLocalState) {
        if (response.timeComplexity && DOM.complexity.time) {
          DOM.complexity.time.value = response.timeComplexity;
        }
        if (response.spaceComplexity && DOM.complexity.space) {
          DOM.complexity.space.value = response.spaceComplexity;
        }

        // If question exists in Notion, check the toggle so we don't wipe it on save
        if (response.hasQuestion && DOM.problem.saveQuestionToggle) {
          DOM.problem.saveQuestionToggle.checked = true;
        }
      } else {
        // If we have local state, we rely on that, BUT if local state didn't track the toggle (old version)
        // verify against Notion.
        if (
          response.hasQuestion &&
          DOM.problem.saveQuestionToggle &&
          !localState[formStateKey].hasOwnProperty("saveQuestion")
        ) {
          DOM.problem.saveQuestionToggle.checked = true;
        }
      }

      showStatus(
        DOM.save.status,
        "Found existing entry - will update on save",
        "success",
      );
    }
  } catch (error) {
    console.error("Error checking existing:", error);
  }
}

/**
 * Saves problem to Notion.
 */
async function saveToNotion() {
  const settings = await chrome.storage.sync.get([
    "notionApiKey",
    "notionDatabaseId",
    "reviewIntervals",
    "reviewMode",
    "ladderSteps",
  ]);

  if (!settings.notionApiKey || !settings.notionDatabaseId) {
    showStatus(DOM.save.status, "Configure Notion settings first", "error");
    showView("settings");
    return;
  }

  if (!problemData.title) {
    showStatus(DOM.save.status, "No problem data. Try refreshing.", "error");
    return;
  }

  setSaveButtonLoading(true);

  try {
    const cleanedCode = cleanCodeString(problemData.code);
    const plan = nextReview(settings, selectedExpertise, reviewStepAtOpen);

    const snapshotsToSave = getSnapshotsForSave();

    let description = problemData.questionContent || "";
    const descEnd = description.indexOf("Example");
    if (descEnd > 0) {
      description = description.substring(0, descEnd).trim();
    }

    const response = await chrome.runtime.sendMessage({
      action: "saveToNotion",
      data: {
        apiKey: settings.notionApiKey,
        databaseId: settings.notionDatabaseId,
        existingPageId,
        spacedRepetitionDays: plan.days,
        problem: {
          number: problemData.number,
          title: problemData.title,
          difficulty: problemData.difficulty,
          code: cleanedCode,
          language: problemData.language,
          url: problemData.url,
          tags: selectedTags,
          expertise: selectedExpertise,
          reviewStep: plan.step, // ladder mode only; undefined leaves the column alone
          notes: DOM.form.notes.value,
          remark: DOM.form.remark.value,
          altMethods: DOM.form.altMethods.value,
          done: DOM.form.done.checked,
          timeComplexity: DOM.complexity.time?.value || "",
          spaceComplexity: DOM.complexity.space?.value || "",
          // Background reads the current count from Notion and adds 1, once
          // per popup session, so repeated saves while editing count once.
          countAttempt: !attemptCountedThisSession,
          snapshots: snapshotsToSave,
          saveQuestion: DOM.problem.saveQuestionToggle?.checked || false,
          questionContent: {
            content: problemData.questionContent, // Keep original full content just in case
            description: description, // Send trimmed description
            examples: problemData.examples,
            constraints: problemData.constraints,
          },
        },
      },
    });

    if (response.success) {
      let message;
      if (response.updated) {
        if (response.contentUpdated) {
          message = "Updated with new code/notes!";
        } else {
          message = "Updated properties (code/notes preserved)";
        }
      } else {
        message = "Saved to Notion!";
      }
      showStatus(DOM.save.status, message, "success");

      if (!attemptCountedThisSession) await countSaveForRating();
      attemptCountedThisSession = true;
      if (Number.isFinite(response.attempts)) {
        userAttemptCount = response.attempts;
        updateAttemptDisplay();
      }

      await clearPersistedFormState(problemData.number);

      if (!existingPageId && response.pageId) {
        existingPageId = response.pageId;
        updateSaveButton(true);
        DOM.quickActions.card?.classList.remove("hidden");
      }
    } else {
      showStatus(DOM.save.status, response.error || "Failed", "error");
    }
  } catch (error) {
    console.error("Save error:", error);
    showStatus(DOM.save.status, "Error connecting to Notion", "error");
  } finally {
    setSaveButtonLoading(false);
  }
}

// RATING PROMPT

/**
 * After the 10th problem saved (Dec 2026 plan to win users back): ask once,
 * offering both "Rate it" (the store's review page) and "Send feedback" (email);
 * x -> never again. Both are always shown on purpose: steering only happy
 * users to the store ("review gating") goes against store review rules. Counts one save per problem per popup session, same as Attempts, so
 * editing and re-saving doesn't count twice. Kept in sync storage so it's asked
 * once per person, not once per device.
 */
const RATING_AFTER_SAVES = 10;
const STORE_REVIEWS = {
  chrome: "https://chromewebstore.google.com/detail/leetion/jecnakakffleikibkbkdchdipmgeahpm/reviews",
  firefox: "https://addons.mozilla.org/firefox/addon/leetion/reviews/",
};
const FEEDBACK_EMAIL = "mailto:neelbansalx@gmail.com?subject=Leetion%20feedback";

async function countSaveForRating() {
  const { saveCount = 0, ratingAsked = false } = await chrome.storage.sync.get([
    "saveCount",
    "ratingAsked",
  ]);
  await chrome.storage.sync.set({ saveCount: saveCount + 1 });
  if (!ratingAsked && saveCount + 1 >= RATING_AFTER_SAVES)
    DOM.rating.prompt?.classList.remove("hidden");
}

/** Any answer (or x) means we never ask again. */
async function answerRating(url) {
  DOM.rating.prompt?.classList.add("hidden");
  await chrome.storage.sync.set({ ratingAsked: true });
  if (url) chrome.tabs.create({ url });
}

function storeReviewsUrl() {
  return /firefox/i.test(navigator.userAgent || "") ? STORE_REVIEWS.firefox : STORE_REVIEWS.chrome;
}

// UI HELPERS

/**
 * Shows status message.
 * @param {HTMLElement} el - Status element
 * @param {string} msg - Message
 * @param {string} type - 'success' or 'error'
 */
function showStatus(el, msg, type) {
  if (!el) return;
  el.classList.remove("hidden", "status-success", "status-error");
  el.classList.add(`status-${type}`);
  el.textContent = msg;
  setTimeout(() => el.classList.add("hidden"), 4000);
}

/**
 * Updates save button text.
 * @param {boolean} isUpdate - Is updating existing
 */
function updateSaveButton(isUpdate) {
  const span = DOM.save.btn.querySelector("span");
  if (span) span.textContent = isUpdate ? "Update in Notion" : "Save to Notion";
}

/**
 * Sets save button loading state.
 * @param {boolean} loading - Is loading
 */
function setSaveButtonLoading(loading) {
  DOM.save.btn.disabled = loading;

  if (loading) {
    DOM.save.btn.innerHTML = `
      <svg class="animate-spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
      </svg>
      <span>Saving...</span>
    `;
  } else {
    DOM.save.btn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/>
        <polyline points="17,21 17,13 7,13 7,21"/>
        <polyline points="7,3 7,8 15,8"/>
      </svg>
      <span>${existingPageId ? "Update in Notion" : "Save to Notion"}</span>
    `;
  }
}

// EVENT LISTENERS

function setupEventListeners() {
  // Navigation
  DOM.nav.settingsEmpty?.addEventListener("click", () => showView("settings"));
  DOM.nav.settingsMain?.addEventListener("click", () => showView("settings"));
  DOM.nav.back?.addEventListener("click", () =>
    showView(previousView === "settings" ? "main" : previousView),
  );

  // Settings toggles
  DOM.settings.toggleApiKeyBtn?.addEventListener("click", () =>
    toggleInputVisibility(
      DOM.settings.apiKeyInput,
      DOM.settings.toggleApiKeyBtn,
    ),
  );
  DOM.settings.toggleDbIdBtn?.addEventListener("click", () =>
    toggleInputVisibility(
      DOM.settings.databaseIdInput,
      DOM.settings.toggleDbIdBtn,
    ),
  );

  // Save settings
  DOM.settings.saveBtn?.addEventListener("click", saveSettings);
  DOM.settings.runSetupBtn?.addEventListener("click", openSetupWizard);
  document.querySelectorAll("[data-review-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setSettingsReviewMode(btn.dataset.reviewMode));
  });

  // Refresh buttons (both filled and empty states)
  DOM.problem.refreshBtn?.addEventListener("click", refreshData);
  DOM.problem.refreshCodeEmptyBtn?.addEventListener("click", refreshData);
  DOM.problem.refreshQuestionBtn?.addEventListener("click", refreshData);
  DOM.problem.refreshQuestionEmptyBtn?.addEventListener("click", refreshData);

  // Drawing canvas
  DOM.nav.drawing?.addEventListener("click", openDrawingCanvas);

  // Snapshot button
  DOM.snapshots.btn?.addEventListener("click", saveSnapshot);

  // Tags - with form persistence
  DOM.form.tagsContainer?.querySelectorAll(".tag-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleTag(btn);
      persistFormState();
    });
  });

  DOM.problem.editTagsBtn?.addEventListener("click", () => {
    DOM.form.tagsContainer.classList.toggle("hidden");
    updateEditTagsLabel();
  });
  DOM.profile.chip?.addEventListener("click", openStatsModal);

  // Expertise - with form persistence
  document.querySelectorAll(".expertise-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectExpertise(btn);
      persistFormState();
    });
  });

  // Quick Actions
  DOM.quickActions.markReview?.addEventListener("click", markForReviewTomorrow);
  DOM.quickActions.revisit?.addEventListener("click", revisitProblem);

  // Complexity - auto-suggest and persist
  DOM.complexity.time?.addEventListener("change", () => {
    suggestComplexity();
    persistFormState();
  });
  DOM.complexity.space?.addEventListener("change", () => {
    suggestComplexity();
    persistFormState();
  });

  // Form inputs - persist on input (debounced) AND blur (immediate)
  DOM.form.notes?.addEventListener("input", fitNotes);
  DOM.form.notes?.addEventListener("input", debounce(persistFormState, 500));
  DOM.form.notes?.addEventListener("blur", persistFormState);
  DOM.form.remark?.addEventListener("input", debounce(persistFormState, 500));
  DOM.form.remark?.addEventListener("blur", persistFormState);
  DOM.form.altMethods?.addEventListener(
    "input",
    debounce(persistFormState, 500),
  );
  DOM.form.altMethods?.addEventListener("blur", persistFormState);
  DOM.form.done?.addEventListener("change", persistFormState);

  // Save
  DOM.save.btn?.addEventListener("click", saveToNotion);
  DOM.rating.yes?.addEventListener("click", () => answerRating(storeReviewsUrl()));
  DOM.rating.no?.addEventListener("click", () => answerRating(FEEDBACK_EMAIL));
  DOM.rating.close?.addEventListener("click", () => answerRating(null));

  // Stats modal
  DOM.stats.openBtn?.addEventListener("click", openStatsModal);
  DOM.stats.closeBtn?.addEventListener("click", closeStatsModal);
  DOM.stats.modal?.addEventListener("click", (e) => {
    if (e.target === DOM.stats.modal) closeStatsModal();
  });

  document.getElementById("card-code-toggle").addEventListener("click", (e) => {
    // Don't toggle if clicking the refresh button
    if (e.target.closest("#btn-refresh-code")) return;

    document.getElementById("card-code").classList.toggle("expanded");
  });
  document
    .getElementById("card-question-toggle")
    .addEventListener("click", (e) => {
      if (e.target.closest("#btn-refresh-question, .toggle-row")) return;
      document.getElementById("card-question").classList.toggle("expanded");
    });
}

/**
 * Debounce helper function.
 */
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

/** Highlights the picked review mode and shows its settings. */
function setSettingsReviewMode(mode) {
  settingsReviewMode = mode === "ladder" ? "ladder" : "expertise";
  document.querySelectorAll("[data-review-mode]").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.reviewMode === settingsReviewMode);
  });
  for (const [name, panel] of Object.entries(DOM.settings.modePanels)) {
    panel?.classList.toggle("hidden", name !== settingsReviewMode);
  }
}

function toggleInputVisibility(input, btn) {
  const isPass = input.type === "password";
  input.type = isPass ? "text" : "password";
  btn.classList.toggle("showing", isPass);
}

async function saveSettings() {
  const apiKey = DOM.settings.apiKeyInput.value.trim();
  const dbId = DOM.settings.databaseIdInput.value.trim();
  const reviewIntervals = {};
  for (const [level, input] of Object.entries(DOM.settings.intervalInputs)) {
    const days = parseInt(input?.value, 10);
    reviewIntervals[level] = Number.isFinite(days) && days >= 0 ? days : DEFAULT_REVIEW_INTERVALS[level];
  }

  const ladderSteps = parseLadder(DOM.settings.ladderInput?.value);
  if (DOM.settings.ladderInput) DOM.settings.ladderInput.value = ladderSteps.join(", ");

  const toSave = { reviewIntervals, reviewMode: settingsReviewMode, ladderSteps };
  if (apiKey) toSave.notionApiKey = apiKey;
  if (dbId) toSave.notionDatabaseId = dbId;

  await chrome.storage.sync.set(toSave);
  reviewSettings = { ...reviewSettings, ...toSave };
  renderReviewPlan();
  showStatus(DOM.settings.status, "Settings saved!", "success");
}

/**
 * Opens the drawing canvas on the LeetCode page.
 */
async function openDrawingCanvas() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (e) {
    // Content script may already be loaded
  }

  setTimeout(() => {
    chrome.tabs.sendMessage(tab.id, { action: "openFloatingCanvas" }, () => {
      if (!chrome.runtime.lastError) window.close();
    });
  }, 100);
}

function toggleTag(btn) {
  const tag = btn.dataset.tag;
  if (selectedTags.includes(tag)) {
    selectedTags = selectedTags.filter((t) => t !== tag);
    btn.classList.remove("selected");
  } else {
    selectedTags.push(tag);
    btn.classList.add("selected");
  }
  renderTagSummary();
}

function selectExpertise(btn) {
  document.querySelectorAll(".expertise-btn").forEach((b) => {
    b.classList.remove("selected-low", "selected-medium", "selected-high");
  });
  selectedExpertise = btn.dataset.expertise;
  btn.classList.add(`selected-${selectedExpertise.toLowerCase()}`);
  renderReviewPlan();
}

// QUICK ACTIONS

/**
 * Sets spaced repetition to tomorrow.
 */
async function markForReviewTomorrow() {
  console.log(
    "Leetion: markForReviewTomorrow called, existingPageId:",
    existingPageId,
  );
  if (!existingPageId) {
    console.log("Leetion: No existingPageId, returning");
    return;
  }

  const settings = await chrome.storage.sync.get(["notionApiKey"]);
  console.log("Leetion: Got API key:", settings.notionApiKey ? "yes" : "no");
  if (!settings.notionApiKey) {
    showStatus(DOM.save.status, "Configure API key first", "error");
    return;
  }

  try {
    DOM.quickActions.markReview.disabled = true;
    DOM.quickActions.markReview.textContent = "Setting...";

    console.log("Leetion: Sending updateSpacedRepetition message...");
    const response = await chrome.runtime.sendMessage({
      action: "updateSpacedRepetition",
      data: {
        apiKey: settings.notionApiKey,
        pageId: existingPageId,
        days: 1,
      },
    });

    console.log("Leetion: Got response:", response);

    if (response?.success) {
      DOM.quickActions.markReview.classList.add("quick-btn-success");
      DOM.quickActions.revisit.classList.remove("quick-btn-success");
      showStatus(DOM.save.status, "Review set for tomorrow!", "success");
    } else {
      showStatus(
        DOM.save.status,
        response?.error || "Failed to update",
        "error",
      );
    }
  } catch (error) {
    console.error("Leetion: Error in markForReviewTomorrow:", error);
    showStatus(DOM.save.status, "Failed to update", "error");
  } finally {
    DOM.quickActions.markReview.disabled = false;
    DOM.quickActions.markReview.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
        <line x1="16" y1="2" x2="16" y2="6"/>
        <line x1="8" y1="2" x2="8" y2="6"/>
        <line x1="3" y1="10" x2="21" y2="10"/>
        <path d="M9 16l2 2 4-4"/>
      </svg>
      Tomorrow
    `;
  }
}

/**
 * Resets spaced repetition to configured days from now.
 */
async function revisitProblem() {
  if (!existingPageId) return;

  const settings = await chrome.storage.sync.get([
    "notionApiKey",
    "reviewIntervals",
    "reviewMode",
    "ladderSteps",
  ]);
  if (!settings.notionApiKey) {
    showStatus(DOM.save.status, "Configure API key first", "error");
    return;
  }

  // Ladder: back to step 1. Otherwise: the days for the picked expertise.
  const plan =
    settings.reviewMode === "ladder"
      ? nextReview(settings, "Low")
      : nextReview(settings, selectedExpertise);
  const days = plan.days;

  try {
    DOM.quickActions.revisit.disabled = true;
    DOM.quickActions.revisit.textContent = "Resetting...";

    const response = await chrome.runtime.sendMessage({
      action: "updateSpacedRepetition",
      data: {
        apiKey: settings.notionApiKey,
        pageId: existingPageId,
        days: days,
        reviewStep: plan.step,
        countAttempt: !attemptCountedThisSession,
      },
    });

    if (response?.success) {
      DOM.quickActions.revisit.classList.add("quick-btn-success");
      DOM.quickActions.markReview.classList.remove("quick-btn-success");
      attemptCountedThisSession = true;
      if (Number.isFinite(response.attempts)) userAttemptCount = response.attempts;
      updateAttemptDisplay();
      if (plan.step) reviewStepAtOpen = 0; // a save after a reset starts from step 1 again
      showStatus(
        DOM.save.status,
        `Reset! Next review in ${days} days`,
        "success",
      );
    } else {
      showStatus(
        DOM.save.status,
        response?.error || "Failed to update",
        "error",
      );
    }
  } catch (error) {
    showStatus(DOM.save.status, "Failed to update", "error");
  } finally {
    DOM.quickActions.revisit.disabled = false;
    DOM.quickActions.revisit.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M23 4v6h-6"/>
        <path d="M1 20v-6h6"/>
        <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
      </svg>
      Revisit
    `;
  }
}

/**
 * Updates the attempt count display.
 */
function updateAttemptDisplay() {
  renderProblemMeta();
}

/**
 * The line under the title: "Easy · 75.5% acceptance · 3 attempts".
 * Difficulty has its own colored span; this fills in the rest.
 */
function renderProblemMeta() {
  const parts = [];
  if (problemData.acceptanceRate)
    parts.push(`${problemData.acceptanceRate} acceptance`);
  if (userAttemptCount > 0)
    parts.push(`${userAttemptCount} attempt${userAttemptCount === 1 ? "" : "s"}`);
  const lead = problemData.difficulty && parts.length ? " · " : "";
  DOM.problem.metaExtra.textContent = lead + parts.join(" · ");
}

/**
 * "Next review in 7 days · Thu, Dec 25", plus the ladder steps in ladder mode
 * (passed steps tinted, the step this save lands on solid).
 */
function renderReviewPlan() {
  const R = DOM.review;
  if (!R.next) return;
  const plan = nextReview(reviewSettings, selectedExpertise, reviewStepAtOpen);

  R.ladder.classList.toggle("hidden", !plan.step);
  R.ladder.replaceChildren();
  (plan.steps || []).forEach((days, i) => {
    const pill = document.createElement("span");
    const n = i + 1;
    pill.className = `ladder-step${n < plan.step ? " passed" : ""}${n === plan.step ? " current" : ""}`;
    pill.textContent = `${days}d`;
    R.ladder.appendChild(pill);
  });

  if (!plan.days) {
    R.next.textContent = "No review scheduled";
    return;
  }
  const when = new Date(Date.now() + plan.days * 86400000).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const lead = plan.step ? `Step ${plan.step} of ${plan.steps.length} · ` : "";
  const inDays = plan.days === 1 ? "tomorrow" : `in ${plan.days} days`;
  R.next.textContent = `${lead}Next review ${inDays} · ${when}`;
}

// Chips past this many collapse into "+N" so the card stays one row.
const MAX_TAG_CHIPS = 4;

/**
 * The tags that will be saved, as chips under the problem title. They start
 * from LeetCode's topics; "Edit tags" opens the full picker.
 */
function renderTagSummary() {
  const box = DOM.problem.tagSummary;
  box.replaceChildren();
  const shown = selectedTags.slice(0, MAX_TAG_CHIPS);
  if (selectedTags.length > MAX_TAG_CHIPS)
    shown.push(`+${selectedTags.length - MAX_TAG_CHIPS}`);
  for (const name of shown) {
    const chip = document.createElement("span");
    chip.className = "topic-chip";
    chip.textContent = name;
    if (name.startsWith("+"))
      chip.title = selectedTags.slice(MAX_TAG_CHIPS).join(", ");
    box.appendChild(chip);
  }
  updateEditTagsLabel();
}

function updateEditTagsLabel() {
  const open = !DOM.form.tagsContainer.classList.contains("hidden");
  DOM.problem.editTagsBtn.textContent = open
    ? "Done"
    : selectedTags.length
      ? "Edit tags"
      : "Add tags";
}

// COMPLEXITY SUGGESTIONS

/**
 * Suggests complexity based on selected tags.
 */
function suggestComplexity() {
  const suggestions = [];

  if (selectedTags.includes("Binary Search")) {
    if (!DOM.complexity.time.value)
      suggestions.push("Binary Search typically has O(log n) time");
  }
  if (selectedTags.includes("Two Pointers")) {
    if (!DOM.complexity.time.value)
      suggestions.push("Two Pointers typically has O(n) time");
  }
  if (selectedTags.includes("Dynamic Programming")) {
    if (!DOM.complexity.space.value)
      suggestions.push("DP often uses O(n) or O(n²) space");
  }
  if (selectedTags.includes("Sorting")) {
    if (!DOM.complexity.time.value)
      suggestions.push("Sorting typically has O(n log n) time");
  }
  if (selectedTags.includes("Hashing")) {
    if (!DOM.complexity.time.value)
      suggestions.push("Hash operations are typically O(1)");
    if (!DOM.complexity.space.value)
      suggestions.push("Hash tables use O(n) space");
  }

  if (suggestions.length > 0 && DOM.complexity.suggestion) {
    DOM.complexity.suggestion.textContent = "💡 " + suggestions[0];
    DOM.complexity.suggestion.classList.remove("hidden");
  } else if (DOM.complexity.suggestion) {
    DOM.complexity.suggestion.classList.add("hidden");
  }
}

// CODE SNAPSHOTS

/**
 * Loads snapshots for a problem from storage.
 * @param {number} problemNumber - Problem number
 */
async function loadSnapshots(problemNumber) {
  if (!problemNumber) return;

  try {
    const key = `snapshots_${problemNumber}`;
    const result = await chrome.storage.local.get([key]);
    codeSnapshots = result[key] || [];
    renderSnapshots();
  } catch (error) {
    console.error("Error loading snapshots:", error);
    codeSnapshots = [];
  }
}

/**
 * Saves a new code snapshot.
 */
async function saveSnapshot() {
  if (!problemData.code || !problemData.number) {
    showStatus(DOM.save.status, "No code to snapshot", "error");
    return;
  }

  const cleanedCode = cleanCodeString(problemData.code);

  const isDuplicate = codeSnapshots.some(
    (s) => s.type !== "question" && s.code === cleanedCode,
  );
  if (isDuplicate) {
    showStatus(DOM.save.status, "This exact code is already saved", "error");
    return;
  }

  const solutionCount = codeSnapshots.filter(
    (s) => s.type !== "question",
  ).length;

  const snapshot = {
    id: Date.now().toString(),
    code: cleanedCode,
    language: problemData.language,
    timestamp: Date.now(),
    label: `Solution ${solutionCount + 1}`,
  };

  codeSnapshots.push(snapshot);

  try {
    const key = `snapshots_${problemData.number}`;
    await chrome.storage.local.set({ [key]: codeSnapshots });
    renderSnapshots();
    showStatus(DOM.save.status, "Solution saved!", "success");
  } catch (error) {
    console.error("Error saving snapshot:", error);
    codeSnapshots.pop();
    showStatus(DOM.save.status, "Failed to save solution", "error");
  }
}

/**
 * Saves question details as a special snapshot.
 */
async function saveQuestionDetails() {
  if (!problemData.questionContent || !problemData.number) {
    showStatus(
      DOM.save.status,
      "No question data found. Try refreshing.",
      "error",
    );
    return;
  }

  // Check if question already saved
  const hasQuestion = codeSnapshots.some((s) => s.type === "question");
  if (hasQuestion) {
    showStatus(DOM.save.status, "Question already saved", "error");
    return;
  }

  // Format the question content
  let formattedQuestion = `# ${problemData.number}. ${problemData.title}\n\n`;
  formattedQuestion += `**Difficulty:** ${problemData.difficulty}\n\n`;
  formattedQuestion += `## Problem\n\n`;

  const descEnd = problemData.questionContent.indexOf("Example");
  const description =
    descEnd > 0
      ? problemData.questionContent.substring(0, descEnd).trim()
      : problemData.questionContent;
  formattedQuestion += description + "\n\n";

  if (problemData.examples?.length > 0) {
    formattedQuestion += `## Examples\n\n`;
    problemData.examples.forEach((ex) => {
      formattedQuestion += `**Example ${ex.number}:**\n`;
      formattedQuestion += `- Input: \`${ex.input}\`\n`;
      formattedQuestion += `- Output: \`${ex.output}\`\n`;
      if (ex.explanation) {
        formattedQuestion += `- Explanation: ${ex.explanation}\n`;
      }
      formattedQuestion += "\n";
    });
  }

  if (problemData.constraints?.length > 0) {
    formattedQuestion += `## Constraints\n\n`;
    problemData.constraints.forEach((c) => {
      formattedQuestion += `- ${c}\n`;
    });
  }

  const questionSnapshot = {
    id: "question_" + Date.now().toString(),
    type: "question",
    code: formattedQuestion,
    language: "markdown",
    timestamp: Date.now(),
    label: "Problem Statement",
  };

  // Insert at beginning so question appears first
  codeSnapshots.unshift(questionSnapshot);

  try {
    const key = `snapshots_${problemData.number}`;
    await chrome.storage.local.set({ [key]: codeSnapshots });
    renderSnapshots();
    showStatus(DOM.save.status, "Question saved!", "success");
  } catch (error) {
    console.error("Error saving question:", error);
    codeSnapshots.shift();
    showStatus(DOM.save.status, "Failed to save question", "error");
  }
}

/**
 * Deletes a snapshot.
 * @param {string} snapshotId - Snapshot ID
 */
async function deleteSnapshot(snapshotId) {
  codeSnapshots = codeSnapshots.filter((s) => s.id !== snapshotId);

  try {
    const key = `snapshots_${problemData.number}`;
    await chrome.storage.local.set({ [key]: codeSnapshots });
    renderSnapshots();
    showStatus(DOM.save.status, "Deleted", "success");
  } catch (error) {
    console.error("Error deleting snapshot:", error);
  }
}

/**
 * Shows code preview modal.
 * @param {Object} snapshot - Snapshot to preview
 * @param {number} index - Snapshot index
 */
function showCodeModal(snapshot, index) {
  const escapedCode = snapshot.code.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const isQuestion = snapshot.type === "question";

  const modal = document.createElement("div");
  modal.className = "code-modal-overlay";
  modal.innerHTML = `
    <div class="code-modal">
      <div class="code-modal-header">
        <span class="code-modal-title">${isQuestion ? "Problem Statement" : `${snapshot.language} - Solution ${index}`}</span>
        <button class="code-modal-close" title="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      <div class="code-modal-body">
        <pre>${escapedCode}</pre>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal
    .querySelector(".code-modal-close")
    .addEventListener("click", () => modal.remove());
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.remove();
  });
}

/**
 * Renders snapshots list in UI.
 */
function renderSnapshots() {
  if (!DOM.snapshots.list) return;

  if (DOM.snapshots.count) {
    DOM.snapshots.count.textContent = codeSnapshots.length.toString();
  }

  if (codeSnapshots.length === 0) {
    DOM.snapshots.list.innerHTML =
      '<p class="snapshots-empty">No solutions saved yet</p>';
    return;
  }

  let solutionIndex = 0;

  DOM.snapshots.list.innerHTML = codeSnapshots
    .map((snapshot, index) => {
      const date = new Date(snapshot.timestamp);
      const timeStr = date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      const dateStr = date.toLocaleDateString([], {
        month: "short",
        day: "numeric",
      });

      const isQuestion = snapshot.type === "question";

      if (!isQuestion) {
        solutionIndex++;
      }

      const displayIndex = isQuestion ? 0 : solutionIndex;

      const icon = isQuestion
        ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>`
        : "";

      return `
      <div class="snapshot-item" data-id="${snapshot.id}" data-index="${displayIndex}" style="${isQuestion ? "border-left: 2px solid var(--accent);" : ""}">
        <div class="snapshot-header">
          <div class="snapshot-info">
            <span class="snapshot-lang" style="${isQuestion ? "color: var(--accent);" : ""}">
              ${icon}
              ${isQuestion ? "Problem Statement" : `${snapshot.language} - Solution ${displayIndex}`}
            </span>
            <span class="snapshot-meta">${dateStr} at ${timeStr}${!isQuestion ? ` · ${snapshot.code.split("\n").length} lines` : ""}</span>
          </div>
          <div class="snapshot-actions-btns">
            <button class="snapshot-btn preview" title="View" data-action="preview">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
            <button class="snapshot-btn delete" title="Delete" data-action="delete">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3,6 5,6 21,6"/>
                <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
              </svg>
            </button>
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  // Add event listeners
  DOM.snapshots.list.querySelectorAll(".snapshot-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const item = btn.closest(".snapshot-item");
      const id = item.dataset.id;
      const index = parseInt(item.dataset.index);
      const action = btn.dataset.action;

      if (action === "delete") {
        deleteSnapshot(id);
      } else if (action === "preview") {
        const snapshot = codeSnapshots.find((s) => s.id === id);
        if (snapshot) showCodeModal(snapshot, index);
      }
    });
  });
}

/**
 * Gets all snapshots to save to Notion.
 * @returns {Array} Array of snapshot objects
 */
function getSnapshotsForSave() {
  return codeSnapshots;
}

/**
 * Loads the amount of reviews due.
 */
async function loadDueReviewCount() {
  const { dueReviewCount } = await chrome.storage.local.get(["dueReviewCount"]);
  if (dueReviewCount > 0) {
    const reviewBadge = document.getElementById("review-badge");
    if (reviewBadge) {
      reviewBadge.textContent = `🔔 ${dueReviewCount} problem${
        dueReviewCount > 1 ? "s" : ""
      } due for review`;
      reviewBadge.classList.remove("hidden");
    }
  }
}

/**
 * Opens stats modal and loads data.
 */
async function openStatsModal() {
  DOM.stats.modal?.classList.remove("hidden");
  await loadStats();
}

/**
 * Closes stats modal.
 */
function closeStatsModal() {
  DOM.stats.modal?.classList.add("hidden");
}

/**
 * Loads stats from Notion database.
 */
async function loadStats() {
  const settings = await chrome.storage.sync.get([
    "notionApiKey",
    "notionDatabaseId",
  ]);

  if (!settings.notionApiKey || !settings.notionDatabaseId) {
    DOM.stats.content?.classList.add("hidden");
    DOM.stats.loading?.classList.add("hidden");
    DOM.stats.error?.classList.remove("hidden");
    return;
  }

  DOM.stats.content?.classList.add("hidden");
  DOM.stats.error?.classList.add("hidden");
  DOM.stats.loading?.classList.remove("hidden");

  try {
    const response = await chrome.runtime.sendMessage({
      action: "getStats",
      data: {
        apiKey: settings.notionApiKey,
        databaseId: settings.notionDatabaseId,
      },
    });

    if (response?.success) {
      DOM.stats.total.textContent = response.total || 0;
      DOM.stats.easy.textContent = response.easy || 0;
      DOM.stats.medium.textContent = response.medium || 0;
      DOM.stats.hard.textContent = response.hard || 0;

      const dueCount = response.dueForReview || 0;
      DOM.stats.dueReview.textContent =
        dueCount === 0
          ? "No problems due for review 🎉"
          : `${dueCount} problem${dueCount > 1 ? "s" : ""} due for review`;

      DOM.stats.loading?.classList.add("hidden");
      DOM.stats.content?.classList.remove("hidden");
    } else {
      throw new Error(response?.error || "Failed to load stats");
    }
  } catch (error) {
    console.error("Error loading stats:", error);
    DOM.stats.loading?.classList.add("hidden");
    DOM.stats.error?.classList.remove("hidden");
  }
}

/**
 * Opens the setup wizard in a new tab.
 */
function openSetupWizard() {
  chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html") });
  window.close();
}
