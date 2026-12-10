# mnemon-mcp

Lightweight stdio MCP server over the native [`mnemon`](https://github.com/mnemon-dev/mnemon) CLI, exposing four focused tools by default:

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



## Read-Only Mode

To restrict a client to read-only access (`recall` and `inspect` only, omitting `remember` and `forget`), pass `--read-only` (or `--readonly`) in `args`, or set `MNEMON_READONLY=1` in `env`:

```json
{
  "mcpServers": {
    "mnemon": {
      "command": "mnemon-mcp",
      "args": ["--read-only"]
    }
  }
}
```

```json
{
  "mcpServers": {
    "mnemon": {
      "command": "mnemon-mcp",
      "env": {
        "MNEMON_READONLY": "1"
      }
    }
  }
}
```

CLI flags (`--read-only`, `--readonly`, with optional `=true|false|1|0`) take precedence over `MNEMON_READONLY`.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `MNEMON_DATA_DIR` | `~/.mnemon` | Base Mnemon data directory |
| `MNEMON_STORE` | (active / `default`) | Target named memory store |
| `MNEMON_READONLY` | `false` | Set to `1` / `true` (`yes` / `on`) to expose only `recall` and `inspect` (`MNEMON_READ_ONLY` is also accepted) |
| `MNEMON_EMBED_ENDPOINT` | `OLLAMA_HOST` or `http://127.0.0.1:11434` | Ollama or OpenAI-compatible `/v1` endpoint |
| `MNEMON_EMBED_MODEL` | (`mnemon` default / `bge-m3` recommended) | Embedding model name |
| `MNEMON_CLI_PATH` | (auto-resolved native binary) | Optional explicit path to `mnemon` / `mnemon.exe` |
