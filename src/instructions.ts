const MEMORY_CONTEXT = "Persistent cross-session memory backed by Mnemon. Current user instructions and live workspace files always take precedence over older memories.";
const RECALL_GUIDANCE = "- Recall (`recall`): Search at task start when prior user preferences, architectural decisions, environment facts, or past pitfalls could change your plan. Skip for trivial or self-contained tasks.";

export const SERVER_INSTRUCTIONS = [
  MEMORY_CONTEXT,
  RECALL_GUIDANCE,
  "- Remember (`remember`): Store durable, cross-session insights only (explicit user preferences -> `source: \"user\"`; verified decisions, environment facts, or root-cause lessons -> `source: \"agent\"`). Keep each entry concise and atomic, and list key proper nouns (especially Chinese project/system/tool names) in `entities`. Never store transient task logs, unverified guesses, or recalled memories.",
  "- Update / Retire (`inspect`, `forget`): `remember` never overwrites non-identical text. When replacing an outdated or contradicted fact, call `remember` with the new fact, check `similar_existing` (or `inspect` if truncated), and soft-delete only the superseded entry with `forget`.",
].join("\n");

export const READONLY_SERVER_INSTRUCTIONS = [
  MEMORY_CONTEXT,
  "Read-only mode: only `recall` and `inspect` are available.",
  RECALL_GUIDANCE,
  "- Inspect (`inspect`): Read a memory's full text, metadata, or related memories by ID.",
].join("\n");
