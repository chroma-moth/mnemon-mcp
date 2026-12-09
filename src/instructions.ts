export const SERVER_INSTRUCTIONS = [
  "Persistent cross-session memory backed by Mnemon. Current user instructions and live workspace files always take precedence over older memories.",
  "- Recall (`recall`): Search at task start when prior user preferences, architectural decisions, environment facts, or past pitfalls could change your plan. Skip for trivial or self-contained tasks.",
  "- Remember (`remember`): Store durable, cross-session insights only (explicit user preferences -> `source: \"user\"`; verified decisions, environment facts, or root-cause lessons -> `source: \"agent\"`). Keep each entry concise and atomic, and list key proper nouns (especially Chinese project/system/tool names) in `entities`. Never store transient task logs, unverified guesses, or recalled memories.",
  "- Update / Retire (`inspect`, `forget`): `remember` never overwrites non-identical text. When replacing an outdated or contradicted fact, call `remember` with the new fact, check `similar_existing` (or `inspect` if truncated), and soft-delete only the superseded entry with `forget`.",
].join("\n");
