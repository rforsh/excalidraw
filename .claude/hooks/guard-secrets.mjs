#!/usr/bin/env node
// PreToolUse guard for Read, Grep, Glob, Edit, MultiEdit, Write, NotebookEdit and Bash.
// No dependencies, no jq, Node 22 ESM.
//
// This is a best-effort pattern check, not a sandbox. Variable indirection,
// encoded commands and scripts that build a path at run time can get past it.
// The complete answer is OS file permissions or a sandbox.
//
// Protocol (the settings.json hook command relies on it):
//   allow: print exactly "guard-ok" to stdout, exit 0.
//   block: print nothing to stdout, one reason line on stderr, exit 2.
//   Any exception blocks (fail closed). A covered tool whose input is missing
//   a required field, or has a field of the wrong type, throws.
// A block appends "time<TAB>tool<TAB>guard" to hooks.log beside this script.
// It never logs the command or the path, so a secret can't leak into the log.
import {
  appendFileSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOG_FILE = join(dirname(fileURLToPath(import.meta.url)), "hooks.log");
const LOG_MAX_BYTES = 64 * 1024;
const LOG_KEEP_LINES = 100;
const MAX_TOKENS = 2000;
const MAX_SEGMENTS = 500;
const MAX_CWDS = 64;
const MAX_SHELL_DEPTH = 3;
const MAX_REALPATH_STEPS = 256;
const WALK_BUDGET = 20000;
const WALK_DEPTH = 8;
const HOME = homedir();

// Fields every call to a covered tool must carry, as strings. A tool that is
// not a key here is not covered and passes.
const REQUIRED_FIELDS = {
  Read: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  Write: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Grep: ["pattern"],
  Glob: ["pattern"],
  Bash: ["command"],
};

// Path fields to check per file tool. Optional ones must be strings if present.
const PATH_FIELDS = {
  Read: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  Write: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Grep: ["path", "glob"],
  Glob: ["pattern", "path"],
};

// Credential directories, matched as any path segment (lower case). Every file
// under one is sensitive, so key material such as *.pem and *.key is covered
// there without a name-only rule that would flag ordinary source files.
const SENSITIVE_DIRS = [".ssh", ".aws", ".gnupg", ".docker", ".kube"];
// Directories under ".config" that hold credentials.
const SENSITIVE_CONFIG_SUBDIRS = ["gh", "hopx"];
// Credential files, matched as the last path segment (lower case):
// .env, .env.*, .env-*, .envrc, .netrc, .npmrc, .pgpass, .pypirc, .git-credentials.
const SENSITIVE_FILE =
  /^(\.env([.-].*)?|\.envrc|\.netrc|\.npmrc|\.pgpass|\.pypirc|\.git-credentials)$/;
// *.env (prod.env) is a credential file too, but "import.meta.env" and
// "process.env" are code. Bash tokens get this rule only when they look like a
// file: they contain a slash or exist on disk.
const ENV_SUFFIX_FILE = /^.+\.env$/;
// Names a glob such as `.e*` or `**/.env*` is tested against when the real
// directory can't be listed.
const SENSITIVE_NAMES = [
  ...SENSITIVE_DIRS,
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".env.test",
  ".env-prod",
  "prod.env",
  ".envrc",
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".pypirc",
  ".git-credentials",
];
// A command line that names a credential path anywhere, in any position.
// `process.env` does not match: a word character precedes ".env".
const SENSITIVE_TEXT =
  /(?<![\w.-])(\.env(rc)?(?!\w)|\.(netrc|npmrc|pgpass|pypirc|git-credentials|ssh|aws|gnupg|docker|kube)(?![\w-]))/i;
const CONFIG_TEXT = /(?<![\w.-])\.config[/\\](gh|hopx)(?![\w-])/i;

// $FOO_KEY, ${FOO_TOKEN}, $BAR_SECRET, $X_PASSWORD, $X_PASSWD, $X_CREDENTIALS.
const SECRET_VAR_SUFFIX =
  /\$\{?[A-Za-z0-9_]*_(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS)(?![A-Za-z0-9_])/i;
const SECRET_VAR_BARE = /\$\{?(API_KEY|TOKEN|SECRET|PASSWORD)(?![A-Za-z0-9_])/i;
// ${!prefix*} and ${!name} read variables by computed name.
const INDIRECT_VAR = /\$\{!/;

// Commands that run another command. Each lists the options that take a value.
const WRAPPER_VALUE_FLAGS = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-r", "-t"],
  env: ["-u", "-C"],
  nice: ["-n"],
  timeout: ["-s", "-k"],
  xargs: ["-n", "-I", "-L", "-P", "-d", "-E", "-s", "-a"],
  watch: ["-n"],
  stdbuf: ["-i", "-o", "-e"],
  ionice: ["-c", "-n", "-t", "-p"],
  command: [],
  exec: [],
  nohup: [],
  time: [],
};
// Wrappers that take a positional argument before the command.
const WRAPPER_POSITIONALS = { timeout: 1 };
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "eval"]);
const INTERPRETER = /^(node|nodejs|python[\d.]*|ruby|perl|deno|bun|php|g?awk|mawk|nawk)$/;
const ENV_TEXT = /process\.env|os\.environ|\bENV\[|%ENV|Deno\.env|getenv\(|\bENVIRON\b/;
const PROC_ENVIRON = /\/proc\/\S*environ/;
const GLOB_CHARS = /[*?[]/;
const CD_COMMANDS = new Set(["cd", "pushd"]);
const PS_VALUE_FLAGS = new Set(["-u", "-U", "-p", "-C", "-o", "-t", "-g", "-G", "-s", "-q"]);

// Recursive search. rg, ag and git grep recurse without a flag.
const GREP_FAMILY = new Set(["grep", "egrep", "fgrep", "rg", "ag"]);
const ALWAYS_RECURSIVE = new Set(["rg", "ag"]);
const SEARCH_VALUE_FLAGS = new Set([
  "-A", "-B", "-C", "-m", "-g", "-t", "-T", "-j", "-M", "-d", "-D", "-f", "-e",
  "--glob", "--include", "--exclude", "--exclude-dir", "--max-count", "--file", "--regexp",
]);
const SEARCH_PATTERN_FLAGS = new Set(["-e", "-f", "--regexp", "--file"]);
const GIT_VALUE_FLAGS = new Set(["-C", "-c"]);
const SKIP_DIRS = new Set(["node_modules", ".git"]);
// An argument that excludes env files from a search: --exclude=.env*,
// -g '!.env*', --glob '!.env*' or a git pathspec ':!.env*'.
const EXCLUDE_ARG =
  /--exclude=['"]?\.env\*['"]?|(?:^|\s)(?:-g|--glob)[\s=]+['"]?!\.env\*['"]?|['"]?:!\.env\*['"]?/;

// Writes to the hook or the settings that arm it.
const PROTECTED_PATH = /\.claude[/\\](hooks|settings)/i;
const REDIRECT_TO_PROTECTED = />>?\s*\S*\.claude[/\\](hooks|settings)/i;
const WRITE_COMMANDS = new Set(["tee", "mv", "cp", "rm", "truncate", "dd", "install", "ln"]);

// ---- logging ---------------------------------------------------------------

const symlinkError = () => Object.assign(new Error("hooks.log is a symlink"), { code: "SYMLINK" });

// lstat the log. null when it does not exist yet. A symlink is never followed.
const statLog = () => {
  try {
    const st = lstatSync(LOG_FILE);
    if (st.isSymbolicLink()) throw symlinkError();
    return st;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
};

const appendLog = (tool, guard) => {
  statLog();
  appendFileSync(LOG_FILE, `${new Date().toISOString()}\t${tool}\t${guard}\n`);
};

// Keep the newest lines. Write a temp file and rename it over the log so a
// reader never sees a half-written log.
const trimLog = () => {
  const st = statLog();
  if (!st || st.size <= LOG_MAX_BYTES) return;
  const lines = readFileSync(LOG_FILE, "utf8").split("\n").filter(Boolean);
  const tmp = `${LOG_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, `${lines.slice(-LOG_KEEP_LINES).join("\n")}\n`);
  renameSync(tmp, LOG_FILE);
};

// The block stands if the log is not writable. Say so, don't hide it.
const attempt = (what, fn) => {
  try {
    fn();
  } catch (err) {
    process.stderr.write(`guard-secrets: could not ${what} hooks.log (${err.code ?? err.name}). `);
  }
};

const block = (tool, guard, reason) => {
  attempt("write", () => appendLog(tool, guard));
  attempt("trim", trimLog);
  process.stderr.write(`\nBlocked by guard-secrets (${guard}): ${reason}\n`);
  process.exit(2);
};

// ---- paths -----------------------------------------------------------------

const expandHome = (s) =>
  s
    .replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => HOME)
    .replace(/(^|[\s=:;|&(<>"'`])~(?=[/\\]|$|[\s;|&)<>"'`])/g, (_m, pre) => pre + HOME);

// Lower-case: .ENV and ~/.SSH are the same files on macOS and Windows.
const slashes = (p) => p.replace(/\\/g, "/").toLowerCase();

const inSensitiveDir = (segs) =>
  segs.some(
    (s, i) =>
      SENSITIVE_DIRS.includes(s) ||
      (s === ".config" && SENSITIVE_CONFIG_SUBDIRS.includes(segs[i + 1])),
  );

// suffixOk: also apply the *.env file-name rule to the last segment.
const isSensitivePath = (p, suffixOk = true) => {
  const segs = slashes(p).split("/").filter(Boolean);
  if (inSensitiveDir(segs)) return true;
  const last = segs.at(-1) ?? "";
  return SENSITIVE_FILE.test(last) || (suffixOk && ENV_SUFFIX_FILE.test(last));
};

// Run a filesystem call. Codes in `ignore` mean "can't tell", which falls back
// to the lexical check. Any other error propagates and blocks (fail closed).
const tryFs = (fn, fallback) => {
  const ignore = ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "EACCES"];
  try {
    return fn();
  } catch (err) {
    if (ignore.includes(err.code)) return fallback;
    throw err;
  }
};

// realpath that also works for a path that does not exist yet. A write to
// dirlink/new-file, where dirlink points into ~/.ssh, resolves the deepest
// existing ancestor and re-appends the missing tail.
const realpathDeep = (abs) => {
  const tail = [];
  let cur = abs;
  for (let i = 0; i < MAX_REALPATH_STEPS; i++) {
    try {
      return join(realpathSync(cur), ...tail.reverse());
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENOTDIR") {
        if (["ENAMETOOLONG", "EACCES"].includes(err.code)) return abs;
        throw err;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) return abs;
    tail.push(basename(cur));
    cur = parent;
  }
  throw new RangeError("path is too deep to resolve");
};

// True if the path, or the file a symlink points at, is sensitive.
const resolvesToSensitive = (p, cwd, suffixOk) => {
  const abs = resolve(cwd, p);
  if (isSensitivePath(abs, suffixOk)) return true;
  return isSensitivePath(realpathDeep(abs), suffixOk);
};

// ---- globs -----------------------------------------------------------------

// Convert one glob segment (no "/") to an anchored, case-insensitive regex.
const globToRegex = (seg) => {
  const s = seg.replace(/\*+/g, "*");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const close = c === "[" ? s.indexOf("]", i + 2) : -1;
    if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (close > 0) {
      const body = s.slice(i + 1, close);
      out += `[${body[0] === "!" ? `^${body.slice(1)}` : body}]`;
      i = close;
    } else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
};

// A shell glob starting with * or ? does not match dotfiles.
const globMatches = (seg, name) =>
  globToRegex(seg).test(name) && (!name.startsWith(".") || !/^[*?]/.test(seg));

const matchesAny = (seg, names) => names.some((n) => globMatches(seg, n));

const listDir = (dir, cwd) => tryFs(() => readdirSync(resolve(cwd, dir)), []);

const globIsBlocked = (value, cwd) => {
  const norm = value.replace(/\\/g, "/");
  if (!GLOB_CHARS.test(norm)) return false;
  const segs = norm.split("/");
  const base = segs.pop();
  if (segs.some((s) => GLOB_CHARS.test(s) && matchesAny(s, SENSITIVE_DIRS))) return true;
  if (!base || !GLOB_CHARS.test(base)) return false;
  // A bare * or ** matches everything, so the fixed list says nothing for it.
  if (!/^[*?]+$/.test(base) && matchesAny(base, SENSITIVE_NAMES)) return true;
  if (segs.some((s) => GLOB_CHARS.test(s))) return false;
  const dir = segs.join("/") || (norm.startsWith("/") ? "/" : ".");
  // Each matched entry exists, so test its real target as well as its name.
  return listDir(dir, cwd).some(
    (e) => globMatches(base, e) && resolvesToSensitive(join(dir, e), cwd, true),
  );
};

// One path or glob string, from a tool field or a Bash token.
const pathIsBlocked = (value, cwd, suffixOk = true) => {
  if (!value) return false;
  const expanded = expandHome(value);
  if (isSensitivePath(value, suffixOk) || isSensitivePath(expanded, suffixOk)) return true;
  if (globIsBlocked(expanded, cwd)) return true;
  if (GLOB_CHARS.test(expanded)) return false;
  return resolvesToSensitive(expanded, cwd, suffixOk);
};

// A Grep or Glob rooted at $HOME, above it, or at / would sweep every
// credential directory below it.
const rootIsBroad = (value, cwd) => {
  const abs = resolve(cwd, expandHome(value));
  return `${HOME}/`.startsWith(`${abs.replace(/\/$/, "")}/`);
};

const checkFileTool = (tool, input, cwd) => {
  for (const field of PATH_FIELDS[tool]) {
    const value = input[field];
    if (value == null) continue;
    if (pathIsBlocked(value, cwd)) {
      block(tool, "secret-path", "reading or writing credential files is not allowed.");
    }
  }
  const searchRoot = tool === "Grep" || tool === "Glob" ? input.path : null;
  if (searchRoot && rootIsBroad(searchRoot, cwd)) {
    block(tool, "broad-search", "searching from the home directory or / is not allowed. Search a project directory.");
  }
};

// ---- bash: parsing ---------------------------------------------------------

// Strip quote characters and backslashes, then expand ~ and $HOME, so
// .e""nv, .e\nv and '.env' all read as .env.
const normalizeCommand = (cmd) => expandHome(cmd.replace(/["'\\]/g, ""));

const tokenize = (s) => s.split(/[\s;|&()<>`=:,{}"']+/).filter(Boolean);

const baseName = (w) => w.split("/").pop();

// Split on command separators and subshell marks that are outside quotes.
const splitTopLevel = (text) => {
  const out = [];
  let cur = "";
  let quote = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (/[;&|\n`(){}]/.test(ch)) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
};

// Split one segment into words. Quotes group and are removed.
const shellWords = (segment) => {
  const words = [];
  let cur = "";
  let quote = null;
  let started = false;
  const flush = () => {
    if (started) words.push(cur);
    cur = "";
    started = false;
  };
  for (const ch of segment) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) flush();
    else {
      cur += ch;
      started = true;
    }
  }
  flush();
  return words;
};

const hasFlag = (args, letters) =>
  args.some((a) => /^-[A-Za-z]+$/.test(a) && [...letters].some((l) => a.includes(l)));

// Index just past a wrapper's own options and positional arguments.
const skipWrapperArgs = (words, start, wrapper) => {
  let i = start;
  while (i < words.length && words[i].startsWith("-")) {
    i += WRAPPER_VALUE_FLAGS[wrapper].includes(words[i]) ? 2 : 1;
  }
  return Math.min(i + (WRAPPER_POSITIONALS[wrapper] ?? 0), words.length);
};

// Skip VAR=value prefixes, wrappers and shell keywords to find the command.
const commandWords = (all) => {
  let i = 0;
  let sawEnv = false;
  while (i < all.length) {
    const w = all[i];
    const b = baseName(w);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || KEYWORDS.has(w)) {
      i++;
    } else if (Object.hasOwn(WRAPPER_VALUE_FLAGS, b)) {
      sawEnv = sawEnv || b === "env";
      i = skipWrapperArgs(all, i + 1, b);
    } else break;
  }
  return { words: all.slice(i), sawEnv };
};

const parseSegment = (text) => {
  const { words, sawEnv } = commandWords(shellWords(text));
  return { text, words, sawEnv, name: baseName(words[0] ?? "").toLowerCase(), args: words.slice(1) };
};

// Every simple command in the text, including those inside `bash -c "..."`.
// Flag-like arguments are dropped, so `bash -x -c cmd` yields cmd.
const collectSegments = (text, depth, out) => {
  for (const part of splitTopLevel(text)) {
    if (out.length >= MAX_SEGMENTS) throw new RangeError("too many commands to check");
    const seg = parseSegment(part);
    out.push(seg);
    if (SHELLS.has(seg.name) && depth < MAX_SHELL_DEPTH) {
      collectSegments(seg.args.filter((a) => !a.startsWith("-")).join(" "), depth + 1, out);
    }
  }
  return out;
};

// ---- bash: environment dumps ----------------------------------------------

// BSD-style `ps eww`: a bare letter word with e and w, or e with a, x or u,
// prints each process's environment. `ps help` and `ps -ef` do not.
const isBsdEnvWord = (w) =>
  /^[A-Za-z]+$/.test(w) && w.includes("e") && (w.includes("w") || /[axu]/.test(w));

// An option value (`ps -u user`) is not a flag word.
const psPrintsEnv = (args) =>
  args.some((a, i) => !PS_VALUE_FLAGS.has(args[i - 1]) && isBsdEnvWord(a));

const builtinDumps = (name, args) => {
  if (name === "printenv") return true;
  if (name === "export") return args.length === 0 || hasFlag(args, "p");
  if (name === "declare" || name === "typeset") return args.length === 0 || hasFlag(args, "xp");
  if (name === "set") return args.length === 0;
  if (name === "compgen") return hasFlag(args, "ev");
  if (name === "ps") return psPrintsEnv(args);
  return false;
};

// True if one simple command prints the environment. The interpreter rule
// looks only at this command's own text.
const segmentDumpsEnv = (seg) => {
  if (seg.words.length === 0) return seg.sawEnv; // bare `env` prints everything
  if (builtinDumps(seg.name, seg.args)) return true;
  return INTERPRETER.test(seg.name) && ENV_TEXT.test(seg.text);
};

const checkEnvDump = (raw, norm, segs) => {
  const dumps = segs.some(segmentDumpsEnv) || PROC_ENVIRON.test(raw) || PROC_ENVIRON.test(norm);
  if (dumps) block("Bash", "env-dump", "printing the environment is not allowed.");
};

// ---- bash: working directory ----------------------------------------------

// The directory `cd` or `pushd` names, or null when it is computed.
const literalCdTarget = (seg) => {
  if (seg.args.includes("-")) return null;
  const target = expandHome(seg.args.find((a) => !a.startsWith("-")) ?? "~");
  return /^\+|[$`*?[]/.test(target) ? null : target;
};

// A word that is neither a flag nor an absolute, home or variable path.
const hasRelativeToken = (segs) =>
  segs.some((s) => !CD_COMMANDS.has(s.name) && s.args.some((a) => !/^[-/~$]/.test(a)));

// Every directory a relative token could mean: the starting directory and each
// literal cd target. A computed cd target with relative tokens blocks.
const cwdChain = (segs, cwd) => {
  const cwds = new Set([cwd]);
  let last = cwd;
  let blind = false;
  for (const seg of segs.filter((s) => CD_COMMANDS.has(s.name))) {
    const target = literalCdTarget(seg);
    if (target === null) {
      blind = true;
      continue;
    }
    last = resolve(last, target);
    cwds.add(last);
    if (cwds.size > MAX_CWDS) throw new RangeError("too many directory changes to check");
  }
  if (blind && hasRelativeToken(segs)) {
    block("Bash", "cd-unresolved", "cd to a computed directory with relative paths can't be checked.");
  }
  return [...cwds];
};

// ---- bash: recursive search ------------------------------------------------

// The subcommand of a git command line and the arguments after it.
const gitSubcommand = (args) => {
  for (let i = 0; i < args.length; i++) {
    if (GIT_VALUE_FLAGS.has(args[i])) i++;
    else if (!args[i].startsWith("-")) return { name: args[i], rest: args.slice(i + 1) };
  }
  return null;
};

const grepIsRecursive = (args) =>
  args.some((a) => /^-[A-Za-z]*[rR]/.test(a) || a === "--recursive" || a === "--dereference-recursive" || a === "--directories=recurse") ||
  args.some((a, i) => args[i - 1] === "-d" && a === "recurse");

// {args, recursive} for a grep-like command, else null.
const searchInvocation = (seg) => {
  if (GREP_FAMILY.has(seg.name)) {
    return { args: seg.args, recursive: ALWAYS_RECURSIVE.has(seg.name) || grepIsRecursive(seg.args) };
  }
  const sub = seg.name === "git" ? gitSubcommand(seg.args) : null;
  return sub?.name === "grep" ? { args: sub.rest, recursive: true } : null;
};

// Where a search looks: the operands after the pattern, or the working
// directory when there are none.
const searchOperands = (args) => {
  const pos = [];
  let patternGiven = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith("-")) pos.push(a);
    else if (SEARCH_VALUE_FLAGS.has(a)) {
      patternGiven = patternGiven || SEARCH_PATTERN_FLAGS.has(a);
      i++;
    } else patternGiven = patternGiven || /^--(regexp|file)=/.test(a);
  }
  const operands = patternGiven ? pos : pos.slice(1);
  return operands.length > 0 ? operands : ["."];
};

// Bounded walk of a tree. Running out of budget counts as a find.
const walkFindsSecret = (root) => {
  const stack = [[root, 0]];
  let seen = 0;
  while (stack.length > 0) {
    const [dir, depth] = stack.pop();
    const entries = tryFs(() => readdirSync(dir, { withFileTypes: true }), []);
    for (const ent of entries) {
      if (++seen > WALK_BUDGET) return true;
      const p = join(dir, ent.name);
      if (isSensitivePath(p) || (ent.isSymbolicLink() && resolvesToSensitive(p, dir, true))) {
        return true;
      }
      if (ent.isDirectory() && !SKIP_DIRS.has(ent.name) && depth < WALK_DEPTH) {
        stack.push([p, depth + 1]);
      }
    }
  }
  return false;
};

const operandReachesSecret = (operand, cwds) =>
  !GLOB_CHARS.test(operand) &&
  cwds.some((cwd) => {
    const abs = resolve(cwd, expandHome(operand));
    const isDir = tryFs(() => statSync(abs).isDirectory(), false);
    return isDir && walkFindsSecret(realpathDeep(abs));
  });

// A recursive search with no env-file exclusion, over a tree that holds a
// credential file.
const segmentSearchesSecrets = (seg, cwds) => {
  const search = searchInvocation(seg);
  if (!search?.recursive || EXCLUDE_ARG.test(seg.text)) return false;
  return searchOperands(search.args).some((op) => operandReachesSecret(op, cwds));
};

// ---- bash: writes to the hook and its settings -----------------------------

const writesProtectedPath = (seg) => {
  if (!PROTECTED_PATH.test(seg.text)) return false;
  if (REDIRECT_TO_PROTECTED.test(seg.text) || WRITE_COMMANDS.has(seg.name)) return true;
  if (seg.name === "sed") return seg.args.some((a) => /^-[A-Za-z]*i/.test(a) || a === "--in-place");
  return INTERPRETER.test(seg.name) && hasFlag(seg.args, "ecp");
};

// ---- bash: entry -----------------------------------------------------------

const hasSecretVar = (s) =>
  SECRET_VAR_SUFFIX.test(s) || SECRET_VAR_BARE.test(s) || INDIRECT_VAR.test(s);

// Remove env-file exclusion arguments so naming the pattern to exclude it is
// not read as naming the file.
const scrubExclusions = (s) => s.replace(new RegExp(EXCLUDE_ARG.source, "g"), " ");

const checkSearchAndWrites = (segs, cwds) => {
  if (segs.some((s) => segmentSearchesSecrets(s, cwds))) {
    block(
      "Bash",
      "recursive-search",
      "a recursive search can read credential files. Add --exclude='.env*' (grep), -g '!.env*' (rg) or ':!.env*' (git grep).",
    );
  }
  if (segs.some(writesProtectedPath)) {
    block("Bash", "hook-write", "writing to .claude/hooks or .claude/settings is not allowed.");
  }
};

const checkSecretPaths = (raw, norm, cwds) => {
  const texts = [scrubExclusions(raw), scrubExclusions(norm)];
  if (texts.some((t) => SENSITIVE_TEXT.test(t) || CONFIG_TEXT.test(t))) {
    block("Bash", "secret-path", "commands that name credential files are not allowed.");
  }
  const tokens = new Set(texts.flatMap(tokenize));
  if (tokens.size > MAX_TOKENS) block("Bash", "too-long", "command is too long to check.");
  for (const token of tokens) {
    for (const cwd of cwds) {
      // *.env counts only for a token that looks like a file.
      const fileLike =
        /[/\\]/.test(token) || tryFs(() => !!lstatSync(resolve(cwd, expandHome(token))), false);
      if (pathIsBlocked(token, cwd, fileLike)) {
        block("Bash", "secret-path", "commands that touch credential files are not allowed.");
      }
    }
  }
};

const checkBash = (input, cwd) => {
  const raw = input.command;
  const norm = normalizeCommand(raw);
  if (hasSecretVar(raw) || hasSecretVar(norm)) {
    block("Bash", "secret-var", "reading a *_KEY, *_TOKEN, *_SECRET or *_PASSWORD variable is not allowed.");
  }
  const rawSegs = collectSegments(raw, 0, []);
  const segs = [...rawSegs, ...collectSegments(norm, 0, [])];
  checkEnvDump(raw, norm, segs);
  const cwds = cwdChain(rawSegs, cwd);
  checkSearchAndWrites(segs, cwds);
  checkSecretPaths(raw, norm, cwds);
};

// ---- main ------------------------------------------------------------------

// Throws unless tool_input is an object with every required field a string
// and every present path field a string.
const validateInput = (tool, input) => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("tool_input is not an object");
  }
  for (const field of REQUIRED_FIELDS[tool]) {
    if (typeof input[field] !== "string") throw new TypeError(`${field} is not a string`);
  }
  for (const field of PATH_FIELDS[tool] ?? []) {
    if (input[field] != null && typeof input[field] !== "string") {
      throw new TypeError(`${field} is not a string`);
    }
  }
  return input;
};

const main = () => {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (typeof payload?.tool_name !== "string") throw new TypeError("no tool_name");
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
  const tool = payload.tool_name;
  if (!Object.hasOwn(REQUIRED_FIELDS, tool)) return;
  const input = validateInput(tool, payload.tool_input);
  if (tool === "Bash") checkBash(input, cwd);
  else checkFileTool(tool, input, cwd);
};

// Fail closed: any exit code but 2 lets the call through, so a guard that
// throws (bad JSON, a null payload) must block instead of crashing. The
// message never carries the parse error, which can quote the input.
try {
  main();
} catch (err) {
  const code = err.code ? `, ${err.code}` : "";
  block("unknown", "bad-input", `could not check the call (${err.name}${code}).`);
}
process.stdout.write("guard-ok\n");
