Pushed a fix to PR #17 (head `94c8f0b`), all findings addressed; `compose/smoke.sh` 22/22 and `npm run check` pass locally. I also ran it red: with `bruteForceProtected: false` and `offline_access` back in the client's scopes, both new checks fail.

**Blocking**
- Start command and secrets: `.env.example` now has empty secrets; every secret in `compose.yaml` is `${VAR:?set VAR in compose/.env}`, so Compose refuses to start with a missing one. The `CLAUDE.md` row and `compose/README.md` use `cp -n` (never overwrites `.env`) and say to fill in the values first (`openssl rand -hex 16`).
- Brute force: `bruteForceProtected: true`, `permanentLockout: false`, `failureFactor 5`, `waitIncrementSeconds 60`, `maxFailureWaitSeconds 900`, `maxDeltaTimeSeconds 43200`; smoke check added.

**Suggestions**
- Default role: `default-roles-pixora` now declares only `user`, but I checked that Keycloak adds `offline_access`, `uma_authorization` and the account roles to the default role on import whatever the file says. So I closed the actual risk differently: `pixora-bff` no longer has `offline_access` among its scopes (explicit default and optional scope lists), so it can't get offline tokens (AC8), and a smoke check asserts it. Disagree? Say so and I'll look for another way; the alternative is a post-import admin call, which is not realm as code.
- `create-test-user.sh`: passwords via `$ENV` in jq, the bearer token via `-H @<(printf …)`; nothing secret in argv.
- Prerequisites `jq`, `curl`, `openssl` in the `CLAUDE.md` intro and `compose/README.md`; the README also says a realm change needs `docker compose down -v`.
- `pg_isready -h 127.0.0.1`.

The password policy beyond `length(8)` goes into PIXO-4's plan; I'll tell the Tech Lead in finalize, not in this PR.
