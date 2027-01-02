#!/usr/bin/env node
// Check a pull request body before it is opened or edited (contract
// §implementation). These are the body mistakes reviewers keep sending back,
// and a script can see every one of them:
//
//   - a closing keyword (`Closes #12`), which closes the issue on merge and
//     skips the tester;
//   - an unticked box, which reads as unfinished work;
//   - a `Refs #` line with no number;
//   - a heading the project requires (`pr.requiredHeadings` in
//     .harness/config.json) that is missing.
//
//   node .harness/kit/scripts/pr-body.mjs <file>      (or `-` for stdin)
//
// Prints one line per failure and exits 1; prints nothing and exits 0 when
// clean. HTML comments are ignored: a template keeps its guidance in them.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./lib/config.mjs";

const visible = (body) => String(body ?? "").replace(/<!--[\s\S]*?-->/g, "");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Failures for a PR body (empty array = clean). Pure, for tests. */
export function checkBody(body, { requiredHeadings = [] } = {}) {
  const text = visible(body);
  const out = [];
  const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:[\w.-]+\/[\w.-]+)?#\d+/i.exec(text);
  if (closing) out.push(`body: "${closing[0]}" would close the issue on merge. Link it with "Refs #<n>".`);
  const boxes = text.match(/^\s*[-*] \[ \]/gm)?.length ?? 0;
  if (boxes) out.push(`body: ${boxes} unticked box${boxes > 1 ? "es" : ""}. Tick it, delete the line if it does not apply, or move a post-merge check under "Not yet verified" as plain text.`);
  if (/^Refs #\s*$/m.test(text)) out.push('body: the "Refs #" line has no number. Fill it in, or delete the line when there is no issue.');
  for (const h of requiredHeadings)
    if (!new RegExp(`^#{1,6}\\s+${escape(h)}\\s*$`, "im").test(text)) out.push(`body: no "${h}" section. Use the project's pull request template from the default branch.`);
  return out;
}

function main(argv) {
  const file = argv[0];
  if (!file) {
    console.error("usage: pr-body.mjs <file|->");
    return 2;
  }
  const failures = checkBody(readFileSync(file === "-" ? 0 : file, "utf8"), loadConfig().pr);
  for (const f of failures) console.log(f);
  return failures.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
