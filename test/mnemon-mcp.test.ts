import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { resolveMnemonBinary } from "../dist/binary.js";
import { READONLY_SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS } from "../dist/instructions.js";
import { MnemonRunner } from "../dist/runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const distEntry = path.join(repoRoot, "dist", "index.js");

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  assert.notEqual(result.isError, true, `Unexpected tool error: ${JSON.stringify(result.content)}`);
  const blocks = result.content as Array<{ type: string; text?: string }>;
  assert.ok(blocks.length > 0 && blocks[0]?.type === "text" && typeof blocks[0].text === "string");
  return JSON.parse(blocks[0].text) as Record<string, unknown>;
}

describe("read-only configuration", () => {
  it("parses environment values and respects config and variable precedence", () => {
    const mode = (env: NodeJS.ProcessEnv, readOnly?: boolean) => new MnemonRunner({ env, readOnly }).isReadOnly();
    assert.equal(mode({}), false);
    for (const value of ["1", " TRUE ", "yes", "On"]) {
      assert.equal(mode({ MNEMON_READ_ONLY: value }), true);
    }
    for (const value of ["0", " False ", "NO", "off", "  "]) {
      assert.equal(mode({ MNEMON_READONLY: value, MNEMON_READ_ONLY: "yes" }), false);
    }
    assert.equal(mode({ MNEMON_READONLY: "yes" }, false), false);
    assert.equal(mode({ MNEMON_READONLY: "invalid" }, true), true);
    for (const name of ["MNEMON_READONLY", "MNEMON_READ_ONLY"]) {
      assert.throws(() => mode({ [name]: "invalid" }), new RegExp(name));
    }
  });

  it("rejects unknown flags and invalid CLI values at startup", () => {
    for (const arg of ["--read-onlyy", "--readonly=yes", "--read-only="]) {
      const { status, stderr } = spawnSync(process.execPath, [distEntry, arg], { encoding: "utf8" });
      assert.equal(status, 1);
      assert.ok(stderr.includes(arg), stderr);
    }
  });

  it("rejects non-allowlisted subcommands before resolving the binary", async () => {
    const runner = new MnemonRunner({ readOnly: true, cliPath: "missing-mnemon" });
    for (const command of ["remember", "forget", "store"]) {
      await assert.rejects(runner.runJson(command), { name: "MnemonError", code: "validation" });
    }
  });
});

