#!/usr/bin/env node
// Runs guard-secrets.mjs through the exact hook command in .claude/settings.json.
// Usage: node .claude/hooks/tests/run.mjs
//
// Each sample in samples.json is fed to the hook on stdin. A sample passes only if
//   - the exit code matches "exit",
//   - an exit-2 sample names the guard it expects in "guard" and the hook reports
//     that guard in the "(guard)" text on stderr, with nothing on stdout,
//   - an exit-0 sample prints exactly "guard-ok" on stdout,
//   - the spawn finished within the timeout with no spawn error.
// A sample's optional "note" documents a known limit and is not checked.
// The run also fails with fewer than MIN_SAMPLES samples or with no exit-0 sample.
//
// "$TMP" in a sample is replaced with a fixture dir (see makeFixtureDir). An input
// of "__RAW__:<text>" is sent as raw stdin text instead of JSON. The hook runs from
// a temp copy of the hooks dir, so hooks.log in the repo is never touched. Two extra
// cases run the hook command against an empty and a missing guard script, which must
// both block. Exits 1 if anything fails.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hooksDir = dirname(here);
const claudeDir = dirname(hooksDir);
const RAW_PREFIX = "__RAW__:";
const SPAWN_TIMEOUT_MS = 10_000;
const MIN_SAMPLES = 60;
const GUARD_TEXT = /Blocked by guard-secrets \(([a-z-]+)\)/;

const loadHookCommand = () => {
  const settings = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"));
  const command = settings?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command;
  if (typeof command !== "string") throw new Error("no PreToolUse hook command in settings.json");
  return command;
};

// Replace "$TMP" in every string of a JSON value.
const substitute = (value, tmp) => {
  if (typeof value === "string") return value.split("$TMP").join(tmp);
  if (Array.isArray(value)) return value.map((v) => substitute(v, tmp));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, tmp)]));
  }
  return value;
};

const toStdin = (input, tmp) => {
  if (typeof input === "string" && input.startsWith(RAW_PREFIX)) {
    return input.slice(RAW_PREFIX.length);
  }
  return JSON.stringify(substitute(input, tmp));
};

const runHook = (command, projectDir, stdin) =>
  spawnSync("bash", ["-c", command], {
    input: stdin,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
  });

// The hook command captures the guard's stdout to compare it with "guard-ok", so
// an allow sample's stdout is read by running the guard script directly.
const runGuardDirect = (projectDir, stdin) =>
  spawnSync("node", [join(projectDir, ".claude", "hooks", "guard-secrets.mjs")], {
    input: stdin,
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
  });

const put =(path, text = "PLACEHOLDER=1\n") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

// Fixture tree under $TMP:
//   .env, prod.env          credential files
//   link-to-env, sub/lnk    symlinks to .env
//   globdir/l               symlink to .env, alone in its directory
//   fake/.ssh               a credential directory
//   dirlink                 symlink to fake/.ssh (the target of new-file does not exist)
//   packages/, src/         source trees with no credential file
const makeFixtureDir = () => {
  const tmp = mkdtempSync(join(tmpdir(), "guard-secrets-"));
  put(join(tmp, ".env"));
  put(join(tmp, "prod.env"));
  put(join(tmp, "fake", ".ssh", "id_rsa"));
  put(join(tmp, "packages", "a.ts"), "export const a = 1;\n");
  put(join(tmp, "src", "a.ts"), "export const a = 1;\n");
  mkdirSync(join(tmp, "sub"));
  mkdirSync(join(tmp, "globdir"));
  symlinkSync(join(tmp, ".env"), join(tmp, "link-to-env"));
  symlinkSync(join(tmp, ".env"), join(tmp, "sub", "lnk"));
  symlinkSync(join(tmp, ".env"), join(tmp, "globdir", "l"));
  symlinkSync(join(tmp, "fake", ".ssh"), join(tmp, "dirlink"));
  return tmp;
};

// A project dir holding a copy of the hooks dir, so the hook writes its log there.
const makeProjectCopy = () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-project-"));
  cpSync(hooksDir, join(dir, ".claude", "hooks"), {
    recursive: true,
    filter: (src) => !src.startsWith(join(hooksDir, "tests")) && !src.endsWith("hooks.log"),
  });
  return dir;
};

