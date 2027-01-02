# Changelog

All notable changes to ai-harness. Projects pin a version and upgrade with
`harness sync` (docs/VERSIONING.md).

## Unreleased

## v1.6.0 — 2027-01-02

Right first time: what reviewers find now reaches the authors, and it is
measured. The review bot's comment gains two marker lines above
`review-findings`, which stays the last line. Copy
`templates/project/.harness/author-checklist.md` into your project, or re-run
`sync --init`, which writes only files that do not exist.

### Added

- **The right-first-time scorecard** (contract `§scorecard`,
  `kit/scripts/rft.mjs`, `harness-rft.yml`). Once a day it publishes `rft.md`
  and `rft.json` to the `routine-metrics` branch: first-pass review rates by
  week and by who opened the pull request, where findings should have been
  caught, plan send-backs and notes per approval, how long learning PRs wait,
  and the defects found after merge. Counts only, never issue or comment text.
  Configure it with `scorecard`.
- **Nobody moves a number by doing less** (`§scorecard`). No reviewer drops,
  downgrades or renames a finding, or approves sooner, for a number, a queue or
  a pull request's age. No author narrows a change, weakens a test, hides a
  limit or splits work to avoid a finding. First-pass rates are printed beside
  the defects found after merge, so a laxer review shows as a problem.
- **The author checklist** (contract `§author-checklist`,
  `routines.authorChecklist`, template `.harness/author-checklist.md`): the
  checks an author makes alone, read by every routine and session before a
  plan and before every push.
- **From reviewer to author** (`§learning`). Reviewers tag each Blocker and
  Warning with where it should have been caught (`plan`, `author`, `gate`,
  `review`), and a kind seen on three pull requests, or in two plans, must
  become a gate, an author lesson or a checklist item. Learning PRs are
  reviewed first within each priority band, with the same review.
- **Holds are not findings** (`kit/review/prompt.md`). An approval not yet
  given, a lane still running, an accepted risk and a declared limit are
  listed under Holds, outside the counts. The bot emits `review-holds` and
  `review-escapes` lines above `review-findings`.
- **Binding plan notes** (`§plan-gate`). Notes for implementation are
  numbered, at most five, and never carry a decision; more than that is
  `changes`. Plans name the commit they were written against, and intake
  checks the plan still fits before implementing. Plan review also checks
  freshness, that each acceptance criterion maps to a test, everything that
  reads the change, sibling plans and pull requests, and bounds.
- **`kit/scripts/pr-body.mjs`** checks a pull request body before it is
  opened: no closing keyword, no unticked box, a filled `Refs #` line, and the
  headings in the new `pr.requiredHeadings`.

## v1.5.1 — 2027-01-02

### Fixed

