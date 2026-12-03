#!/usr/bin/env node
// PreToolUse guard for the Read and Bash tools. No dependencies, no jq, so it
// runs anywhere Node runs (Mac, Linux, Windows).
//
// Reads the hook JSON on stdin. To block a call it exits 2 with a one-line
// reason on stderr, and appends "time<TAB>tool<TAB>guard" to hooks.log beside
// this script. It never logs the command or the path, so a secret can't leak
// into the log.
import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOG_FILE = join(dirname(fileURLToPath(import.meta.url)), "hooks.log");

// .env or .env.<anything>, as the last segment of a path. Case-insensitive,
// because macOS and Windows file systems are: .ENV opens the same file.
const ENV_FILE = /(^|[\\/])\.env(\.[^\\/\s]*)?$/i;
// A Bash command that names a .env file anywhere is blocked, whatever the
// command word is. A list of "reader" commands missed bash -c, /bin/cat,
// python and git show (security-reviewer, step 5). `process.env` and
// `.envrc` do not match.
const ENV_IN_COMMAND = /(^|[^\w.-])\.env(\.[\w.-]*)?(?!\w)/i;
// Any .ssh path segment in a Bash command: ~/.ssh, $HOME/.ssh, or `cd ~` then .ssh/.
const SSH_IN_COMMAND = /(^|[^\w.-])\.ssh([\\/\s"']|$)/i;
// $FOO_KEY, ${FOO_TOKEN}, $BAR_SECRET
const SECRET_VAR = /\$\{?[A-Za-z_][A-Za-z0-9_]*_(KEY|TOKEN|SECRET)\b/i;

const block = (tool, guard, reason) => {
  try {
    appendFileSync(LOG_FILE, `${new Date().toISOString()}\t${tool}\t${guard}\n`);
  } catch (err) {
    // The block still stands if the log is not writable. Say so, don't hide it.
    process.stderr.write(`guard-secrets: could not write hooks.log (${err.code}). `);
  }
  process.stderr.write(`Blocked by guard-secrets (${guard}): ${reason}\n`);
  process.exit(2);
};

const stripQuotes = (word) => word.replace(/^["']|["']$/g, "");
const toSlashes = (p) => p.replace(/\\/g, "/");

const isEnvFile = (p) => ENV_FILE.test(toSlashes(stripQuotes(p)));

const isUnderSsh = (p) => {
  const raw = toSlashes(stripQuotes(p));
  const expanded = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  const sshDir = toSlashes(join(homedir(), ".ssh"));
  // Lower-case both sides: ~/.SSH is the same folder on macOS and Windows.
  const abs = toSlashes(resolve(expanded)).toLowerCase();
  const dir = sshDir.toLowerCase();
  return abs === dir || abs.startsWith(`${dir}/`);
};

// Split a shell line into simple commands on ; && || | newlines, $( and
// backticks. Not a full shell parser: the point is to find each command word.
const splitCommands = (cmd) =>
  cmd
    .split(/;|&&|\|\||\||\n|`|\$\(/)
    .map((s) => s.trim())
    .filter(Boolean);

// Drop leading VAR=value assignments and wrappers that run the next word.
const commandWords = (segment) => {
  const words = segment.split(/\s+/);
  let i = 0;
  while (
    i < words.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) ||
      ["sudo", "command", "exec", "nohup", "time"].includes(words[i]))
  ) {
    i++;
  }
  return words.slice(i);
};

const checkRead = (input) => {
  const filePath = String(input?.file_path ?? "");
  if (isEnvFile(filePath)) {
    block("Read", "env-file", "reading .env files is not allowed.");
  }
  if (isUnderSsh(filePath)) {
    block("Read", "ssh-key", "reading files under ~/.ssh is not allowed.");
  }
};

const checkBash = (input) => {
  const cmd = String(input?.command ?? "");
  if (SSH_IN_COMMAND.test(cmd)) {
    block("Bash", "ssh-key", "commands that touch ~/.ssh are not allowed.");
  }
  if (ENV_IN_COMMAND.test(cmd)) {
    block("Bash", "env-file", "commands that name a .env file are not allowed.");
  }
  for (const segment of splitCommands(cmd)) {
    const [name = "", ...args] = commandWords(segment);
    // `env` with no command after it prints the environment; `env X=1 cmd` runs cmd.
    const envDump =
      name === "env" && args.every((a) => a.startsWith("-") || a.includes("="));
    if (name === "printenv" || envDump) {
      block("Bash", "env-dump", "printing the environment is not allowed.");
    }
    if ((name === "echo" || name === "printf") && SECRET_VAR.test(segment)) {
      block("Bash", "env-dump", "echoing a *_KEY, *_TOKEN or *_SECRET variable is not allowed.");
    }
  }
};

// Fail closed: any exit code but 2 lets the call through, so a guard that
// throws (bad JSON, a null payload) must block instead of crashing.
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (typeof payload?.tool_name !== "string") throw new TypeError("no tool_name");
  if (payload.tool_name === "Read") checkRead(payload.tool_input);
  if (payload.tool_name === "Bash") checkBash(payload.tool_input);
} catch (err) {
  block("unknown", "bad-input", `could not check the call (${err.name}).`);
}
process.exit(0);
