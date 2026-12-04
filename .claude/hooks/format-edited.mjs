#!/usr/bin/env node
// PostToolUse hook for Edit, MultiEdit and Write. No dependencies, no jq, Node 22 ESM.
//
// Formats the edited file with the project's prettier when the file is a
// supported type, lives inside the project, and is not on the skip list
// (node_modules, build, dist, generated locales, .env-like files).
//
// Exit 0 always, so this hook never blocks an edit. Every stderr line is a
// diagnostic only: a skipped file, or a prettier failure or timeout with the
// file basename, the exit status and the first line of prettier's stderr.
// File contents and err.message are never printed.
//
// It runs `yarn exec -- prettier`, not `yarn prettier`, because the repo's
// "prettier" script already carries a glob and would format the whole tree.
// It passes `--ignore-path .eslintignore` like that script does, and runs
// with the project root as cwd so the ignore file resolves.
//
// Test seams: FORMAT_HOOK_YARN names the binary, FORMAT_HOOK_TIMEOUT_MS
// sets the prettier timeout.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".json", ".md", ".css", ".scss", ".html", ".yml", ".yaml",
]);
const SKIP_SEGMENTS = new Set(["node_modules", "build", "dist"]);
const LOCALES_DIR = "packages/excalidraw/locales";
const DEFAULT_TIMEOUT_MS = 20000;
const STDERR_LINE_MAX = 200;

function note(msg) {
  process.stderr.write(`format-edited: ${msg}\n`);
}

function readFilePath() {
  const raw = readFileSync(0, "utf8");
  const filePath = JSON.parse(raw)?.tool_input?.file_path;
  return typeof filePath === "string" && filePath !== "" ? filePath : null;
}

// Matches .env, .env.*, .envrc and any name with an "env" dot-segment, such as
// prod.env.json or secrets.env.
function isEnvLike(name) {
  return name === ".envrc" || name.startsWith(".env") || name.split(".").includes("env");
}

// relPath is relative to the project root, with "/" separators.
function isSkipped(relPath) {
  const segments = relPath.split("/");
  if (segments.some((s) => SKIP_SEGMENTS.has(s))) return true;
  if (isEnvLike(segments[segments.length - 1])) return true;
  const inLocales = relPath.startsWith(`${LOCALES_DIR}/`);
  return inLocales && relPath !== `${LOCALES_DIR}/en.json`;
}

// The root is CLAUDE_PROJECT_DIR, or cwd only when cwd holds a package.json.
function findRoot() {
  const fromEnv = process.env.CLAUDE_PROJECT_DIR;
  if (fromEnv) return fromEnv;
  const cwd = process.cwd();
  return existsSync(path.join(cwd, "package.json")) ? cwd : null;
}

// Returns the real path to format, or null when the file is out of scope.
// Every check runs on the real path, so a link name cannot change the verdict.
function resolveTarget(filePath, root) {
  const abs = path.resolve(root, filePath);
  if (!existsSync(abs)) return null;
  const real = realpathSync(abs);
  if (!statSync(real).isFile()) return null;
  if (!EXTENSIONS.has(path.extname(real).toLowerCase())) return null;
  const rel = path.relative(realpathSync(root), real);
  const outside = rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
  if (rel === "" || outside) {
    note("skipped (outside project root)");
    return null;
  }
  return isSkipped(rel.split(path.sep).join("/")) ? null : real;
}

function runPrettier(target, root) {
  const timeout = Number(process.env.FORMAT_HOOK_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const res = spawnSync(
    process.env.FORMAT_HOOK_YARN || "yarn",
    ["exec", "--", "prettier", "--write", "--ignore-path", ".eslintignore", target],
    { cwd: root, timeout, killSignal: "SIGKILL", stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
  );
  if (res.status === 0) return;
  const name = path.basename(target);
  if (res.error?.code === "ETIMEDOUT") {
    note(`prettier failed for ${name} (timed out)`);
    return;
  }
  if (res.error) {
    note(`prettier failed for ${name} (${res.error.code ?? res.error.name})`);
    return;
  }
  const first = String(res.stderr ?? "").split("\n")[0].trim().slice(0, STDERR_LINE_MAX);
  const detail = first === "" ? "" : `: ${first}`;
  note(`prettier failed for ${name} (exit ${res.status ?? res.signal})${detail}`);
}

function main() {
  const filePath = readFilePath();
  if (filePath === null) return;
  const root = findRoot();
  if (root === null) {
    note("skipped (no project root)");
    return;
  }
  const target = resolveTarget(filePath, root);
  if (target !== null) runPrettier(target, root);
}

try {
  main();
} catch (err) {
  // Never block an edit. The code or name carries no input or file content.
  note(`skipped (${err.code ?? err.name})`);
}
process.exit(0);
