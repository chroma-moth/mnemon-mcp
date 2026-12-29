import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { MnemonRunner } from "../runner.js";
import {
  categorySchema,
  entityModeSchema,
  errorToolResult,
  flattenWhitespace,
  isRecord,
  jsonToolResult,
  normalizeCommaItems,
  sourceSchema,
  truncateCodePoints,
  type EntityMode,
} from "../utils.js";

const MAX_CONTENT_UTF8_BYTES = 8000;
const MAX_SIMILAR_ITEMS = 5;
const CANDIDATE_EXCERPT_CHARS = 200;

interface CandidateJudgment {
  relation: string;
  probability?: number;
}

interface SimilarExistingEntry {
  id: string;
  excerpt: string;
  similarity?: number;
  auto_linked?: boolean;
  judgment?: CandidateJudgment;
}

interface SupersedesErrorEntry {
  id: string;
  error: string;
}

function summarizeCliError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cobraMatch = /Error:\s*([^\r\n]+)/.exec(raw);
  if (cobraMatch?.[1]) {
    return cobraMatch[1].trim();
  }
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? raw.trim();
  return firstLine.replace(/^mnemon\s+\S+\s+failed\s*\([^)]*\):\s*/i, "");
}

async function applySupersedesLinks(
  runner: MnemonRunner,
  sourceId: string,
  targets: readonly string[],
  signal?: AbortSignal,
): Promise<{ supersededIds: string[]; supersedesErrors: SupersedesErrorEntry[] }> {
  const supersededIds: string[] = [];
  const supersedesErrors: SupersedesErrorEntry[] = [];

  for (const targetId of targets) {
    if (!targetId || targetId === sourceId) continue;
    try {
      await runner.runJson<Record<string, unknown>>(
        "link",
        ["--type", "supersedes", "--weight", "1.0"],
        [sourceId, targetId],
        { signal },
      );
      supersededIds.push(targetId);
    } catch (err) {
      supersedesErrors.push({
        id: targetId,
        error: summarizeCliError(err),
      });
    }
  }

  return { supersededIds, supersedesErrors };
}

