#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import type { RunnerConfig } from "./runner.js";
import { createMnemonMcpServer } from "./server.js";

function parseArgs(args: string[]): RunnerConfig {
  const config: RunnerConfig = {};
  for (const arg of args) {
    const match = /^--read-?only(?:=(.+))?$/i.exec(arg);
    if (!match) {
      throw new Error(
        `Unknown argument ${JSON.stringify(arg)}. Supported flags: --read-only, --readonly (optional =true|=false|=1|=0).`,
      );
    }
    const rawValue = match[1]?.trim().toLowerCase();
    if (rawValue === undefined || rawValue === "true" || rawValue === "1") {
      config.readOnly = true;
    } else if (rawValue === "false" || rawValue === "0") {
      config.readOnly = false;
    } else {
      throw new Error(
        `Invalid value in ${JSON.stringify(arg)}; expected true, false, 1, or 0.`,
      );
    }
  }
  return config;
}

async function main(): Promise<void> {
  const { server } = createMnemonMcpServer(parseArgs(process.argv.slice(2)));
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`[mnemon-mcp] fatal startup error: ${detail}\n`);
  process.exitCode = 1;
});
