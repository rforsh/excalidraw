#!/usr/bin/env node
// Runner for format-edited.mjs. Node 22 ESM, no dependencies.
// Usage: node format-check.mjs [repoRoot]
//
// Most cases use a fake yarn: an executable shell script that appends its argv
// to a marker file and then exits 0, sleeps, or exits 2 with a stderr line,
// by env var. A case that must be skipped asserts the marker stays empty, so
// no assertion passes because the hook did nothing. A case that must run
// asserts the target path is the last stub argument.
// The one real-prettier case runs only when repoRoot is given. It symlinks that
// repo's node_modules into a temp project, and without the argument it prints
// SKIPPED. Prints PASS or FAIL per assertion and exits 1 on any FAIL.
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "format-edited.mjs");
const STUB_SRC = `#!/bin/sh
printf '%s\\n' "$*" >> "$STUB_MARKER"
case "$STUB_MODE" in
  sleep) exec sleep 5 ;;
  fail) echo "bad.ts: SyntaxError: Unexpected token (3:1)" >&2; echo "second line" >&2; exit 2 ;;
esac
exit 0
`;
const BAD_JSON = '{ "a":1,\n"b" : [1,2,   3] }';
const PRETTY_JSON = '{ "a": 1, "b": [1, 2, 3] }\n';
let failures = 0;

