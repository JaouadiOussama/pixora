# Build, release and deployment

Decision: [ADR-0011: Deploy later, build deployable images from the start](decisions/0011-deploy-later-build-deployable-now.md).

## 1. Status

**Not deployed.** Pixora runs locally with Docker Compose. Deployment happens at the **feed milestone** (authentication, profiles, photo posts and the home feed working end to end), after a new ADR picks the host.

## 2. Image workflow (from stage 2)

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Agent or developer
    participant GH as GitHub (service repo)
    participant CI as GitHub Actions
    participant REG as GitHub Container Registry

    Dev->>GH: Pull request
    GH->>CI: Run tests and checks
    CI-->>GH: Status for the merge gate
    Dev->>GH: Merge to main
    GH->>CI: Build workflow on main
    CI->>CI: Tests again, then build the image for linux/amd64 and linux/arm64
    CI->>REG: Push ghcr.io/jaouadioussama/<repo>:sha-<commit> and :main
```

- **Every repo** (the 6 services, the gateway and the web app) publishes an image the same way, through a reusable workflow kept in this hub.
- **Tags:** `sha-<short commit>` (never changes) and `main` (latest). Version tags (`v1.2.0`) are added when releases start.
- **Images:** a slim JRE 25 base for the Java services, an nginx base for the Angular build. Both are multi-arch. They run as a non-root user.
- **No configuration in images.** Everything (URLs, credentials, Keycloak issuer, storage endpoint, Kafka servers) comes from environment variables, so the same image runs in dev, CI and production.
- **Spring Boot's own variable names.** A service sets a Spring property through the environment variable Spring Boot binds to it with no mapping ([relaxed binding](https://docs.spring.io/spring-boot/reference/features/external-config.html#features.external-config.typesafe-configuration-properties.relaxed-binding.environment-variables)), never a name of our own. The database is `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME` and `SPRING_DATASOURCE_PASSWORD`. `application.yml` holds only local development defaults for values that aren't secret (`url: jdbc:postgresql://localhost:5432/pixora_user`, `username: pixora_user`), with no `${...}` placeholder; the variable overrides them. The password never has a default in a committed file: it always comes from `SPRING_DATASOURCE_PASSWORD` (locally from `compose/.env`), so a deployment that forgets it fails to start instead of running with a known password.
- **Databases and roles** are named `pixora_<service>` (`pixora_user`, `pixora_post`, `pixora_engagement`), each owned by a role of the same name ([conventions.md](conventions.md#1-names-at-a-glance)). `user` is a reserved word in PostgreSQL, so a database or role called `user` needs quoting in SQL and in some tools; the prefix avoids that for every service and names the owner on the shared server.

## 3. Compose files in this hub

| File                    | Purpose                                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dev Compose file        | Builds or pulls everything for local work: services, Keycloak (dev mode), Kafka, Redis, PostgreSQL, SeaweedFS, Elasticsearch, Jaeger, Mailpit              |
| Production Compose file | Pulls images by `sha-` tag only, Keycloak in production mode, security on everywhere, no Mailpit, secrets from an environment file that is never committed |

## 4. Go-live checklist (at the feed milestone)

Pixora is not shared publicly until every item is done.

**Security**

- [ ] HTTPS everywhere, with automatic certificates.
- [ ] Keycloak in production mode with a fixed hostname; brute-force detection on; admin console not reachable from the internet. The reverse proxy exposes only the paths in [Keycloak's reverse proxy guide](https://www.keycloak.org/server/reverseproxy) (`/realms/`, `/resources/`, `/.well-known/`), with `/admin/` and `/realms/master/` closed.
- [ ] Elasticsearch, Kafka, Redis, PostgreSQL and object storage reachable only on the internal network, with authentication on.
- [ ] Secrets only in the server's environment file, never in Git. All dev passwords replaced.
- [ ] Rate limiting in front of Keycloak, per client IP, at the reverse proxy: the login, registration and forgot-password forms post straight to Keycloak, so the gateway never sees a password guess, a sign-up or a reset request (each one sends an email). Direct access grants off on the realm's `admin-cli` client, so the token endpoint takes no password guesses. What to limit and how: [authentication.md](authentication.md#9-security-settings) (Login attempts).
- [ ] Production SMTP: TLS on, credentials from the environment (placeholders in the realm, like `PIXORA_BFF_SECRET`). The dev realm's `smtpServer` has no TLS and no login, because it only talks to Mailpit.
- [ ] Rate limiting on the gateway: per client IP on the anonymous entry points `/oauth2/authorization/**` and `/oauth2/signup/**` (each one creates a Redis session), per user on uploads. Also a daily limit per user on post photos: the hourly one lets an account add about 300 MB an hour for good ([ADR-0039](decisions/0039-photo-posts.md#3-the-limits-per-user-in-any-hour-150-photos-and-10-minutes-of-processing)).
- [ ] A read timeout for request bodies at the reverse proxy, so a body sent very slowly can't keep a connection open ([threat model](security/login-and-sign-up.md#5-open-risks), R11).
- [ ] Sign-up is limited for the demo (invite or approval), because a public photo app attracts abusive content.
- [ ] Two-factor authentication decided again: v1 ships password-only as an accepted risk ([threat model](security/login-and-sign-up.md#5-open-risks), R3). Turn on OTP in Keycloak, or accept the risk again for the demo and write down why.

**Operations**

- [ ] Daily PostgreSQL backups, stored off the server, with one restore tested.
- [ ] Disk alerts (Kafka, Elasticsearch and photos all grow).
- [ ] A budget alert on the cloud account.
- [ ] Updates: a documented way to move to a new `sha-` tag and to roll back.

**Product**

- [ ] A short privacy page (what is stored, how to delete an account).
- [ ] Demo accounts with sample posts.

## 5. Decided later (feed-milestone ADR)

- Host: Oracle Cloud Always Free (ARM) if it is still viable, otherwise Hetzner Cloud (ARM).
- Domain and HTTPS (for example Caddy).
- Production object store: SeaweedFS on the server or Cloudflare R2 (no egress fees); a CDN for `/media/**`.
- Docker Compose or k3s.
