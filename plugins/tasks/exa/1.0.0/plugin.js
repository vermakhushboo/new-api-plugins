/**
 * Exa: New API provider plugin for web search and page reading
 *
 * Client contracts:
 *   /v1/alpha/search  Codex standalone web search (codex-rs/codex-api/src/search.rs in openai/codex)
 *   /v1/tools/search  DeepSeek Search API (https://api-docs.deepseek.com/api/search)
 *   /v1/tools/fetch   DeepSeek Fetch API (https://api-docs.deepseek.com/api/fetch)
 *
 * Upstream API: POST /search and POST /contents (https://exa.ai/docs/reference/search)
 *
 * An alpha request may hold several commands. Each query is one /search request and the
 * pages share one /contents request, sent one after another with the state alphaState
 * plans. The gateway keeps no session, so a page's reference id is its URL.
 */

export const meta = {
  apiVersion: 1,
  key: "exa",
  name: "Exa",
  icon: "Exa.Color",
  description: {
    en: "Exa web search and page reading for Codex and DeepSeek search clients",
    zh: "Exa 网页搜索与页面读取，支持 Codex 和 DeepSeek 搜索接口",
  },
  version: "1.0.0",
  author: { name: "Exa", url: "https://exa.ai" },
  website: "https://exa.ai",
  baseUrl: "https://api.exa.ai",
  keyHint: { en: "Exa API key from dashboard.exa.ai/api-keys", zh: "Exa API Key，在 dashboard.exa.ai/api-keys 获取" },
  models: ["deepseek-search", "deepseek-fetch"],
  relay: [
    { incoming_path: "/v1/alpha/search", upstream_path: "/search", converter: "plugin" },
    { incoming_path: "/v1/tools/search", upstream_path: "/search", converter: "plugin", models: ["deepseek-search"] },
    { incoming_path: "/v1/tools/fetch", upstream_path: "/contents", converter: "plugin", models: ["deepseek-fetch"] },
  ],
};

const ALPHA_COMMANDS = ["search_query", "open", "click", "find"];
const MAX_ALPHA_SEARCHES = 8;
const MAX_ALPHA_URLS = 10;
const MAX_TOOL_RESULTS = 25;
const RESULTS_PER_QUERY = 10; // Exa's default
const DEFAULT_OUTPUT_TOKENS = 10000;
const CHARACTERS_PER_TOKEN = 4;
// The part of max_output_tokens the page text of a reply may fill, by response_length or search_context_size.
const OUTPUT_SHARES = { short: 0.25, low: 0.25, medium: 0.5, long: 0.8, high: 0.8 };
const MAX_OBJECTIVE_CHARACTERS = 4096;
// Exa counts a page without a date as published on 1970-01-01, so an end date alone would match those pages.
const FIRST_PUBLISHED_DATE = "1970-01-02";
const SNIPPET_CHARACTERS = 200;
const MATCH_CHARACTERS = 500;

export function convertRequest(ctx, request) {
  const body = request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {};
  switch (ctx.path) {
    case "/v1/tools/search": {
      if (typeof body.query !== "string" || body.query.trim() === "") {
        throw new Error("query must be a non-empty string");
      }
      let numResults;
      if (body.count !== undefined) {
        if (typeof body.count !== "number" || !Number.isInteger(body.count) || body.count < 1) {
          throw new Error("count must be a positive integer");
        }
        numResults = Math.min(body.count, MAX_TOOL_RESULTS);
      }
      if (body.need_content !== undefined && typeof body.need_content !== "boolean") {
        throw new Error("need_content must be a boolean");
      }
      return {
        body: {
          ...searchFilters(body.query),
          numResults,
          objective: typeof body.ori_question === "string" ? cut(body.ori_question, MAX_OBJECTIVE_CHARACTERS) : undefined,
          contents: { highlights: true, text: body.need_content },
        },
      };
    }
    case "/v1/tools/fetch": {
      if (typeof body.url !== "string" || body.url.trim() === "") {
        throw new Error("url must be a non-empty string");
      }
      return { body: { urls: [body.url], text: true } };
    }
    default: {
      // ctx.state turns an undefined member into null. JSON drops it, so no later request sends one.
      const state = JSON.parse(JSON.stringify(alphaState(body)));
      return { ...nextRequest(state), state };
    }
  }
}

