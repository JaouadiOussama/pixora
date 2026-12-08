# 0027. Contract tests read the hub's contracts at a pinned commit

- Status: Accepted
- Date: 2026-12-08

## Context

[ADR-0004](0004-data-and-communication-defaults.md) and [ADR-0013](0013-test-strategy-and-quality-gate.md) say each service's contract tests (`*IT`) validate its real responses and events against the hub's OpenAPI and AsyncAPI files. Nothing says how a service repository gets those files, nor which library validates them:

- The contracts live in this hub (`contracts/openapi/`, later `contracts/asyncapi/`); services share no Java code with it ([architecture.md](../architecture.md#3-cross-cutting-rules)).
- `java-ci.yml` checks out only the service. Locally the hub sits next to the service (`../pixora`), but at whatever commit the developer last pulled.
- pixora-web doesn't need the hub in CI: it commits the client it generates from the spec, so the commit itself records which contract it follows.
- The contracts are OpenAPI **3.1** (JSON Schema 2020-12), so the validator must support 3.1, including `type: [string, 'null']`.
- The spec documents the **public** paths (`/api/v1/me`); the service serves the path the gateway forwards (`/v1/users/me`, [conventions 4.2](../conventions.md#42-urls-and-versioning)). The two don't differ by a fixed prefix.
- A red `main` blocks every PR of that repository except a `fix` ([merge-gate.md](../merge-gate.md)), so a hub change shouldn't be able to turn a service red on its own.

There is no formal standard for where a service in a multi-repo system reads a shared spec. Common practice is to build against **pinned inputs**, so the same commit always builds the same way ([Reproducible Builds](https://reproducible-builds.org/docs/definition/)); this hub already pins every Action by commit SHA for that reason ([ci.md section 4](../ci.md#4-supply-chain-rules-for-the-workflows-themselves)). Tools that verify a provider against the newest contract had to add a way to stop a new contract from failing the provider's build ([Pact "pending pacts"](https://pact.io/pending)).

Versions were checked on 2026-12-08 at Maven Central and in the projects' release notes.

## Decision

**Where the contract comes from: the build downloads it at a hub commit pinned in the service's `pom.xml`.**

- Each service's `pom.xml` has a property `pixora.contracts.ref`: the full 40-character SHA of a commit on the hub's `main`.
- [download-maven-plugin](https://github.com/download-maven-plugin/download-maven-plugin) (`io.github.download-maven-plugin:download-maven-plugin`, 2.2.x), goal `wget` in the `generate-test-resources` phase, fetches each contract file the service owns from `https://raw.githubusercontent.com/JaouadiOussama/pixora/${pixora.contracts.ref}/contracts/...` into `target/contracts/`. The contract tests read them from there.
- The plugin caches the file in the local Maven repository, and `setup-java`'s Maven cache keeps it between CI runs. The URL contains the commit SHA, so a cached file can never be stale.
- The same happens locally and in CI. `java-ci.yml` doesn't change, and the build never reads `../pixora`.
- To try a service against a contract PR before it merges: `./mvnw verify -Dpixora.contracts.ref=<the contract PR's head SHA>`.

**When the pin moves:**

- The implementation PR of a contract change moves `pixora.contracts.ref` to a hub `main` commit that contains the merged contract (normally `main`'s head at the time). Contract and implementation then change together, in one PR.
- Any other PR may move it too. If the tests fail after a move, the service has drifted from its contract: fix it in the same PR if it's small, or tell the Tech Lead.
- The Code Reviewer checks that a moved pin is a full SHA and that the commit is on the hub's `main`.

**Which library validates it:**

- **HTTP:** [openapi-request-validator](https://github.com/atlassian/openapi-request-validator) (`com.atlassian.oai:openapi-request-validator-core`, 3.0.x, Apache 2.0, test scope). 3.0.0 is the first release with OpenAPI 3.1 support (JSON Schema 2020-12 through networknt json-schema-validator 2) and with Spring Framework 7 / Spring Boot 4; the 2.x line, published as `swagger-request-validator-*`, supports OpenAPI 3.0 only.
- The contract test calls the service (`@SpringBootTest` with MockMvc and Testcontainers), then validates the response (status, headers, body) against the operation at its **public** path and method, which the test names. That is why the test uses the core module through a small helper of about 30 lines, copied into each service, rather than the `-mockmvc` adapter, which matches the path the service received.
- Every validation message stays an error (the default). A message may be downgraded only with a comment that gives the reason.
- The first contract test PR in each service also proves the validator fails: a response missing a required field and a field with the wrong `format` (for example `uuid`) must fail the test. If a format isn't checked by default, that PR turns format checking on.
- **Events:** the AsyncAPI file comes in the same way, at the same pin. The test validates each produced or consumed event (envelope and payload) against its message's payload schema with [networknt json-schema-validator](https://github.com/networknt/json-schema-validator), in the version the OpenAPI validator already brings in, using the draft-07 dialect: the AsyncAPI 3.1.0 Schema Object, the default payload format, is a superset of JSON Schema draft 07.

The gateway has no contract file of its own and is out of scope here; its route tests stay in pixora-gateway. pixora-web doesn't change.

## Consequences

- A service commit always builds the same way, whatever happens in the hub later. A contract PR can never turn a service's `main` red.
- Each service PR says which contract it implements, and the implementation PR moves contract and code together, so review sees both.
- A contract PR's author can run the service's tests against the unmerged contract and catch a mistake before it merges.
- No hub workflow changes, no token and no secret: the hub is public and `raw.githubusercontent.com` serves any commit.
- **Harder:** a service can lag behind the hub. Contract-first plans an implementation sub-issue for every contract change, and that PR moves the pin; but a contract change nobody implements goes unnoticed until the next move. ADR-0013's "a service can't drift without failing its build" now holds at the pinned commit, not at the hub's latest.
- **Harder:** moving the pin is a manual step that Dependabot can't do.
- The build needs `raw.githubusercontent.com` on the first run after a pin moves, as it needs Maven Central. An outage then fails the build; a retry fixes it.
- The helper is copied into each service, because services share no Java code. It is small and changes rarely.
- **Must now be done:** in each service, a `build:` PR that adds the plugin, the pin, the validator and the helper with its failing-on-purpose tests; then the contract tests themselves. For user-service, the first test covers `GET /v1/users/me` (the endpoint's PR, [pixora-user-service#5](https://github.com/JaouadiOussama/pixora-user-service/pull/5), left it out for this decision).

## Alternatives considered

- **A copy of the YAML in `src/test/resources`.** Simple, and works offline. Rejected: the copy drifts from the hub, and checking that it hasn't needs the hub anyway. The pin gives the same "this commit follows this contract" record without a second copy to keep in sync.
- **`java-ci.yml` checks out the hub's `main` next to the service** (public repo, `persist-credentials: false`), and the tests read `../pixora` locally too. Always tests the latest contract, with no pin to move. Rejected: a merged contract PR can turn a service's `main` red until the implementation lands, and a red `main` blocks every non-`fix` PR there; re-running CI on an old commit can give a different result; a local run reads whatever commit `../pixora` happens to be at, so local and CI can disagree. It also changes a hub workflow, which every service runs.
- **A Git submodule pinned to a hub commit**, which Dependabot can move. Also pinned and reproducible. Rejected: every clone, `multica repo checkout` and `actions/checkout` then needs submodule handling (a hub workflow change), the whole hub lands in each service, and submodules are a common source of mistakes for people and agents alike.
- **A versioned Maven artifact of the contracts**, published from the hub to GitHub Packages. The usual way to share build inputs in Maven. Rejected for now: GitHub Packages asks for a token even to read public Maven packages, so every service's CI would need a secret, and the hub would need a release workflow. Worth reconsidering if the contracts move to Maven Central.
- **The `-mockmvc` adapter or the 2.x `swagger-request-validator`.** The adapter validates against the path the service received, which isn't the documented public path; 2.x doesn't support OpenAPI 3.1.
- **networknt json-schema-validator alone for HTTP**, with our own code to find each operation's response schema. Rejected: more code per service, and it would miss what the OpenAPI validator checks besides the body (status codes, headers, content type).
- **Spring Cloud Contract or Pact.** Rejected in ADR-0013 already: they keep contracts in their own format, a second copy of what the hub's specs say.
