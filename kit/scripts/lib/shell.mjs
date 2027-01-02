// Find the `git` calls in a shell command line, for the harness hook.
//
// A small reader, not a shell: it knows quotes, separators, comments,
// redirects, heredocs, subshells, arithmetic, `${…}`, `$(…)`, backticks,
// `bash -c`, `eval` and text fed to a shell (`bash <<EOF`, `echo … | sh`), so that "git commit-tree" in a commit message or a heredoc is
// text and the same words as a command are a call. It expands nothing: a word
// built from a variable or a substitution keeps its `$`. It never throws;
// input it cannot follow yields fewer calls, and the hook fails open.

import { isAbsolute, join } from "node:path";

const ENTER = { scope: "enter" };
const LEAVE = { scope: "leave" };

const ESCAPES = { n: "\n", t: "\t", r: "\r" };

/**
 * Simple commands in `src`, in order: { words, heredocs, from } plus scope marks
 * around subshells. `heredocs` holds here-strings too; `from` is the command
 * whose output is piped into this one.
 */
export function shellCommands(src) {
  const s = String(src ?? "");
  const out = [];
  let i = 0;
  let pending = []; // heredocs whose body starts after the next newline
  let arithmetic = 0; // inside $((…)) or ((…)), where << is a shift

  const nested = () => {
    out.push(ENTER);
    list(")");
    out.push(LEAVE);
  };
  // `i` is on the first of "((".
  const arith = () => {
    arithmetic++;
    i++;
    nested();
    arithmetic--;
  };
  // `i` is on the `$` of `${`; leaves `i` after the matching `}`. Between double
  // quotes a single quote is text, except in the pattern of a #, % or / expansion.
  const parameter = (inDouble) => {
    const quotes = !inDouble || /^\$\{!?[\w@*?-]+(\[[^\]]*\])?[#%/]/.test(s.slice(i, i + 200));
    i += 2;
    while (i < s.length && s[i] !== "}") {
      if (s[i] === "\\") i += 2;
      else if (s[i] === '"' || (s[i] === "'" && quotes)) quoted();
      else if (!expansion(inDouble)) i++;
    }
    i++;
  };
  // Step over `$((…))`, `$(…)`, `${…}` or backticks at `i`; false when there is none.
  const expansion = (inDouble) => {
    if (s.startsWith("$((", i)) {
      i++;
      arith();
    } else if (s.startsWith("$(", i)) {
      i += 2;
      const outer = arithmetic;
      arithmetic = 0;
      nested();
      arithmetic = outer;
    } else if (s.startsWith("${", i)) parameter(inDouble);
    else if (s[i] === "`") backticks();
    else return false;
    return true;
  };
  // `i` is on the `$` of `$'`, where a backslash escapes even the quote.
  const ansiQuoted = () => {
    let text = "";
    for (i += 2; i < s.length && s[i] !== "'"; i++) text += s[i] === "\\" && i + 1 < s.length ? (ESCAPES[s[++i]] ?? s[i]) : s[i];
    i++;
    return text;
  };
  const backticks = () => {
    let body = "";
    for (i++; i < s.length && s[i] !== "`"; i++) body += s[i] === "\\" && i + 1 < s.length ? s[++i] : s[i];
    i++;
    out.push(ENTER, ...shellCommands(body), LEAVE);
  };
  // `i` is on the opening quote; returns the text and leaves `i` after the close.
  const quoted = () => {
    const q = s[i++];
    let text = "";
    while (i < s.length && s[i] !== q) {
      if (q === '"' && s[i] === "\\" && i + 1 < s.length) {
        if (!/["\\$`\n]/.test(s[i + 1])) text += "\\";
        if (s[i + 1] !== "\n") text += s[i + 1];
        i += 2;
      } else if (q === '"' && expansion(true)) text += "$()";
      else text += s[i++];
    }
    i++;
    return text;
  };
  const readHeredocs = () => {
    for (const h of pending) {
      const body = [];
      while (i < s.length) {
        let end = s.indexOf("\n", i);
        if (end < 0) end = s.length;
        const line = h.stripTabs ? s.slice(i, end).replace(/^\t+/, "") : s.slice(i, end);
        i = end + 1;
        if (line === h.delimiter) break;
        body.push(line);
      }
      h.cmd.heredocs.push(body.join("\n"));
    }
    pending = [];
  };

  function list(close) {
    let cmd = { words: [], heredocs: [] };
    let cur = null;
    let redirect = null; // what the next word is: "target", "string" or a heredoc
    const endWord = () => {
      if (cur === null) return;
      if (redirect === "target") redirect = null;
      else if (redirect === "string") {
        cmd.heredocs.push(cur);
        redirect = null;
      }
      else if (redirect) {
        pending.push({ ...redirect, delimiter: cur, cmd });
        redirect = null;
      } else cmd.words.push(cur);
      cur = null;
    };
    const endCommand = () => {
      endWord();
      redirect = null;
      if (cmd.words.length) out.push(cmd);
      cmd = { words: [], heredocs: [] };
    };
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") {
        if (s[i + 1] !== "\n") cur = (cur ?? "") + (s[i + 1] ?? "");
        i += 2;
      } else if (c === "'" || c === '"') {
        const text = quoted();
        cur = (cur ?? "") + text;
      } else if (c === "$" && s[i + 1] === "'") {
        const text = ansiQuoted();
        cur = (cur ?? "") + text;
      } else if (c === "$" && s[i + 1] === '"') {
        i++; // $"…" is a translated string: read it as "…"
      } else if (expansion(false)) {
        cur = (cur ?? "") + "$()";
      } else if (c === "#" && cur === null) {
        while (i < s.length && s[i] !== "\n") i++;
      } else if (c === "\n") {
        i++;
        endCommand();
        readHeredocs();
      } else if (/\s/.test(c)) {
        i++;
        endWord();
      } else if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) {
        if (cur !== null && /^\d+$/.test(cur)) cur = null; // the 2 of 2>
        endWord();
        if (s[i + 1] === "(") {
          i += 2; // process substitution
          nested();
          cur = "$()";
        } else if (s.startsWith("<<<", i)) {
          i += 3;
          redirect = "string";
        } else if (s.startsWith("<<", i) && !arithmetic) {
          i += 2;
          const stripTabs = s[i] === "-";
          if (stripTabs) i++;
          redirect = { stripTabs };
        } else {
          while (i < s.length && /[<>&|]/.test(s[i])) i++;
          redirect = "target";
        }
      } else if (c === "(") {
        endCommand();
        if (s[i + 1] === "(") arith();
        else {
          i++;
          nested();
        }
      } else if (c === "|" && s[i + 1] !== "|") {
        i += s[i + 1] === "&" ? 2 : 1;
        endWord();
        const from = cmd.words.length ? cmd : undefined;
        endCommand();
        cmd.from = from;
      } else if (c === "|") {
        i += 2;
        endCommand();
      } else if (c === ")") {
        i++;
        endCommand();
        if (close) return;
      } else if (c === ";" || c === "&") {
        i++;
        endCommand();
      } else {
        cur = (cur ?? "") + c;
        i++;
      }
    }
    endCommand();
  }

  list(null);
  return out;
}

