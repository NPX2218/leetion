/**
 * Shared test harness. Loads the REAL extension files (unmodified) into Node
 * vm contexts with fake `chrome`, fake Notion API, and fake DOMs.
 *
 * No dependencies: run with `npm test` (node --test).
 */
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const silentConsole = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

/** A Date whose "now" is fixed, so date logic is deterministic. */
export function fixedDate(iso) {
  const NOW = new globalThis.Date(iso).getTime();
  return class FixedDate extends globalThis.Date {
    constructor(...args) {
      if (args.length === 0) super(NOW);
      else super(...args);
    }
    static now() {
      return NOW;
    }
  };
}

// ---------------------------------------------------------------- chrome

/**
 * Fake `chrome` API. Storage is real in-memory state; listeners are captured
 * on `fake.listeners`; sendMessage goes to `fake.onSendMessage` (set by test).
 */
export function fakeChrome({ sync = {}, local = {}, tabUrl = "https://leetcode.com/problems/two-sum/" } = {}) {
  const listeners = {};
  const capture = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
  const area = (store) => ({
    store,
    get(keys, cb) {
      const list = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
      const out = {};
      for (const k of list) if (k in store) out[k] = structuredClone(store[k]);
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(store, structuredClone(obj));
      if (cb) cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of [].concat(keys)) delete store[k];
      if (cb) cb();
      return Promise.resolve();
    },
  });
  const fake = {
    listeners,
    sent: [], // messages the popup sent to background
    onSendMessage: async () => ({}),
    executeScriptResult: null, // what scripting.executeScript resolves with
    executeScriptCalls: [], // every executeScript call, in order
    created: { tabs: [], notifications: [], alarms: [] },
    storage: { sync: area(sync), local: area(local) },
    runtime: {
      lastError: undefined,
      onMessage: capture("onMessage"),
      onInstalled: capture("onInstalled"),
      onStartup: capture("onStartup"),
      getURL: (p) => `chrome-extension://test/${p}`,
      sendMessage: async (msg) => {
        fake.sent.push(structuredClone(msg));
        return fake.onSendMessage(msg);
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: tabUrl }],
      create: (o) => fake.created.tabs.push(o),
      sendMessage: (id, msg, cb) => cb && cb({ success: true }),
    },
    scripting: {
      executeScript: async (opts) => {
        fake.lastExecuteScript = opts;
        fake.executeScriptCalls.push(opts);
        return typeof fake.executeScriptResult === "function" ? fake.executeScriptResult(opts) : fake.executeScriptResult;
      },
    },
    alarms: { create: (name, o) => fake.created.alarms.push({ name, ...o }), onAlarm: capture("onAlarm") },
    notifications: { create: (...a) => fake.created.notifications.push(a) },
  };
  return fake;
}

// ---------------------------------------------------------------- Notion

const resp = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k] ?? null },
  json: async () => structuredClone(body),
});

let idSeq = 0;
const newId = (p) => `${p}-${++idSeq}`;

/** Gives an API-shaped block (with id + plain_text) from a create payload. */
function storeBlock(b) {
  const out = structuredClone(b);
  out.id = newId("block");
  const body = out[out.type];
  if (body?.rich_text) body.rich_text = body.rich_text.map((rt) => ({ ...rt, plain_text: rt.text?.content ?? rt.plain_text ?? "", href: rt.text?.link?.url ?? null }));
  delete out.object;
  return out;
}

/**
 * Stateful fake of api.notion.com. Keeps one database's schema, pages and
 * their blocks; records every request on `notion.log`.
 *
 * notion.failWhen(predicate, status, body, times = Infinity) injects errors.
 */
