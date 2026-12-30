---
locale: zh-CN
---
# Exa

使用 Exa 提供网页搜索与页面读取能力，支持 Codex（`/v1/alpha/search`）以及 DeepSeek 搜索和网页抓取接口（`/v1/tools/search`、`/v1/tools/fetch`）。

## 渠道设置

- 新建插件渠道并选择 **Exa**。
- 密钥填写在 `dashboard.exa.ai/api-keys` 获取的 Exa API Key。
- API 地址留空时默认使用 `https://api.exa.ai`；仅在通过代理或其他上游地址访问 Exa 时才需要修改。
- 添加 `deepseek-search` 和 `deepseek-fetch` 模型以启用 DeepSeek 工具接口。
- 如需支持 Codex 的 `/v1/alpha/search`，请将 Codex 请求使用的对话模型也加入渠道。当其他渠道提供同一模型但不支持 `/v1/alpha/search` 时，请将 Exa 渠道的优先级设得**高于**对话渠道，这样 `/v1/alpha/search` 会路由到 Exa，而对话请求仍会继续路由到对话渠道。

## 模型与接口

| 接口 | 用途 | 模型 |
| --- | --- | --- |
| `POST /v1/alpha/search` | Codex 独立网页搜索（`search_query`、`open`、`click`、`find`） | 渠道中配置的任意模型 |
| `POST /v1/tools/search` | 基于 Exa `/search` 的 DeepSeek 搜索接口 | `deepseek-search` |
| `POST /v1/tools/fetch` | 基于 Exa `/contents` 的 DeepSeek 网页抓取接口 | `deepseek-fetch` |

`/v1/alpha/search` 和 `/v1/tools/search` 的查询字符串支持引号外的 `site:`、`-site:`、`after:` 和 `before:` 操作符。

### Codex 配置

在 `~/.codex/config.toml` 中将 Codex 指向你的 New API 网关：

```toml
model_provider = "newapi"
web_search = "live"

[features]
standalone_web_search = true

[model_providers.newapi]
name = "New API"
base_url = "https://your-gateway.example.com/v1"
env_key = "NEW_API_KEY"
wire_api = "responses"
supports_standalone_web_search = true
```

## 计费

- `POST /v1/alpha/search` 每次成功请求按 1 次 `web_search_preview` 工具调用计费。
- `POST /v1/tools/search` 在 Exa 返回至少一条结果时按 1 次 `deepseek-search` 请求计费，`POST /v1/tools/fetch` 在 Exa 返回非空页面正文时按 1 次 `deepseek-fetch` 请求计费。按次定价可使用类似 `tier("request", fixed(0.01))` 的计费表达式。
- `deepseek-search`、`deepseek-fetch` 和 `web_search_preview` 为网关共用价格：修改这些价格也会同步影响现有 DeepSeek 渠道对相应模型和工具的计费。
- 失败请求以及在请求 Exa 前被拒绝的无效请求不计费。

## 示例

通过 `/v1/tools/search` 搜索网页：

```bash
curl https://your-gateway.example.com/v1/tools/search \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{"query": "site:exa.ai search api", "count": 5}'
```

通过 `/v1/tools/fetch` 读取页面：

```bash
curl https://your-gateway.example.com/v1/tools/fetch \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{"url": "https://exa.ai/docs/reference/search"}'
```

## 限制

- 控制台的渠道测试按钮会发送对话请求，因此在 Exa 渠道上会失败。
- 搜索结果不包含 `rerank_score`，严格校验该字段的 DeepSeek 客户端可能会拒绝响应。
- `/v1/tools/search` 会将 `ori_question` 作为 Exa 的搜索 `objective` 发送并忽略 `localization`；`count` 每次请求上限为 25 条结果，传入 `need_content` 时必须为布尔值。
- `/v1/alpha/search` 单次请求最多允许 8 条 `search_query` 命令，且 `open`、`click`、`find` 页面操作合计最多 10 次。
- `/v1/alpha/search` 仅支持 `search_query`、`open`、`click` 和 `find`，其他 Codex 命令（如 `image_query` 和 `screenshot`）会返回不可用提示；网关不保存页面会话状态，每个页面以其 URL 作为 `ref_id`。
- 以上接口均不支持流式响应。
