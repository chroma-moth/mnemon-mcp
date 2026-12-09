import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { MnemonRunner } from "../runner.js";
import {
  categorySchema,
  errorToolResult,
  intentSchema,
  isRecord,
  jsonToolResult,
  truncateCodePoints,
} from "../utils.js";

const DEFAULT_RECALL_LIMIT = 8;
const DEFAULT_MAX_CHARS = 600;
const BRIEF_MAX_CHARS = 240;

export interface NormalizedRecallItem {
  id: string;
  content: string;
  truncated?: boolean;
  category?: string;
  importance?: number;
  confidence?: string;
  score?: number;
  matched_via?: string;
  superseded?: boolean;
}

function normalizeRecallEntry(raw: unknown, maxChars: number): NormalizedRecallItem | undefined {
  if (!isRecord(raw)) return undefined;
  const core = isRecord(raw.insight) ? raw.insight : raw;
  const id = typeof core.id === "string" ? core.id : undefined;
  const rawContent =
    typeof core.content === "string"
      ? core.content
      : typeof raw.excerpt === "string"
        ? raw.excerpt
        : undefined;
  if (!id || rawContent === undefined) return undefined;

  const { text, truncated } = truncateCodePoints(
    rawContent,
    maxChars,
    " … [truncated; call inspect(id) for full text]",
  );

  const item: NormalizedRecallItem = {
    id,
    content: text,
  };
  if (truncated) item.truncated = true;

  const category = typeof core.category === "string" ? core.category : undefined;
  if (category) item.category = category;

  const importance = typeof core.importance === "number" ? core.importance : undefined;
  if (importance !== undefined) item.importance = importance;

  const confidence = typeof raw.confidence === "string" ? raw.confidence : undefined;
  if (confidence) item.confidence = confidence;

  const score =
    typeof raw.score === "number" && Number.isFinite(raw.score)
      ? Math.round(raw.score * 1000) / 1000
      : undefined;
  if (score !== undefined) item.score = score;

  const matchedVia =
    typeof raw.matched_via === "string"
      ? raw.matched_via
      : typeof raw.via === "string"
        ? raw.via
        : undefined;
  if (matchedVia) item.matched_via = matchedVia;

  if (raw.superseded === true) {
    item.superseded = true;
  }

  return item;
}

export function registerRecallTool(server: McpServer, runner: MnemonRunner): void {
  server.registerTool(
    "recall",
    {
      title: "Recall Memories",
      description:
        "Search persistent memories by semantic meaning, graph relationships, or keywords.",
      inputSchema: {
        query: z
          .string()
          .trim()
          .min(1)
          .describe("Search query keywords or natural-language question."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("Maximum results to return (1-20, default 8)."),
        mode: z
          .enum(["smart", "keyword", "basic"])
          .optional()
          .describe(
            "Search strategy: 'smart' (default, hybrid intent+vector+graph), 'keyword' (token-scored lexical), or 'basic' (exact SQL substring match).",
          ),
        intent: intentSchema
          .optional()
          .describe(
            "Optional query intent override for 'smart' mode: WHY (reasons/causes), WHEN (timeline), ENTITY (about a specific subject), GENERAL (balanced).",
          ),
        category: categorySchema
          .optional()
          .describe("Filter results to one category."),
        brief: z
          .boolean()
          .optional()
          .describe(
            "Cap each content excerpt at 240 chars for broad discovery (default false, caps at 600 chars).",
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input, extra) => {
      try {
        const mode = input.mode ?? "smart";
        const limit = input.limit ?? DEFAULT_RECALL_LIMIT;
        const maxChars = input.brief ? BRIEF_MAX_CHARS : DEFAULT_MAX_CHARS;

        // Upstream mnemon v0.2.15 ignores --cat in smart recall and has no --cat on search.
        // Fetch a wider candidate window when filtering by category in smart/keyword mode.
        const fetchLimit =
          input.category && mode !== "basic"
            ? Math.min(50, Math.max(20, limit * 4))
            : limit;

        let subcommand = "recall";
        const flags: string[] = ["--limit", String(fetchLimit)];

        if (mode === "keyword") {
          subcommand = "search";
        } else if (mode === "basic") {
          flags.push("--basic");
          if (input.category) {
            flags.push("--cat", input.category);
          }
        } else {
          if (input.intent) {
            flags.push("--intent", input.intent);
          }
          if (input.category) {
            flags.push("--cat", input.category);
          }
        }

        const rawPayload = await runner.runJson<unknown>(
          subcommand,
          flags,
          [input.query],
          { signal: extra.signal },
        );

        const rawList = Array.isArray(rawPayload)
          ? rawPayload
          : isRecord(rawPayload) && Array.isArray(rawPayload.results)
            ? rawPayload.results
            : [];

        let items = rawList
          .map((entry) => normalizeRecallEntry(entry, maxChars))
          .filter((entry): entry is NormalizedRecallItem => entry !== undefined);

        if (input.category) {
          items = items.filter((entry) => entry.category === input.category);
        }
        items = items.slice(0, limit);

        const hint =
          isRecord(rawPayload) && typeof rawPayload.hint === "string" && rawPayload.hint.trim()
            ? rawPayload.hint.trim()
            : undefined;

        return jsonToolResult({
          count: items.length,
          results: items,
          ...(hint ? { hint } : {}),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
}
