# 0023. Technology versions pin the minor line; patch updates follow it

- Status: Accepted; Angular line amended by [0031](0031-angular-follows-the-newest-22-minor.md)
- Date: 2026-12-02

## Context

[ADR-0005](0005-technology-versions.md) names exact patch versions: Angular `22.2.4`, Spring Boot `4.1.2` for the services, Spring Boot `4.0.9` + Spring Cloud `2025.1.4` for the gateway. It doesn't say whether a later patch is still within the decision. Dependabot raises patch updates every week, and security fixes often only come as a patch: PIXO-10 (pixora-web#1) had to move to Angular 22.2.7/22.2.8 to clear `vite` advisories in `@angular/build` 22.2.4, and the reviewers had to stop and ask whether that broke ADR-0005.

The projects themselves define what a patch may contain (checked 2026-12-02):

- [Semantic Versioning 2.0.0](https://semver.org/): a patch version is incremented when "only backward compatible bug fixes are introduced"; new functionality and deprecations need a minor version.
- [Angular release policy](https://angular.dev/reference/releases): a patch is a "low risk, bug fix release. No developer assistance is expected during update"; a minor release "contains new smaller features".
- [Spring Boot supported versions](https://github.com/spring-projects/spring-boot/wiki/Supported-Versions): patch releases "should be back-compatible with previous releases", while "minor and major releases might contain back-incompatible API changes". Spring Cloud release trains follow the same `year.minor.patch` scheme.

## Decision

This amends ADR-0005: **its versions fix the minor line, and the patch numbers in its table are the starting points.**

| Technology                           | Line             | Started on       |
| ------------------------------------ | ---------------- | ---------------- |
| Spring Boot (the six services)       | 4.1.x            | 4.1.2            |
| Spring Boot + Spring Cloud (gateway) | 4.0.x + 2025.1.x | 4.0.9 + 2025.1.4 |
| Angular                              | 22.2.x           | 22.2.4           |
| Java, Node.js                        | 25 LTS, 26 LTS   | unchanged        |

- A **patch update** within these lines follows the ADR: no new ADR and no question at review. It goes through the usual PR checks, usually as a Dependabot PR.
- A **minor or major update** (Angular 22.3, Spring Boot 4.2, a new Spring Cloud train, Java 26) needs an ADR. The gateway's move to Spring Boot 4.1 with Spring Cloud 2026.0 is the case ADR-0005 already decided, so it needs no new ADR.
- Infrastructure images keep ADR-0005's rule: an exact version, pinned when the Compose file is written.

## Consequences

- Security fixes that ship as patches go in without waiting on an ADR, and reviewers check the line, not the exact number.
- The exact version in use is the one in each repository's build file (`pom.xml`, `package.json` and its lockfile), not in the docs. The docs no longer go stale with every patch.
- A patch that does break something is caught by the PR checks (tests, quality gate), not by the ADR. Spring Boot's patch compatibility is "as much as possible", so the tests stay the real gate.

## Alternatives considered

- **Keep exact patch versions in ADR-0005 and write a new ADR for each patch:** an ADR per Dependabot PR, for changes the projects define as bug fixes only. Security patches would wait on paperwork.
- **Rewrite ADR-0005's table to `22.2.x` and so on:** same outcome, but an accepted ADR is not edited ([ADR-0001](0001-record-architecture-decisions.md), write-adr skill); ADR-0020 set the precedent of amending one with a new ADR.
- **Pin only the major line:** minor releases add features and, for Spring Boot, may break APIs; those deserve a decision and a migration plan.
