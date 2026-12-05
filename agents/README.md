# The AI team

Pixora is built by a team of AI agents running in a self-hosted [Multica](https://multica.ai) workspace, which plans, builds, reviews and merges on its own; the repository owner decides what gets built and is kept informed ([ADR-0021](../docs/decisions/0021-agents-merge-without-the-owner.md)). This folder is the team's source of truth: each agent's role ([roles/](roles/README.md)), the skills they follow ([skills/](skills/)) and the context every agent shares ([workspace-context.md](workspace-context.md)). They are reviewed and versioned like code, then loaded into Multica.

The method follows the _AI for Software Engineers Guide_ (Yehia Tech): plan the project in `docs/`, write rules (`CLAUDE.md`) and skills once, run every task through the same skills in the same order, and keep a person responsible for what merges.

## 1. The team

| Agent                     | Model / effort | Role                                                                                                                                                          |
| ------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product Owner             | Opus, high     | Turns the owner's requests (Telegram or the board) into user stories with acceptance criteria. Never writes code or decides architecture.                     |
| Tech Lead                 | Opus, high     | Coordinator. Plans approved stories into PR-sized sub-issues, assigns them, moves the board. Approves CI changes.                                             |
| Architect                 | Opus, high     | Consulted by the Tech Lead when a plan needs a new decision. Writes ADRs.                                                                                     |
| Backend Engineer          | Sonnet, high   | Implements service, gateway and hub contract tasks.                                                                                                           |
| Frontend Engineer         | Sonnet, high   | Implements pixora-web tasks.                                                                                                                                  |
| DBA                       | Sonnet, high   | On demand: reviews every migration, helps design schemas.                                                                                                     |
| Security Engineer         | Opus, high     | On demand: reviews security-sensitive changes, keeps the threat models in `docs/security/`.                                                                   |
| Code Reviewer             | Opus, high     | Reviews every PR against its plan, the rules and the docs.                                                                                                    |
| QA Engineer               | Sonnet, high   | Checks every finished story on the running system against its acceptance criteria, owns the Playwright end-to-end tests, triages nightly end-to-end failures. |
| Senior Backend / Frontend | Opus, high     | Backup: takes over a single task after two failed review rounds.                                                                                              |

Effort is never below high. The Tech Lead merges, but only through the merge gate (`pixora-merge`), which decides from facts, not from the agent. Each agent's instructions, model, runtime and skills: [roles/](roles/README.md).

**Separation of duties:** an engineer writes each PR, the reviewers approve it, the Tech Lead merges it, and nobody reviews their own work. Planned: the Code Reviewer, the Security Engineer and the DBA move to their own Linux user (`multica-reviewer`), holding the key of the `pixora-review` GitHub App; until then every agent runs under `multica-agent` and reviewers post marked comments ([ADR-0020](../docs/decisions/0020-merge-gate.md), [ADR-0021](../docs/decisions/0021-agents-merge-without-the-owner.md)).

## 2. How work moves

Two kinds of issues move on the board: the **story** (what the owner, or the roadmap, asks for) and its **sub-issues** (one per PR).

```mermaid
flowchart LR
    subgraph story ["Story"]
        B["Backlog<br/>PO: write-story"] --> R["Ready<br/>PO: story checked"]
        R --> P["Planning<br/>Tech Lead: plan-task<br/>(+ Architect: write-adr)"]
        P --> SI["In progress<br/>sub-issues run, stage by stage"]
        SI --> A["Acceptance<br/>QA: acceptance-test"]
        A -- "bugs found" --> SI
        A -- "passed" --> SD["Done"]
    end
    subgraph sub ["Each sub-issue (one PR)"]
        G["Grooming<br/>engineer: groom-task"] --> I["In progress<br/>engineer: implement-task"]
        I --> V["Review<br/>Reviewer: code-review-task<br/>(+ Security, DBA, Architect)"]
        V -- "changes requested<br/>(max 2 rounds)" --> I
        V -- "approved" --> M["Merging<br/>Tech Lead: pixora-merge"]
        M --> D["Done<br/>engineer: finalize-task"]
    end
    P -. "creates" .-> G
    D -. "last stage done" .-> A
```

**A story:**

| Column      | Owner                   | Skill                                                                          | Leaves the column when                                                                |
| ----------- | ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Backlog     | Product Owner           | [write-story](skills/write-story/SKILL.md)                                     | The story passes the write-story checks; the Product Owner moves it to Ready          |
| Ready       | Tech Lead               |                                                                                | Planning starts                                                                       |
| Planning    | Tech Lead (+ Architect) | [plan-task](skills/plan-task/SKILL.md), [write-adr](skills/write-adr/SKILL.md) | Sub-issues exist, in stages (an ADR or a contract change is the first stage)          |
| In progress | Tech Lead               |                                                                                | Every sub-issue of every stage is Done                                                |
| Acceptance  | QA Engineer             | [acceptance-test](skills/acceptance-test/SKILL.md)                             | Every acceptance criterion passed on the running system, or bugs were filed and fixed |
| Done        |                         |                                                                                |                                                                                       |

**A sub-issue:**

| Column      | Owner         | Skill                                                | Leaves the column when                                                                      |
| ----------- | ------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Grooming    | Engineer      | [groom-task](skills/groom-task/SKILL.md)             | The task has steps with success criteria and fits in one PR (≤ 400 lines)                   |
| In progress | Engineer      | [implement-task](skills/implement-task/SKILL.md)     | The PR is open and CI is green (or, without Actions, the full checks passed locally)        |
| Review      | Code Reviewer | [code-review-task](skills/code-review-task/SKILL.md) | Approved with `pixora-review` (with Security, DBA, Architect where required), or sent back  |
| Merging     | Tech Lead     |                                                      | `pixora-merge` merged it ([merge gate](../docs/merge-gate.md)), or refused and sent it back |
| Done        | Engineer      | [finalize-task](skills/finalize-task/SKILL.md)       | Follow-ups recorded, docs and lessons handled                                               |

**The owner is informed, not a gate** ([ADR-0021](../docs/decisions/0021-agents-merge-without-the-owner.md)): nothing waits for the owner's approval. QA mentions them when a story is done; escalations (below), a red `main` nobody can fix and critical security findings reach them as Blocked issues.

**Review loop:** at most two rounds with the same engineer. A third round goes to the senior engineer for that side; if the senior's PR also fails two rounds, the task goes to the owner.

## 3. Skills

Each skill is a folder with a `SKILL.md`: a name, a description that says when to use it, and the steps. Multica writes the skills bound to an agent into `.claude/skills/` before each run.

**Workflow skills** (one per stage, as in the guide, plus the stages before and after):

| Skill                                                | Used by       | Does                                                                                    |
| ---------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| [write-story](skills/write-story/SKILL.md)           | Product Owner | Turns a request into a user story with Given/When/Then acceptance criteria              |
| [write-adr](skills/write-adr/SKILL.md)               | Architect     | Records a decision a plan needs, with its alternatives                                  |
| [plan-task](skills/plan-task/SKILL.md)               | Tech Lead     | Reads the story and the docs, writes the plan, creates one sub-issue per PR             |
| [groom-task](skills/groom-task/SKILL.md)             | Engineers     | Splits a sub-issue into small steps, each with a success criterion; checks the size     |
| [implement-task](skills/implement-task/SKILL.md)     | Engineers     | Test-first, step by step; format, lint, tests; opens the PR; handles review rework      |
| [code-review-task](skills/code-review-task/SKILL.md) | Code Reviewer | Reviews the diff against the plan, the rules and the docs; approves or sends back       |
| [finalize-task](skills/finalize-task/SKILL.md)       | Engineers     | After the merge: checks `main`, records follow-ups, docs and lessons, closes the task   |
| [acceptance-test](skills/acceptance-test/SKILL.md)   | QA Engineer   | Checks the finished story on the running system, files bugs, keeps the end-to-end tests |

**Role skills** (knowledge, used alongside the workflow skills):

| Skill                                                | Used by                                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [spring-backend](skills/spring-backend/SKILL.md)     | Backend engineers (and senior), Code Reviewer, Security Engineer, DBA                                   |
| [angular-frontend](skills/angular-frontend/SKILL.md) | Frontend engineers (and senior), Code Reviewer, Security Engineer                                       |
| [postgres-flyway](skills/postgres-flyway/SKILL.md)   | DBA, backend engineers (and senior), Code Reviewer                                                      |
| [security-review](skills/security-review/SKILL.md)   | Security Engineer, Code Reviewer                                                                        |
| [contract-first](skills/contract-first/SKILL.md)     | Everyone who touches an API or event: Tech Lead, Architect, engineers, Code Reviewer, Security Engineer |

## 4. Where this differs from the guide, and why

- **The PR is opened by implement-task, not finalize-task.** CI and the review run on the PR, so it has to exist before review. finalize-task runs after the merge instead.
- **No human "own it" step: the owner chose not to be in the delivery path** ([ADR-0021](../docs/decisions/0021-agents-merge-without-the-owner.md)). Its intent is kept by independent reviews of the exact merged commit, a second approval on risky areas, and a merge gate in code that the Tech Lead runs. Details: [merge-gate.md](../docs/merge-gate.md).
- **Stories, plans and ADRs aren't approved by the owner either.** The Product Owner checks each story against INVEST before Ready; an ADR is reviewed by the Code Reviewer and must be merged before the work that depends on it.
- **A QA stage after the last PR.** The guide reviews each change; Pixora also checks each finished story as a whole on the running system, because a story spans several PRs and repos.

## 5. Rules for every agent

The rules every agent shares (where the truth is, how to work, how to comment, the stop condition for agent-to-agent loops) are in [workspace-context.md](workspace-context.md), which Multica gives to every agent on every run. Keeping them in one place means they can't drift apart between agents.

## 6. Board status keys

The columns are custom statuses in the Multica workspace. Their keys, used by the skills:

| Column              | Status key    |
| ------------------- | ------------- |
| Backlog             | `backlog`     |
| Ready               | `todo`        |
| Planning            | `planning`    |
| Grooming            | `grooming`    |
| In progress         | `in_progress` |
| Review              | `in_review`   |
| Merge               | `merging`     |
| Acceptance          | `acceptance`  |
| Done                | `done`        |
| Blocked (any stage) | `blocked`     |

`planning`, `grooming`, `merging` and `acceptance` are created when the board is set up; the others are Multica's built-in keys.