describe("mnemon-mcp stdio integration", () => {
  let tempDataDir = "";
  let client: Client;

  async function connectClient(args: string[] = [], readOnlyEnv = ""): Promise<Client> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [distEntry, ...args],
      env: {
        ...(process.env as Record<string, string>),
        MNEMON_DATA_DIR: tempDataDir,
        MNEMON_STORE: "default",
        MNEMON_READONLY: readOnlyEnv,
        MNEMON_EMBED_MODEL: process.env.MNEMON_EMBED_MODEL || "bge-m3",
      },
      stderr: "pipe",
    });
    const connected = new Client({ name: "mnemon-mcp-test-client", version: "0.1.0" });
    await connected.connect(transport);
    return connected;
  }

  before(async () => {
    tempDataDir = mkdtempSync(path.join(tmpdir(), "mnemon-mcp-test-"));
    client = await connectClient();
  });

  after(async () => {
    await client?.close();
    if (tempDataDir) {
      rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  it("resolves directly to the native mnemon executable", () => {
    const resolved = resolveMnemonBinary();
    assert.equal(resolved.isNativeBinary, true);
    if (process.platform === "win32") {
      assert.match(resolved.command, /mnemon\.exe$/i);
    }
  });

  it("exposes server instructions and exact 4 tools (recall, remember, inspect, forget)", async () => {
    const instructions = client.getInstructions();
    assert.equal(instructions, SERVER_INSTRUCTIONS);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["forget", "inspect", "recall", "remember"]);
  });

  it("lets an explicit --readonly=0 override the read-only environment", async (t) => {
    const writer = await connectClient(["--readonly=0"], "1");
    t.after(() => writer.close());
    assert.equal(writer.getInstructions(), SERVER_INSTRUCTIONS);
    assert.ok((await writer.listTools()).tools.some((tool) => tool.name === "remember"));
  });

  it("allows only reads from the shared store via MNEMON_READONLY or --read-only", async (t) => {
    const content = "Existing memory for readonlyfixture";
    const { id } = parseToolJson(await client.callTool({ name: "remember", arguments: { content } }));
    const blocked = "This memory must not be written by a read-only client";

    for (const { args, env, mode } of [
      { args: [], env: " on ", mode: "basic" },
      { args: ["--read-only"], env: "0", mode: "keyword" },
    ]) {
      const reader = await connectClient(args, env);
      t.after(() => reader.close());
      assert.equal(reader.getInstructions(), READONLY_SERVER_INSTRUCTIONS);
      const { tools } = await reader.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["inspect", "recall"]);

      for (const request of [
        { name: "remember", arguments: { content: blocked } },
        { name: "forget", arguments: { id } },
      ]) {
        const result = await reader.callTool(request);
        assert.equal(result.isError, true);
        assert.match(JSON.stringify(result.content), new RegExp(`Tool ${request.name} not found`));
      }

      const recalled = parseToolJson(await reader.callTool({ name: "recall", arguments: { query: "readonlyfixture", mode } }));
      assert.ok((recalled.results as Array<{ id: string }>).some((entry) => entry.id === id));
      const inspected = parseToolJson(await reader.callTool({ name: "inspect", arguments: { id, include_related: true } }));
      assert.equal((inspected.insight as { content: string }).content, content);
    }

    const check = parseToolJson(await client.callTool({ name: "recall", arguments: { query: blocked, mode: "basic" } }));
    assert.equal(check.count, 0);
  });

  it("handles leading-hyphen content, Chinese entities, bge-m3 embedding, and exact dedup", async () => {
    const content = "- 前端项目一律使用 pnpm 安装依赖，禁止混用 npm 或 yarn";
    const first = parseToolJson(
      await client.callTool({
        name: "remember",
        arguments: {
          content,
          category: "preference",
          importance: 5,
          source: "user",
          entities: ["pnpm", "前端项目"],
          tags: ["前端, 包管理"],
        },
      }),
    );

    assert.equal(first.action, "added");
    assert.equal(first.embedded, true);
    assert.ok(typeof first.id === "string" && first.id.length > 0);
    assert.ok(Array.isArray(first.entities) && first.entities.includes("前端项目"));

    const duplicate = parseToolJson(
      await client.callTool({
        name: "remember",
        arguments: {
          content,
          category: "preference",
          source: "user",
        },
      }),
    );
    assert.equal(duplicate.action, "skipped");
    assert.equal(duplicate.existing_id, first.id);
  });

  it("surfaces >=0.80 auto-linked similar memories when storing an updated fact", async () => {
    const oldFact = parseToolJson(
      await client.callTool({
        name: "remember",
        arguments: {
          content: "本地测试网关监听端口配置为 8080",
          category: "fact",
          entities: ["测试网关"],
        },
      }),
    );

    const updatedFact = parseToolJson(
      await client.callTool({
        name: "remember",
        arguments: {
          content: "本地测试网关监听端口已修改为 9090",
          category: "fact",
          entities: ["测试网关"],
        },
      }),
    );

    assert.equal(updatedFact.action, "added");
    const similar = updatedFact.similar_existing as Array<{ id: string }> | undefined;
    assert.ok(
      Array.isArray(similar) && similar.some((entry) => entry.id === oldFact.id),
      `Expected old fact ${String(oldFact.id)} in similar_existing, got ${JSON.stringify(updatedFact)}`,
    );

    // Retire the superseded 8080 memory via forget and verify inspect errors on deleted ID
    const forgotten = parseToolJson(
      await client.callTool({
        name: "forget",
        arguments: { id: oldFact.id },
      }),
    );
    assert.equal(forgotten.status, "deleted");

    const deletedCheck = await client.callTool({
      name: "inspect",
      arguments: { id: oldFact.id },
    });
    assert.equal(deletedCheck.isError, true);
  });

  it("serializes parallel concurrent writes without SQLITE_BUSY and enforces recall filters & truncation", async () => {
    const longContent = `架构复盘结论：${"采用基于 SQLite WAL 与单进程异步互斥队列的本地持久化架构以确保并发写入稳定性。".repeat(20)}`;
    assert.ok(Array.from(longContent).length > 650);

    const batchResults = await Promise.all([
      client.callTool({
        name: "remember",
        arguments: {
          content: "架构决策：记忆整理与 GC 交给独立的后台定时任务，不在前台 MCP 暴露运维工具",
          category: "decision",
          importance: 4,
          entities: ["mnemon-mcp"],
        },
      }),
      client.callTool({
        name: "remember",
        arguments: {
          content: "踩坑记录：nomic-embed-text 对纯中文句子存在余弦坍缩，改用 bge-m3 解决假阳性语义边",
          category: "insight",
          importance: 4,
          entities: ["bge-m3", "nomic-embed-text"],
        },
      }),
      client.callTool({
        name: "remember",
        arguments: {
          content: longContent,
          category: "context",
          importance: 3,
          entities: ["mnemon-mcp", "SQLite"],
        },
      }),
    ]);

    const parsedBatch = batchResults.map(parseToolJson);
    for (const item of parsedBatch) {
      assert.equal(item.action, "added");
    }
    const longId = parsedBatch[2]!.id as string;

    // 1. Semantic Chinese recall without exact keyword "pnpm"
    const semanticRecall = parseToolJson(
      await client.callTool({
        name: "recall",
        arguments: {
          query: "前端工程装包应该用哪个工具？",
          category: "preference",
          limit: 5,
        },
      }),
    );
    const prefResults = semanticRecall.results as Array<{ id: string; category: string; content: string; score?: number }>;
    assert.ok(prefResults.length >= 1);
    assert.equal(semanticRecall.hint, "核对记忆适用的项目与具体字段，无关项直接忽略");
    assert.ok(prefResults.every((r) => !("confidence" in r)));
    assert.ok(prefResults.every((r) => Number.isFinite(r.score)));
    assert.ok(prefResults.every((r) => r.category === "preference"));
    assert.ok(prefResults.some((r) => r.content.includes("pnpm")));

    // 2. Long content is safely truncated in recall and fully readable in inspect (+ related graph)
    const contextRecall = parseToolJson(
      await client.callTool({
        name: "recall",
        arguments: {
          query: "SQLite WAL 异步互斥队列",
          category: "context",
        },
      }),
    );
    const ctxResults = contextRecall.results as Array<{ id: string; truncated?: boolean; content: string }>;
    const recalledLong = ctxResults.find((r) => r.id === longId);
    assert.ok(recalledLong, "Expected long context memory in recall results");
    assert.equal(recalledLong.truncated, true);

    const inspected = parseToolJson(
      await client.callTool({
        name: "inspect",
        arguments: {
          id: longId,
          include_related: true,
          related_depth: 1,
        },
      }),
    );
    const fullInsight = inspected.insight as { content: string; entities: string[] };
    assert.equal(fullInsight.content, longContent);
    assert.ok(Array.isArray(inspected.related));
  });
});
