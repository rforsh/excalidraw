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

// Commands that print, copy or load a file. A .env path as an argument to any
// of these is a read. "." is the POSIX spelling of `source`.
const FILE_READERS = new Set([
  "cat", "less", "more", "head", "tail", "bat", "nl", "strings", "od", "xxd",
  "hexdump", "grep", "egrep", "rg", "awk", "sed", "sort", "uniq", "cut",
  "base64", "source", ".", "cp", "mv", "tac", "diff",
]);

// .env or .env.<anything>, as the last segment of a path.
const ENV_FILE = /(^|[\\/])\.env(\.[^\\/\s]*)?$/;
// ~/.ssh written any way a shell would expand it, or as an absolute home path.
const SSH_IN_COMMAND =
  /(~|\$HOME|\$\{HOME\}|[\\/](Users|home)[\\/][^\\/\s]+|[\\/]root)[\\/]\.ssh([\\/\s"']|$)/;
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
  const abs = toSlashes(resolve(expanded));
  return abs === sshDir || abs.startsWith(`${sshDir}/`);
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
  for (const segment of splitCommands(cmd)) {
    const [name = "", ...args] = commandWords(segment);
    // A < redirect reads the file whatever the command is.
    const redirectsEnv = /<\s*\S*\.env(\.\S*)?(\s|$)/.test(segment);
    if (redirectsEnv || (FILE_READERS.has(name) && args.some(isEnvFile))) {
      block("Bash", "env-file", "reading .env files is not allowed.");
    }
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

let payload;
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
} catch {
  // Fail closed: a guard that can't read its input must not wave the call through.
  block("unknown", "bad-input", "could not parse the hook input as JSON.");
}

if (payload.tool_name === "Read") checkRead(payload.tool_input);
if (payload.tool_name === "Bash") checkBash(payload.tool_input);
process.exit(0);