// Programs whose arguments are text or names: a bare `git` among them is not a call.
const TEXT_ONLY = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "sed", "awk", "cat", "ls", "which", "type", "whereis", "man", "apt", "apt-get", "brew", "gh", "jq", "test", "[", "[[", "for", "case"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const PREFIX = /^(\w+\+?=.*|then|do|else|elif|if|while|until|!|\{|time)$/s;
const GIT_VALUE_FLAGS = new Set(["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);
const base = (w) => w.split("/").pop();

/** The text a command reads on stdin, as far as the command line itself shows it. */
function stdinOf(cmd) {
  if (cmd.heredocs.length) return cmd.heredocs;
  const texts = [];
  for (let c = cmd.from; c; c = c.from) {
    texts.push(...c.heredocs);
    const at = c.words.findIndex((w) => /^(echo|printf)$/.test(base(w)));
    if (at < 0) continue;
    const args = c.words.slice(at + 1).map((a) => a.replace(/\\n/g, "\n"));
    // echo joins its arguments; printf may put each on a line of its own.
    texts.push(args.filter((a) => !/^-[neE]+$/.test(a)).join(" "));
    if (base(c.words[at]) === "printf") texts.push(args.join("\n"));
  }
  return texts;
}

/**
 * The command lines `xargs` in `words` would run, given the text it reads; just
 * `words` when there is no xargs, or its input does not show on the command line.
 */
function xargsLines(words, cmd) {
  const at = words.findIndex((w) => base(w) === "xargs");
  const runs = words.findIndex((w) => base(w) === "git" || SHELLS.has(base(w)));
  if (at < 0 || runs < at) return [words];
  const lines = [];
  const flags = words.slice(at + 1, runs);
  const flag = flags.findIndex((w) => /^(-I|-i|--replace)/.test(w));
  let mark = null;
  if (flag >= 0) mark = flags[flag] === "-I" ? flags[flag + 1] : flags[flag].replace(/^(-I|-i|--replace=?)/, "") || "{}";
  for (const text of stdinOf(cmd)) {
    if (mark) for (const line of text.split("\n").filter(Boolean)) lines.push(words.map((w, n) => (n < runs ? w : w.replaceAll(mark, () => line.trim()))));
    else lines.push([...words, ...text.split(/[\s\0]+/).map((w) => w.replace(/["'\\]/g, "")).filter(Boolean)]);
  }
  return lines.length ? lines : [words];
}

/** Resolve `to` against `from`; null when either is unknown or `to` needs expansion. */
function into(from, to) {
  if (to === undefined || /[$*?]|^~|^-$/.test(to)) return null;
  if (isAbsolute(to)) return to;
  return from === null ? null : join(from, to);
}

/**
 * Every git call in `src`: { sub, args, dir }. `dir` is where it runs, from
 * `cwd`, earlier literal `cd`s and `-C`; null when that cannot be told.
 */
export function gitCalls(src, cwd = ".", depth = 0) {
  const calls = [];
  if (depth > 4) return calls;
  let dir = cwd;
  const stack = [];
  let commands;
  try {
    commands = shellCommands(src);
  } catch {
    return calls; // nested too deeply to follow
  }
  for (const cmd of commands) {
    if (cmd === ENTER) stack.push(dir);
    else if (cmd === LEAVE) dir = stack.pop() ?? null;
    if (!cmd.words) continue;
    const start = cmd.words.findIndex((w) => !PREFIX.test(w));
    if (start < 0) continue;
    const words = cmd.words.slice(start);
    const program = base(words[0]);
    if (program === "cd" || program === "pushd") {
      dir = into(dir, words.slice(1).find((w) => w !== "--" && !/^-[LPe@]+$/.test(w)));
      continue;
    }
    if (program === "eval") {
      calls.push(...gitCalls(words.slice(1).join(" "), dir, depth + 1));
      continue;
    }
    if (TEXT_ONLY.has(program)) continue;
    // Anything else may run git for us (env, xargs, timeout, find -exec …).
    for (const line of xargsLines(words, cmd)) calls.push(...callsIn(line, cmd, dir, depth));
  }
  return calls;
}

/** The git calls one simple command makes. */
function callsIn(words, cmd, dir, depth) {
  const calls = [];
  const shell = words.findIndex((w) => SHELLS.has(base(w)));
  const git = words.findIndex((w) => base(w) === "git");
  if (shell >= 0 && (git < 0 || shell < git)) {
    const flag = words.findIndex((w, n) => n > shell && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w));
    if (flag >= 0) calls.push(...gitCalls(words[flag + 1], dir, depth + 1));
    else for (const body of stdinOf(cmd)) calls.push(...gitCalls(body, dir, depth + 1));
    return calls;
  }
  if (git < 0) return calls;
  let at = git + 1;
  let gitDir = dir;
  for (; at < words.length && words[at].startsWith("-"); at++) {
    if (words[at] === "-C") gitDir = into(gitDir, words[++at]);
    else if (/^--(git-dir|work-tree)(=|$)/.test(words[at])) {
      gitDir = null;
      if (!words[at].includes("=")) at++;
    } else if (GIT_VALUE_FLAGS.has(words[at])) at++;
  }
  if (at < words.length) calls.push({ sub: words[at], args: words.slice(at + 1), dir: gitDir });
  return calls;
}
