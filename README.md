# Pixora

Pixora is a photo-sharing platform built as a set of Spring Boot microservices with an Angular frontend.

This is the **hub repository**. It holds what all services share (agents working here start from [CLAUDE.md](CLAUDE.md)):

- `docs/`: architecture, workflows and the decision records (ADRs)
- `agents/`: the AI team: how a task moves through it, and the skills every agent follows
- `templates/`: the starting `CLAUDE.md` for each kind of repository
- `contracts/`: OpenAPI (sync APIs, checked by Spectral), the [problem catalog](contracts/problem-types.md) (the specific errors, conventions 4.5) and AsyncAPI (Kafka events, _coming_)
- `compose/`: Docker Compose for the dev stack (PostgreSQL, Redis, Keycloak so far): [compose/README.md](compose/README.md)
- `keycloak/`: the `pixora` realm as code, imported when Keycloak starts
- `e2e/`: Playwright end-to-end tests of the critical journeys (the login so far), run against the dev stack: [e2e/README.md](e2e/README.md)
- `.github/workflows/`: the reusable CI workflows every repository calls ([docs/ci.md](docs/ci.md)). The merge gate the Tech Lead runs is in `tools/pixora-merge`.

## Repositories

| Repo                        | Role                                                                        |
| --------------------------- | --------------------------------------------------------------------------- |
| `pixora`                    | This hub                                                                    |
| `pixora-gateway`            | Spring Cloud Gateway: the single entry point and the BFF for authentication |
| `pixora-user-service`       | Profiles and the follow graph                                               |
| `pixora-post-service`       | Photo posts, captions, hashtags, uploads                                    |
| `pixora-feed-service`       | Home feeds                                                                  |
| `pixora-engagement-service` | Likes and comments                                                          |
| `pixora-search-service`     | Username and hashtag search                                                 |
| `pixora-web`                | Angular frontend                                                            |

## Start here

1. [Architecture](docs/architecture.md)
2. [Authentication workflow](docs/authentication.md)
3. [Events and the transactional outbox](docs/events.md)
4. [Photo upload and serving](docs/media.md)
5. [Search](docs/search.md)
6. [Build, release and deployment](docs/deployment.md)
7. [Engineering guidelines](docs/engineering-guidelines.md): branches, pull requests, tests, code quality, CI checks
8. [Conventions](docs/conventions.md): names, code layout, API rules, Angular patterns
9. [Continuous integration](docs/ci.md): the checks every PR runs and how a repository adopts them
10. [Merge gate](docs/merge-gate.md): who approves a PR, who merges it, and what is checked first
11. [Decision records](docs/decisions/README.md)
12. [Threat model for login and sign-up](docs/security/login-and-sign-up.md): the baseline for security reviews
13. [The AI team and its skills](agents/README.md)

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
