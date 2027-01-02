#!/usr/bin/env node
// Fail the review job when no review was posted for the PR's head
// (.github/workflows/harness-review.yml, config `review.requirePosted`).
//
// The reviewing agent can finish normally without posting: its comment can be
// refused, or its turns can run out. The job would still be green, and a
// missing review would look like a finished one. This looks for the comment
// itself: by the workflow token's own account, with a verdict line and the
// `review-findings` marker for this head. It reads comments and writes none.
//
//   GITHUB_TOKEN=… REPO=o/r PR_NUMBER=5 HEAD_SHA=<sha> node review-posted.mjs

import { pathToFileURL } from "node:url";

export const REVIEW_BOT = "github-actions[bot]";
const VERDICT_RE = /^\*\*Verdict: (?:APPROVE|REQUEST CHANGES)\*\*/m;
const COVERAGE_RE = /^\*\*Coverage:\*\*/m;

/** The newest review of `headSha` among issue comments, or null. Pure, for tests. */
export function findReview(comments, headSha) {
  const marker = new RegExp(`<!-- review-findings: blocker=\\d+ warning=\\d+ nit=\\d+ sha=${headSha} -->`);
  const found = comments.filter((c) => c.user?.login === REVIEW_BOT && VERDICT_RE.test(c.body ?? "") && marker.test(c.body));
  return found.at(-1) ?? null;
}

/** Whether a review says which files it read in full. Pure, for tests. */
export const statesCoverage = (body) => COVERAGE_RE.test(body ?? "");

/** Every comment on the PR, oldest first. A failed request is retried twice. */
export async function fetchComments({ repo, pr, token, api = "https://api.github.com", fetchImpl = fetch, wait = 2000 }) {
  const all = [];
  for (let page = 1; ; page++) {
    const url = `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`;
    let batch;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        batch = await res.json();
        break;
      } catch (e) {
        if (attempt === 3) throw new Error(`could not read the PR's comments: ${e.message}`);
        await new Promise((r) => setTimeout(r, wait * attempt));
      }
    }
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

async function main() {
  const { GITHUB_TOKEN: token, REPO: repo, PR_NUMBER: pr, HEAD_SHA: headSha, GITHUB_API_URL: api } = process.env;
  if (!token || !repo || !/^\d+$/.test(pr ?? "") || !/^[0-9a-f]{40}$/.test(headSha ?? ""))
    throw new Error("GITHUB_TOKEN, REPO, PR_NUMBER and a full HEAD_SHA are required");
  const review = findReview(await fetchComments({ repo, pr, token, api: api || undefined }), headSha);
  if (!review) {
    console.log(
      `::error title=harness review::No review was posted for ${headSha.slice(0, 7)}. The reviewer finished without a verdict comment that carries this head's review-findings marker; its last message in the log above says why. Re-run this job once. An approval found only in the log does not count.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`review posted for ${headSha.slice(0, 7)}: ${review.html_url}`);
  if (!statesCoverage(review.body))
    console.log("::warning title=harness review::The review has no Coverage line, so it does not say which changed files were read in full.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main().catch((e) => {
    console.log(`::error title=harness review::${e.message}`);
    process.exitCode = 1;
  });
