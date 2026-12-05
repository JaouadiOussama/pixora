# 0022. The Tech Lead approves every change to the CI pipeline

- Status: Accepted
- Date: 2026-12-05

## Context

The CI pipeline (`.github/workflows/**`, `.github/actions/**`, and the hub's `templates/workflows/**` that every repository copies) decides what the merge gate trusts. Until now a change to it needed the Code Reviewer and the Security Engineer ([ADR-0021](0021-agents-merge-without-the-owner.md)), but no one on the team owned it: any engineer could reshape the pipeline as part of a task.

The owner asked that only the Tech Lead control CI changes. Every agent pushes with the same GitHub token from the same Linux user, so GitHub cannot tell the agents apart: a rule on who may _push_ these files can't be enforced. A rule on who must _approve_ them can, because the merge gate reads each role's verdict.

## Decision

- The Tech Lead owns the pipeline. A PR that changes `.github/workflows/**`, `.github/actions/**` or the hub's `templates/workflows/**`, or whose type is `ci`, merges only with the Tech Lead's approval (`pixora-review --role tech-lead`) on its head commit, in addition to the Code Reviewer's and the Security Engineer's.
- Engineers keep writing CI changes (the Backend Engineer owns CI work); the Tech Lead reviews them when the PR reaches Merging, before running `pixora-merge`. The approver of a pipeline change is never its author.
- `pixora-merge` enforces it (`tools/pixora-merge/policy.mjs`); [merge-gate.md](../merge-gate.md) section 4 lists it.

This is the code-owner model GitHub provides for the same need: [about code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) makes an owner's review mandatory for the paths they own.

## Consequences

- Every pipeline change gets three reviews: correctness (Code Reviewer), security (Security Engineer), ownership and consistency across repositories (Tech Lead).
- The Tech Lead, which runs one task at a time, reviews CI changes during its merge run, so there is no extra hand-over.
- `.github/dependabot.yml`, PR templates and other `.github` files still need the Security Engineer only.
- When the `pixora-review` GitHub App and the `merge-gate` check arrive ([ADR-0020](0020-merge-gate.md)), the same rule moves with the policy code.

## Alternatives considered

- **Only the Tech Lead writes and pushes CI files**, enforced by removing the Workflows permission from the shared token and giving the Tech Lead its own token. Rejected: CI work would move to the coordinator (Opus, one task at a time), the Tech Lead would both write and merge pipeline changes, and both tokens belong to the same account and Linux user, so it only guards against mistakes.
- **A `CODEOWNERS` file with required code-owner review.** Rejected for now: every PR comes from the owner's account, which can't approve its own PRs, and the agents have no GitHub identity of their own until the App exists.
