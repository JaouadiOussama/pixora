# Continuous integration

What runs on every pull request and every push to `main`, in every Pixora repository, and why it is set up this way. The rules the checks enforce are in [engineering-guidelines.md](engineering-guidelines.md); which PRs then merge automatically is in [merge-gate.md](merge-gate.md).

## 1. One set of checks, kept in the hub

The checks are **reusable workflows** in this hub's `.github/workflows/`. Each repository has one small `ci.yml`, copied from `templates/workflows/`, that calls them. A check changes once, here, through a PR the Security Engineer and the Tech Lead also approve ([ADR-0022](decisions/0022-tech-lead-approves-ci-changes.md)), and every repository runs the new version on its next run.

| Reusable workflow | Jobs                                       | What it checks                                                                                                                                                                                                        | Used by                      |
| ----------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `pr-checks.yml`   | `pr-title`, `pr-size`, `dependency-review` | The PR title is a Conventional Commit ending with the issue key; the size rule (≤ 400 normal, 401–800 labelled `size/L`, > 800 fails); no new dependency with a known high or critical vulnerability                  | Every repository and the hub |
| `java-ci.yml`     | `build`                                    | `./mvnw verify` on Java 25: formatting, Error Prone and NullAway, unit, slice, integration (Testcontainers), contract and ArchUnit tests, coverage; then the SonarQube Cloud quality gate on new code                 | The services and the gateway |
| `web-ci.yml`      | `build`                                    | Formatting, lint, tests with coverage, the production build; then the SonarQube Cloud quality gate                                                                                                                    | pixora-web                   |
| `image.yml`       | `image`                                    | Builds the container image and scans it with Trivy (a fixable high or critical vulnerability fails); on `main`, pushes the amd64 + arm64 image to GHCR (`sha-<commit>`, `main`) with provenance and SBOM attestations | The seven deployable repos   |

`java-ci.yml` checks out only the repository: the build itself downloads the hub's contract files, at the hub commit pinned in `pom.xml`, for the contract tests ([ADR-0027](decisions/0027-contract-tests-read-the-hub-at-a-pinned-commit.md)).

The hub itself runs `docs.yml` (formatting, links, diagrams, workflow lint, and the Spectral contract lint and ruleset tests, the same as `npm run check`) and `pr.yml` (the PR checks). It also runs `e2e.yml`: the Playwright tests in `e2e/` against the dev Compose stack, built from the `:main` images, on every hub PR, nightly and on demand ([e2e/README.md](../e2e/README.md)). A failed run keeps the report and traces as an artifact.

**Package upgrades and the build cache.** `image.yml` reuses cached layers, so a `RUN apk upgrade` or `apt-get install --only-upgrade` whose line and base image haven't changed would never run again, and newly published fixes would never arrive. The workflow therefore passes the build argument `PKG_REFRESH`, the current UTC date, to every build. A Dockerfile that upgrades packages declares `ARG PKG_REFRESH` in that stage, just before its first upgrade step: the first build of each day reruns that step and the ones after it, on amd64 and arm64, while the layers before it (such as the Maven and npm dependencies) stay cached. Nothing is rebuilt on a day without a build.

**A failed cache export doesn't fail the job.** The cache only makes builds faster, but a red `main` lets only `fix` PRs merge, so both `cache-to` lines set [`ignore-error=true`](https://docs.docker.com/build/cache/backends/gha/). A failed build, Trivy finding or push to GHCR still fails the job.

**Code scanning** uses GitHub's CodeQL **default setup**, switched on in each repository's settings rather than in a workflow: GitHub picks the languages and keeps the queries current. **Secret scanning with push protection** and **Dependabot** are switched on the same way.

## 2. The flow

```mermaid
flowchart TD
    PR["Pull request opened or updated"] --> T["pr-checks<br/>title · size · dependency review"]
    PR --> B["build<br/>java-ci or web-ci<br/>(+ Sonar quality gate)"]
    PR --> CQ["CodeQL<br/>(default setup)"]
    B --> I["image<br/>build amd64 · Trivy scan"]
    T & I & CQ --> MG["merge-gate<br/>(merge-gate.md)"]
    MG --> M["Squash merge to main"]
    M --> B2["build on main"]
    B2 --> I2["image on main<br/>build amd64 + arm64 · scan · push to GHCR<br/>with provenance and SBOM"]
```

## 3. Setting up a new repository

In the repository's first PR (its scaffold sub-issue):

1. Copy `templates/workflows/ci-java.yml` (services, gateway) or `ci-web.yml` (pixora-web) to `.github/workflows/ci.yml`.
2. pixora-web only: copy `templates/web.gitattributes` to `.gitattributes`, so the generated API client is collapsed in diffs and not counted in the PR size.
3. Copy and fill in the `CLAUDE.md` template.

Then, in the repository's settings (agents can't change settings; done at setup):

1. **Code security:** turn on CodeQL default setup, secret scanning with push protection, Dependabot alerts and security updates.
2. **SonarQube Cloud:** import the repository at sonarcloud.io, turn off its "automatic analysis" (CI analysis is used, so coverage is included), and add the token as the repository secret `SONAR_TOKEN`. Until the secret exists, the Sonar step is skipped.
3. **Ruleset** on `main` with the required checks and the merge gate ([merge-gate.md](merge-gate.md)).

## 4. Supply-chain rules for the workflows themselves

The CI runs with access to the repository, so what it runs is pinned and kept to the least privilege:

- **Actions are pinned to a full commit SHA**, with the version in a comment (GitHub's security hardening guidance). A tag can be moved to other code; a SHA can't. In March 2026, 76 of the 77 version tags of `aquasecurity/trivy-action` were force-pushed to commits that stole CI secrets (CVE-2026-33634); workflows pinned to a SHA were not affected. Trivy therefore runs here from its official image, pinned by digest, not through that action.
- **Container images used by the checks are pinned by digest** (lychee, actionlint, Trivy).
- **A new version is adopted only after 7 days** (Dependabot's `cooldown`), except security updates. Most poisoned releases are found and pulled within days.
- **Least privilege:** every workflow starts from `permissions: {}` and each job asks only for what it uses (for example, only `pr-size` can label a PR, only `image` can write packages). Checkouts don't keep the token (`persist-credentials: false`).
- **Untrusted input is never pasted into a script:** the PR title and similar fields reach scripts through environment variables, which closes the script-injection hole.
- **Secrets reach only the step that needs them:** the Sonar token is given to the Sonar step alone.
- **Repositories call the hub's workflows at `@main`**, not at a pinned SHA. The hub's workflows are this project's own code, changed only through PRs the Security Engineer also approves, which run actionlint, and every repository should apply a rule change at the same time. The trade-off: a broken hub workflow breaks every repository's CI at once, so hub workflow changes are reviewed with that in mind.