export function convertResponse(ctx, response) {
  let reply = null;
  if (typeof response.body === "string") {
    try {
      reply = JSON.parse(response.body);
    } catch {
      reply = null;
    }
  }
  if (response.status < 200 || response.status > 299) {
    const rawMessage =
      typeof reply?.error === "string"
        ? reply.error
        : typeof reply?.error?.message === "string"
          ? reply.error.message
          : "";
    const message = rawMessage.trim() || `Exa returned HTTP ${response.status}`;
    const code = typeof reply?.tag === "string" && reply.tag.trim() !== "" ? reply.tag : undefined;
    const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
    return { error: code ? { status, message, code } : { status, message } };
  }
  if (!reply || typeof reply !== "object" || !Array.isArray(reply.results)) {
    return { error: { status: 502, message: "Invalid response from Exa" } };
  }
  switch (ctx.path) {
    case "/v1/tools/search":
      return { body: { results: reply.results.filter((item) => item && typeof item === "object").map(deepseekResult) } };
    case "/v1/tools/fetch": {
      const [page] = reply.results;
      if (typeof page?.text === "string" && page.text.length > 0) {
        return { body: { title: typeof page.title === "string" ? page.title : "", content: page.text } };
      }
      return { error: pageError(Array.isArray(reply.statuses) ? reply.statuses[0] : undefined) };
    }
    default:
      return alphaResponse(ctx.state, reply);
  }
}

// The host requires this hook beside the other two. No route here streams.
export function convertStreamEvent() {
  return {};
}

function cut(text, limit) {
  return typeof text === "string" ? text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") : text;
}

// searchFilters moves the site and date operators of a query to Exa's request fields. Text in double quotes stays as it is.
// since is the start date of a query without after:.
function searchFilters(q, since) {
  const text = typeof q === "string" ? q : undefined; // Exa refuses a request without a query
  const values = { site: [], "-site": [], after: [], before: [] };
  const stripped = text?.replace(
    /"[^"]*"|(^|[\s(])(?:(-?site):([^\s()"]+)|(after|before):(\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?)?)(?=$|[\s()]))/gi,
    (match, before, siteOp, siteVal, dateOp, dateVal) => {
      const operator = siteOp ?? dateOp;
      if (!operator) return match;
      values[operator.toLowerCase()].push(siteVal ?? dateVal);
      return `${before}\0`;
    }
  );
  const query = stripped
    ?.replace(/\0(?:\s+OR\s+\0)+/g, "\0")
    .replace(/\(\s*\0[\s\0]*\)/g, "\0")
    .replace(/\0(?:\s+OR\s+\0)+/g, "\0")
    .replace(/(?:^|[\s(])OR\s+\0/g, (match) => `${match[0] === "(" ? "(" : match[0] === " " || match[0] === "\t" ? " " : ""}\0`)
    .replace(/\0\s+OR(?=$|[\s)])/g, "\0")
    .replace(/[ \t]*\0[ \t]*/g, (match, offset, source) => {
      const left = offset > 0 ? source[offset - 1] : "";
      const right = offset + match.length < source.length ? source[offset + match.length] : "";
      return !left || !right || left === "(" || right === ")" ? "" : " ";
    })
    .trim();
  return {
    query: query || text,
    includeDomains: values.site,
    excludeDomains: values["-site"],
    startPublishedDate: values.after[0] ?? since ?? (values.before[0] > FIRST_PUBLISHED_DATE ? FIRST_PUBLISHED_DATE : undefined),
    endPublishedDate: values.before[0],
  };
}

function highlightsOf(result) {
  return Array.isArray(result.highlights) ? result.highlights.filter((item) => typeof item === "string").join("\n\n") : "";
}

function snippetOf(text) {
  return cut(text.replace(/\s+/g, " "), SNIPPET_CHARACTERS);
}

// Exa returns no relevance score, so rerank_score is left out. DeepSeek's authority of -1 means unknown.
function deepseekResult(result) {
  const summary = highlightsOf(result);
  return {
    title: typeof result.title === "string" ? result.title : "",
    url: typeof result.url === "string" ? result.url : "",
    snippet: snippetOf(summary),
    summary,
    content: typeof result.text === "string" ? result.text : "",
    site_name: null,
    site_icon: typeof result.favicon === "string" ? result.favicon : null,
    date: typeof result.publishedDate === "string" ? result.publishedDate : null,
    authority: -1,
  };
}