- **The hook's checks could be blinded by changing `origin/<defaultBranch>`
  locally.** The commit and push checks compare against that ref, and only
  `git update-ref` on it was refused. A `fetch`, `pull` or local `push` refspec
  that writes anything but the remote's own branch to it, `git symbolic-ref`,
  `git branch -d -r` and `git remote remove` or `rename` are now refused too
  (`protect.refusePlumbing`). Ordinary fetches are not affected (#20).
- **A push to a protected branch through `xargs` was missed** when the branch
  name came from a here-string, a heredoc or `echo`. Input from a file or
  another program still cannot be read (#20).

## v1.5.0 — 2027-01-02

### Added

- **Delegated approval for learning PRs** (contract `§learning`). A project
  overlay may name an independent reviewer whose approval stands in for the
  owner's on changes to `shared.md`, the *Learns from* column and routine
  overlays. Without one, they wait for the owner as before. The
  reviewer may approve a stricter version of itself. A change that loosens it, or
  widens the delegation, always waits for the owner.

## v1.4.0 — 2027-01-02

The review job can now fail where it used to pass. To keep v1.3.2's behaviour,
set `review.requirePosted` to `false`.

### Added

- **`review.requirePosted`** (default `true`): the review job fails when the
  bot finished without posting a review of the PR's head. The bot's comment
  could be refused, or its turns could run out, and the job was still green.
  A last step (`kit/scripts/review-posted.mjs`, run from the base branch) looks
  for a verdict by the workflow token's account with this head's
  `review-findings` marker. Re-run a failed job once. The PR that syncs this
  version is not checked, because its base does not have the script yet (#17).

### Changed

- **Each review says what it read.** Reviews claimed to have read the full diff
  when the bot had printed only part of it. The prompt now defines "read in
  full" and requires a `**Coverage:**` line that names the changed files not
  read in full. A review without the line gets a warning on the job (#17).

## v1.3.2 — 2027-01-02

### Fixed

- **The hook lost track of some command lines** and did not check a `git push`
  or `git commit` later in the same call. `$((1 << 4))` was read as a heredoc,
  `$'don\'t'` and `"${x:-"it's"}"` upset the quoting, and text piped or passed
  to a shell (`echo … | sh`, `cat <<EOF | bash`, `bash <<< …`) was not read.
- **A merge could drop a branch's own work unnoticed.** Since v1.3.0 the guard
  against gutting a file skipped any file left identical to the default
  branch's copy. It now skips only files the branch had not changed.

## v1.3.1 — 2027-01-02

### Changed

- **Action pins**: `actions/setup-node` v7.1.0 → v7.2.0 and
  `anthropics/claude-code-action` v1.0.276 → v1.0.293 (Claude Code 2.1.335),
  in this repository's workflows and the vendored ones. The action now skips
  pull requests from forks by default, which `harness-review.yml` already did.

### Fixed

- **The review prompt names every path the action restores.** From v1.0.293
  the action also restores the root `AGENTS.md` from the base branch, so on a
  PR that edits it the bot would have read the old text as the PR's. The prompt
  (`kit/review/prompt.md`) now lists it, with `CLAUDE.local.md` and `.husky/`,
  which were missing, and says only the root `CLAUDE.md` is restored, not
  every one.

## v1.3.0 — 2027-01-01

Two new hook checks are on by default. To keep v1.2.2's behaviour, set
`protect.refusePlumbing` and `protect.checkPush` to `false`.

### Added

- **A refused commit stays refused.** An agent whose commit the hook refused
  could rebuild it with `git commit-tree` and push it. Two guards, both on by
  default, close that route:
  - `protect.refusePlumbing`: `git commit-tree`, `git fast-import`, and
    `git update-ref` on a branch, `HEAD` or a remote-tracking ref are refused
    in agent sessions. Scripts that use them internally are unaffected.
  - `protect.checkPush`: `git push` applies the `protect` rules and harness
    ownership to what the branch changes, so commits made by any route
    (plumbing, rebase, cherry-pick) are checked. What the remote branch already
    holds passes, and so does a harness sync that matches its own manifest.

  docs/EXTENDING.md says what a hook cannot see.
- **Contract §hard-limits 11**: never go around a hook's refusal; fix what it
  names, or stop and report it. §follow-through 4, the `pr-follow-through`
  base and the `harness-steward` skill now say that a rebase never squashes.
  A project with its own contract (`contract.file`) should add both rules to it.
- **Release tagging is automatic** (maintainer tooling; projects receive
  nothing new). When a push to `main` changes `kit/VERSION`, the *Release tag*
  workflow tags the release commit `v<version>`: the first-parent commit that
  changed it, normally the bump PR's merge. A tag never moves: the workflow
  fails rather than re-point an existing tag. `workflow_dispatch` tags a
  release that merged before this workflow existed. The logic and its tests
  are in `tools/release-tag.mjs` (docs/VERSIONING.md).

### Fixed

- **The commit check refused merges of the default branch.** Merging or
  squashing `main` into a branch stages `main`'s own new files, and the hook
  called those an edit of an immutable file. A file staged exactly as it is on
  the default branch is no longer checked.
- **The commit and push checks missed some commands.** They did not recognise
  `git -c key=value commit`, a second `git push` in one command, or a
  repository reached by `git -C` or `cd`, and they mistook `git push origin
  main` inside a commit message for a push. The hook now reads the command
  line properly (`kit/scripts/lib/shell.mjs`).
- **Renamed and binary files were not checked at commit.** `git mv` of an
  immutable file passed, and so did a staged image under `botBranchOnly`.

## v1.2.2 — 2026-11-18

### Fixed

- `kit/review/prompt.md` (v1.2.1) started a list without a blank line before
  it (MD032). A project that lints the vendored kit, as `**/*.md` does, failed
  its docs lint after syncing v1.2.1. ai-harness's own markdownlint config
  ignores that file and CI runs no markdownlint, so it was not caught here.

## v1.2.1 — 2026-11-18

### Fixed

- **The review bot misjudged harness sync PRs.** Since v1.0.74
  (CVE-2026-47751), `claude-code-action` restores `.claude/**`, `.mcp.json`,
  `.claude.json`, `.gitmodules`, `.ripgreprc` and every `CLAUDE.md` from the
  base branch before the bot runs. On a sync PR, the bot saw the base
  branch's `.claude/skills/harness-*` files next to the PR's new manifest and
  reported a Blocker: harness-owned files that "differ from the manifest".
  `harness check` and `verify.mjs` both passed on that head. The review prompt
  (`kit/review/prompt.md`) now names those paths and tells the bot to read
  their PR versions with `git show HEAD:<path>`. It also tells the bot to
  never compare them with anything the PR changes, to report only what it
  ran, and to leave harness-file integrity to `harness check`. The restore
  stays: it is a security control.
- **The review bot could not read CI.** `gh pr checks` reads check runs and
  commit statuses in one query, and `harness-review.yml` granted
  `checks: read` but not `statuses: read`. In a project that posts commit
  statuses, every review reported "Resource not accessible by integration".
  The workflow now grants `statuses: read`. That is read-only, so the bot
  still can only comment and read.

## v1.2.0 — 2026-11-17

Every change below is opt-in: the defaults keep v1.1.0's behaviour, so this
is a MINOR release.

### Added

- **Run ledger** (`kit/scripts/ledger.mjs`, contract §ledger,
  `routines.ledger`). A run lists its whole scope at the start and records an
  outcome for every item. The harness stop hook sends the run back to work
  while any item has none, at most three times per run, and fails open. The
  ledger also keeps the run clock, so a "budget" stop is measured
  (`routines.budget`) and refused before the cutoff. Seen in a project: runs
  were summarising after two or three minutes, with most of their PRs "not
  checked".
- **Parallel subagents** (contract §parallel, `routines.parallel`). These cover
  how many subagents run at once, a worktree for each one that writes, what
  never runs in parallel, what a subagent gets and returns, and which state
  stays with the main agent. §picking-work takes up to `maxItemsPerRun` items
  per run.
- **Hand-off gate** (`review.handoff`, `review.fixNits`, §implementation).
  `"clean-approval"` hands a PR to the owner only once CI is green and the
  review bot has approved the head with no Blocker, Warning or Nit. With
  `fixNits`, Nits are fixed and pushed instead of carried.
- **Wait limits** (`routines.waits`): per-PR minutes, minutes per bot
  verdict, and fix cycles.
- Base routines (start of every run) read the run-discipline settings, and
  `harness-steward` and `harness-pr` follow the hand-off gate. The `core`
  section profile includes §parallel and §ledger.
- §roster recommends schedules where no two runs overlap.

### Fixed

- §implementation says how to wait for CI: never with a foreground `sleep`,
  which sandboxed sessions refuse and return from at once. Work on another
  item instead, or use the session's monitor tool or a background `sleep`.

## v1.1.0 — 2026-11-15

### Added

- **`harness-steward` skill**: the procedure for any agent or routine
  watching a PR it owns. It covers subscribing or scheduling check-ins,
  working every open item on each wake (conflict, red CI, harness-owned
  files, findings at every severity, branch-maintenance requests), handing
  off, and when to stop. The `pr-follow-through` base routine points to it.
- **Project-owned `steward` skill template**
  (`templates/project/.claude/skills/steward/SKILL.md`, seeded by `--init`).
  Claude Code reads `.claude/skills/steward/SKILL.md` from a PR's head branch
  before acting on PR events, so the project keeps its conventions there and
  follows `harness-steward` for the rest.
- **Dependabot for ai-harness** (`.github/dependabot.yml`), with
  `.github/workflows/action-pins.yml` as the pin source for the vendored
  workflows. `tools/pins.mjs --check` fails CI when `workflows/` drifts from
  it, and `--write` copies the pins across.

### Changed

- `harness-review` uses `anthropics/claude-code-action` v1.0.276 (was
  v1.0.268).
- `docs/ADOPTING.md`: keep a project's Dependabot off `harness-*` workflows
  with `exclude-paths`. Their pins arrive with harness releases.

## v1.0.2 — 2026-11-13

### Fixed

- **`harness-review` no longer fails on the install PR.** On a project's first
  install the base branch has no harness, so the review prompt cannot be built
  from it. The bot now skips that one PR with a notice, instead of failing,
  and never falls back to the PR's own prompt, which would let the PR write
  its own review. A person reviews the install PR, and `harness-check` still
  verifies its files against ai-harness.

## v1.0.1 — 2026-11-13

### Fixed

- **`sync` records the full commit SHA in the manifest.** `harness-check`
  fetches ai-harness by that exact commit to verify a sync PR, and a short SHA
  cannot be fetched.
- **The review checklist may use the prompt's placeholders.** It is inserted
  before `{{REPO}}`, `{{PR_NUMBER}}`, `{{BASE_REF}}` and `{{HEAD_SHA}}` are filled,
  so a project can ask the bot to emit a marker carrying the head SHA.

## v1.0.0 — 2026-11-13

### Added

- **Routine contract** (`kit/contract/ROUTINES.md`). The generic rules
  extracted from The Dial Book: precedence, roster, hard limits, markers,
  claims, picking work, status and type labels, order of work and
  dependencies, the state snapshot, triage, the plan gate, implementation,
  follow-through, templates, run summary, the self-learning loop and
  extension. Every section has an anchor.
- **Nine base routines** (`kit/routines/`), generated by
  `tools/gen-routines.py`, plus the loader prompt.
- **Config-driven scripts**: `sections`, `lessons`, `state`, `gates`,
  `verify` and `review-prompt`, with `lib/config` and `lib/glob`.
- **Hook engine**, config-driven, that makes harness-owned files read-only.
- **Skills** `harness-gates`, `harness-pr`, `harness-review`,
  `harness-extend`, `harness-issue`, and the agent `harness-reviewer`.
- **Workflows** `harness-review`, `harness-state` and `harness-check`.
- **`tools/sync.mjs`**: install and upgrade by vendoring, with a sha256
  manifest, settings merge and `--init` templates.
- **Docs**: boundaries, adopting, extending, config, versioning and
  contributing.
