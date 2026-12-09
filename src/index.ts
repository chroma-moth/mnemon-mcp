#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createMnemonMcpServer } from "./server.js";

async function main(): Promise<void> {
  const { server } = createMnemonMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`[mnemon-mcp] fatal startup error: ${detail}\n`);
  process.exitCode = 1;
});
