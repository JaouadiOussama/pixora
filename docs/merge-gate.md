# Merge gate

How a pull request gets into `main` in every Pixora repository: who approves it, who merges it, and what is checked first.

Decisions: [ADR-0021](decisions/0021-agents-merge-without-the-owner.md) (the team merges; the owner is informed, not a gate), building on [ADR-0020](decisions/0020-merge-gate.md) (ruleset, review roles, the `pixora-review` App), and [ADR-0024](decisions/0024-branches-need-not-be-up-to-date.md) (a branch doesn't have to be up to date with `main`). The review workflow itself (who reviews, how many rounds) is in [agents/README.md](../agents/README.md).

## 1. The principles

Every agent works through the owner's GitHub account, so to GitHub an agent _is_ the owner. The gate therefore relies on rules checked by code, not on agents behaving:

- **Separation of duties.** Three different agents write, approve and merge each PR: an engineer writes it, the reviewers approve it, the Tech Lead merges it. An author is never its own reviewer.
- **Approvals are per commit.** An approval counts only for the commit it was given on; any new push needs a new review.
- **Two-person rule on the controls.** A change to CI, the gate, dependencies or the team's own rules needs a second approval, from the Security Engineer.
- **Policy as code.** The [`pixora-merge`](../tools/pixora-merge/README.md) command decides from the PR's facts (title, size, files, review verdicts, CI), never from labels, and is the only way an agent merges.
- **The owner is informed, not a gate.** Nothing waits for the owner. They can comment, reopen or revert at any time.

## 2. The ruleset on `main`

- Pull request required; **squash merge only**; linear history; review threads resolved before merging; no force pushes, no deletion of `main`.
- **No bypass actors.** Required approvals are set to 0, because every PR comes from the owner's account and GitHub never lets an account approve its own PR: approvals are checked by `pixora-merge` (and by the `merge-gate` check once Actions run).
- **Auto-merge is off** in the repository settings; agents merge only through `pixora-merge`.
- **Agents' token:** a fine-grained personal access token limited to the Pixora repositories, with only _Contents_, _Pull requests_, _Issues_ and _Workflows_ (read and write) and _Metadata_ (read). It can't change settings, rulesets or secrets. _Workflows_ only lets it push `.github/workflows/` files; the Tech Lead approves every such change ([ADR-0022](decisions/0022-tech-lead-approves-ci-changes.md)).
- **Required status checks**, from GitHub Actions only (so another app can't report them):
  - Hub (since 2026-12-05): `docs`, `checks / pr-title`, `checks / pr-size`, `checks / dependency-review`.
  - `pixora-user-service` (since 2026-12-06): `build / build`, `image / image`, `pr-checks / pr-title`, `pr-checks / pr-size`, `pr-checks / dependency-review`.
  - `pixora-web` and `pixora-gateway` (since 2026-12-07): the same five as `pixora-user-service`.
  - The other repositories get their CI checks added once their first CI run has reported them on `main`. A check that never reports would block every PR.
  - Later, the `merge-gate` check (the same policy as `pixora-merge`), when its workflow exists.
- **Branches don't have to be up to date before merging.** Updating a branch changes its head commit, and every approval is tied to the head commit, so each update would mean a new review round. Squash merges and linear history already refuse a PR that conflicts with `main`, and `main`'s own CI catches the rare clean-merge break ([ADR-0024](decisions/0024-branches-need-not-be-up-to-date.md); [GitHub: about protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-status-checks-before-merging)). `pixora-merge` follows the same rule.

## 3. Reviews: `pixora-review`

The Code Reviewer, the Security Engineer, the DBA, the Architect and the Tech Lead (for CI changes) submit their verdict with [`pixora-review`](../tools/pixora-review/README.md):

```bash
pixora-review submit --repo pixora-user-service --pr 42 \
  --role code-reviewer --verdict approve --body-file review.md
```

- `--role` is `code-reviewer`, `security`, `dba`, `architect` or `tech-lead`; it is written as a marker on the first line, so the gate knows which role gave which verdict.
- The verdict is attached to the PR's **current head commit**.
- **With the `pixora-review` GitHub App** (planned): a real GitHub review from a separate identity, whose key lives under a separate Linux user (`multica-reviewer`) that runs the review agents. Then `PIXORA_MERGE_REQUIRE_APP=true` makes the gate accept App reviews only.
- **Until the App is installed:** `PIXORA_REVIEW_MODE=comment` posts the same verdict as a PR comment with the reviewed commit, and the gate reads it from there.

### Who wakes the Code Reviewer

Every mention starts an agent run, so only the last specialist wakes the Code Reviewer ([ADR-0034](decisions/0034-fewer-wake-up-runs-and-one-cleanup-issue-per-repository.md)):

1. The Code Reviewer asks every specialist it needs in **one comment** on the sub-issue, and names each role.
2. A specialist submits its verdict first, then checks that comment. A review is **pending** when a role named there has no `pixora-review` verdict on the PR's head commit; "changes requested" is a verdict, so it isn't pending.
3. If no review is pending, the specialist mentions the Code Reviewer in its summary. Otherwise its summary says whose review is pending, without a mention.

A mention is only a wake-up, not proof that every review is in. Before approving, the Code Reviewer checks that every specialist **it asked**, and every role in section 4 except `tech-lead`, has approved the head commit.

## 4. Which approvals a PR needs

| Role            | Required when the PR                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `code-reviewer` | always                                                                                                                                                                                                                                                                                                                                                                                     |
| `security`      | changes security code or configuration (any `security` package, `application*.yml`, the hub's `keycloak/**`), upload and photo handling (`media`, `upload` packages), `pom.xml`, `package.json`, Dockerfiles or Compose files, `.github/**`, `.mvn/**`, or the team's rules and tools (`CLAUDE.md`, `.claude/**`, hub `agents/**`, `templates/**`, `tools/**`); or is a `ci` or `build` PR |
| `dba`           | adds or changes a database migration (`db/migration/**`)                                                                                                                                                                                                                                                                                                                                   |
| `architect`     | has more than 400 changed lines, is a breaking change (`!` in the title), changes a contract (hub `contracts/**`), or changes a `.gitattributes` file                                                                                                                                                                                                                                      |
| `tech-lead`     | changes the pipeline: `.github/workflows/**`, `.github/actions/**` or the hub's `templates/workflows/**`, or is a `ci` PR ([ADR-0022](decisions/0022-tech-lead-approves-ci-changes.md)). The Tech Lead reviews it when the PR reaches Merging, before running the gate                                                                                                                     |

A `.gitattributes` file decides which files the size rule skips. When a PR changes one, the Architect checks that every file marked `linguist-generated` really is generated, and that every file marked `linguist-vendored` is third-party data with its provenance ([ADR-0028](decisions/0028-vendored-third-party-data.md), decision 4).

The latest verdict of each required role on the head commit must be _approve_, and no role may have asked for changes on it. The lists live in [`tools/pixora-merge/policy.mjs`](../tools/pixora-merge/policy.mjs); changing them changes `tools/**`, so it needs the Security Engineer's approval too.

## 5. What `pixora-merge` checks before merging

| Rule                  | Refused when                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The PR is mergeable   | It is closed, a draft, targets another branch, or has conflicts with `main` (being behind `main` without conflicts is fine, see section 2). While GitHub hasn't computed whether it conflicts (`mergeable: null`), it asks again a few times, then refuses: run it again                                                                                                                                                                         |
| The title             | It isn't a Conventional Commit ending with the issue key (Dependabot: no key)                                                                                                                                                                                                                                                                                                                                                                    |
| The size              | More than 800 changed lines (counted like the `pr-size` check: no lockfiles, snapshots, binaries, generated files, vendored third-party data: [ADR-0028](decisions/0028-vendored-third-party-data.md))                                                                                                                                                                                                                                           |
| The approvals         | A required role hasn't approved the head commit, or any role asked for changes on it                                                                                                                                                                                                                                                                                                                                                             |
| CI on the head commit | A check failed or is still running; only the latest run of each check counts, so a failed run that was started again doesn't block. **If no CI ran** (Actions unavailable, or GitHub didn't start the jobs: "The job was not started because…"), it runs the repository's full checks itself in a clean worktree on the PR merged into `main` (`./mvnw verify`, or `npm ci && npm run check`) and refuses if they fail or if the merge conflicts |
| `main` is green       | The latest CI on `main` failed, unless the PR is a `fix`. Dependabot update jobs (workflow runs with the event `dynamic` and a path under `dynamic/dependabot/`) don't count: a failed update is not a failed build                                                                                                                                                                                                                              |

If every rule holds it squash-merges with `--match-head-commit`, so a commit pushed after the review can't slip in, and posts its report on the PR. If not, it posts the reasons and merges nothing; the Tech Lead routes the PR to whoever can fix each reason.

## 6. The whole flow

```mermaid
sequenceDiagram
    autonumber
    participant E as Engineer
    participant GH as GitHub
    participant R as Reviewers<br/>(Code Reviewer + Security / DBA / Architect)
    participant TL as Tech Lead
    participant G as pixora-merge

    E->>GH: Push the branch, open the PR (full checks run locally first)
    E->>R: Sub-issue to Review
    R->>GH: Verdicts on the head commit (pixora-review)
    R->>TL: Approved: sub-issue to Merging
    TL->>G: pixora-merge --repo --pr --dir
    G->>GH: Facts: PR, files, size, verdicts, CI, main
    alt Every rule holds
        G->>GH: Squash-merge, pinned to the reviewed commit
        G->>GH: Report on the PR
        TL->>E: Sub-issue back to the engineer for finalize-task
    else A rule fails
        G->>GH: Report with the reasons
        TL->>E: Back to whoever can fix it (engineer or reviewer)
    end
```

## 7. Limits

- **The gate protects against mistakes, not a deliberately misbehaving agent.** Every agent uses the owner's account, and `multica-agent` is in the `docker` group (equivalent to root on the laptop). Until the `pixora-review` App and the separate `multica-reviewer` user exist, any agent could post a review marker. Against the realistic risk, agent mistakes, the rules hold.
- **Without Actions, the gate isn't enforced by GitHub.** An agent that ignored its instructions could call `gh pr merge` directly. Every merge made through the gate leaves a `pixora-merge` report on the PR, so a merge without one stands out.
