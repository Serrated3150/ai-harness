---
name: harness-pr
description: Open or update a pull request the way the ai-harness contract requires — branch, gates, changelog, the project's PR template, draft until CI is green, labels. Use whenever you are about to push a branch and open or hand off a PR in a harness project.
---

# Opening a PR (ai-harness)

The rules are in the harness contract §implementation. The project's own
rules are in `.harness/PROJECT.md`. Load just what you need:

```bash
node .harness/kit/scripts/sections.mjs §implementation §status-labels §order
```

1. **Branch**: use the branch your environment designates, otherwise
   `claude/issue-<n>-<slug>` from the default branch. Never push to the
   default branch; the harness hook refuses it.
2. **Check the stat before each commit**: `git diff --cached --stat` must
   match what you meant to change. If the hook refuses the commit, fix what it
   names or stop and report it. Never make the commit another way
   (§hard-limits 11).
3. **Read your own diff as a reviewer would**, against the project's author
   checklist (`routines.authorChecklist`, contract §author-checklist), and
   apply every note on the plan's approval.
4. **Gates**: run the `harness-gates` skill. Report SKIPPED gates honestly.
5. **Docs and changelog**: as `.harness/PROJECT.md` says. If the project uses
   changelog fragments (`changelog.fragmentsDir`), add a fragment; never edit
   the folded changelog.
6. **Body**: use the project's PR template, with every section filled.
   - `Refs #N`, never a closing keyword.
   - Link the approved plan, say where each note on its approval was applied,
     and list deviations from it.
   - Put "Not yet verified" items in a plain list, never as unchecked boxes.
   - Write it to a file and run `node .harness/kit/scripts/pr-body.mjs <file>`
     before you open or edit the PR.
7. **Draft, then wait for CI**: mark it ready only when CI is green on the
   head, then pass the hand-off gate (`review.handoff`, §implementation)
   before requesting review and setting `pending-review`. With
   `"clean-approval"`, that means the review bot approved the head with no
   Blocker, Warning or Nit. Steward the PR from here with the
   `harness-steward` skill. Never wait with a foreground `sleep`. Setting
   labels replaces the whole set. Never touch the owner's labels.
8. **Waits on nothing**: before handing it off, check that its issue doesn't
   depend on anything still open, and check the sequencing its approved plan
   settles (§order).
