import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { MnemonRunner } from "../runner.js";
import { errorToolResult, jsonToolResult } from "../utils.js";

export function registerForgetTool(server: McpServer, runner: MnemonRunner): void {
  server.registerTool(
    "forget",
    {
      title: "Forget Memory",
      description:
        "Soft-delete an outdated, incorrect, or superseded memory by ID so it no longer appears in recall.",
      inputSchema: {
        id: z.string().trim().min(1).describe("Exact memory ID to soft-delete."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input, extra) => {
      try {
        const raw = await runner.runJson<Record<string, unknown>>(
          "forget",
          [],
          [input.id],
          { signal: extra.signal },
        );

        return jsonToolResult({
          id: typeof raw.id === "string" ? raw.id : input.id,
          status: typeof raw.status === "string" ? raw.status : "deleted",
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
}
