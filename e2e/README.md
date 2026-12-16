# End-to-end tests

[Playwright](https://playwright.dev) tests of the critical Pixora journeys, run in a real browser against the dev Compose stack ([engineering-guidelines.md](../docs/engineering-guidelines.md#4-testing)). So far: the login, sign-up, logout and forgot-password journeys, one test per acceptance criterion of each story.

## Run them

Needs Node 26 (`.nvmrc`) and the dev stack up ([compose/README.md](../compose/README.md)): the tests open Pixora at `http://localhost:8081`.

```bash
cd compose && docker compose up -d --wait && cd ../e2e
npm ci
npx playwright install chromium
set -a && . ../compose/.env && set +a   # the tests read KEYCLOAK_ADMIN_PASSWORD
npm test                                # the `journeys` project, then `reset-limits`
```

The `idle` project checks the 30-minute rule. That limit is a gateway setting, so restart the gateway with a short one first:

```bash
(cd ../compose && SESSION_IDLE_TIMEOUT=10s docker compose up -d --wait gateway)
npm run test:idle
```

The gateway always asks Keycloak for the password again (`prompt=login`), whatever Keycloak's own SSO session says. So the gateway's limit is the one that decides, and the only one the test shortens.

The forgot-password journey reads the reset emails from Mailpit (`MAILPIT_URL`, `http://localhost:8025`). The `reset-limits` project runs after the journeys, one test at a time: it shortens the reset-link and access-token lifespans through Keycloak's admin API for its own run (the compose variables only apply when the realm is imported) and puts them back afterwards. If a run is killed in the middle, the realm keeps the short values: restart with `docker compose down -v` or set them back in Keycloak's admin console (`1800` seconds and `5 minutes`).

Settings come from the environment: `KEYCLOAK_ADMIN_PASSWORD` (required: the admin account that creates the users), `KEYCLOAK_ADMIN_USER` (`admin`), `PIXORA_URL` (`http://localhost:8081`), `MAILPIT_URL` (`http://localhost:8025`), `KEYCLOAK_URL` (`http://keycloak.localhost:8180`) and, for `idle`, `SESSION_IDLE_TIMEOUT_SECONDS` (`10`, the gateway's value).

## How the tests are written

- **Each test creates its own user** through Keycloak's admin API, with a random name and password, and deletes it afterwards. A test that signs up through the form gets its own random name, email and password too (the `visitor` fixture) and removes the account it made, even when it fails. Nothing is committed and no test depends on another's data.
- Web-first assertions only, no fixed waits, and **no retries**: a flaky test is a bug.
- Test names say the behaviour. Add a journey as a new `tests/<journey>.spec.ts` and a project in `playwright.config.ts`.

CI runs both projects on every hub PR, nightly and on demand: [`.github/workflows/e2e.yml`](../.github/workflows/e2e.yml). A failed run keeps the Playwright report and traces as an artifact for 7 days.
