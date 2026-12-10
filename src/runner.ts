import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { expandHomePath, invalidateBinaryCache, resolveMnemonBinary } from "./binary.js";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_EMBED_ENDPOINT = "http://127.0.0.1:11434";
const SQLITE_BUSY_PATTERN = /SQLITE_BUSY|database is locked|database table is locked/i;
const BUSY_BACKOFF_MS = [40, 100, 250, 500] as const;
const READ_ONLY_SUBCOMMANDS = new Set(["recall", "search", "show", "related"]);

export interface RunnerConfig {
  cliPath?: string;
  readOnly?: boolean;
  dataDir?: string;
  store?: string;
  embedEndpoint?: string;
  embedModel?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
}

export interface RunCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  store?: string;
}

export class MnemonError extends Error {
  readonly code: "launch" | "timeout" | "aborted" | "output-limit" | "cli" | "parse" | "validation";
  readonly exitCode?: number;

  constructor(
    message: string,
    code: MnemonError["code"],
    exitCode?: number,
  ) {
    super(message);
    this.name = "MnemonError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== "win32") return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
}

function readOnlyFromEnv(env: NodeJS.ProcessEnv): boolean {
  for (const name of ["MNEMON_READONLY", "MNEMON_READ_ONLY"]) {
    const raw = getEnv(env, name);
    if (raw === undefined) continue;
    const value = raw.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(value)) return true;
    if (["", "0", "false", "no", "off"].includes(value)) return false;
    throw new Error(`Invalid ${name} value ${JSON.stringify(raw)}; expected 1/0, true/false, yes/no, or on/off.`);
  }
  return false;
}

