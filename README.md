# mnemon-mcp

Lightweight stdio MCP server over the native [`mnemon`](https://github.com/mnemon-dev/mnemon) CLI, exposing four focused tools:

- `recall` — Hybrid semantic + graph + keyword retrieval (with category post-filtering and safe excerpt bounds)
- `remember` — Atomic insight persistence with UTF-8 validation, entity-graph support, and high-similarity (`>= 0.80`) conflict neighbor surfacing
- `inspect` — Full memory content, metadata, and optional 1–2 hop graph neighborhood (`related`)
- `forget` — Soft-delete superseded or incorrect memories



## Build & Test

```powershell
pnpm install
pnpm run build
pnpm test
```



## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `MNEMON_DATA_DIR` | `~/.mnemon` | Base Mnemon data directory |
| `MNEMON_STORE` | (active / `default`) | Target named memory store |
| `MNEMON_EMBED_ENDPOINT` | `OLLAMA_HOST` or `http://127.0.0.1:11434` | Ollama or OpenAI-compatible `/v1` endpoint |
| `MNEMON_EMBED_MODEL` | (`mnemon` default / `bge-m3` recommended) | Embedding model name |
| `MNEMON_CLI_PATH` | (auto-resolved native binary) | Optional explicit path to `mnemon` / `mnemon.exe` |
