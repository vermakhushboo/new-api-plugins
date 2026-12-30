---
changelogVersion: 1
plugin: "exa"
version: "1.0.0"
locale: "zh-CN"
---
# Changelog

## [1.0.0]

### Added

- 通过 Exa 提供 `/v1/alpha/search` 上的 Codex 独立网页搜索，支持 `search_query`、`open`、`click` 和 `find` 命令，以及域名过滤、时效筛选和仅读缓存模式。
- 通过 Exa 提供 `/v1/tools/search`（`deepseek-search`）上的 DeepSeek 搜索接口，以及 `/v1/tools/fetch`（`deepseek-fetch`）上的 DeepSeek 网页抓取接口。
- 将查询中的 `site:`、`-site:`、`after:` 和 `before:` 操作符转换为 Exa 的域名与发布日期过滤条件，同时保留双引号内的短语不变。

### Migration

- 启用本插件前，请先为 `deepseek-search`、`deepseek-fetch`（例如使用 `tier("request", fixed(0.01))`）以及 `web_search_preview` 工具设置价格；`/v1/tools/search` 与 `/v1/tools/fetch` 共用网关的 `deepseek-search` 和 `deepseek-fetch` 模型价格，`/v1/alpha/search` 共用 `web_search_preview` 工具价格，修改这些价格也会同步影响现有 DeepSeek 渠道的计费。
- 如果 Exa 渠道配置了与现有对话渠道相同的 Codex 模型，且那些对话渠道不支持 `/v1/alpha/search`，请将 Exa 渠道的优先级设得高于对话渠道，这样 `/v1/alpha/search` 会路由到 Exa，而对话请求仍会继续路由到对话渠道。