export function fakeNotion({ schema = null, databaseTitle = "My LeetCode DB" } = {}) {
  const state = {
    log: [],
    schema: schema ?? {},
    pages: new Map(), // id -> { id, properties, blocks: [] }
    failures: [],
    databaseTitle,
  };

  function addPage({ properties = {}, blocks = [] } = {}) {
    const id = newId("page");
    state.pages.set(id, { id, properties: structuredClone(properties), blocks: blocks.map(storeBlock), last_edited_time: new Date().toISOString() });
    return id;
  }

  function matchesFilter(page, filter) {
    if (!filter) return true;
    if (filter.and) return filter.and.every((f) => matchesFilter(page, f));
    const prop = page.properties[filter.property];
    if (filter.number?.equals !== undefined) return prop?.number === filter.number.equals;
    if (filter.date?.on_or_before !== undefined) return !!prop?.date?.start && prop.date.start <= filter.date.on_or_before;
    if (filter.date?.is_not_empty) return !!prop?.date?.start;
    return true;
  }

  async function fetch(url, options = {}) {
    const method = options.method || "GET";
    const endpoint = url.replace("https://api.notion.com/v1/", "");
    const body = options.body ? JSON.parse(options.body) : null;
    state.log.push({ method, endpoint, body });

    for (const f of state.failures) {
      if (f.times > 0 && f.when({ method, endpoint, body })) {
        f.times--;
        if (f.status === "network") throw new TypeError("Failed to fetch");
        return resp(f.status, f.body ?? { message: `fake ${f.status}` }, f.headers);
      }
    }

    let m;
    if ((m = endpoint.match(/^databases\/([^/]+)$/))) {
      if (method === "GET") return resp(200, { object: "database", id: m[1], title: [{ plain_text: state.databaseTitle }], properties: structuredClone(state.schema) });
      if (method === "PATCH") {
        Object.assign(state.schema, body.properties);
        return resp(200, { object: "database", id: m[1], properties: state.schema });
      }
    }
    if ((m = endpoint.match(/^databases\/([^/]+)\/query$/)) && method === "POST") {
      let results = [...state.pages.values()].filter((p) => matchesFilter(p, body?.filter));
      if (body?.page_size) results = results.slice(0, body.page_size);
      return resp(200, { results: results.map((p) => ({ object: "page", id: p.id, properties: structuredClone(p.properties), last_edited_time: p.last_edited_time })), has_more: false });
    }
    if (endpoint === "pages" && method === "POST") {
      const id = addPage({ properties: body.properties, blocks: body.children || [] });
      return resp(200, { object: "page", id });
    }
    if ((m = endpoint.match(/^pages\/([^/]+)$/)) && method === "GET") {
      const page = state.pages.get(m[1]);
      if (!page) return resp(404, { code: "object_not_found", message: "Could not find page" });
      return resp(200, { object: "page", id: page.id, properties: structuredClone(page.properties) });
    }
    if ((m = endpoint.match(/^pages\/([^/]+)$/)) && method === "PATCH") {
      const page = state.pages.get(m[1]);
      if (!page) return resp(404, { code: "object_not_found", message: "Could not find page" });
      Object.assign(page.properties, body.properties);
      return resp(200, { object: "page", id: page.id });
    }
    if ((m = endpoint.match(/^blocks\/([^/?]+)\/children(?:\?(.*))?$/))) {
      const page = state.pages.get(m[1]);
      if (!page) return resp(404, { code: "object_not_found", message: "Could not find block" });
      if (method === "GET") {
        const params = new URLSearchParams(m[2] || "");
        const size = Number(params.get("page_size") || 100);
        const start = Number(params.get("start_cursor") || 0);
        const slice = page.blocks.slice(start, start + size);
        const next = start + size < page.blocks.length ? String(start + size) : null;
        return resp(200, { results: structuredClone(slice), has_more: !!next, next_cursor: next });
      }
      if (method === "PATCH") {
        if (body.children.length > 100) return resp(400, { code: "validation_error", message: "children length should be ≤ 100" });
        page.blocks.push(...body.children.map(storeBlock));
        return resp(200, { results: [] });
      }
    }
    if ((m = endpoint.match(/^blocks\/([^/]+)$/)) && method === "DELETE") {
      for (const page of state.pages.values()) {
        const i = page.blocks.findIndex((b) => b.id === m[1]);
        if (i !== -1) {
          page.blocks.splice(i, 1);
          return resp(200, { id: m[1], archived: true });
        }
      }
      return resp(404, { code: "object_not_found", message: "Could not find block" });
    }
    return resp(400, { code: "invalid_request_url", message: `fake notion: unhandled ${method} ${endpoint}` });
  }

  return {
    fetch,
    state,
    log: state.log,
    addPage,
    page: (id) => state.pages.get(id),
    pages: () => [...state.pages.values()],
    /** Plain-text view of a page's blocks, e.g. ["## Solution(s)", "### Python3 - ...", "```python\ncode```"]. */
    outline(id) {
      return state.pages.get(id).blocks.map((b) => {
        const text = (b[b.type]?.rich_text || []).map((r) => r.plain_text).join("");
        if (b.type === "heading_1") return `# ${text}`;
        if (b.type === "heading_2") return `## ${text}`;
        if (b.type === "heading_3") return `### ${text}`;
        if (b.type === "code") return `\`\`\`${b.code.language}\n${text}\`\`\``;
        if (b.type === "bulleted_list_item") return `- ${text}`;
        if (b.type === "numbered_list_item") return `1. ${text}`;
        if (b.type === "quote") return `> ${text}`;
        return text;
      });
    },
    failWhen(when, status, body, times = Infinity, headers) {
      state.failures.push({ when, status, body, times, headers });
    },
    requests: (method, re) => state.log.filter((r) => r.method === method && (!re || re.test(r.endpoint))),
  };
}

