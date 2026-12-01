# pixora-review

The command the review agents (Code Reviewer, Security Engineer, DBA) use to submit their verdict on a pull request ([merge-gate.md](../../docs/merge-gate.md) section 3).

```bash
pixora-review submit --repo pixora-user-service --pr 42 \
  --role code-reviewer --verdict approve --body-file review.md
```

- `--role`: `code-reviewer`, `security` or `dba`. `--verdict`: `approve`, `request-changes` or `comment`.
- The body's first line is a marker the merge gate reads: `<!-- pixora-review role=code-reviewer verdict=approve -->`.
- The review is attached to the PR's **current head commit**, so a later push voids it.
- `--dry-run` prints what would be sent, without calling GitHub.

## Modes

| `PIXORA_REVIEW_MODE` | Posts                                                                      | Needs                                                                  |
| -------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `app` (default)      | A GitHub review from the `pixora-review` App: the approval the gate uses   | `PIXORA_REVIEW_APP_ID` and `PIXORA_REVIEW_KEY_FILE` (the App's `.pem`) |
| `comment` (pilot)    | A PR comment with the same marker. **Never an approval**: the owner merges | The GitHub CLI logged in (`gh auth token`)                             |

The App signs in with a JWT (RS256, valid 9 minutes) and asks for an installation token limited to the one repository, with _Pull requests: write_ and _Contents: read_ only ([GitHub: authenticating as an App installation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)).

## Install and test

Node 26, no dependencies:

```bash
ln -s "$PWD/tools/pixora-review/pixora-review.mjs" ~/.local/bin/pixora-review
npm run test:tools
```
