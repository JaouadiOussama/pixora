# 0031. Angular follows the newest 22.x minor

- Status: Accepted
- Date: 2026-12-22

## Context

[ADR-0023](0023-versions-pin-the-minor-line.md) keeps Angular on 22.2.x and asks for an ADR before 22.3. That now blocks a security fix. Vite 8.3.5 has a critical flaw in its dev server ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), fixed in 8.3.7), and [pixora-web#9](https://github.com/JaouadiOussama/pixora-web/pull/9) fixes it by moving `@angular/build` from 22.2.8 to 22.3.2. The newest 22.2 release still pins Vite 8.3.5.

What Angular says and does (checked 2026-12-22):

- **Minors don't break apps.** "Minor releases are fully backward-compatible; no developer assistance is expected during update." Deprecated APIs are removed only in a major ([release policy](https://angular.dev/reference/releases)).
- **Only the newest minor gets regular patches.** A patch fix goes to `main`, the "active patch branch" (the one behind npm's `latest`) and a release candidate if there is one ([branches and versioning](https://github.com/angular/angular/blob/main/contributing-docs/branches-and-versioning.md)). The policy doesn't say outright that older minors get nothing, but the [npm release dates](https://www.npmjs.com/package/@angular/core?activeTab=versions) do: from 18.0 to 22.2, no minor of `@angular/core` got a patch after the day the next minor came out. The last minor of a major is the exception: it gets the long-term support fixes.
- **A new minor comes about every eight weeks.** 22.4 is planned for January 2027 and 22.5 for March 2027.

So a line fixed on one Angular minor stops getting fixes within about two months, and ADR-0023's rule would ask for a new ADR each time.

## Decision

This amends ADR-0023, for Angular only: **the line is 22.x, and `pixora-web` follows its newest minor.**

- **Minor and patch updates within 22.x need no ADR.** They go through the usual PR checks and reviews. A new major (Angular 23) still needs an ADR.
- **When:** once a release is 7 days old, like any other version ([ci.md](../ci.md)). Security updates don't wait.
- **Together:** the framework packages (`core`, `common`, `compiler`, `compiler-cli`, `forms`, `platform-browser`, `router`) move in one PR, to the same version: they require each other's exact version. `cli` and `build` go to the same minor. Their patch numbers can differ, because Angular releases them separately. Use `ng update`, which also runs Angular's code migrations.
- **Exception for security:** `@angular/build` or `cli` may move to a newer minor first, if its peer ranges allow the installed framework. The other packages follow in the next PR.
- **An ADR is still needed** when an update would change a decision or a pattern written in the docs.

**For the move to 22.3:** pixora-web#9 can merge as it is, once its reviewers approve it. `@angular/build` 22.3.2 accepts any 22.x framework (`^22.0.0`). A follow-up PR then moves the framework packages and `cli` to 22.3.x.

Both steps were tried on 2026-12-22 on `pixora-web`'s `main`. With #9 alone, and with everything on 22.3 (framework 22.3.4, `cli` and `build` 22.3.2), formatting, lint, the 60 tests and the production build pass. `ng update` changed no source file.

## Consequences

- **Easier:** Angular's fixes, security ones included, arrive without waiting for an ADR. Updates stay small, and the move to 23 starts from the newest 22.
- **Harder:** a minor brings new features and new compiler checks, so it can fail the build or change behaviour more often than a patch. The tests, the build and the review are now the only gate.
- **More updates to review:** about one minor every eight weeks, on top of the patches.
- **To do:** `pixora-web` has no `.github/dependabot.yml`, so Dependabot only opens security PRs there. It needs weekly version updates, with the 7-day wait and the Angular packages in one group. Until then, someone has to start each update by hand.
- Spring Boot, Spring Cloud, Java and Node.js keep ADR-0023's rule.

## Alternatives considered

- **Move the line to 22.3.x and keep an ADR per minor:** the smallest change, and it unblocks #9. But 22.3 should stop getting patches when 22.4 comes out, around January 2027, so the same question would come back every eight weeks with the same answer.
- **Stay on 22.2.x and force `"vite": "8.3.8"` in `overrides`:** the Code Reviewer tried it, and lint, tests and build pass. But it runs `@angular/build` 22.2.8 with a Vite version it wasn't released with, someone must remember to remove it, and 22.2 gets no more fixes: the next flaw needs another override.
- **Follow the newest Angular, majors included:** a major can remove APIs and needs a migration plan, so it deserves a decision.