// Project dirs for the fail-closed checks: an empty guard script and no script.
const makeBrokenProjects = () => {
  const empty = mkdtempSync(join(tmpdir(), "guard-empty-"));
  mkdirSync(join(empty, ".claude", "hooks"), { recursive: true });
  writeFileSync(join(empty, ".claude", "hooks", "guard-secrets.mjs"), "");
  const missing = mkdtempSync(join(tmpdir(), "guard-missing-"));
  return { empty, missing };
};

// Problems with the sample file itself.
const checkSampleFile = (samples) => {
  const problems = [];
  if (samples.length < MIN_SAMPLES) problems.push(`only ${samples.length} samples, need ${MIN_SAMPLES}`);
  if (!samples.some((s) => s.exit === 0)) problems.push("no exit-0 sample");
  for (const s of samples) {
    if (s.exit === 2 && typeof s.guard !== "string") problems.push(`no guard field: ${s.name}`);
  }
  return problems;
};

// Reasons a result does not match its case. Empty means the case passes.
const judge = (c, r, direct) => {
  if (r.error) return [`spawn error: ${r.error.message}`];
  const reasons = [];
  if (r.status !== c.want) reasons.push(`exit=${r.status} want=${c.want}`);
  if (c.want === 0 && direct?.error) reasons.push(`direct spawn error: ${direct.error.message}`);
  else if (c.want === 0 && direct?.stdout !== "guard-ok\n") {
    reasons.push(`stdout is not guard-ok: ${JSON.stringify(direct?.stdout)}`);
  }
  if (c.want === 2 && r.stdout !== "") reasons.push(`block wrote to stdout: ${JSON.stringify(r.stdout)}`);
  if (c.want === 2 && c.guard) {
    const got = GUARD_TEXT.exec(r.stderr)?.[1] ?? null;
    if (got !== c.guard) reasons.push(`guard=${got} want=${c.guard}`);
  }
  if (c.stderrIncludes && !r.stderr.includes(c.stderrIncludes)) {
    reasons.push(`stderr lacks "${c.stderrIncludes}"`);
  }
  return reasons;
};

const runCases = (cases, command) => {
  let failed = 0;
  for (const c of cases) {
    const r = runHook(command, c.dir, c.stdin);
    const direct = c.want === 0 ? runGuardDirect(c.dir, c.stdin) : null;
    const reasons = judge(c, r, direct);
    if (reasons.length > 0) failed++;
    const status = reasons.length === 0 ? "PASS" : "FAIL";
    console.log(`${status} exit=${r.status} want=${c.want}${c.guard ? ` guard=${c.guard}` : ""} ${c.name}`);
    for (const reason of reasons) console.log(`     ${reason}`);
    if (r.error) console.log(`     r.error: ${r.error}`);
  }
  return failed;
};

const main = () => {
  const command = loadHookCommand();
  const samples = JSON.parse(readFileSync(join(here, "samples.json"), "utf8"));
  const fileProblems = checkSampleFile(samples);
  for (const p of fileProblems) console.log(`FAIL samples.json: ${p}`);
  const tmp = makeFixtureDir();
  const project = makeProjectCopy();
  const broken = makeBrokenProjects();
  const sampleInput = JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo hello" } });
  const hookFailure = "hook missing, failed or silent";
  const cases = [
    ...samples.map((s) => ({
      name: s.name,
      want: s.exit,
      guard: s.guard,
      stdin: toStdin(s.input, tmp),
      dir: project,
    })),
    { name: "empty guard script blocks", want: 2, stdin: sampleInput, dir: broken.empty, stderrIncludes: hookFailure },
    { name: "missing guard script blocks", want: 2, stdin: sampleInput, dir: broken.missing, stderrIncludes: hookFailure },
  ];
  let failed = fileProblems.length;
  try {
    failed += runCases(cases, command);
    // Every guard block must have appended one line to the temp copy's log.
    const log = join(project, ".claude", "hooks", "hooks.log");
    const logged = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
    const blocks = samples.filter((s) => s.exit === 2).length;
    if (logged !== blocks) {
      failed++;
      console.log(`FAIL hooks.log has ${logged} lines, want ${blocks}`);
    }
  } finally {
    for (const d of [tmp, project, broken.empty, broken.missing]) rmSync(d, { recursive: true, force: true });
  }
  console.log(`\n${cases.length - failed} passed, ${failed} failed, ${cases.length} total`);
  process.exit(failed === 0 ? 0 : 1);
};

main();
