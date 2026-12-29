import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { READONLY_SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS } from "./instructions.js";
import { MnemonRunner, type RunnerConfig } from "./runner.js";
import { registerForgetTool } from "./tools/forget.js";
import { registerInspectTool } from "./tools/inspect.js";
import { registerRecallTool } from "./tools/recall.js";
import { registerRememberTool } from "./tools/remember.js";

export function createMnemonMcpServer(runnerConfig?: RunnerConfig): {
  server: McpServer;
  runner: MnemonRunner;
} {
  const runner = new MnemonRunner(runnerConfig);
  const readOnly = runner.isReadOnly();
  const server = new McpServer(
    {
      name: "mnemon-mcp",
      version: "0.2.0",
    },
    {
      instructions: readOnly ? READONLY_SERVER_INSTRUCTIONS : SERVER_INSTRUCTIONS,
    },
  );

  registerRecallTool(server, runner);
  registerInspectTool(server, runner);
  if (!readOnly) {
    registerRememberTool(server, runner);
    registerForgetTool(server, runner);
  }

  return { server, runner };
}
