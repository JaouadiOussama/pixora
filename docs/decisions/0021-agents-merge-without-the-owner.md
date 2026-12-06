# 0021. The team merges its own pull requests; the owner is informed, not a gate

- Status: Accepted; the up-to-date requirement of decision 2 amended by [0024](0024-branches-need-not-be-up-to-date.md)
- Date: 2026-12-01

## Context

[ADR-0020](0020-merge-gate.md) made the owner the final approver of every risky pull request, and of every PR during the pilot, through a GitHub environment. On 2026-12-01 the owner decided not to be in the delivery path at all: the team should plan, build, review and merge on its own, "with the recommended way of merging", so the project shows what the agents can do alone. The same day, GitHub Actions were unavailable on the account (a billing lock under review by GitHub Support), so no check that relies on Actions could run.

What the recommended practice requires, without a human approver:

- **Independent review before merge.** The author never approves their own change; a different reviewer approves the exact commit that is merged ([Google engineering practices: code review](https://google.github.io/eng-practices/review/); [GitHub: required reviews and dismissing stale approvals](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-a-pull-request-before-merging)).
- **Separation of duties** between who writes, who approves and who merges ([NIST SP 800-53 Rev. 5, AC-5](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)), and a **two-person rule** for changes to the controls themselves (CI, the gate, the team's rules), so no single actor can weaken a check ([SLSA v1.0 source track: two-party review](https://slsa.dev/spec/v1.0/threats)).
- **Policy as code:** the merge conditions are evaluated by a program, not remembered by people ([NIST SP 800-204D](https://csrc.nist.gov/pubs/sp/800/204/d/final) on automated policy enforcement in CI/CD pipelines).
- **Everything CI runs passes on the commit that is merged**, and a red `main` stops other merges ([DORA: trunk-based development and continuous integration](https://dora.dev/capabilities/trunk-based-development/)).

## Decision

1. **The owner is not a gate.** No story, plan, ADR or pull request waits for the owner. The owner is informed (mentioned on finished stories, accepted ADRs and escalations) and can step in at any time: comment, reopen, or revert a commit on `main`. The owner's environment approval (`owner-approval`) and the "own it" checklist of ADR-0020 are dropped.
2. **The Tech Lead merges**, and only through the hub command [`pixora-merge`](../../tools/pixora-merge/README.md). Agents never run `gh pr merge` themselves and never turn on auto-merge. `pixora-merge` evaluates the PR from facts, never from labels, and squash-merges only if every rule holds, pinned to the reviewed head commit (`--match-head-commit`):
   - the PR is open, not a draft, targets `main`, has no conflicts and is up to date with `main`;
   - its title is a Conventional Commit ending with the issue key;
   - at most 800 changed lines, counted like the `pr-size` check;
   - the latest verdict of every **required role** on the head commit is _approve_, and no role asked for changes on it;
   - CI passed on the head commit; when no CI ran (Actions unavailable), it runs the repository's full checks itself in a clean worktree (`./mvnw verify`, or `npm run check`) and requires them to pass;
   - `main` is green, or the PR is a `fix`.
3. **Required roles**, from the PR's files, size and title:

   | Role            | Required when                                                                                                                                                                                                                                                                     |
   | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `code-reviewer` | Every PR                                                                                                                                                                                                                                                                          |
   | `security`      | Security code, configuration and the Keycloak realm, upload and photo handling, dependency and build files, Docker and Compose files, `.github/**`, and the team's rules and tools (`CLAUDE.md`, `.claude/**`, hub `agents/**`, `templates/**`, `tools/**`), or a `ci`/`build` PR |
   | `dba`           | A database migration                                                                                                                                                                                                                                                              |
   | `architect`     | Over 400 changed lines, a breaking change (`!`), or a contract (hub `contracts/**`)                                                                                                                                                                                               |

   The second approval on the team's own rules is the two-person rule: the Security Engineer checks that no check, rule or permission is weakened. An author is never its own reviewer: the Architect writes ADRs, so ADRs need the Code Reviewer, not the Architect.

4. **Stories and plans go straight on.** The Product Owner moves a finished story to Ready and assigns the Tech Lead; a plan that needs an ADR waits for the ADR's merge, not for the owner. The Architect's ADR PRs are reviewed by the Code Reviewer and merged by the Tech Lead.
5. **Escalations still end with the owner**, as information they act on when they choose: the senior engineer's second failed review, a story failing acceptance twice, a red `main` nobody can fix. The issue goes to Blocked and the owner is mentioned.
6. **When GitHub Actions are available,** the same policy also runs as the required `merge-gate` status check, so GitHub itself refuses a merge that breaks it, whoever presses the button. Until then the rules hold because the agents can only merge through `pixora-merge`, and the `main` ruleset still forces every change through a squash-merged PR.
7. **This replaces** ADR-0020's decisions 3 (owner approval) and 6 (pilot with auto-merge off) and its owner tier; its ruleset, the `pixora-review` App and the role markers stay. It also replaces ADR-0019's "a migration PR is merged by hand" (now: the DBA's approval is required) and ADR-0012's owner approval for 401–800 lines (now: the Architect's).

## Consequences

- Work flows end to end without waiting for the owner; the owner's attention goes to what they choose to look at.
- A wrong merge is undone by a revert, not prevented by a person: reviews, CI and the two-person rule on the controls carry the weight. The Code Reviewer's step-up rules (more rounds, missed bugs) matter more.
- Until the `pixora-review` App exists, every agent uses the owner's account, so a review marker could be posted by the wrong agent; the gate catches mistakes, not a deliberately misbehaving agent (the same limit as ADR-0020).
- Changed: `docs/merge-gate.md`, the code-review, implement, finalize, ADR, story and plan skills, the Tech Lead, DBA and reviewer roles, the workspace context, `agents/README.md`, the engineering guidelines, the hub `CLAUDE.md`. The merge-watcher autopilot isn't needed: the Tech Lead merges and hands the sub-issue to finalize-task in the same run.

## Alternatives considered

- **Keep the owner as the gate for risky PRs (ADR-0020):** safest, but the owner decided not to be in the path.
- **GitHub auto-merge with no owner tier:** needs the required `merge-gate` check, which needs Actions; unavailable now. It becomes an addition (decision 6), not a replacement.
- **The Code Reviewer merges what it approved:** fewer hand-offs, but the approver would also be the merger; keeping them apart costs one hand-off and keeps duties separate.
- **Labels or plain comments as approvals:** any agent could add them; markers on a reviewed commit, checked by code, are stricter.