// ---------------------------------------------------------------- background.js

/**
 * Loads background.js. Returns the vm context (all top-level functions are on
 * it) plus `send(action, data)` which goes through the real onMessage listener.
 * `sleep` is instant (setTimeout runs immediately).
 */
export function loadBackground({ fetch = async () => resp(500, {}), chrome = fakeChrome(), Date: DateImpl = globalThis.Date } = {}) {
  const ctx = {
    chrome,
    fetch,
    console: silentConsole,
    setTimeout: (fn) => (fn(), 0),
    Date: DateImpl,
    URLSearchParams,
    structuredClone,
  };
  vm.createContext(ctx);
  vm.runInContext(read("background.js"), ctx, { filename: "background.js" });
  ctx.send = (action, data) =>
    new Promise((resolve) => {
      chrome.listeners.onMessage({ action, data }, {}, resolve);
    });
  ctx.chromeFake = chrome;
  return ctx;
}

// ---------------------------------------------------------------- popup DOM

/** Minimal element good enough for popup.js. */
export class FakeElement {
  constructor(id = null, tag = "div") {
    this.id = id;
    this.tagName = tag.toUpperCase();
    this.textContent = "";
    this.innerHTML = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.className = "";
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.handlers = {};
    const classes = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        const on = force ?? !classes.has(c);
        on ? classes.add(c) : classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
      get list() {
        return [...classes];
      },
    };
  }
  addEventListener(type, fn) {
    (this.handlers[type] ||= []).push(fn);
  }
  removeEventListener() {}
  async dispatch(type, extra = {}) {
    for (const fn of this.handlers[type] || []) await fn({ type, target: this, preventDefault() {}, stopPropagation() {}, ...extra });
  }
  click() {
    return this.dispatch("click");
  }
  focus() {}
  blur() {}
  select() {}
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  removeAttribute(k) {
    delete this.attributes[k];
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c) {
    this.children = [...c];
  }
  remove() {}
  querySelector() {
    return new FakeElement();
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
}

/** document for the popup: getElementById always returns the same element per id. */
export function fakePopupDocument() {
  const byId = new Map();
  const doc = new FakeElement("document");
  doc.byId = byId;
  doc.getElementById = (id) => {
    if (!byId.has(id)) byId.set(id, new FakeElement(id));
    return byId.get(id);
  };
  doc.createElement = (tag) => new FakeElement(null, tag);
  doc.body = new FakeElement("body");
  return doc;
}

/**
 * Loads popup.js. `ctx.get(expr)` / `ctx.run(code)` read and change top-level
 * let/const state (e.g. ctx.get("problemData")). DOMContentLoaded is NOT fired;
 * call `await ctx.boot()` to run it.
 */
