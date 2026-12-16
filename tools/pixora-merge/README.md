# pixora-merge

The only way a Pixora pull request is merged ([merge-gate.md](../../docs/merge-gate.md), [ADR-0021](../../docs/decisions/0021-agents-merge-without-the-owner.md)). The Tech Lead runs it when a sub-issue reaches Merging.

```bash
pixora-merge --repo pixora-user-service --pr 42 --dir ~/work/pixora-user-service [--dry-run]
```

- `--dir` is a local checkout of the repository: sizes are counted with git exactly like the `pr-size` check, and when no CI ran on the head commit the repository's full checks run there, in a clean worktree on the head commit merged into `origin/<default branch>` (`./mvnw -B verify`, or `npm ci && npm run check`). Nothing is committed or pushed; a merge that conflicts is refused.
- It squash-merges only if every rule in [merge-gate.md](../../docs/merge-gate.md#5-what-pixora-merge-checks-before-merging) holds, pinned to the reviewed head commit (`gh pr merge --squash --match-head-commit`), and always posts its report on the PR (starting with `<!-- pixora-merge -->`).
- While GitHub reports `mergeable: null` (right after `main` moves) it reads the PR again up to 5 times, 2 seconds apart; if it is still unknown it refuses (exit `3`): run it again.
- `--dry-run` evaluates and prints the report without merging or commenting.
- Exit code: `0` merged (or would merge), `3` refused (the report says why), `1` error, `2` wrong arguments.

| Environment                | Effect                                                                        |
| -------------------------- | ----------------------------------------------------------------------------- |
| `PIXORA_MERGE_REQUIRE_APP` | `true`: only reviews from the `pixora-review` App count, not comment verdicts |
| `PIXORA_REVIEW_OWNER`      | Repository owner (default `JaouadiOussama`)                                   |

The rules are a pure function in [`policy.mjs`](policy.mjs), so the same code can run as the `merge-gate` CI check once GitHub Actions are available. Uses the GitHub CLI's login (`gh`) and git; Node 26, no dependencies. Tests: `npm run test:tools`.
