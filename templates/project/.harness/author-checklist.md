# Author checklist

<!--
Project-owned. What an author checks alone, before a reviewer has to (harness
contract §author-checklist). Every routine, subagent and interactive session
reads it before posting a plan and before every push. Each item is something
reviewers sent back more than once: keep the evidence (PR or issue numbers)
beside the rule, and keep the open items few enough to read every time.

Items arrive from reviewers (contract §learning, "From reviewer to author")
through a reviewed PR. When a script can make the check, add it as a gate in
.harness/config.json and move the item under "Checked by a script".
-->

## Before you post a plan

- **P1. Say what it was written against.** Name the default-branch commit, and
  re-check the files, tests and rules the plan relies on before implementing
  a plan that is more than a few days old.
- **P2. Every acceptance criterion maps to a test.** Name the test, or say why
  none can exist and how it will be verified instead.
- **P3. Find everything that reads what you change.** Search for every caller,
  consumer and document of it, not only the one the issue names.
- **P4. Look at the other open plans and pull requests.** Say how this one
  fits with any that touch the same files, numbers or rules.
- **P5. Bound what can grow.** Anything the plan adds that loops, retries,
  fetches or stores has a stated limit.

## Before every push

- **A1. Put the evidence beside each claim.** "Tested", "passes" and "no
  change" each name the command and its result. Say what was not run.
- **A2. Search for what the change made false.** Docs, comments, tests and
  messages that describe the old behaviour.
- **A3. Apply every note on the plan's approval**, and list where in the PR
  body. A note you cannot apply is a deviation: say so.
- **A4. Re-check after a rebase or merge.** Numbers, names and claims that
  were true before it may not be now.
- **A5. Fix the reason, not the example.** Check a fix against why the finding
  was raised, and look for the same mistake elsewhere in the diff.
- **A6. Declare what you could not verify** under "Not yet verified", as plain
  text. A hidden limit is a finding; a declared one is not.

## Checked by a script

<!-- Items a gate now enforces, each with an "Enforced by:" line. -->

- **G1. The PR body**: no closing keyword, no unticked box, a filled `Refs #`
  line and the required headings. **Enforced by:**
  `node .harness/kit/scripts/pr-body.mjs <file>`.
