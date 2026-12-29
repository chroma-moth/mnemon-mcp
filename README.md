# mnemon-mcp

Lightweight stdio MCP server over the native [`mnemon`](https://github.com/mnemon-dev/mnemon) (1.x) CLI, exposing four focused tools by default:

- `recall` — Hybrid semantic + graph + keyword retrieval with native `category` / `source` filtering, safe excerpt bounds, and optional 1.0.1 decision-model `--judge` relevance filtering
- `remember` — Atomic insight persistence with UTF-8 validation, clean entity-graph linking (`entity_mode`, defaulting to `provided` when explicit `entities` are supplied to avoid path/acronym noise), `supersedes` edge linking, high-similarity (`>= 0.80`) neighbor surfacing, and optional `--judge` relation classification
- `inspect` — Full memory content, metadata, and optional 1–2 hop graph neighborhood (`related`, including `supersedes` / `causal` / `entity` / `semantic` / `temporal` edges)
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
| `MNEMON_ENTITY_MODE` | (auto: `provided` with `entities`, else `merge`) | Default `remember` `--entity-mode` (`provided`, `merge`, or `auto`) |
| `MNEMON_EMBED_ENDPOINT` | `OLLAMA_HOST` or `http://127.0.0.1:11434` | Ollama or OpenAI-compatible `/v1` embedding endpoint |
| `MNEMON_EMBED_MODEL` | (`mnemon` default / `bge-m3` recommended) | Embedding model name |
| `MNEMON_JUDGE_MODEL` | (disabled) | Optional Mnemon 1.0.1+ System One decision model (e.g. `clef-flash`); automatically enables `--judge` on `recall` (smart) and `remember` unless overridden per call |
| `MNEMON_JUDGE_ENDPOINT` | `OLLAMA_HOST` or `http://localhost:11434` | System One base URL (`{endpoint}/v1/systemone`) |
| `MNEMON_EXTRACT_MODEL` | (disabled) | Optional Mnemon 1.0.1+ entity extraction model (e.g. `clairic`) |
| `MNEMON_EXTRACT_ENDPOINT` | (none) | Full URL for `MNEMON_EXTRACT_MODEL` requests |
| `MNEMON_CLI_PATH` | (auto-resolved native binary) | Optional explicit path to `mnemon` / `mnemon.exe` |
