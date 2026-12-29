const MEMORY_CONTEXT = "Persistent cross-session memory backed by Mnemon. Current user instructions and live workspace files always take precedence over older memories.";
const RECALL_GUIDANCE = "- Recall (`recall`): Search at task start when prior user preferences, architectural decisions, environment facts, or past pitfalls could change your plan (filter by `category` or `source` when helpful). Skip for trivial or self-contained tasks.";

export const SERVER_INSTRUCTIONS = [
  MEMORY_CONTEXT,
  RECALL_GUIDANCE,
  "- Remember (`remember`): Store durable, cross-session insights only (explicit user preferences -> `source: \"user\"`; verified decisions, environment facts, or root-cause lessons -> `source: \"agent\"`). Keep each entry concise and atomic, and list specific proper nouns (project/module/service/tool names, especially Chinese names) in `entities` — omit generic words like `MCP`, `AI`, `JSON`, `code`, or `config`. Never store transient task logs, unverified guesses, or recalled memories.",
  "- Update / Retire (`remember`, `inspect`, `forget`): `remember` never overwrites non-identical text. When updating an older fact, pass its ID in `supersedes` on `remember` (to down-rank and flag it as superseded while preserving history) or verify via `similar_existing` / `inspect` and soft-delete obsolete entries with `forget`.",
].join("\n");

export const READONLY_SERVER_INSTRUCTIONS = [
  MEMORY_CONTEXT,
  "Read-only mode: only `recall` and `inspect` are available.",
  RECALL_GUIDANCE,
  "- Inspect (`inspect`): Read a memory's full text, metadata, or related memories by ID.",
].join("\n");
