import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

const MNEMON_NPM_PACKAGE = "@mnemon-dev/mnemon";
const CACHE_TTL_MS = 10_000;

export interface ResolveBinaryOptions {
  cliPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  home?: string;
}

export interface ResolvedInvocation {
  command: string;
  prefixArgs: string[];
  isNativeBinary: boolean;
}

interface CacheEntry {
  invocation: ResolvedInvocation;
  expiresAt: number;
}

let cachedEntry: { key: string; value: CacheEntry } | undefined;

export function invalidateBinaryCache(): void {
  cachedEntry = undefined;
}

function getEnv(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") {
    return env[name];
  }
  const match = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return match ? env[match] : undefined;
}

export function expandHomePath(input: string, home = homedir(), platform = process.platform): string {
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return pathImpl.join(home, input.slice(2));
  }
  return input;
}

function readJson(filePath: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isRegularExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    accessSync(filePath, platform === "win32" ? constants.F_OK : constants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function verifiedNpmLauncher(candidatePath: string): string | undefined {
  try {
    const realCandidate = realpathSync(candidatePath);
    const packageRoot = path.dirname(path.dirname(realCandidate));
    const pkg = readJson(path.join(packageRoot, "package.json"));
    if (!pkg || pkg.name !== MNEMON_NPM_PACKAGE) return undefined;
    const binField = pkg.bin;
    const binRel =
      typeof binField === "string"
        ? binField
        : typeof binField === "object" && binField !== null && "mnemon" in binField
          ? (binField as Record<string, unknown>).mnemon
          : undefined;
    if (typeof binRel !== "string" || binRel.replace(/^\.\//, "") !== "bin/mnemon.js") {
      return undefined;
    }
    const expectedLauncher = realpathSync(path.join(packageRoot, "bin", "mnemon.js"));
    return realCandidate === expectedLauncher ? realCandidate : undefined;
  } catch {
    return undefined;
  }
}

function unwrapCmdShim(cmdPath: string): string | undefined {
  if (!/\.cmd$/i.test(cmdPath)) return undefined;
  try {
    const content = readFileSync(cmdPath, "utf8").replaceAll("\\", "/");
    const found = new Set<string>();
    for (const match of content.matchAll(/"([^"\r\n]+)"/g)) {
      let target = match[1];
      if (!target || !target.endsWith("/bin/mnemon.js")) continue;
      if (/^%(?:dp0%|~dp0)\//i.test(target)) {
        target = target.replace(/^%(?:dp0%|~dp0)\//i, "");
      } else if (!path.isAbsolute(target)) {
        continue;
      }
      if (target.includes("%")) continue;
      const resolved = path.resolve(path.dirname(cmdPath), target);
      const verified = verifiedNpmLauncher(resolved);
      if (verified) found.add(verified);
    }
    return found.size === 1 ? [...found][0] : undefined;
  } catch {
    return undefined;
  }
}

function resolveNativeFromLauncher(
  launcherPath: string,
  platform: NodeJS.Platform,
  arch: string,
): string | undefined {
  const packageRoot = path.dirname(path.dirname(launcherPath));
  const pkg = readJson(path.join(packageRoot, "package.json"));
  const pkgVersion = typeof pkg?.version === "string" ? pkg.version : undefined;
  if (!pkgVersion) return undefined;

  const targetId = `${platform}-${arch}`;
  const alias = `${MNEMON_NPM_PACKAGE}-${targetId}`;
  const expectedVersion = `${pkgVersion}-${targetId}`;
  const binaryName = platform === "win32" ? "mnemon.exe" : "mnemon";

  const candidatePkgJsonPaths: string[] = [
    path.join(packageRoot, "node_modules", ...alias.split("/"), "package.json"),
    path.join(path.dirname(packageRoot), path.basename(alias), "package.json"),
  ];
  try {
    const reqPaths = createRequire(launcherPath).resolve.paths(alias) ?? [];
    for (const base of reqPaths) {
      candidatePkgJsonPaths.push(path.join(base, ...alias.split("/"), "package.json"));
    }
  } catch {
    // Ignore resolution errors and check gathered candidates.
  }

  for (const pkgJsonPath of candidatePkgJsonPaths) {
    if (!existsSync(pkgJsonPath)) continue;
    const nativePkg = readJson(pkgJsonPath);
    if (nativePkg?.name !== MNEMON_NPM_PACKAGE || nativePkg.version !== expectedVersion) {
      continue;
    }
    const binPath = path.join(path.dirname(pkgJsonPath), "bin", binaryName);
    if (isRegularExecutable(binPath, platform)) {
      return binPath;
    }
  }
  return undefined;
}

function toInvocation(
  candidate: string,
  platform: NodeJS.Platform,
  arch: string,
): ResolvedInvocation | undefined {
  const launcher = verifiedNpmLauncher(candidate) ?? unwrapCmdShim(candidate);
  if (launcher) {
    const nativeBin = resolveNativeFromLauncher(launcher, platform, arch);
    if (nativeBin) {
      return { command: nativeBin, prefixArgs: [], isNativeBinary: true };
    }
    return { command: process.execPath, prefixArgs: [launcher], isNativeBinary: false };
  }

  if (platform === "win32") {
    const ext = path.win32.extname(candidate).toLowerCase();
    if (ext !== ".exe") return undefined;
  }
  if (isRegularExecutable(candidate, platform)) {
    return { command: candidate, prefixArgs: [], isNativeBinary: true };
  }
  return undefined;
}

function commonFallbackCandidates(
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
): string[] {
  if (platform !== "win32") {
    return [
      path.posix.join(home, ".local", "bin", "mnemon"),
      "/opt/homebrew/bin/mnemon",
      "/usr/local/bin/mnemon",
      "/usr/bin/mnemon",
    ];
  }

  const cleanDir = (name: string): string | undefined => {
    const raw = getEnv(env, name, "win32")?.trim().replace(/^"(.*)"$/, "$1");
    return raw && path.win32.isAbsolute(raw) ? raw : undefined;
  };

  const roaming = cleanDir("APPDATA") ?? path.win32.join(home, "AppData", "Roaming");
  const local = cleanDir("LOCALAPPDATA") ?? path.win32.join(home, "AppData", "Local");
  const pnpmHome = cleanDir("PNPM_HOME");
  const goBin = cleanDir("GOBIN");
  const goPath = cleanDir("GOPATH")?.split(path.win32.delimiter)[0] ?? path.win32.join(home, "go");
  const programFiles = cleanDir("ProgramFiles");

  const candidates: string[] = [
    path.win32.join(roaming, "npm", "node_modules", "@mnemon-dev", "mnemon", "bin", "mnemon.js"),
    path.win32.join(roaming, "npm", "mnemon.cmd"),
    path.win32.join(roaming, "npm", "mnemon.exe"),
  ];

  for (const dir of [pnpmHome, pnpmHome ? path.win32.join(pnpmHome, "bin") : undefined, path.win32.join(local, "pnpm")]) {
    if (dir) {
      candidates.push(path.win32.join(dir, "mnemon.exe"), path.win32.join(dir, "mnemon.cmd"));
    }
  }
  if (goBin) candidates.push(path.win32.join(goBin, "mnemon.exe"));
  candidates.push(path.win32.join(goPath, "bin", "mnemon.exe"));
  candidates.push(path.win32.join(local, "Programs", "mnemon", "mnemon.exe"));
  if (programFiles) candidates.push(path.win32.join(programFiles, "mnemon", "mnemon.exe"));

  return [...new Set(candidates)];
}

export function resolveMnemonBinary(options: ResolveBinaryOptions = {}): ResolvedInvocation {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const explicit = (options.cliPath ?? getEnv(env, "MNEMON_CLI_PATH", platform))?.trim();
  const pathVar = getEnv(env, "PATH", platform) ?? "";

  const cacheKey = `${platform}|${arch}|${home}|${explicit ?? ""}|${pathVar}`;
  const now = Date.now();
  if (
    cachedEntry &&
    cachedEntry.key === cacheKey &&
    now < cachedEntry.value.expiresAt &&
    isRegularExecutable(cachedEntry.value.invocation.command, platform)
  ) {
    return cachedEntry.value.invocation;
  }

  const save = (invocation: ResolvedInvocation): ResolvedInvocation => {
    cachedEntry = {
      key: cacheKey,
      value: { invocation, expiresAt: now + CACHE_TTL_MS },
    };
    return invocation;
  };

  if (explicit) {
    const expanded = expandHomePath(explicit, home, platform);
    const direct = toInvocation(expanded, platform, arch);
    if (direct) return save(direct);
    throw new Error(
      `Configured mnemon executable is invalid or missing: ${expanded}. Check MNEMON_CLI_PATH.`,
    );
  }

  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const pathDirs = pathVar
    .split(pathImpl.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  const searchNames = platform === "win32" ? ["mnemon.exe", "mnemon.cmd"] : ["mnemon"];

  for (const dir of pathDirs) {
    for (const name of searchNames) {
      const resolved = toInvocation(pathImpl.join(dir, name), platform, arch);
      if (resolved) return save(resolved);
    }
  }

  for (const candidate of commonFallbackCandidates(env, home, platform)) {
    const resolved = toInvocation(candidate, platform, arch);
    if (resolved) return save(resolved);
  }

  throw new Error(
    "Could not find the 'mnemon' executable. Install it with 'npm install -g @mnemon-dev/mnemon' or set MNEMON_CLI_PATH.",
  );
}