export function registerRememberTool(server: McpServer, runner: MnemonRunner): void {
  server.registerTool(
    "remember",
    {
      title: "Remember Insight",
      description:
        "Store a concise, durable insight into persistent memory and return deduplication or conflict candidates.",
      inputSchema: {
        content: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Self-contained atomic insight to persist (max 8000 UTF-8 bytes; prefer 1-4 concise sentences).",
          ),
        category: categorySchema
          .optional()
          .describe(
            "Memory category (default 'general'): 'preference' (user habits/constraints), 'decision' (architecture/design choices + why), 'fact' (verified environment/project facts), 'insight' (root-cause lessons/pitfalls), 'context' (background).",
          ),
        importance: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe(
            "Retention importance 1-5 (default 3; 4-5 are immune to automatic pruning, reserve for lasting user rules or major decisions).",
          ),
        source: sourceSchema
          .optional()
          .describe(
            "Provenance (default 'agent'): 'user' only when explicitly stated by the user; 'agent' for conclusions/discoveries; 'external' for docs/web.",
          ),
        entities: z
          .array(z.string())
          .max(20)
          .optional()
          .describe(
            "Specific proper nouns, project/module/service/tool names, or people for entity-graph linking (especially Chinese names). Omit generic words like 'code', 'file', or 'config'.",
          ),
        tags: z
          .array(z.string())
          .max(15)
          .optional()
          .describe("Optional topic tags."),
        entity_mode: entityModeSchema
          .optional()
          .describe(
            "Entity handling mode: 'provided' (only explicit entities, preventing noisy path/acronym auto-extraction), 'merge' (explicit + auto-extracted), or 'auto' (auto-extracted only). Defaults to MNEMON_ENTITY_MODE if set, otherwise 'provided' when entities are supplied (unless MNEMON_EXTRACT_MODEL is configured) and 'merge' when omitted.",
          ),
        supersedes: z
          .array(z.string())
          .max(10)
          .optional()
          .describe(
            "Optional ID(s) of older memories that this memory updates or replaces. Creates 'supersedes' edges (new -> old) so older entries are marked superseded and down-ranked in recall while preserving history.",
          ),
        judge: z
          .boolean()
          .optional()
          .describe(
            "Classify semantic candidates with the decision-model judge (defaults to true when MNEMON_JUDGE_MODEL is configured).",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input, extra) => {
      try {
        const contentBytes = Buffer.byteLength(input.content, "utf8");
        if (contentBytes > MAX_CONTENT_UTF8_BYTES) {
          throw new Error(
            `content exceeds maximum length (${contentBytes} UTF-8 bytes > ${MAX_CONTENT_UTF8_BYTES}). Split into smaller atomic insights.`,
          );
        }

        const tags = normalizeCommaItems(input.tags, "tags", 15, 100);
        const entities = normalizeCommaItems(input.entities, "entities", 20, 200);
        const supersedesTargets = normalizeCommaItems(input.supersedes, "supersedes", 10, 200);

        const entityMode: EntityMode =
          input.entity_mode ??
          runner.configuredEntityMode() ??
          (entities.length > 0 && !runner.hasExtractModel() ? "provided" : "merge");

        const flags: string[] = [
          "--cat",
          input.category ?? "general",
          "--imp",
          String(input.importance ?? 3),
          "--source",
          input.source ?? "agent",
          "--entity-mode",
          entityMode,
        ];
        if (tags.length > 0) {
          flags.push("--tags", tags.join(","));
        }
        if (entities.length > 0) {
          flags.push("--entities", entities.join(","));
        }
        const useJudge = input.judge ?? runner.hasJudgeModel();
        if (useJudge) {
          flags.push("--judge");
        }

        const raw = await runner.runJson<Record<string, unknown>>(
          "remember",
          flags,
          [input.content],
          { signal: extra.signal },
        );

        const action = typeof raw.action === "string" ? raw.action : "added";
        const diffSuggestion =
          typeof raw.diff_suggestion === "string" ? raw.diff_suggestion : "ADD";

        if (action === "skipped") {
          const existingId =
            typeof raw.replaced_id === "string" && raw.replaced_id
              ? raw.replaced_id
              : typeof raw.id === "string"
                ? raw.id
                : undefined;
          const linkOutcome =
            existingId && supersedesTargets.length > 0
              ? await applySupersedesLinks(runner, existingId, supersedesTargets, extra.signal)
              : { supersededIds: [], supersedesErrors: [] };
          return jsonToolResult({
            action: "skipped",
            existing_id: existingId,
            diff_suggestion: diffSuggestion,
            message: "Identical active memory already exists; no duplicate written.",
            ...(linkOutcome.supersededIds.length > 0
              ? { superseded_ids: linkOutcome.supersededIds }
              : {}),
            ...(linkOutcome.supersedesErrors.length > 0
              ? { supersedes_errors: linkOutcome.supersedesErrors }
              : {}),
          });
        }

        const newId = typeof raw.id === "string" ? raw.id : "";
        const linkOutcome =
          newId && supersedesTargets.length > 0
            ? await applySupersedesLinks(runner, newId, supersedesTargets, extra.signal)
            : { supersededIds: [], supersedesErrors: [] };
        const similarMap = new Map<string, SimilarExistingEntry>();

        // 1. Collect semantic_candidates returned directly by mnemon remember
        if (Array.isArray(raw.semantic_candidates)) {
          for (const entry of raw.semantic_candidates) {
            if (!isRecord(entry) || typeof entry.id !== "string") continue;
            const text = typeof entry.content === "string" ? flattenWhitespace(entry.content) : "";
            const sim =
              typeof entry.similarity === "number"
                ? entry.similarity
                : typeof entry.cosine === "number"
                  ? entry.cosine
                  : undefined;
            let judgment: CandidateJudgment | undefined;
            if (isRecord(entry.judgment) && typeof entry.judgment.relation === "string") {
              const prob =
                typeof entry.judgment.probability === "number" &&
                Number.isFinite(entry.judgment.probability)
                  ? Math.round(entry.judgment.probability * 1000) / 1000
                  : undefined;
              judgment = {
                relation: entry.judgment.relation,
                ...(prob !== undefined ? { probability: prob } : {}),
              };
            }
            similarMap.set(entry.id, {
              id: entry.id,
              excerpt: truncateCodePoints(text, CANDIDATE_EXCERPT_CHARS, "…").text,
              ...(sim !== undefined ? { similarity: Math.round(sim * 1000) / 1000 } : {}),
              auto_linked: entry.auto_linked === true,
              ...(judgment ? { judgment } : {}),
            });
          }
        }

        // 2. When cosine >= 0.80, mnemon auto-creates a semantic edge and omits that entry from
        // semantic_candidates, leaving diff_suggestion=CONFLICT/UPDATE/DUPLICATE without an ID.
        // Recover those high-similarity neighbors via 1-hop semantic traversal.
        const semanticEdgesCreated =
          isRecord(raw.edges_created) && typeof raw.edges_created.semantic === "number"
            ? raw.edges_created.semantic
            : 0;

        if (newId && semanticEdgesCreated > 0 && diffSuggestion !== "ADD") {
          try {
            const linked = await runner.runJson<unknown[]>(
              "related",
              ["--depth", "1", "--edge", "semantic"],
              [newId],
              { signal: extra.signal },
            );
            if (Array.isArray(linked)) {
              for (const node of linked) {
                if (!isRecord(node) || typeof node.id !== "string") continue;
                if (similarMap.has(node.id)) continue;
                const text =
                  typeof node.content === "string" ? flattenWhitespace(node.content) : "";
                similarMap.set(node.id, {
                  id: node.id,
                  excerpt: truncateCodePoints(text, CANDIDATE_EXCERPT_CHARS, "…").text,
                  auto_linked: true,
                });
              }
            }
          } catch {
            // Non-fatal: the primary remember write already committed.
          }
        }

        // Put auto-linked (>=0.80) entries first, then highest similarity.
        const similarExisting = [...similarMap.values()]
          .sort((a, b) => {
            if (Boolean(a.auto_linked) !== Boolean(b.auto_linked)) {
              return a.auto_linked ? -1 : 1;
            }
            return (b.similarity ?? 0) - (a.similarity ?? 0);
          })
          .slice(0, MAX_SIMILAR_ITEMS);

        const extractedEntities = Array.isArray(raw.entities)
          ? raw.entities.filter((e): e is string => typeof e === "string")
          : [];
        const autoPruned =
          typeof raw.auto_pruned === "number" && raw.auto_pruned > 0 ? raw.auto_pruned : 0;
        const autoPrunedIds = Array.isArray(raw.auto_pruned_ids)
          ? raw.auto_pruned_ids.filter((id): id is string => typeof id === "string")
          : [];

        return jsonToolResult({
          id: newId,
          action: "added",
          diff_suggestion: diffSuggestion,
          embedded: raw.embedded === true,
          ...(extractedEntities.length > 0 ? { entities: extractedEntities } : {}),
          ...(linkOutcome.supersededIds.length > 0
            ? { superseded_ids: linkOutcome.supersededIds }
            : {}),
          ...(linkOutcome.supersedesErrors.length > 0
            ? { supersedes_errors: linkOutcome.supersedesErrors }
            : {}),
          ...(similarExisting.length > 0 ? { similar_existing: similarExisting } : {}),
          ...(autoPruned > 0
            ? {
                auto_pruned: autoPruned,
                ...(autoPrunedIds.length > 0 ? { auto_pruned_ids: autoPrunedIds } : {}),
              }
            : {}),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
}
