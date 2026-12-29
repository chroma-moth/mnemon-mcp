import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const MEMORY_CATEGORIES = [
  "preference",
  "decision",
  "fact",
  "insight",
  "context",
  "general",
] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_SOURCES = ["user", "agent", "external"] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];

export const RECALL_INTENTS = ["WHY", "WHEN", "ENTITY", "GENERAL"] as const;
export type RecallIntent = (typeof RECALL_INTENTS)[number];

export const EDGE_TYPES = ["causal", "entity", "semantic", "supersedes", "temporal"] as const;
export type EdgeType = (typeof EDGE_TYPES)[number];

export const ENTITY_MODES = ["merge", "provided", "auto"] as const;
export type EntityMode = (typeof ENTITY_MODES)[number];

export const JUDGE_RELATIONS = [
  "duplicate",
  "supersedes",
  "contradicts",
  "related",
  "unrelated",
] as const;
export type JudgeRelation = (typeof JUDGE_RELATIONS)[number];

export const categorySchema = z.enum(MEMORY_CATEGORIES);
export const sourceSchema = z.enum(MEMORY_SOURCES);
export const intentSchema = z.enum(RECALL_INTENTS);
export const edgeTypeSchema = z.enum(EDGE_TYPES);
export const entityModeSchema = z.enum(ENTITY_MODES);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function truncateCodePoints(
  input: string,
  maxCodePoints: number,
  suffix = "",
): { text: string; truncated: boolean } {
  const chars = Array.from(input);
  if (chars.length <= maxCodePoints) {
    return { text: input, truncated: false };
  }
  const sliced = chars.slice(0, maxCodePoints).join("").trimEnd();
  return {
    text: suffix ? `${sliced}${suffix}` : sliced,
    truncated: true,
  };
}

export function flattenWhitespace(input: string): string {
  return input.replace(/\s+/gu, " ").trim();
}

/**
 * Splits accidental comma-separated items, trims, deduplicates case-preservingly,
 * and validates UTF-8 byte bounds matching mnemon CLI rules.
 */
export function normalizeCommaItems(
  items: readonly string[] | undefined,
  fieldLabel: string,
  maxCount: number,
  maxItemBytes: number,
): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of items) {
    for (const part of raw.split(/[,，]/u)) {
      const cleaned = part.trim();
      if (!cleaned || seen.has(cleaned)) continue;
      const bytes = Buffer.byteLength(cleaned, "utf8");
      if (bytes > maxItemBytes) {
        throw new Error(
          `${fieldLabel} item exceeds ${maxItemBytes} UTF-8 bytes (${bytes} bytes): "${truncateCodePoints(cleaned, 40, "…").text}"`,
        );
      }
      seen.add(cleaned);
      normalized.push(cleaned);
    }
  }

  if (normalized.length > maxCount) {
    throw new Error(`${fieldLabel} accepts at most ${maxCount} distinct items (got ${normalized.length})`);
  }
  return normalized;
}

export function jsonToolResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function errorToolResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: message,
      },
    ],
  };
}