function resolveOllamaEndpoint(raw: string | undefined): string | undefined {
  const val = raw?.trim();
  if (!val) return undefined;
  if (val.startsWith(":")) return `http://127.0.0.1${val}`;
  return /^https?:\/\//i.test(val) ? val : `http://${val}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new MnemonError("Operation cancelled", "aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new MnemonError("Operation cancelled", "aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class MnemonRunner {
  private readonly config: RunnerConfig;
  private readonly readOnly: boolean;
  private readonly storeQueues = new Map<string, Promise<void>>();

  constructor(config: RunnerConfig = {}) {
    this.config = config;
    this.readOnly = config.readOnly ?? readOnlyFromEnv(this.baseEnv());
  }

  isReadOnly(): boolean {
    return this.readOnly;
  }

  private baseEnv(): NodeJS.ProcessEnv {
    return this.config.env ?? process.env;
  }

  effectiveDataDir(): string {
    const raw =
      this.config.dataDir?.trim() ||
      getEnv(this.baseEnv(), "MNEMON_DATA_DIR")?.trim() ||
      path.join(homedir(), ".mnemon");
    return path.resolve(expandHomePath(raw));
  }

  configuredStore(override?: string): string | undefined {
    const candidate =
      override?.trim() ||
      this.config.store?.trim() ||
      getEnv(this.baseEnv(), "MNEMON_STORE")?.trim();
    return candidate || undefined;
  }

  private queueStoreKey(override?: string): string {
    const dataDir = this.effectiveDataDir();
    const explicit = this.configuredStore(override);
    if (explicit) return `${dataDir}::${explicit}`;

    const activeFile = path.join(dataDir, "active");
    if (existsSync(activeFile)) {
      try {
        const active = readFileSync(activeFile, "utf8").trim();
        if (active) return `${dataDir}::${active}`;
      } catch {
        // Fall back to default store key.
      }
    }
    return `${dataDir}::default`;
  }

  private withStoreLock<T>(storeOverride: string | undefined, task: () => Promise<T>): Promise<T> {
    const key = this.queueStoreKey(storeOverride);
    const prev = this.storeQueues.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.storeQueues.set(key, settled);
    void settled.finally(() => {
      if (this.storeQueues.get(key) === settled) {
        this.storeQueues.delete(key);
      }
    });
    return next;
  }

  private childEnvironment(): NodeJS.ProcessEnv {
    const base = { ...this.baseEnv() };
    const endpoint =
      this.config.embedEndpoint?.trim() ||
      getEnv(base, "MNEMON_EMBED_ENDPOINT")?.trim() ||
      resolveOllamaEndpoint(getEnv(base, "OLLAMA_HOST")) ||
      DEFAULT_EMBED_ENDPOINT;
    const model =
      this.config.embedModel?.trim() || getEnv(base, "MNEMON_EMBED_MODEL")?.trim();

    base.MNEMON_EMBED_ENDPOINT = endpoint;
    if (model) {
      base.MNEMON_EMBED_MODEL = model;
    }
    if (!getEnv(base, "NO_PROXY")) {
      base.NO_PROXY = "127.0.0.1,localhost";
    }
    return base;
  }

  private spawnOnce(
    argv: readonly string[],
    options: RunCallOptions,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    const env = this.childEnvironment();
    const invocation = resolveMnemonBinary({
      cliPath: this.config.cliPath,
      env,
    });
    const fullArgs = [...invocation.prefixArgs, ...argv];
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = this.config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new MnemonError("Operation cancelled", "aborted"));
        return;
      }

      const child = spawn(invocation.command, fullArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        env,
      });

      let stdout = "";
      let stderr = "";
      let totalBytes = 0;
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;
      const outDecoder = new StringDecoder("utf8");
      const errDecoder = new StringDecoder("utf8");

      const terminate = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        }, 1500);
      };

      const finish = (
        err: MnemonError | null,
        res?: { stdout: string; stderr: string; exitCode: number | null },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        if (killTimer) clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve(res!);
      };

      const onAbort = () => {
        terminate();
        finish(new MnemonError("mnemon command aborted by caller", "aborted"));
      };

      const collect = (stream: "stdout" | "stderr", chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > maxOutputBytes) {
          terminate();
          finish(
            new MnemonError(
              `mnemon output exceeded safety limit (${maxOutputBytes} bytes)`,
              "output-limit",
            ),
          );
          return;
        }
        if (stream === "stdout") stdout += outDecoder.write(chunk);
        else stderr += errDecoder.write(chunk);
      };

      child.stdout.on("data", (chunk: Buffer) => collect("stdout", chunk));
      child.stderr.on("data", (chunk: Buffer) => collect("stderr", chunk));

      child.once("error", (err) => {
        invalidateBinaryCache();
        finish(
          new MnemonError(
            `Failed to launch mnemon (${invocation.command}): ${err.message}`,
            "launch",
          ),
        );
      });

      child.once("close", (exitCode) => {
        stdout += outDecoder.end();
        stderr += errDecoder.end();
        finish(null, { stdout, stderr, exitCode });
      });

      const deadlineTimer = setTimeout(() => {
        terminate();
        finish(new MnemonError(`mnemon timed out after ${timeoutMs}ms`, "timeout"));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async runJson<T = unknown>(
    subcommand: string,
    flags: readonly string[] = [],
    positionalArgs: readonly string[] = [],
    options: RunCallOptions = {},
  ): Promise<T> {
    if (this.isReadOnly() && !READ_ONLY_SUBCOMMANDS.has(subcommand)) {
      throw new MnemonError(`mnemon ${subcommand} is not allowed in read-only mode`, "validation");
    }
    const dataDir = this.effectiveDataDir();
    const store = this.configuredStore(options.store);
    const argv = [
      "--data-dir",
      dataDir,
      ...(store ? ["--store", store] : []),
      subcommand,
      ...flags,
      ...(positionalArgs.length > 0 ? ["--", ...positionalArgs] : []),
    ];

    return this.withStoreLock(options.store, async () => {
      for (let attempt = 0; ; attempt++) {
        const res = await this.spawnOnce(argv, options);
        if (res.exitCode === 0) {
          const warn = res.stderr.trim();
          if (warn) {
            process.stderr.write(`[mnemon-mcp] ${subcommand} stderr: ${warn}\n`);
          }
          try {
            return JSON.parse(res.stdout) as T;
          } catch {
            throw new MnemonError(
              `mnemon ${subcommand} returned invalid JSON output`,
              "parse",
            );
          }
        }

        const detail = (res.stderr.trim() || res.stdout.trim() || "unknown error").slice(0, 1000);
        const backoffMs = BUSY_BACKOFF_MS[attempt];
        if (backoffMs !== undefined && SQLITE_BUSY_PATTERN.test(detail)) {
          await sleep(backoffMs, options.signal);
          continue;
        }

        throw new MnemonError(
          `mnemon ${subcommand} failed (exit ${String(res.exitCode)}): ${detail}`,
          "cli",
          res.exitCode ?? undefined,
        );
      }
    });
  }
}
