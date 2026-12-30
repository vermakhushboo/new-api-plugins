---
changelogVersion: 1
plugin: "exa"
version: "1.0.0"
locale: "en"
translations:
  zh-CN: "CHANGELOG.zh-CN.md"
---
# Changelog

## [1.0.0]

### Added

- Serve Codex standalone web search on `/v1/alpha/search` with Exa, supporting `search_query`, `open`, `click`, and `find` commands with domain filters, recency, and cached-only access.
- Serve the DeepSeek Search API on `/v1/tools/search` (`deepseek-search`) and the DeepSeek Fetch API on `/v1/tools/fetch` (`deepseek-fetch`) with Exa.
- Translate `site:`, `-site:`, `after:`, and `before:` query operators into Exa domain and publication-date filters while leaving quoted phrases intact.

### Migration

- Configure prices for `deepseek-search`, `deepseek-fetch` (for example with `tier("request", fixed(0.01))`), and the `web_search_preview` tool before enabling this plugin; `/v1/tools/search` and `/v1/tools/fetch` share the gateway's `deepseek-search` and `deepseek-fetch` model prices and `/v1/alpha/search` shares the `web_search_preview` tool price, so changing them also changes what existing DeepSeek channels charge.
- When an Exa channel lists a Codex chat model that another channel serves without `/v1/alpha/search`, give the Exa channel a higher priority than those chat channels so `/v1/alpha/search` routes to Exa while chat requests continue routing to the chat channels.