export function loadPopup({ chrome = fakeChrome(), Date: DateImpl = globalThis.Date } = {}) {
  const document = fakePopupDocument();
  const ctx = {
    chrome,
    document,
    window: {},
    console: silentConsole,
    setTimeout: (fn) => (fn(), 0),
    clearTimeout() {},
    Date: DateImpl,
    alert() {},
    confirm: () => true,
    navigator: { clipboard: { writeText: async () => {} } },
    structuredClone,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("popup.js"), ctx, { filename: "popup.js" });
  ctx.get = (expr) => vm.runInContext(expr, ctx);
  ctx.run = (code) => vm.runInContext(code, ctx);
  ctx.el = (id) => document.getElementById(id);
  ctx.boot = () => document.dispatch("DOMContentLoaded");
  ctx.chromeFake = chrome;
  return ctx;
}

// ---------------------------------------------------------------- LeetCode page (for the injected scraper)

/** Page element with text + optional children found by selector. */
export function pageEl({ text = "", innerText = text, attrs = {}, children = {}, html = "" } = {}) {
  return {
    textContent: text,
    innerText,
    innerHTML: html,
    getAttribute: (k) => attrs[k] ?? null,
    querySelector: (sel) => [].concat(children[sel] ?? [])[0] ?? null,
    querySelectorAll: (sel) => [].concat(children[sel] ?? []),
    closest: () => null,
    nextElementSibling: null,
    tagName: "DIV",
  };
}

/**
 * Runs popup.js's extractProblemDataFromPage the way chrome.scripting does:
 * serialized with toString() and executed in a separate "page" context.
 *
 * selectors: { "<css selector>": element | element[] } for querySelector(All).
 */
/**
 * Runs any popup.js function the way chrome.scripting injects it: serialized
 * with toString() and called in a fake LeetCode page context with `args`.
 */
export async function runInPage(fnName, args = [], { url = "https://leetcode.com/problems/two-sum/", cookie = "", fetch } = {}) {
  const popup = loadPopup();
  const fnSource = popup[fnName].toString();
  const u = new URL(url);
  const fetches = [];
  const page = {
    location: { href: url, pathname: u.pathname, origin: u.origin, hostname: u.hostname },
    document: { cookie, title: "", querySelector: () => null, querySelectorAll: () => [] },
    fetch: async (u2, o) => {
      fetches.push({ url: u2, options: o, body: o?.body ? JSON.parse(o.body) : null });
      return fetch(u2, o);
    },
    AbortSignal,
    JSON,
    console: silentConsole,
  };
  page.window = page;
  vm.createContext(page);
  page.__args = args;
  const result = await vm.runInContext(`(${fnSource})(...__args)`, page);
  return { result: result === undefined ? undefined : JSON.parse(JSON.stringify(result)), fetches };
}

export async function runScraper({
  url = "https://leetcode.com/problems/two-sum/description/",
  title = "Two Sum - LeetCode",
  cookie = "",
  selectors = {},
  fetch = async () => {
    throw new TypeError("no network in tests");
  },
  monaco,
} = {}) {
  const popup = loadPopup();
  const fnSource = popup.extractProblemDataFromPage.toString();
  const u = new URL(url);
  const fetches = [];
  const page = {
    location: { href: url, pathname: u.pathname, origin: u.origin, hostname: u.hostname },
    document: {
      title,
      cookie,
      querySelector: (sel) => [].concat(selectors[sel] ?? [])[0] ?? null,
      querySelectorAll: (sel) => [].concat(selectors[sel] ?? []),
      body: { innerText: "" },
    },
    fetch: async (u2, o) => {
      fetches.push({ url: u2, options: o, body: o?.body ? JSON.parse(o.body) : null });
      return fetch(u2, o);
    },
    AbortSignal,
    console: silentConsole,
  };
  if (monaco) page.monaco = monaco;
  page.window = page;
  vm.createContext(page);
  const data = await vm.runInContext(`(${fnSource})()`, page);
  return { data: JSON.parse(JSON.stringify(data)), fetches };
}

/** GraphQL response like leetcode.com/graphql returns for `question(titleSlug)`. */
export function gqlQuestion(q) {
  return async () => ({ ok: true, json: async () => ({ data: { question: q } }) });
}

export { resp };