function report(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ` (${detail})`}`);
}

const tmp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

function write(file, body = "x\n") {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}

const payload = (file) => JSON.stringify({ tool_name: "Write", tool_input: { file_path: file } });

// Runs the hook once. Returns the process result and the stub's argv lines.
function runHook(ctx, stdin, extraEnv = {}) {
  rmSync(ctx.marker, { force: true });
  const env = {
    ...process.env,
    FORMAT_HOOK_YARN: ctx.stub,
    CLAUDE_PROJECT_DIR: ctx.root,
    STUB_MARKER: ctx.marker,
    ...extraEnv,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const started = Date.now();
  const r = spawnSync("node", [HOOK], { input: stdin, cwd: ctx.root, env, encoding: "utf8", timeout: 60000 });
  const calls = existsSync(ctx.marker) ? readFileSync(ctx.marker, "utf8").split("\n").filter(Boolean) : [];
  return { r, calls, ms: Date.now() - started };
}

function expectPassed(ctx, name, file) {
  const { r, calls } = runHook(ctx, payload(file));
  const last = calls.length === 1 ? calls[0].split(" ").pop() : null;
  report(`${name} is passed to prettier`, last === file && r.status === 0 && r.stderr === "",
    `calls ${JSON.stringify(calls)}, stderr ${JSON.stringify(r.stderr)}`);
  if (calls.length === 1) {
    report(`${name} call carries --ignore-path .eslintignore`, calls[0].includes("--write --ignore-path .eslintignore "));
  }
}

function expectSkipped(ctx, name, file, stderr = "") {
  const { r, calls } = runHook(ctx, payload(file));
  report(`${name} is skipped`, calls.length === 0 && r.status === 0 && r.stderr === stderr,
    `calls ${JSON.stringify(calls)}, status ${r.status}, stderr ${JSON.stringify(r.stderr)}`);
}

function expectNoCall(ctx, name, stdin, stderr) {
  const { r, calls } = runHook(ctx, stdin);
  report(name, calls.length === 0 && r.status === 0 && r.stderr === stderr,
    `calls ${JSON.stringify(calls)}, status ${r.status}, stderr ${JSON.stringify(r.stderr)}`);
}

function stubCases(ctx) {
  const root = ctx.root;
  for (const rel of ["a.json", "src/a.ts", "docs/a.md", "ci/a.yml", "packages/excalidraw/locales/en.json"]) {
    expectPassed(ctx, rel, write(join(root, rel)));
  }
  for (const rel of [
    "build/x.json", "dist/x.json", "node_modules/x.json", ".env.json", "prod.env.json",
    "packages/excalidraw/locales/de.json", "x.txt",
  ]) {
    expectSkipped(ctx, rel, write(join(root, rel)));
  }

  const outside = write(join(tmp("format-outside-"), "x.json"));
  expectSkipped(ctx, "file outside the root", outside, "format-edited: skipped (outside project root)\n");

  const linkOut = join(root, "link-out.json");
  symlinkSync(outside, linkOut);
  expectSkipped(ctx, "symlink inside the root pointing outside", linkOut, "format-edited: skipped (outside project root)\n");

  const linkEnv = join(root, "config.json");
  symlinkSync(join(root, ".env.json"), linkEnv);
  expectSkipped(ctx, "config.json symlinked to .env.json", linkEnv);

  // The extension is judged on the real path: a .json link to a .txt target is out.
  const linkTxt = join(root, "looks.json");
  symlinkSync(join(root, "x.txt"), linkTxt);
  expectSkipped(ctx, "looks.json symlinked to x.txt", linkTxt);

  const fail = runHook(ctx, payload(join(root, "a.json")), { STUB_MODE: "fail" });
  const failLines = fail.r.stderr.split("\n").filter(Boolean);
  report("nonzero stub exit writes one prettier failed line and exits 0",
    fail.r.status === 0 && failLines.length === 1 &&
      failLines[0] === "format-edited: prettier failed for a.json (exit 2): bad.ts: SyntaxError: Unexpected token (3:1)",
    JSON.stringify(fail.r.stderr));

  const slow = runHook(ctx, payload(join(root, "a.json")), { STUB_MODE: "sleep", FORMAT_HOOK_TIMEOUT_MS: "300" });
  report("sleeping stub gives a timed out line and exits 0",
    slow.r.status === 0 && slow.r.stderr === "format-edited: prettier failed for a.json (timed out)\n",
    JSON.stringify(slow.r.stderr));
  report("timeout case finishes under 3 seconds", slow.ms < 3000, `${slow.ms} ms`);

  expectNoCall(ctx, "bad JSON on stdin exits 0 with a skip line", "not json {{{", "format-edited: skipped (SyntaxError)\n");
  expectNoCall(ctx, "empty file_path exits 0 silently", payload(""), "");
  expectNoCall(ctx, "non-string file_path exits 0 silently", payload(42), "");
  expectNoCall(ctx, "missing tool_input exits 0 silently", JSON.stringify({ tool_name: "Write" }), "");
  expectSkipped(ctx, "missing file", join(root, "nope.json"));

  // No CLAUDE_PROJECT_DIR and a cwd without package.json: no root, so skip.
  const bare = tmp("format-bare-");
  const noRoot = spawnSync("node", [HOOK], {
    input: payload(join(root, "a.json")), cwd: bare, encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: "", FORMAT_HOOK_YARN: ctx.stub, STUB_MARKER: ctx.marker },
  });
  report("no CLAUDE_PROJECT_DIR and no package.json in cwd skips",
    noRoot.status === 0 && noRoot.stderr === "format-edited: skipped (no project root)\n", JSON.stringify(noRoot.stderr));
  rmSync(bare, { recursive: true, force: true });
}

// Real yarn and prettier in a temp project that borrows the repo's node_modules.
function realPrettierCase(repoRoot) {
  const dir = tmp("format-real-");
  try {
    const repoPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    write(join(dir, "package.json"), JSON.stringify({ name: "format-check-tmp", private: true, prettier: repoPkg.prettier }));
    symlinkSync(join(repoRoot, "node_modules"), join(dir, "node_modules"), "dir");
    const bad = write(join(dir, "bad.json"), BAD_JSON);
    const r = spawnSync("node", [HOOK], {
      input: payload(bad), cwd: dir, encoding: "utf8", timeout: 60000,
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, FORMAT_HOOK_YARN: "" },
    });
    const got = readFileSync(bad, "utf8");
    report("real prettier rewrites bad.json with empty stderr",
      got === PRETTY_JSON && r.status === 0 && r.stderr === "", `${JSON.stringify(got)} stderr ${JSON.stringify(r.stderr)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const repoArg = process.argv[2] ? resolve(process.argv[2]) : null;
  const root = tmp("format-check-");
  const bin = tmp("format-stub-");
  try {
    write(join(root, "package.json"), '{"name":"t"}');
    const stub = join(bin, "yarn");
    write(stub, STUB_SRC);
    chmodSync(stub, 0o755);
    stubCases({ root, stub, marker: join(bin, "marker.txt") });
    if (repoArg) realPrettierCase(repoArg);
    else console.log("SKIPPED real prettier rewrite: no repo root argument");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
  process.exit(failures > 0 ? 1 : 0);
}

main();
