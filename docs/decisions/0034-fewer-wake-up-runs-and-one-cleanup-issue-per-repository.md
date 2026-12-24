# 0034. Wake the Code Reviewer once per round; one cleanup issue per repository

- Status: Accepted
- Date: 2026-12-24

## Context

Every agent run reads the rules and the code again, so a run that does nothing still costs part of the shared usage limit. The owner asked for faster progress without lowering quality. The three profile stories (PIXO-107, PIXO-108, PIXO-109) showed two sources of empty runs:

- **The Code Reviewer is woken by each specialist.** When a PR needs the Security Engineer, the DBA or the Architect, the Code Reviewer asks them and waits. Each specialist's summary mentions the Code Reviewer, and each mention starts a run. On PIXO-183, three of the Code Reviewer's six runs only said "this approval is already counted" or "my verdict waits for the DBA".
- **Cleanup issues multiply.** [ADR-0025](0025-size-pull-requests-by-goal.md) (decision 3) keeps one `cleanup: <repo>` sub-issue per repository per story. The three stories had 55 sub-issues; 9 of them were cleanups, each with its own grooming, review, merge and finalize runs. As sub-issues of their story, they also keep the story open until they are done.

What the sources say:

- Notify only the people who need to act; every interruption has a cost ([Google engineering practices: speed of code reviews](https://google.github.io/eng-practices/review/reviewer/speed.html)).
- Batch small, unrelated cleanups instead of opening one change per item, while keeping each change to one goal ([Google engineering practices: small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html)).

## Decision

1. **A specialist mentions the Code Reviewer only when it needs to act:** when the specialist asks for changes, or when no other review the Code Reviewer asked for is still pending on the head commit. Otherwise the specialist's summary says whose review is still pending, without a mention. The specialist checks with the merge gate's dry run (`pixora-merge --dry-run`), which lists the roles that haven't approved the head commit; `code-reviewer` in that list is expected, since the Code Reviewer gives its verdict last. A specialist submits its verdict before it checks, so when two finish at the same time, the later check sees both.
2. **One open cleanup issue per repository**, not per story. Follow-ups outside a PR's goal go to the repository's open `cleanup: <repo>` issue: an issue in the Pixora project, not a sub-issue of any story, in Backlog, assigned to the Tech Lead. The first follow-up creates it, later ones extend it. The Tech Lead plans it like any other work when it holds about one PR's worth (up to 400 lines), when an accepted Medium security finding is in it, or before the last story of an epic goes to acceptance. Once its PR is merged it is closed, and the next follow-up opens a new one.
3. **Nothing else changes:** the review checklist, the size bands, the required approvals per commit ([merge-gate.md](../merge-gate.md)) and the specialists' triggers.
4. **This amends** decision 3 of ADR-0025; its other decisions stand.

## Consequences

- About one to three fewer Code Reviewer runs per PR that needs specialists, and fewer cleanup issues, so the same usage limit delivers more features.
- Stories close without waiting for their cleanups.
- Each specialist runs one more read-only command (the dry run) before ending its run.
- Cleanup work waits longer before it is done. The planning triggers in decision 2 bound that wait, and accepted Medium security findings are planned at once.

## Alternatives considered

- **The Code Reviewer gives its verdict first and the last approver hands the PR to the Tech Lead:** fewer runs again, but the Code Reviewer would no longer see the specialists' findings before its verdict, and the routing of review rounds (engineer, senior engineer, owner) would be spread over four roles.
- **The Tech Lead closes merged sub-issues instead of the engineer:** saves one engineer run per sub-issue, but the Tech Lead runs one task at a time and would wait for CI on `main` after every merge, holding up planning and other merges.
- **Plan larger sub-issues:** ADR-0025 already allows up to 800 lines when cutting would leave pieces that can't stand alone; going further would cost the review quality the 400-line target protects.
- **Keep one cleanup issue per story:** the current problem.
