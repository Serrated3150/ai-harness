# Extending the harness in your project

Every customisation a project needs has a **project-owned** home. You never
edit harness-owned files ([BOUNDARIES.md](BOUNDARIES.md)). If something you
need has no home below, that is a missing extension point: open an
`extension-point` issue on ai-harness.

Project files add and tighten; they never relax a contract hard limit
(contract `§precedence`).

## 1. Configuration: `.harness/config.json`

Mechanical behaviour: what the hook protects, what is linted, which gates
run, how the review bot is tuned. The full reference is
[CONFIG.md](CONFIG.md).

```json
{
  "protect": {
    "immutableOnMain": ["db/migrations/*.sql"],
    "botBranchOnly": [{ "paths": ["e2e/__snapshots__/**"], "branches": ["^visual/rebaseline-"], "why": "Baselines change after deploy." }],
    "appendViaFragments": [{ "file": "CHANGELOG.md", "fragments": "changelog.d/" }]
  },
  "lint": [
    { "glob": "src/**/*.{ts,tsx}", "cwd": ".", "command": ["node_modules/.bin/eslint", "--no-warn-ignored", "{file}"], "requires": "node_modules/.bin/eslint" }
  ],
  "gates": {
    "web": { "paths": ["src/**"], "steps": [
      { "name": "typecheck", "run": "npm run --silent typecheck" },
      { "name": "unit", "run": "npx vitest run --reporter=dot" }
    ] }
  }
}
```

The `protect` rules are checked on the edit, on the commit and again on the
push, so a commit made without `git commit` does not get round them. The hook
reads the command before it runs: it cannot see the commit that
`git add … && git commit … && git push` is about to make, or a push made inside
a script. A rule that must hold against those too needs a CI check in your
project.

**Run discipline** is configuration too. A project whose runs stop part-way,
or that wants routines to work several items in parallel and hand PRs over
only after a clean review-bot approval, turns it on here rather than in an
overlay:

```json
{
  "routines": {
    "ledger": true,
    "budget": { "newWorkMinutes": 70, "endMinutes": 90 },
    "parallel": { "maxAgents": 4, "maxItemsPerRun": 8 },
    "waits": { "prMinutes": 60, "verdictMinutes": 25, "fixCycles": 3 }
  },
  "review": { "handoff": "clean-approval", "fixNits": true }
}
```

A longer budget needs a longer slot: re-space the routines' schedules so no
two runs overlap (contract §roster). The run ledger needs the harness stop
hook, which `harness sync` wires in `.claude/settings.json`.

## 2. Project rules: `.harness/PROJECT.md`

Anything every routine must know about this project: areas, hard contracts,
the trust boundary and owner-only gates, which docs each change updates,
the PR template, test lanes and how tests are tagged, where open decisions
live, who may ask a routine to maintain its PR. Routines read it right after
the contract.

## 3. One routine: `.harness/routines/<slug>.md`

**Add** project-specific steps to a base routine:

```markdown
# PR review — project overlay

- A PR touching `db/migrations/` must say in its body that merging applies the
  migration to production.
- Visual changes: a `major` ledger entry needs the owner's `visual-approved`
  label.
```

**Replace** a base routine when its shape doesn't fit. Make the first line
`replace: true` and write the routine's full job below it. The base still
loads the contract, lessons and snapshot, and the contract's hard limits
still apply.

## 4. A routine of your own

1. Write its whole job in `.harness/routines/<new-slug>.md`.
2. Add `.harness/lessons/<new-slug>.md` and a row in `.harness/routines/README.md`.
3. Create a scheduled task from the loader (`.harness/kit/routines/LOADER.md`),
   with `.harness/kit/routines/custom.md` as the file to read and `<new-slug>`
   as its slug. The custom entry point loads the contract, lessons and
   snapshot, then follows your file.

## 5. The review bot: `.harness/review-checklist.md`

Appended to the harness review prompt, and read from the PR's base branch.
Write per-area instructions: security rules, schema rules, design rules, test
expectations. It may use the prompt's placeholders (`{{REPO}}`,
`{{PR_NUMBER}}`, `{{BASE_REF}}`, `{{HEAD_SHA}}`), for example to have the bot
emit a project marker that carries the head SHA. Tune the turn budget in `config.json` `review`.

The job fails when the bot finished without posting a review of the head, and
each review says which changed files it read in full. Re-run a failed job once.
Set `review.requirePosted` to `false` to let it pass without a review.

### The author checklist

`.harness/author-checklist.md` (`routines.authorChecklist`) is where what
reviewers keep finding reaches the authors (contract `§author-checklist`,
`§learning`). Every routine and session reads it before a plan and before a
push. Add an item with the evidence when the same finding has come back on
three pull requests. When a script can make the check, add it as a gate and
move the item under "Checked by a script".

### The scorecard

`harness-rft.yml` publishes `rft.md` to the `routine-metrics` branch once a
day (contract `§scorecard`). Tune it with `scorecard` in `config.json`: name
your branch conventions in `scorecard.origins`, and your bots' branches in
`scorecard.exclude`. It measures authors and the learning loop. Nobody, author
or reviewer, may move a number by doing less.

## 6. Skills, subagents, hooks, permissions

Add your own under `.claude/` with any name that does **not** start with
`harness-`:

- `.claude/skills/new-migration/SKILL.md`
- `.claude/skills/steward/SKILL.md`: your conventions for watching a PR (who
  may ask for a rebase, how long CI may take, owner-only findings). Claude
  Code reads this path before acting on a PR's events. Keep it to project
  specifics and let it follow `harness-steward` for the procedure.
- `.claude/agents/db-reviewer.md`
- a project hook or permission in `.claude/settings.json`. `harness sync`
  keeps every entry it didn't write.

## 7. Section profiles for your own docs

Let routines load your long docs by section:

```json
{ "contract": { "profiles": { "intake-project": ["§2", "§6.5", "Quality gates"] } } }
```

Then run `node .harness/kit/scripts/sections.mjs --file docs/RULES.md --profile intake-project`.

## 8. Lessons

Routines record lessons in `.harness/lessons/<slug>.md` through reviewed PRs
(contract `§learning`). Lessons are project-owned and travel with the project.
A lesson that would help every project belongs upstream: open an issue
linking it.

Changes that bind routines (`shared.md`, the *Learns from* column, an overlay)
wait for the owner by default. To delegate that, name an independent reviewer in
`.harness/PROJECT.md` and add it under `.claude/agents/` (contract `§learning`,
*Delegated approval*):

```markdown
- **Delegated approval:** the `gatekeeper` agent approves learning PRs and
  changes to the routines' rules in the owner's place (contract §learning).
  A change that loosens the `gatekeeper` or widens this rule stays the owner's.
```

## What is not an extension point

- **Editing anything under `.harness/kit/`** or a `harness-*` skill, agent or
  workflow. Open an issue instead.
- **Relaxing a contract hard limit** in any project file.
- **Changing a routine's schedule, model or connectors from a routine.** Those
  belong to the owner, in the scheduler.
