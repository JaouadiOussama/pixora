# 0025. Size pull requests by goal; fix small findings in the same pull request

- Status: Accepted; decision 3 amended by [0034](0034-fewer-wake-up-runs-and-one-cleanup-issue-per-repository.md)
- Date: 2026-12-06

## Context

The first story, PIXO-3 (log in), grew to 28 sub-issues. About 15 came from the plan, most of them one-time foundations (a scaffold per repository, the Keycloak realm, the contracts, the Compose stack). About 8 more were follow-ups filed from reviews, one issue per small finding. And setup work for one repository was split into several issues (the scaffold in one, the CI workflow in another).

[ADR-0012](0012-trunk-based-development-with-small-squash-merged-prs.md) and the [engineering guidelines](../engineering-guidelines.md#3-pull-requests-one-goal-small-size) set the size bands: up to 400 lines is normal, 401 to 800 needs the Architect's approval, over 800 is refused. Planning treated 400 as a hard limit, so work was cut into pieces that don't stand on their own.

In this team, every issue costs 5 to 8 agent runs (grooming, implementation, each reviewer, the merge, finalizing), and each run reads the whole context again. Too many small issues use the shared usage limit without making review any better.

What the sources say:

- One goal per change, kept small, but don't split a change into pieces that don't make sense alone; there is no fixed limit ([Google engineering practices: small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html)).
- Review finds the most defects at about 200 to 400 lines at a time ([SmartBear: the Cisco code review study](https://smartbear.com/learn/code-review/best-practices-for-peer-code-review/)).
- "Clean it up later" rarely happens: ask for small cleanups in the current change ([Google engineering practices: handling pushback](https://google.github.io/eng-practices/review/reviewer/pushback.html)).

## Decision

1. **400 lines is a target, not a limit.** Plans and grooming aim for 400 or less. A sub-issue may be planned up to 800 lines when cutting it would leave pieces that don't work and can't be tested on their own. The size bands don't change: over 400 still needs the Architect, over 800 is still refused.
2. **Small findings are fixed in the same pull request.** A reviewer asks for a small fix within the PR's goal now (a few lines, no new design), as a blocking finding, and lists every finding in the same round. Only work outside the PR's goal becomes an issue.
3. **One cleanup issue per repository per story.** Follow-ups outside a PR's goal go to the story's `cleanup: <repo>` sub-issue in Backlog, created by the first follow-up and extended by the next ones. The Tech Lead plans it like any other sub-issue.
4. **A repository's setup is one issue:** the scaffold, the CI workflow, the PR template and `CLAUDE.md` together, within the size bands.
5. **This amends** the splitting rule of ADR-0012 and the engineering guidelines (section 3); the size bands stay.

## Consequences

- Fewer, more complete sub-issues per story, and fewer agent runs per story.
- More PRs between 400 and 800 lines, so the Architect reviews more often.
- A review round can ask for more fixes, but they happen while the code is fresh, without a new issue's grooming and review.

## Alternatives considered

- **Keep 400 as a hard limit:** the current problem; pieces that don't stand alone and many runs per story.
- **Raise the hard limit to 800 for everything:** loses the review quality the 400-line target protects for normal changes.
- **Leave small findings as separate issues:** they rarely get done, and each costs a full issue cycle.
