# Dev Compose stack

PostgreSQL, Redis and Keycloak with the `pixora` realm ([keycloak/pixora-realm.json](../keycloak/pixora-realm.json)) imported. It is for development only. The realm is deliberately partial: sign-up, forgot password, the login theme and SMTP arrive with their own tasks ([authentication.md](../docs/authentication.md#10-realm-as-code)).

| Service    | Address (loopback only)          | Notes                                             |
| ---------- | -------------------------------- | ------------------------------------------------- |
| Keycloak   | `http://keycloak.localhost:8180` | Admin console with `KEYCLOAK_ADMIN_*` from `.env` |
| PostgreSQL | `localhost:5432`                 | One server; `init.sh` creates Keycloak's database |
| Redis      | `localhost:6379`                 | Password from `.env`                              |

Ports 3000 and 8080 stay free for the other tools on the dev laptop. The gateway's callback URI in the realm assumes the gateway listens on `8081`.

## Start, stop, reset

```bash
cd compose
cp .env.example .env          # then replace every CHANGE_ME; .env is git-ignored
docker compose up -d --wait   # starts the stack and waits until it is healthy
docker compose down           # stops it, keeps the data
docker compose down -v        # stops it and deletes the data (the realm is imported again on the next start)
```

## One issuer URL

The browser and the gateway must see the same issuer, or token validation fails. Keycloak's hostname is `http://keycloak.localhost:8180`: browsers resolve `*.localhost` to the loopback address, and containers on the Compose network reach Keycloak under the network alias `keycloak.localhost`. So the issuer is `http://keycloak.localhost:8180/realms/pixora` everywhere; use it as the gateway's `issuer-uri`. If your system does not resolve `*.localhost`, add `127.0.0.1 keycloak.localhost` to `/etc/hosts`.

## Create a test user

Until sign-up exists, create a user with a password you give at run time (it is never stored):

```bash
./create-test-user.sh sara.k sara@example.com   # prompts for the password, or set TEST_USER_PASSWORD
```

## Check the stack

`./smoke.sh` starts a separate stack (project `pixora-smoke`, throwaway secrets), checks the realm settings and the scripts, then removes it. It uses the same ports, so stop the dev stack first. `--keep` leaves it running.
