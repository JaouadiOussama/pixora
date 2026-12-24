# 0034. Wake the Code Reviewer once per round; one cleanup issue per repository

- Status: Accepted
- Date: 2026-12-24

## Context

Every agent run reads the rules and the code again, so a run that does nothing still costs part of the shared usage limit. The owner asked for faster progress without lowering quality. The three profile stories (PIXO-107, PIXO-108, PIXO-109) showed two sources of avoidable runs:

- **The Code Reviewer is woken by each specialist.** When a PR needs the Security Engineer, the DBA or the Architect, the Code Reviewer asks them and waits. Each specialist's summary mentions the Code Reviewer, and each mention starts a run. On PIXO-183, two of the Code Reviewer's six runs did nothing: one said its verdict still waited for the DBA, the other that the approval was already counted.
- **Cleanup issues multiply.** [ADR-0025](0025-size-pull-requests-by-goal.md) (decision 3) keeps one `cleanup: <repo>` sub-issue per repository per story. The three stories had 55 sub-issues; 9 of them were cleanups, each with its own grooming, review, merge and finalize runs. As sub-issues of their story, they also keep the story open until they are done.

There is no formal standard for either rule: they are this team's own trade-off, based on the run counts above.

## Decision

1. **Only the last specialist wakes the Code Reviewer.** A review is pending when a role the Code Reviewer named in its request comment has no verdict on the PR's head commit. A specialist submits its verdict, then mentions the Code Reviewer only if no review is pending. A mention is only a wake-up: before approving, the Code Reviewer checks that every specialist it asked, and every one the gate requires, has approved the head commit. The procedure is in [merge-gate.md section 3](../merge-gate.md#who-wakes-the-code-reviewer).
2. **One cleanup issue per repository**, not per story. Follow-ups outside a PR's goal go to the repository's `cleanup: <repo>` issue: an issue in the Pixora project, not a sub-issue of any story, assigned to the Tech Lead. Items are added only while it is in Backlog; after that, the next follow-up opens a new one. Items its PR didn't fix move to the next cleanup issue before it closes. The Tech Lead plans it when it holds about one PR's worth (up to 400 lines), or before the last story of an epic goes to acceptance.
3. **An accepted Medium security finding gets its own `fix` sub-issue** in the same story, never a line in a cleanup issue. The Tech Lead creates it when accepting the finding, and the Security Engineer approves only once it is linked. The story can't close without it.
4. **Nothing else changes:** the review checklist, the size bands, the approvals per commit and the specialists' triggers.
5. **This amends** decision 3 of ADR-0025; its other decisions stand.

## Consequences

- When a PR needs several specialists, each review round saves one Code Reviewer run per specialist after the first. A PR with one specialist saves nothing.
- Fewer cleanup issues, and stories close without waiting for them.
- If the last specialist's run stops before its summary, nobody wakes the Code Reviewer; the sub-issue stays in Review until someone restarts it.
- Cleanup work waits longer. The planning triggers in decision 2 bound that wait, and security findings don't wait with it (decision 3).

## Alternatives considered

- **Find pending reviews with the merge gate's dry run:** it lists the roles required by paths, title and size, not the ones the Code Reviewer asked, so a security review asked for outside those paths could be skipped.
- **The Code Reviewer gives its verdict first and the last approver hands the PR to the Tech Lead:** fewer runs again, but the Code Reviewer would no longer see the specialists' findings before its verdict, and the routing of review rounds would be spread over four roles.
- **The Tech Lead closes merged sub-issues instead of the engineer:** saves one engineer run per sub-issue, but the Tech Lead runs one task at a time and would wait for CI on `main` after every merge.
- **Plan larger sub-issues:** ADR-0025 already allows up to 800 lines when cutting would leave pieces that can't stand alone; going further would cost the review quality the 400-line target protects.
- **Keep one cleanup issue per story:** the current problem.
