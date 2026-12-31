# Dev Compose stack

PostgreSQL, Redis, S3 object storage (SeaweedFS), Keycloak with the `pixora` realm ([keycloak/pixora-realm.json](../keycloak/pixora-realm.json)) imported, and the gateway, user-service, post-service and web app, so login works end to end. It is for development only, with Mailpit to catch the emails Keycloak sends (the password reset link).

| Service      | Address (loopback only)          | Notes                                                                                                          |
| ------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Gateway      | `http://localhost:8081`          | **The one door to Pixora**: the app, `/api/**` and the login, on one origin                                    |
| Keycloak     | `http://keycloak.localhost:8180` | Admin console with `KEYCLOAK_ADMIN_*` from `.env`; the login page is served from here                          |
| Mailpit      | `http://localhost:8025`          | Inbox of every email Keycloak sends; the API is `/api/v1/messages`; SMTP (1025) is on the Compose network only |
| PostgreSQL   | `localhost:5432`                 | One server; `init.sh` creates the databases of Keycloak and the services                                       |
| Redis        | `localhost:6379`                 | Password from `.env`; the gateway's sessions                                                                   |
| SeaweedFS    | `http://s3.localhost:8333`       | S3 API only; the browser uploads here with a presigned URL ([below](#object-storage))                          |
| user-service | none                             | Reached by the gateway only, on the Compose network                                                            |
| post-service | none                             | On the Compose network only; the gateway has no route to it yet                                                |
| web          | none                             | Reached by the gateway only, on the Compose network                                                            |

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

`--import-realm` skips a realm that already exists, so a change to `keycloak/pixora-realm.json` only applies after `docker compose down -v`. The same goes for `postgres/init.sh`, which runs only on an empty data volume: a volume made before the `pixora_post` database existed needs `down -v` once, and a `.env` made before it needs `PIXORA_POST_DB_PASSWORD` and `S3_POST_SERVICE_SECRET_KEY` from `.env.example`. The scripts need `jq`, `curl` and `openssl`.

The gateway, user-service, post-service and web run the `:main` images from GitHub Container Registry. To try your own build, build the image and name it in the shell or in `.env`:

```bash
docker build -t pixora-user-service:local ../../pixora-user-service
USER_SERVICE_IMAGE=pixora-user-service:local docker compose up -d --wait   # also GATEWAY_IMAGE, POST_SERVICE_IMAGE and WEB_IMAGE
```

All configuration comes from environment variables ([deployment.md](../docs/deployment.md#2-image-workflow-from-stage-2)). To check the 30-minute rule by hand, shorten the gateway's idle timeout: `SESSION_IDLE_TIMEOUT=1m docker compose up -d --wait gateway`.

## Object storage

SeaweedFS gives the S3 API ([ADR-0009](../docs/decisions/0009-s3-api-with-seaweedfs-in-dev.md), [media.md](../docs/media.md#2-buckets)). `s3-init` creates the `uploads` and `media` buckets and lets the app's origin `PUT` to `uploads`, then exits. There is no anonymous access, and each identity has its own secret key in `.env` (a `.env` made before this needs the `S3_*` lines from `.env.example`):

| Access key     | May                                        | Used by      |
| -------------- | ------------------------------------------ | ------------ |
| `admin`        | everything                                 | `s3-init`    |
| `user-service` | read and write `profiles/` in both buckets | user-service |
| `post-service` | read and write `posts/` in both buckets    | post-service |
| `gateway`      | read `media`                               | gateway      |

The services get `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_UPLOADS_BUCKET` and `S3_MEDIA_BUCKET` (the gateway has no uploads bucket). The browser and the services use the same host, `s3.localhost:8333`, so a URL user-service presigns works in the browser.

## Forgot password and Mailpit

"Forgot password?" on the login page sends an email with a reset link. Open the inbox at `http://localhost:8025`, or read the newest message from a script: `curl -s localhost:8025/api/v1/message/latest | jq -r .Text`. A reset for an unknown username or email shows the same confirmation and sends nothing. Mailpit keeps its mail in a temporary file that is deleted when the container stops, so `docker compose down` empties it.

The link lasts 30 minutes. Three optional lines in `.env` change that or the mail server (defaults in [.env.example](.env.example)): `PIXORA_RESET_LINK_LIFESPAN` in seconds, for example `60` to watch a link expire, and `PIXORA_SMTP_HOST` and `PIXORA_SMTP_PORT`. They are read when the realm is imported, so apply a change with `docker compose down -v`. The realm's login timeout (`accessCodeLifespanLogin`, 60 minutes) must stay longer than the link: when it ends first, the link gives an error page in the browser that asked for it. Keycloak's separate 5-minute limit to fill in the new-password form after opening the link is left at its default.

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
