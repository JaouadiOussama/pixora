# Architecture

Status: **stage 1 complete.** How code is written and merged: [engineering-guidelines.md](engineering-guidelines.md), [conventions.md](conventions.md) and [merge-gate.md](merge-gate.md).

## 1. Overview

Pixora is a photo-sharing platform made of independent Spring Boot services behind one Spring Cloud Gateway. The Angular app talks only to the gateway. Services talk to each other mainly through Kafka events. A synchronous call is allowed only when a request truly needs an answer right away, and it must go through Resilience4j.

```mermaid
flowchart LR
    Browser["Browser<br/>(pixora-web, Angular)"]
    subgraph Edge
        GW["pixora-gateway<br/>Spring Cloud Gateway (BFF)"]
        KC["Keycloak<br/>realm: pixora"]
    end
    subgraph Services
        US[user-service]
        PS[post-service]
        FS[feed-service]
        ES[engagement-service]
        SS[search-service]
    end
    subgraph Infrastructure
        PG[("PostgreSQL<br/>one database per service")]
        RD[("Redis")]
        KF[["Kafka (KRaft)"]]
        OBJ[("Object storage, S3 API<br/>(SeaweedFS in dev)")]
        EL[("Elasticsearch")]
        JG["Jaeger<br/>(OpenTelemetry)"]
    end

    Browser -- "session cookie" --> GW
    Browser -. "login pages" .-> KC
    GW -- "OIDC code flow" --> KC
    GW -- "Bearer JWT" --> US & PS & FS & ES & SS
    GW --- RD
    US & PS & FS & ES & SS --- PG
    US & PS & ES -- "events via outbox" --> KF
    KF --> FS & SS & ES
    FS --- RD
    ES --- RD
    US & PS --- OBJ
    Browser -. "presigned PUT" .-> OBJ
    GW -- "/media/**" --> OBJ
    SS --- EL
```

## 2. Components

| Component              | Responsibility                                                                                                                                                                                                                          | Owns                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **pixora-gateway**     | The only public entry point. Acts as the BFF: OIDC login with Keycloak, server-side sessions, CSRF protection, the request body limit, `TokenRelay` to services. Routes `/api/**` to services and `/` to the Angular app (same origin). | Sessions (Redis)                                          |
| **Keycloak**           | Identity provider: sign-up, login, logout, forgot password, password storage, the Pixora login theme. Realm config is kept as code in this repo.                                                                                        | Users' credentials (its own database)                     |
| **user-service**       | Profiles (created on the first authenticated request), profile photos (presigned uploads, checks, crop, metadata removal; see [media.md](media.md)) and the follow graph.                                                               | `pixora_user` database, object storage (`profiles/` keys) |
| **post-service**       | Photo posts (1–10 photos, caption, hashtags), presigned upload URLs, photo checks, metadata removal and resizing. See [media.md](media.md).                                                                                             | `pixora_post` database, object storage (`posts/` keys)    |
| **feed-service**       | Builds and serves home feeds. Fan-out on write into Redis first; a pull path for very popular accounts comes later.                                                                                                                     | Feed timelines (Redis)                                    |
| **engagement-service** | Likes and comments, and their counters.                                                                                                                                                                                                 | `pixora_engagement` database, counters (Redis)            |
| **search-service**     | Username autocomplete and hashtag search. A read model built from events, with no database of its own. See [search.md](search.md).                                                                                                      | Elasticsearch indexes                                     |
| **pixora-web**         | Angular SPA. Holds **no tokens**. Calls the gateway with the session cookie.                                                                                                                                                            | —                                                         |

The service boundaries above are the starting point; the exact list of endpoints and events is set in `contracts/`.

## 3. Cross-cutting rules