// pageError reads the status of a page without text. /contents answers 200 for it.
function pageError(status) {
  const tag = typeof status?.error?.tag === "string" && status.error.tag.trim() !== "" ? status.error.tag : "CRAWL_EMPTY_CONTENT";
  let httpStatus = 404;
  if (tag === "UNSUPPORTED_URL") httpStatus = 400;
  else if (tag.includes("TIMEOUT")) httpStatus = 504;
  return { status: httpStatus, message: `Exa could not read this page (${tag})`, code: tag };
}

function hostOf(domain) {
  if (typeof domain !== "string") return "";
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^\*?\./, "")
    .replace(/\.+$/, "");
}

function covers(domain, host) {
  const parent = hostOf(domain);
  return parent !== "" && (host === parent || host.endsWith(`.${parent}`));
}

// narrowDomains returns the domains both lists allow.
function narrowDomains(requested, allowed) {
  return requested.flatMap((domain) =>
    allowed.some((parent) => covers(parent, hostOf(domain))) ? [domain] : allowed.filter((child) => covers(domain, hostOf(child)))
  );
}

function mayRead(url, { allowed, blocked }) {
  if (typeof url !== "string") return false;
  const host = hostOf(/^https?:\/\/([^/?#\\@:]+)(?::\d+)?(?:[/?#]|$)/i.exec(url)?.[1] ?? "");
  if (!host) return false;
  if (blocked.some((domain) => covers(domain, host))) return false;
  return allowed.length === 0 || allowed.some((domain) => covers(domain, host));
}

function daysAgo(days) {
  if (typeof days !== "number" || !Number.isFinite(days) || days <= 0) return undefined;
  const date = new Date((utils.unixNow() - days * 86400) * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

// alphaState plans the Exa requests of an alpha request. notes explain the commands that got no answer.
function alphaState(body) {
  const commands = body.commands && typeof body.commands === "object" && !Array.isArray(body.commands) ? body.commands : {};
  const settings = body.settings && typeof body.settings === "object" && !Array.isArray(body.settings) ? body.settings : {};
  const access = settings.external_web_access ?? true;
  const asked = Object.keys(commands).filter((name) => Array.isArray(commands[name]) && commands[name].length > 0);
  const listed = (name) => (asked.includes(name) ? commands[name] : []);
  const searchQueries = listed("search_query");
  if (searchQueries.length > MAX_ALPHA_SEARCHES) {
    throw new Error(`At most ${MAX_ALPHA_SEARCHES} search_query commands are allowed per request`);
  }
  const pageCount = listed("open").length + listed("click").length + listed("find").length;
  if (pageCount > MAX_ALPHA_URLS) {
    throw new Error(`At most ${MAX_ALPHA_URLS} page operations (open, click, find) are allowed per request`);
  }
  const count = searchQueries.length + pageCount;
  const share = OUTPUT_SHARES[commands.response_length ?? settings.search_context_size] ?? OUTPUT_SHARES.medium;
  const maxOutputTokens =
    typeof body.max_output_tokens === "number" && Number.isFinite(body.max_output_tokens) && body.max_output_tokens > 0
      ? body.max_output_tokens
      : DEFAULT_OUTPUT_TOKENS;
  const allowed = Array.isArray(settings.filters?.allowed_domains)
    ? settings.filters.allowed_domains.filter((domain) => typeof domain === "string" && hostOf(domain) !== "")
    : [];
  const blocked = Array.isArray(settings.filters?.blocked_domains)
    ? settings.filters.blocked_domains.filter((domain) => typeof domain === "string" && hostOf(domain) !== "")
    : [];
  const state = {
    steps: [],
    allowed,
    blocked,
    maxAgeHours: access === true || access === "live" ? undefined : -1, // -1 keeps Exa from fetching pages live
    characters: Math.max(1, Math.floor((maxOutputTokens * CHARACTERS_PER_TOKEN * share) / Math.max(1, count))), // for each command
    sections: [],
    results: [],
    notes: asked.filter((name) => !ALPHA_COMMANDS.includes(name)).map((name) => `${name} is not available. Use ${ALPHA_COMMANDS.join(", ")}.`),
  };

  for (const item of searchQueries) {
    if (!item || typeof item !== "object" || typeof item.q !== "string" || item.q.trim() === "") {
      throw new Error("search_query.q must be a non-empty string");
    }
    const { q, recency, domains } = item;
    const filters = searchFilters(q, daysAgo(recency));
    const itemDomains = Array.isArray(domains) ? domains.filter((domain) => typeof domain === "string" && hostOf(domain) !== "") : [];
    const limits = [itemDomains, filters.includeDomains, state.allowed].filter((list) => list.length > 0);
    const includeDomains = limits.length > 0 ? limits.reduce(narrowDomains) : [];
    if (limits.length > 0 && includeDomains.length === 0) {
      state.notes.push(`"${q}" was not searched: its domain limits exclude each other (${limits.join("; ")}).`);
      continue;
    }
    state.steps.push({
      query: q,
      search: {
        ...filters,
        includeDomains,
        excludeDomains: [...filters.excludeDomains, ...state.blocked],
        userLocation:
          typeof settings.user_location?.country === "string" && settings.user_location.country.trim() !== ""
            ? settings.user_location.country
            : undefined,
        contents: { highlights: { maxCharacters: Math.max(1, Math.floor(state.characters / RESULTS_PER_QUERY)) }, maxAgeHours: state.maxAgeHours },
      },
    });
  }

  const pages = { open: [], click: [], find: [] };
  for (const name of Object.keys(pages)) {
    for (const operation of listed(name)) {
      if (!operation || typeof operation !== "object" || typeof operation.ref_id !== "string" || !/^https?:\/\//i.test(operation.ref_id)) {
        state.notes.push(`${operation?.ref_id} is not a page address. Use the ref_id of a result.`);
        continue;
      }
      if (!mayRead(operation.ref_id, state)) {
        state.notes.push(`${operation.ref_id} was not read: it is outside the allowed domains.`);
        continue;
      }
      if (name === "find" && (typeof operation.pattern !== "string" || operation.pattern.length === 0)) {
        state.notes.push(`find pattern for ${operation.ref_id} must be a non-empty string.`);
        continue;
      }
      pages[name].push(operation);
    }
  }
  if (pages.open.length + pages.click.length + pages.find.length > 0) state.steps.push(pages);
  if (state.steps.length === 0) throw new Error(state.notes.join("\n") || `commands must hold ${ALPHA_COMMANDS.join(", ")}`);
  return state;
}

function nextRequest(state) {
  const [step] = state.steps;
  if (step.search) return { path: "/search", body: step.search };
  const urls = [...step.open, ...step.click, ...step.find].map((operation) => operation.ref_id);
  return { path: "/contents", body: { urls: [...new Set(urls)], text: { linkStyle: "citation" }, maxAgeHours: state.maxAgeHours } };
}

function alphaResponse(state, reply) {
  const step = state.steps.shift();
  if (step.search) addSearch(state, step, reply);
  else addPages(state, step, reply);
  if (state.steps.length > 0) return { next: nextRequest(state), state };
  if (state.sections.length === 0) {
    const failure = state.failure ?? { status: 404 };
    const message = state.notes.join("\n").trim() || "Exa could not read the requested pages";
    return { error: failure.code ? { status: failure.status, code: failure.code, message } : { status: failure.status, message } };
  }
  return { body: { output: [...state.sections, ...state.notes].join("\n\n"), results: state.results } };
}

function addSection(state, result, snippet, lines) {
  state.results.push({ type: "text_result", ref_id: result.url, url: result.url, title: result.title ?? "", snippet });
  state.sections.push(lines.join("\n"));
}

function addSearch(state, step, reply) {
  state.sections.push(`# Search: ${step.query}${reply.results.length > 0 ? "" : "\nNo results."}`);
  for (const result of reply.results) {
    if (!result || typeof result !== "object") continue;
    const text = highlightsOf(result);
    addSection(state, result, snippetOf(text), [
      `## ${result.title ?? ""}`,
      `ref_id: ${result.url}`,
      ...(typeof result.publishedDate === "string" && result.publishedDate ? [`Published: ${result.publishedDate.slice(0, 10)}`] : []),
      cut(text, step.search.contents.highlights.maxCharacters),
    ]);
  }
}

// The citation link style writes a link as [text][n] and lists its address at the end of the page as "[n]: url".
function readPage(result) {
  const lines = result.text.split(/\r?\n/);
  const links = {};
  while (lines.length > 1) {
    const lastLine = lines[lines.length - 1];
    const [, id, url] = /^\[(\d+)\]: (\S+)$/.exec(lastLine) ?? [];
    if (id) links[id] = url;
    else if (lastLine !== "") break;
    lines.pop();
  }
  return { result, lines, links };
}

// Exa sends one result for addresses that differ only in their scheme, fragment or trailing slash.
function pageKey(url) {
  return typeof url === "string"
    ? url
        .replace(/^https?:\/\//i, "")
        .replace(/#.*$/, "")
        .replace(/\/$/, "")
    : "";
}

function addPages(state, step, reply) {
  const texts = reply.results.filter((result) => typeof result?.text === "string" && result.text.length > 0).map(readPage);
  const pages = new Map(
    ["url", "id"].flatMap((name) =>
      texts
        .filter((page) => typeof (page.result[name] ?? page.result.url) === "string")
        .map((page) => [pageKey(page.result[name] ?? page.result.url), page])
    )
  );
  const fail = (error, note) => {
    state.failure = error.code ? { status: error.status, code: error.code } : { status: error.status };
    state.notes.push(note);
  };
  const read = (operations, add) => {
    for (const operation of operations) {
      const url = operation.ref_id;
      const page = pages.get(pageKey(url));
      if (page) {
        add(page, operation);
        continue;
      }
      const status = Array.isArray(reply.statuses)
        ? reply.statuses.find((entry) => entry?.id === url || (typeof entry?.id === "string" && pageKey(entry.id) === pageKey(url)))
        : undefined;
      const error = pageError(status);
      fail(error, error.status === 400 ? `${url} is not a page address. Use the ref_id of a result.` : `${url}: ${error.message}.`);
    }
  };

  const targets = [];
  read(step.open, (page, { lineno }) => addOpenedPage(state, page, lineno));
  read(step.find, (page, { pattern }) => {
    if (typeof pattern !== "string" || pattern.length === 0) {
      fail({ status: 400 }, `find pattern for ${page.result.url} must be a non-empty string.`);
      return;
    }
    addMatches(state, page, pattern);
  });
  read(step.click, ({ links }, { ref_id, id }) => {
    const target =
      (typeof id === "string" || typeof id === "number") && Object.prototype.hasOwnProperty.call(links, String(id))
        ? links[String(id)]
        : undefined;
    if (mayRead(target, state)) targets.push({ ref_id: target });
    else fail({ status: 404 }, `Link ${id} of ${ref_id} does not lead to a page that can be read.`);
  });
  if (targets.length > 0) state.steps.unshift({ open: targets, click: [], find: [] });
}

function addOpenedPage(state, { result, lines }, lineno) {
  const startLine = typeof lineno === "number" && Number.isFinite(lineno) ? Math.trunc(lineno) : 1;
  const first = Math.min(Math.max(startLine, 1), lines.length);
  let last = first;
  let size = lines[first - 1].length;
  while (last < lines.length && size + lines[last].length < state.characters) size += lines[last++].length + 1;
  const text = lines.slice(first - 1, last).join("\n");
  addSection(state, result, snippetOf(result.text), [
    `# Page: ${result.title ?? ""}`,
    `ref_id: ${result.url}`,
    `Lines ${first} to ${last} of ${lines.length}${last < lines.length ? `. Open with lineno ${last + 1} for more.` : ""}`,
    ...(text.length > state.characters ? [`Line ${first} is cut after ${state.characters} characters.`] : []),
    cut(text, state.characters),
  ]);
}

function addMatches(state, { result, lines }, pattern) {
  const wanted = pattern.toLowerCase();
  const matches = lines.flatMap((line, index) => {
    const text = line.replace(/\[([^\[\]]*)\]\[\d+\]/g, "$1");
    const at = text.toLowerCase().indexOf(wanted);
    const start = Math.max(0, at - MATCH_CHARACTERS / 2);
    return at < 0 ? [] : [`L${index + 1}: ${text.slice(start, start + MATCH_CHARACTERS)}`];
  });
  const shown = matches.slice(0, Math.max(1, Math.floor(state.characters / MATCH_CHARACTERS)));
  addSection(state, result, shown[0] ?? "", [
    `# Find "${pattern}": ${result.title ?? ""}`,
    `ref_id: ${result.url}`,
    `${matches.length} matching lines, ${shown.length} shown`,
    ...shown,
  ]);
}
