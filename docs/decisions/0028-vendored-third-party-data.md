# 0028. Third-party data files are vendored with their provenance and don't count toward PR size

- Status: Accepted
- Date: 2026-12-08

## Context

PIXO-71 makes Keycloak refuse common passwords at sign-up, closing the rest of a Security Engineer finding ([ASVS 5.0](https://github.com/OWASP/ASVS) 6.2.4: check new passwords against at least the top 3000 common passwords). Keycloak's `passwordBlacklist` policy reads a UTF-8 text file with one password per line, from `${kc.home.dir}/data/password-blacklists/` by default ([Keycloak server administration guide: password policy types](https://www.keycloak.org/docs/latest/server_admin/index.html), checked 2026-12-08 against Keycloak 26.8.2, the version in `compose/compose.yaml`). The list comes from a public source such as [SecLists](https://github.com/danielmiessler/SecLists) (MIT licence).

The question: **how does a file of 3000+ lines of third-party data reach the stack?**

The forces:

- The size rule refuses a PR over 800 changed lines ([engineering guidelines](../engineering-guidelines.md#size-limits), [ADR-0012](0012-trunk-based-development-with-small-squash-merged-prs.md), [ADR-0025](0025-size-pull-requests-by-goal.md)). It exists to keep reviews effective. Nobody reviews 3000 passwords line by line, so counting them protects nothing.
- Only generated files, lockfiles, snapshots and binaries are skipped today. The list isn't generated, so marking it `linguist-generated` would be working around the check.
- The stack should start the same way every time, offline after the first image pull, and the realm should stay self-contained (security configuration as code, reviewed by the Security Engineer).
- This won't be the last such file (for example a list of reserved usernames).

What others do:

- Django ships its 20,000-password list inside the framework, as `django/contrib/auth/common-passwords.txt.gz` ([Django: password validation](https://docs.djangoproject.com/en/stable/topics/auth/passwords/#django.contrib.auth.password_validation.CommonPasswordValidator)).
- Chromium vendors third-party code under `third_party/`, each folder with a `README.chromium` (URL, version or revision, SPDX licence) and the upstream `LICENSE` file ([Chromium: adding to third_party](https://chromium.googlesource.com/chromium/src/+/main/docs/adding_to_third_party.md)).
- Git and GitHub have a standard marker for such files: the `linguist-vendored` attribute in `.gitattributes`, next to `linguist-generated` ([Linguist: overrides](https://github.com/github-linguist/linguist/blob/main/docs/overrides.md)).

All sources checked on 2026-12-08.

## Decision

1. **Third-party data a feature needs is vendored:** committed to the repository in a `vendor/` folder next to what uses it. For PIXO-71: `keycloak/vendor/password-blacklists/pixora-common-passwords.txt`, mounted read-only on `/opt/keycloak/data/password-blacklists/`. This covers data only (word lists, reference tables). Third-party code still comes in as a dependency, through the build tool.
2. **Each `vendor/` folder records where its files come from**, in a `README.md`: the source URL, the exact commit or version, the SPDX licence, the command that derives each file from the source (for example "lines of 8 characters or more, first 5000"), and the SHA-256 of each file. The upstream licence file is copied next to it when the licence requires it (MIT does). The licence must allow redistribution in an Apache 2.0 project ([ADR-0017](0017-apache-2-license.md)).
3. **Vendored files are marked `linguist-vendored` in `.gitattributes`, and the size rule skips them** like generated files: the `pr-size` check and `pixora-merge` both. The folder's `README.md`, the `.gitattributes` line and everything else in the PR still count.
4. **Review checks the provenance, not the lines.** The reviewer re-runs the command from the `README.md` on the named commit and compares the SHA-256. A PR that marks a file `linguist-vendored` or `linguist-generated` says so in its body, and the reviewer refuses the marker on anything we wrote ourselves.
5. **This amends the size rule** of ADR-0012 and the engineering guidelines (section 3): vendored third-party data joins the files that aren't counted. The size bands don't change.

## Consequences

- PIXO-71 can ship the list in one PR within the size bands, and the stack keeps working offline.
- Updating a list is a normal PR: a new commit in the `README.md`, a new SHA-256, a diff the reviewer can check by re-running one command.
- A new escape hatch from the size rule. It is narrow (third-party data, provenance required, named in the PR body) and every use is visible in `.gitattributes`.
- The repository grows by the size of the data (about 50 KB for PIXO-71).
- **Follow-up, before PIXO-71's PR:** `pr-size` (`.github/workflows/pr-checks.yml`) and `pixora-merge` (`tools/pixora-merge/`) skip `linguist-vendored` files, with a test, and `docs/merge-gate.md` says so in the same PR, since it describes what the tool does. It changes `.github/` and `tools/`, so the Tech Lead and the Security Engineer approve it ([ADR-0022](0022-tech-lead-approves-ci-changes.md), [merge gate](../merge-gate.md)).
- When Pixora is deployed ([ADR-0011](0011-deploy-later-build-deployable-now.md)), a Keycloak image can copy the same vendored file; nothing has to be fetched at runtime.

## Alternatives considered

- **Download the list when the stack starts, from a pinned commit with a SHA-256 check** (an init container or a script before `docker compose up`). Nothing is vendored, but every fresh start and every CI smoke run needs GitHub to be up, the stack gets one more container and script, and the realm's security configuration depends on a third-party host at runtime. The hash protects integrity, not availability.
- **Build a custom Keycloak image that fetches the list at build time** (`ADD --checksum=sha256:...`). Fine for deployment, but the hub builds no images today; it adds a Dockerfile and a build step to the dev stack for one text file, and still needs the network. It stays possible later, from the vendored file.
- **Mark the list `linguist-generated`:** it isn't generated. The marker would lie, and GitHub would hide the file in diffs.
- **Ship it compressed, as Django does:** a binary isn't counted, but Keycloak reads plain text only, so it would need an unpacking step at start, and the diff can't be read at all.
- **The owner switches off the size check for this PR** ([ADR-0020](0020-merge-gate.md), decision 7): needs the owner each time the list changes, for something that isn't a rare exception.
- **A list under 800 lines:** doesn't meet ASVS 6.2.4.
