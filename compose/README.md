# Dev Compose stack

PostgreSQL, Redis, Keycloak with the `pixora` realm ([keycloak/pixora-realm.json](../keycloak/pixora-realm.json)) imported, and the gateway, user-service and web app, so login works end to end. It is for development only. The realm is deliberately partial: forgot password and SMTP arrive with their own tasks ([authentication.md](../docs/authentication.md#10-realm-as-code)).

| Service      | Address (loopback only)          | Notes                                                                                 |
| ------------ | -------------------------------- | ------------------------------------------------------------------------------------- |
| Gateway      | `http://localhost:8081`          | **The one door to Pixora**: the app, `/api/**` and the login, on one origin           |
| Keycloak     | `http://keycloak.localhost:8180` | Admin console with `KEYCLOAK_ADMIN_*` from `.env`; the login page is served from here |
| PostgreSQL   | `localhost:5432`                 | One server; `init.sh` creates the databases of Keycloak and user-service              |
| Redis        | `localhost:6379`                 | Password from `.env`; the gateway's sessions                                          |
| user-service | none                             | Reached by the gateway only, on the Compose network                                   |
| web          | none                             | Reached by the gateway only, on the Compose network                                   |

Ports 3000 and 8080 stay free for the other tools on the dev laptop. The realm's callback URI assumes the gateway listens on `8081`, so open Pixora at `http://localhost:8081`.

## Start, stop, reset

```bash
cd compose
cp -n .env.example .env                  # .env is git-ignored; -n never overwrites a filled-in one
# fill in every empty value in .env, for example with `openssl rand -hex 16`
docker compose up -d --wait           # refuses to start while a secret is missing; waits until healthy
docker compose down           # stops it, keeps the data
docker compose down -v        # stops it and deletes the data (the realm is imported again on the next start)
```

`--import-realm` skips a realm that already exists, so a change to `keycloak/pixora-realm.json` only applies after `docker compose down -v`. The same goes for `postgres/init.sh`, which runs only on an empty data volume: a volume made before the `pixora_user` database existed needs `down -v` once. The scripts need `jq`, `curl` and `openssl`.

The three services run the `:main` images from GitHub Container Registry. To try your own build, build the image and name it in the shell or in `.env`:

```bash
docker build -t pixora-user-service:local ../../pixora-user-service
USER_SERVICE_IMAGE=pixora-user-service:local docker compose up -d --wait   # also GATEWAY_IMAGE and WEB_IMAGE
```

All configuration comes from environment variables ([deployment.md](../docs/deployment.md#2-image-workflow-from-stage-2)). To check the 30-minute rule by hand, shorten the gateway's idle timeout: `SESSION_IDLE_TIMEOUT=1m docker compose up -d --wait gateway`.

## One issuer URL

The browser and the gateway must see the same issuer, or token validation fails. Keycloak's hostname is `http://keycloak.localhost:8180`: browsers resolve `*.localhost` to the loopback address, and containers on the Compose network reach Keycloak under the network alias `keycloak.localhost`. So the issuer is `http://keycloak.localhost:8180/realms/pixora` everywhere; use it as the gateway's `issuer-uri`. If your system does not resolve `*.localhost`, add `127.0.0.1 keycloak.localhost` to `/etc/hosts`. The gateway's HTTP client sends every `*.localhost` name to loopback and ignores the network alias, so Keycloak has a fixed address on the Compose network (`172.30.57.10`) and the gateway gets it in `extra_hosts`.

## Create a test user

Sign-up is open: use the registration form (`Register` on the login page), or create a verified user with a password you give at run time (it is never stored):

```bash
./create-test-user.sh sara.k sara@example.com   # prompts for the password, or set TEST_USER_PASSWORD
```

Then open `http://localhost:8081`, choose "Log in" and sign in as that user.

## Check the stack

`./smoke.sh` starts a separate stack (project `pixora-smoke`, throwaway secrets), checks the realm settings, the scripts and the login through the gateway (username, email, capitals, wrong password, idle timeout), then removes it. It uses the same ports, so stop the dev stack first. `--keep` leaves it running.
