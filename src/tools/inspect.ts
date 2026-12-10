import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { MnemonRunner } from "../runner.js";
import {
  edgeTypeSchema,
  errorToolResult,
  flattenWhitespace,
  isRecord,
  jsonToolResult,
  truncateCodePoints,
} from "../utils.js";

const MAX_RELATED_ITEMS = 15;
const RELATED_EXCERPT_CHARS = 240;

export function registerInspectTool(server: McpServer, runner: MnemonRunner): void {
  server.registerTool(
    "inspect",
    {
      title: "Inspect Memory",
      description:
        "Read the full text and metadata of one memory by ID, optionally including graph-connected neighbors.",
      inputSchema: {
        id: z
          .string()
          .trim()
          .min(1)
          .describe(
            runner.isReadOnly()
              ? "Exact memory ID returned by recall."
              : "Exact memory ID returned by recall or remember.",
          ),
        include_related: z
          .boolean()
          .optional()
          .describe(
            "Include graph-connected neighboring memories (default false; automatically enabled if edge_type is set).",
          ),
        related_depth: z
          .number()
          .int()
          .min(1)
          .max(2)
          .optional()
          .describe("Traversal hop depth when include_related is true (1 or 2, default 1)."),
        edge_type: edgeTypeSchema
          .optional()
          .describe("Filter related memories to a specific graph edge type."),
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
        const raw = await runner.runJson<Record<string, unknown>>(
          "show",
          [],
          [input.id],
          { signal: extra.signal },
        );

        const insight: Record<string, unknown> = {
          id: raw.id,
          content: raw.content,
          category: raw.category,
          importance: raw.importance,
          source: raw.source,
          tags: Array.isArray(raw.tags) ? raw.tags : [],
          entities: Array.isArray(raw.entities) ? raw.entities : [],
          access_count: raw.access_count,
          created_at: raw.created_at,
          updated_at: raw.updated_at,
        };

        const wantRelated = input.include_related === true || input.edge_type !== undefined;
        if (!wantRelated) {
          return jsonToolResult({ insight });
        }

        const depth = input.related_depth ?? 1;
        const relFlags = ["--depth", String(depth)];
        if (input.edge_type) {
          relFlags.push("--edge", input.edge_type);
        }

        const rawRelated = await runner.runJson<unknown[]>(
          "related",
          relFlags,
          [input.id],
          { signal: extra.signal },
        );

        const allRelated = (Array.isArray(rawRelated) ? rawRelated : [])
          .filter(isRecord)
          .map((node) => {
            const text = typeof node.content === "string" ? flattenWhitespace(node.content) : "";
            return {
              id: node.id,
              excerpt: truncateCodePoints(text, RELATED_EXCERPT_CHARS, "…").text,
              category: node.category,
              importance: node.importance,
              depth: node.depth,
              ...(typeof node.via_edge_type === "string"
                ? { edge_type: node.via_edge_type }
                : {}),
            };
          });

        const related = allRelated.slice(0, MAX_RELATED_ITEMS);
        const omitted = Math.max(0, allRelated.length - related.length);

        return jsonToolResult({
          insight,
          related,
          ...(omitted > 0 ? { omitted_related_count: omitted } : {}),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
}
