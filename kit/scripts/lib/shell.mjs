// Find the `git` calls in a shell command line, for the harness hook.
//
// A small reader, not a shell: it knows quotes, separators, comments,
// redirects, heredocs, subshells, `$(…)`, backticks, `bash -c`, `bash <<EOF`
// and `eval`, so that "git commit-tree" in a commit message or a heredoc is
// text and the same words as a command are a call. It expands nothing: a word
// built from a variable or a substitution keeps its `$`. It never throws;
// input it cannot follow yields fewer calls, and the hook fails open.

import { isAbsolute, join } from "node:path";

const ENTER = { scope: "enter" };
const LEAVE = { scope: "leave" };

/** Simple commands in `src`, in order: { words, heredocs } plus scope marks around subshells. */
export function shellCommands(src) {
  const s = String(src ?? "");
  const out = [];
  let i = 0;
  let pending = []; // heredocs whose body starts after the next newline

  const nested = () => {
    out.push(ENTER);
    list(")");
    out.push(LEAVE);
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
      } else if (q === '"' && s[i] === "$" && s[i + 1] === "(") {
        i += 2;
        nested();
        text += "$()";
      } else if (q === '"' && s[i] === "`") {
        backticks();
        text += "$()";
      } else text += s[i++];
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
    let redirect = null; // what the next word is: "target" or a heredoc
    const endWord = () => {
      if (cur === null) return;
      if (redirect === "target") redirect = null;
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
      } else if (c === "$" && s[i + 1] === "(") {
        i += 2;
        nested();
        cur = (cur ?? "") + "$()";
      } else if (c === "`") {
        backticks();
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
        } else if (s.startsWith("<<", i) && s[i + 2] !== "<") {
          i += 2;
          const stripTabs = s[i] === "-";
          if (stripTabs) i++;
          redirect = { stripTabs };
        } else {
          while (i < s.length && /[<>&|]/.test(s[i])) i++;
          redirect = "target";
        }
      } else if (c === "(") {
        i++;
        endCommand();
        nested();
      } else if (c === ")") {
        i++;
        endCommand();
        if (close) return;
      } else if (c === ";" || c === "&" || c === "|") {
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
  for (const cmd of shellCommands(src)) {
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
    const shell = words.findIndex((w) => SHELLS.has(base(w)));
    const git = words.findIndex((w) => base(w) === "git");
    if (shell >= 0 && (git < 0 || shell < git)) {
      const flag = words.findIndex((w, n) => n > shell && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w));
      if (flag >= 0) calls.push(...gitCalls(words[flag + 1], dir, depth + 1));
      else for (const body of cmd.heredocs) calls.push(...gitCalls(body, dir, depth + 1));
      continue;
    }
    if (git < 0) continue;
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
  }
  return calls;
}
