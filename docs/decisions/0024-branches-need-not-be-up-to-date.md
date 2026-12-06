# 0024. A pull request doesn't have to be up to date with `main` to merge

- Status: Accepted
- Date: 2026-12-06

## Context

Three ADRs say a branch must be up to date with `main` before it merges: [ADR-0012](0012-trunk-based-development-with-small-squash-merged-prs.md) (the `main` protection), [ADR-0020](0020-merge-gate.md) decision 1 (the ruleset) and [ADR-0021](0021-agents-merge-without-the-owner.md) decision 2 (the rules of `pixora-merge`). `pixora-merge` refuses a branch that is behind `main`. On 2026-12-05 the ruleset on the hub's `main` was set without that requirement, and [merge-gate.md](../merge-gate.md) section 2 says why, while its section 5 still lists "behind `main`" as a refusal. The docs contradict each other.

In Pixora, an up-to-date requirement collides with another rule: **an approval counts only for the commit it was given on** (ADR-0020, ADR-0021). Updating a branch creates a new head commit, so every update voids every approval and starts a new review round. On PR #11 (PIXO-7) all three required reviewers approved four different head commits. Each time another hub PR merged first, the gate refused the branch as behind `main`, although none of those `main` commits touched a file of the PR. With one shared usage limit and at most three tickets in flight, each extra round costs real capacity.

What the requirement buys is that CI has run on the code as it will be on `main`. A PR whose diff is clean can still break `main` when it merges after another one (a "semantic" conflict: one PR renames a method that the other one starts calling). GitHub describes the trade-off for its two status-check modes (checked on 2026-12-06):

- **Strict** ("require branches to be up to date"): "More builds may be required, as you'll need to bring the head branch up to date after other collaborators update the target branch."
- **Loose:** "You'll have fewer required builds [...]. Status checks may fail after you merge your branch if there are incompatible changes with the base branch."

GitHub also dismisses a stale approval when "the diff changes", including after **Update branch** or when "the merge base changes", the same rule as Pixora's per-commit approvals ([GitHub: about protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)). Strict checks plus stale-approval dismissal is the exact loop PR #11 went through.

The common answer to that loop is a **merge queue**: CI runs on each PR merged with the latest `main` and the PRs ahead of it, and nobody updates or re-reviews the branch. GitHub's queue "provides the same benefits as the **Require branches to be up to date before merging** branch protection, but does not require a pull request author to update their pull request branch" ([GitHub: merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)). GitLab merge trains and Bors (Rust's "not rocket science rule") work the same way. But GitHub's merge queue is "available in any public repository owned by an organization, or in private repositories owned by organizations using GitHub Enterprise Cloud" ([GitHub: managing a branch protection rule](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule)), and the Pixora repositories belong to a personal account.

The forces: every merged commit is reviewed as it is (ADR-0021); `main` stays green, and a red `main` stops other merges (ADR-0021); small PRs and at most three tickets in flight mean few PRs compete for `main` at the same time; seven repositories, so most PRs never share a repository with another open PR.

## Decision

1. **A pull request doesn't have to be up to date with `main` to merge.** Neither the `main` ruleset (loose status checks: `strict_required_status_checks_policy: false`) nor `pixora-merge` requires it. `pixora-merge` merges the reviewed head commit as it is, pinned with `--match-head-commit`.
2. **A PR that conflicts with `main` is still refused**, by `pixora-merge` (GitHub reports it as not mergeable) and by GitHub itself (a squash merge can't be made). The engineer merges `origin/main` into the branch, resolves the conflict, and the PR is reviewed again.
3. **`main`'s own CI catches the rare clean-merge break** after the merge, and ADR-0021's rule applies: while `main` is red, only a `fix` (or a revert, typed `fix`) merges.
4. **A merge queue replaces this decision when one is available**: if the repositories move to an organization, or `pixora-merge` gets the same ability. The queue tests the merged result before the merge, without a new review round.
5. **This changes** the up-to-date requirement of ADR-0012 (the `main` protection), ADR-0020 decision 1 (the ruleset) and ADR-0021 decision 2 (the first rule of `pixora-merge`). The rest of those decisions stands.

## Consequences

- A reviewed PR merges on the commit its reviewers approved, even when other PRs merged in the meantime. Nobody updates a branch only to satisfy the gate, and approvals aren't voided for nothing. PR #11 can merge on `4eb64bd`.
- A semantic conflict between two PRs that each pass CI is found on `main`, after the merge, not before. It stops other merges until it is fixed or reverted. With small PRs, seven repositories and three tickets in flight, it should be rare, and the cost is one `fix` or revert PR.
- That safety net needs CI on `main`. The hub runs it on every push to `main`. A service repository gets it with its CI workflow. When no CI runs at all (Actions unavailable), `pixora-merge` runs the repository's checks on the PR's head commit, not on the merged result, so a clean-merge break shows up only in the next PR that merges `origin/main`.
- Changed: `pixora-merge` no longer collects or checks whether the branch is behind `main` (`tools/pixora-merge/`), [merge-gate.md](../merge-gate.md) section 5, the [engineering guidelines](../engineering-guidelines.md) (branches) and the Tech Lead's role (refusal reasons).

## Alternatives considered

- **Keep the up-to-date requirement in `pixora-merge` (strict), and say so in merge-gate.md:** CI always runs on the code as it will be on `main`. But every merge on `main` voids the approvals of every other open PR in that repository, as on PR #11, and most of those re-reviews find nothing because the PRs don't share files.
- **Let approvals survive a clean update:** the gate would accept an approval given on an older commit when the PR's own diff (`git diff main...head`) is unchanged and the update only merged `origin/main`. It keeps strict checks without new review rounds, but the engineer still updates the branch and waits for CI before every merge, and the gate would trust a comparison of diffs instead of the reviewed commit, a weaker form of ADR-0021's rule.
- **A merge queue now:** the industry answer and the best of both, but GitHub's queue needs an organization-owned repository, and writing one into `pixora-merge` is more than the current volume of PRs justifies. Kept as decision 4.
- **Refuse a branch only when `main` changed one of its files:** fewer refusals than strict, but it doesn't catch the case strict exists for, a break across files.
