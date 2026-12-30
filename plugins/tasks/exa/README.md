---
translations:
  zh-CN: README.zh-CN.md
---
# Exa

Web search and page reading powered by Exa for Codex (`/v1/alpha/search`) and DeepSeek search and fetch clients (`/v1/tools/search`, `/v1/tools/fetch`).

## Channel setup

- Create a provider plugin channel and select **Exa**.
- Paste an Exa API key from `dashboard.exa.ai/api-keys`.
- Leave the API address empty to use `https://api.exa.ai`. Set a custom address only when routing through a proxy or alternate Exa host.
- Add `deepseek-search` and `deepseek-fetch` to serve the DeepSeek tools endpoints.
- To serve Codex `/v1/alpha/search`, also add the chat model name Codex sends. When another channel serves that same model without `/v1/alpha/search`, give the Exa channel a **higher** priority than the chat channel so `/v1/alpha/search` routes to Exa while chat requests still route to the chat channel.

## Models and endpoints

| Endpoint | What it does | Models |
| --- | --- | --- |
| `POST /v1/alpha/search` | Codex standalone web search (`search_query`, `open`, `click`, `find`) | Any model configured on the channel |
| `POST /v1/tools/search` | DeepSeek Search API backed by Exa `/search` | `deepseek-search` |
| `POST /v1/tools/fetch` | DeepSeek Fetch API backed by Exa `/contents` | `deepseek-fetch` |

Query strings on `/v1/alpha/search` and `/v1/tools/search` support `site:`, `-site:`, `after:`, and `before:` operators outside double quotes.

### Codex configuration

Point Codex at your New API gateway in `~/.codex/config.toml`:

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

## Billing

- `POST /v1/alpha/search` bills one `web_search_preview` tool call per successful request.
- `POST /v1/tools/search` bills one `deepseek-search` request when Exa returns at least one result, and `POST /v1/tools/fetch` bills one `deepseek-fetch` request when Exa returns non-empty page content. Per-request pricing can be configured with an expression such as `tier("request", fixed(0.01))`.
- `deepseek-search`, `deepseek-fetch`, and `web_search_preview` are shared gateway prices: changing them also changes what existing DeepSeek channels charge for those models and tools.
- Failed requests and invalid requests rejected before contacting Exa are not billed.

## Example

Search the web through `/v1/tools/search`:

```bash
curl https://your-gateway.example.com/v1/tools/search \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{"query": "site:exa.ai search api", "count": 5}'
```

Fetch a page through `/v1/tools/fetch`:

```bash
curl https://your-gateway.example.com/v1/tools/fetch \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{"url": "https://exa.ai/docs/reference/search"}'
```

## Limits

- The channel test button sends a chat request, so it fails on an Exa channel.
- Search results omit `rerank_score`, so strict DeepSeek clients that require it may reject the reply.
- On `/v1/tools/search`, `ori_question` is sent as Exa's search `objective` and `localization` is ignored; `count` is capped at 25 results per request and `need_content` must be a boolean when provided.
- On `/v1/alpha/search`, each request allows at most 8 `search_query` commands and at most 10 page operations (`open`, `click`, `find`) combined.
- On `/v1/alpha/search`, only `search_query`, `open`, `click`, and `find` are supported; other Codex commands (such as `image_query` and `screenshot`) return a not-available message. Page state is not stored between calls, so each page is identified by its URL `ref_id`.
- None of the endpoints support streaming responses.
