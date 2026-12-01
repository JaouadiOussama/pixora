# multica-sync

Loads the team defined in [`agents/`](../../agents/) into Multica, so Multica always runs what the hub says (hub `CLAUDE.md` rule 4). Run it after every merged change to `agents/`.

| From the hub                    | Into Multica                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `agents/skills/<name>/SKILL.md` | A skill, created or updated by name                                                                             |
| `agents/roles/<role>.md`        | An agent, created or updated by name: header = settings (model, thinking, runtime, skills), body = instructions |
| `agents/workspace-context.md`   | The workspace context, with each team member's mention link filled in                                           |

```bash
multica runtime list                       # find the runtime id of "Claude (jaouadi-my-laptop)"
node tools/multica-sync/multica-sync.mjs --runtime <id> --dry-run   # see what would change
node tools/multica-sync/multica-sync.mjs --runtime <id>
```

- Every agent runs **one task at a time** (`--max-concurrent-tasks 1`), unless its role header sets `max_concurrent_tasks`: runs on shared issues and repos never race, and the plan's usage limits stretch further.
- It drives the `multica` CLI, logged in as the owner; it has no token of its own.
- **Reviewer runtime.** With `--reviewer-runtime <id>` (the `multica-reviewer` user's runtime, which holds the `pixora-review` App key) the Code Reviewer, Security Engineer and DBA run there with `PIXORA_REVIEW_MODE=app`. Without it the reviewers run on the main runtime, and every agent gets `PIXORA_REVIEW_MODE=comment`: verdicts are marked PR comments, which the merge gate reads for the reviewed commit only.
- It never deletes: a role or skill removed from the hub is archived by hand in Multica.
- Tests: `npm run test:tools`.
