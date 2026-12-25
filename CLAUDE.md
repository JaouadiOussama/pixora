# Pixora hub

This repository holds what every Pixora repository shares, and no application code:

- `docs/`: the architecture, the workflows, the engineering guidelines, the conventions and the decision records (ADRs).
- `agents/`: the AI team: each agent's role, the skills they follow and the context they all share. This text is loaded into Multica, so it is the team's behaviour.
- `contracts/`: the OpenAPI contracts (`openapi/`) and the Spectral ruleset that enforces the API conventions (`.spectral.yaml`).
- `templates/`: the starting files for each kind of repository (`CLAUDE.md`, the CI workflow).
- `compose/` and `keycloak/`: the dev Docker Compose stack and the `pixora` realm as code (security configuration: the Security Engineer approves changes).
- `tools/`: small commands the agents use, such as `pixora-review` (how review agents post their verdict) `pixora-merge` (the merge gate the Tech Lead runs) and `multica-sync` (loads `agents/` into Multica).
- `.github/workflows/`: the reusable CI workflows every repository calls ([docs/ci.md](docs/ci.md)). A change here changes every repository's CI at once.

Start from `README.md`.

## Before you change anything

- Read `docs/engineering-guidelines.md` (how work is done and merged) and `agents/README.md` (how work moves on the board).
- For a decision, read `docs/decisions/README.md` and follow the write-adr skill. An accepted ADR is history: change a decision with a new ADR that supersedes it.

## Commands

Node 26 (`.nvmrc`), Docker, and `jq`, `curl` and `openssl` for the scripts in `compose/`. Run `npm ci` once, then:

| What                                          | Command                                                                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Format everything                             | `npm run format`                                                                                                                 |
| Everything CI runs                            | `npm run check`                                                                                                                  |
| Formatting only                               | `npm run format:check`                                                                                                           |
| Links and anchors in all Markdown (offline)   | `npm run lint:links`                                                                                                             |
| Every Mermaid diagram renders (Chrome needed) | `npm run lint:diagrams`                                                                                                          |
| Lint the GitHub workflows (actionlint)        | `npm run lint:workflows`                                                                                                         |
| Lint `contracts/openapi/` with Spectral       | `npm run lint:contracts`                                                                                                         |
| Test the Spectral rules in `contracts/`       | `npm run test:contracts`                                                                                                         |
| Test the team's tools in `tools/`             | `npm run test:tools`                                                                                                             |
| Load `agents/` into Multica (after a merge)   | `node tools/multica-sync/multica-sync.mjs --runtime <id>`                                                                        |
| Install the runtime's subagents (as root)     | `install -D -o multica-agent -g multica-agent -m 0644 agents/subagents/Explore.md /home/multica-agent/.claude/agents/Explore.md` |
| Start the dev stack (compose/README.md)       | `cd compose && cp -n .env.example .env`, fill in `.env`, then `docker compose up -d --wait`                                      |
| Read the emails the dev stack sends (Mailpit) | `http://localhost:8025` (the inbox), or `curl -s localhost:8025/api/v1/message/latest` for the newest one                        |
| Smoke-test the stack and the realm            | `compose/smoke.sh` (stop the dev stack first; same ports)                                                                        |
| End-to-end tests (e2e/README.md)              | `cd e2e && npm ci && npx playwright install chromium && npm test`                                                                |
| Merge a PR through the merge gate (Tech Lead) | `node tools/pixora-merge/pixora-merge.mjs --repo <r> --pr <n> --dir <checkout>`                                                  |

## Rules

1. **Docs describe the system as it is.** A decision, its doc and its diagram change in the same PR. Every link you add must resolve and every Mermaid diagram must render.
2. **One rule lives in one place.** The docs come first, then the skills, then the roles; link to the source instead of copying it, so two texts can't drift apart.
3. **Changes to the team's rules need two approvals.** `agents/`, `templates/`, `tools/`, `.github/` and this file need the Security Engineer's approval as well as the Code Reviewer's at the merge gate ([merge-gate.md](docs/merge-gate.md)). Say in the PR body what changes for the team.
4. **Multica doesn't read this repository.** After a change to `agents/roles/` or `agents/workspace-context.md` is merged, load it into Multica with `tools/multica-sync`; list that step in the PR body.
5. **The PR that adds a folder or a tool adds its commands here** (for example `contracts/` with Spectral, `compose/`, `e2e/` with Playwright, `.github/` workflows), so this file always matches the repository.

## Lessons

<!-- finalize-task adds one line per mistake made twice: the rule, then the two PRs where it happened. Example:
- Diagrams use `<br/>` for line breaks inside nodes; `\n` renders literally (#12, #15). -->

- When a change adds or alters something a hub doc lists (a realm setting, a theme, a config, an endpoint), search `docs/` for every section that lists or describes it and update them in the same PR, not only the section the task names (#47, #52).