- **One database per service**, all on one PostgreSQL server (the dev laptop has limited disk). A service never reads another service's database.
- **Async first.** State changes are published as Kafka events through a **transactional outbox**, from the first story that has a consumer for them. See [events.md](events.md).
- **Sync calls** (service to service, REST) only when needed, always with Resilience4j (timeout, retry, circuit breaker), and they forward the user's JWT.
- **The app joins data of two services** when it only needs it to show a page: a post carries its `authorId`, and the app reads the username and photo from user-service, up to 50 users in one call ([ADR-0039](decisions/0039-photo-posts.md#7-reading-the-app-joins-the-author)).
- **No service discovery or config server** (no Eureka, no Spring Cloud Config). Docker Compose service names and environment variables are enough.
- **No shared code library.** Services share **contracts** (OpenAPI, AsyncAPI) from this hub, never Java code.
- **Contract tests** check every service against the contracts in this hub.
- **Observability from day 1:** OpenTelemetry traces to Jaeger. Trace context is also passed in Kafka headers, so one trace follows a request through the events it causes.
- **Tests:** unit and integration tests on the backend and the frontend for every change ([test strategy](engineering-guidelines.md#4-testing)).
- **APIs:** contract-first, versioned under `/api/v1`, RFC 9457 errors, cursor pagination ([API conventions](conventions.md#4-api-conventions)).

## 4. Authentication

Keycloak, with the gateway acting as a **BFF**. Tokens never reach the browser. Full workflow: [authentication.md](authentication.md). Decision: [ADR-0006](decisions/0006-keycloak-with-gateway-bff.md).

## 5. Messaging and Redis

- **Kafka in KRaft mode** (no ZooKeeper). One broker in dev. Decision: [ADR-0007](decisions/0007-kafka-kraft-with-transactional-outbox.md).
- **Redis**, one server with a key prefix per owner. Redis is never the source of truth: everything in it can be rebuilt from PostgreSQL or Kafka. Decision: [ADR-0008](decisions/0008-redis.md).

| Owner              | Use                                                        | Key prefix (proposed)       |
| ------------------ | ---------------------------------------------------------- | --------------------------- |
| gateway            | HTTP sessions (Spring Session)                             | `pixora:gateway:session:`   |
| feed-service       | Precomputed home timelines                                 | `pixora:feed:`              |
| engagement-service | Like and comment counters (cache; PostgreSQL is the truth) | `pixora:engagement:`        |
| gateway (later)    | Rate limiting                                              | `pixora:gateway:ratelimit:` |

## 6. Storage and search

- **Photos:** the code talks only to the **S3 API** (AWS SDK v2). SeaweedFS runs in dev, Garage is the fallback, and the production store is chosen in D8. Uploads go straight from the browser to storage with presigned URLs. Two buckets, `uploads` and `media`, shared by post-service and user-service, each writing only its own key prefix; the gateway serves `media` at `/media/**`. Workflow: [media.md](media.md). Decisions: [ADR-0009](decisions/0009-s3-api-with-seaweedfs-in-dev.md), [ADR-0030](decisions/0030-profile-photos.md), [ADR-0039](decisions/0039-photo-posts.md).
- **Search:** **Elasticsearch**, fed by events, rebuildable through alias swaps. Workflow: [search.md](search.md). Decision: [ADR-0010](decisions/0010-elasticsearch-for-search.md).

## 7. Technology versions

Java 25 LTS (virtual threads), Spring Boot 4.1.x for the services (Spring MVC on virtual threads, Flyway migrations: [ADR-0019](decisions/0019-flyway-database-migrations.md)), Spring Boot 4.0.x + Spring Cloud 2025.1.x for the gateway (until Spring Cloud 2026.0 is GA; reactive, on WebFlux: [ADR-0018](decisions/0018-reactive-gateway-webflux.md)), Angular 22.x (the newest minor), Node 26 LTS. Updates within these lines need no decision; leaving a line needs an ADR. The exact versions are in each repository's build file. Infrastructure images are pinned to their latest stable versions when the Compose file is written. Decisions: [ADR-0005](decisions/0005-technology-versions.md), [ADR-0023](decisions/0023-versions-pin-the-minor-line.md), [ADR-0031](decisions/0031-angular-follows-the-newest-22-minor.md).

## 8. Local environment notes

- The dev laptop has ~23 GB RAM, 8 cores and **little free disk**, so keep images, Kafka retention and volumes small.
- Ports **3000 and 8080 are already used** (Multica) on the dev laptop. Pixora's dev stack ([compose/](../compose/README.md)) binds to `127.0.0.1` only: Keycloak `8180`, PostgreSQL `5432`, Redis `6379`, Mailpit `8025` (the inbox of the emails Keycloak sends; dev only), SeaweedFS `8333` (S3 API, for presigned uploads) and the gateway `8081`. The gateway is the only Pixora service published: user-service, post-service and the web app stay on the Compose network. Browser and gateway reach Keycloak under one issuer, `http://keycloak.localhost:8180/realms/pixora`.

## 9. Deployment

Not deployed yet. Every repo builds multi-arch images (amd64 and arm64) to GitHub Container Registry from stage 2, and Pixora is deployed at the feed milestone. Workflow and go-live checklist: [deployment.md](deployment.md). Decision: [ADR-0011](decisions/0011-deploy-later-build-deployable-now.md).
