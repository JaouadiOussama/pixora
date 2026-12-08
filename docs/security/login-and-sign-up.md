# Threat model: login and sign-up

The baseline for security reviews of Pixora's authentication: what an attacker could aim at, where they can get in, and what stops them today. The flows are the ones in [authentication.md](../authentication.md) sections 3, 6, 7 and 8; the checks follow OWASP ASVS 5.0 level 2, the level the reviews use ([security-review skill](../../agents/skills/security-review/SKILL.md)).

Checked on 2026-12-08 against the hub `main` (`1951110`), pixora-gateway `main` (`6cd739a`) and pixora-user-service `main` (`ce5b4fb`). Update this page when a PR changes one of these flows, and in any case when logout and forgot password are built (sections 3.4 and 3.5).

## 1. Assets

| Asset                                                     | Where it lives                                                | Why an attacker wants it                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Passwords                                                 | Keycloak's database (hashed); typed only on Keycloak's pages  | Take over the account here and wherever the user reused the password     |
| The Pixora session (`SESSION` cookie)                     | Browser cookie; the session itself in Redis                   | Act as the user in the API without knowing the password                  |
| Access, refresh and ID tokens                             | Gateway session in Redis, never in the browser                | Call the services directly as the user, for hours with the refresh token |
| The Keycloak SSO session (`KEYCLOAK_IDENTITY` and others) | Browser cookies on Keycloak's origin; the session in Keycloak | Log in to Pixora again as the user without a password                    |
| The `pixora-bff` client secret                            | Environment variables of the gateway and Keycloak             | Exchange a stolen authorization code, impersonate the gateway            |
| Account identity: `sub`, username, email                  | Keycloak; the profile in user-service (keyed by `sub`)        | Impersonate someone, find out who has an account                         |
| Keycloak admin account and console                        | Keycloak's `master` realm                                     | Everything above, for every user                                         |
| Availability of login and sign-up                         | Keycloak, gateway, Redis                                      | Lock users out, fill Redis or the user table with junk                   |

## 2. Trust boundaries and entry points

```mermaid
flowchart LR
    B["Browser<br/>(untrusted)"]
    subgraph edge ["Public origins"]
        G["Gateway (BFF)<br/>app origin"]
        K["Keycloak<br/>own origin"]
    end
    subgraph internal ["Internal network"]
        R[("Redis<br/>sessions + tokens")]
        U["user-service"]
        KDB[("Keycloak DB")]
    end
    B -- "SESSION cookie, X-XSRF-TOKEN" --> G
    B -- "login and registration forms,<br/>KEYCLOAK_IDENTITY cookie" --> K
    G -- "code + secret + PKCE verifier" --> K
    G --> R
    G -- "Bearer JWT, no Cookie header" --> U
    U -- "JWKS" --> K
    K --> KDB
```

The browser crosses two boundaries, and only one of them is the gateway: **the login and registration forms post straight to Keycloak's origin**, so nothing in the gateway sees or limits a password guess or a sign-up.

| Entry point                                   | Owner    | Who can reach it            | Flow                                               |
| --------------------------------------------- | -------- | --------------------------- | -------------------------------------------------- |
| `GET /oauth2/authorization/keycloak`          | Gateway  | Anyone                      | Login                                              |
| `GET /oauth2/signup/keycloak`                 | Gateway  | Anyone                      | Sign-up                                            |
| `GET /login/oauth2/code/keycloak` (callback)  | Gateway  | Anyone                      | Both                                               |
| `/api/**` (today only `/api/v1/me`)           | Gateway  | Signed-in users             | API                                                |
| `POST /logout`                                | Gateway  | Signed-in users             | Logout: Spring Security default, partial (see 3.5) |
| Login form, registration form, error pages    | Keycloak | Anyone                      | Both                                               |
| Forgot-password form and reset link (planned) | Keycloak | Anyone                      | Reset                                              |
| End-session endpoint                          | Keycloak | Anyone                      | Logout                                             |
| Account console `/realms/pixora/account`      | Keycloak | Signed-in users             | (unused)                                           |
| Admin console `/admin`                        | Keycloak | Anyone who reaches Keycloak | Admin                                              |

## 3. Threats and controls

**S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege. "Open" points to section 5.

### 3.1 Login (authentication.md section 3)

| STRIDE | Threat                                                                         | Control today                                                                                                                                                                                                                                                                                                                                                  | ASVS 5.0              |
| ------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S      | Online guessing of one account's password                                      | Realm brute-force protection: temporary lockout after 5 failures, growing by 60 s up to 15 min ([realm](../../keycloak/pixora-realm.json) `bruteForceProtected`, `failureFactor`). Open: R1                                                                                                                                                                    | 6.3.1                 |
| S      | Password spraying: one common password tried against many accounts             | Lockout counts per account, so it doesn't stop this. Open: R2 (common-password list), R1 (rate limit)                                                                                                                                                                                                                                                          | 6.2.4, 6.3.1          |
| S      | Credential stuffing with passwords leaked elsewhere                            | None yet. Open: R1, R3                                                                                                                                                                                                                                                                                                                                         | 6.2.12, 6.3.3         |
| S      | Login CSRF: the victim is signed in to the attacker's account                  | `state`, `nonce` and PKCE (S256) are kept in the victim's own gateway session and checked at the callback (Spring Security `oauth2Login`; realm `pkce.code.challenge.method`)                                                                                                                                                                                  | 10.1.2, 10.2.1        |
| S      | A stolen or intercepted authorization code is exchanged                        | Code is bound to the PKCE verifier and to the client secret; exact redirect URI; code is single-use and short-lived (Keycloak)                                                                                                                                                                                                                                 | 10.4.1–10.4.3, 10.4.6 |
| S      | Session fixation: the attacker plants a session id before login                | The session id changes at login ([authentication.md](../authentication.md#3-login)). The `XSRF-TOKEN` cookie only mirrors the token kept in the session, so a planted one is useless ([CsrfCookieWebFilter](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/CsrfCookieWebFilter.java)) | 7.2.4                 |
| S      | A dormant Keycloak SSO session signs the next person in on a shared computer   | The gateway sends `prompt=login`, so Keycloak always asks for the password ([PixoraAuthorizationRequestResolver](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/PixoraAuthorizationRequestResolver.java))                                                                             | 7.6.1                 |
| T      | Open redirect after login                                                      | No "return to" parameter: the request cache is off and the user always lands on `/` ([SecurityConfig](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/SecurityConfig.java))                                                                                                            | 3.7.2                 |
| T      | Extra authorization parameters (`prompt`, `redirect_uri`, scopes) from the URL | The gateway builds the authorization request; values in the browser's query are ignored                                                                                                                                                                                                                                                                        | 10.2.1                |
| I      | Tokens stolen through XSS in the app                                           | Tokens never reach the browser; `SESSION` is `HttpOnly` and `SameSite=Lax` ([authentication.md](../authentication.md#9-security-settings))                                                                                                                                                                                                                     | 10.1.1, 3.3.4         |
| I      | Session cookie sent over plain HTTP or overwritten from a sibling subdomain    | `Secure` by default (`SESSION_COOKIE_SECURE`). Open: R4 (cookie prefix), R7 (HTTPS)                                                                                                                                                                                                                                                                            | 3.3.1, 3.4.1          |
| I      | Account enumeration through the login form                                     | Keycloak answers "Invalid username or password" for both cases                                                                                                                                                                                                                                                                                                 | 6.3.8 (L3)            |
| D      | An attacker locks a victim out by failing their login on purpose               | The lockout is temporary (15 min at most), never permanent (`permanentLockout: false`). Open: R1                                                                                                                                                                                                                                                               | 6.1.1                 |
| R      | A takeover can't be traced afterwards                                          | Keycloak logs failed logins through its default `jboss-logging` listener; successful logins are not logged at the default level and no event is stored. Open: R5                                                                                                                                                                                               | 16.3.1                |

### 3.2 Calling the API and the current user (sections 4 and 5)

| STRIDE | Threat                                                                       | Control today                                                                                                                                                                                                                                                                                                             | ASVS 5.0            |
| ------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| S      | A forged or foreign JWT is accepted by a service                             | Signature from Keycloak's JWKS (RS256 only), then `iss`, `aud` = `pixora-api` and a required `exp` ([PixoraJwtValidator](https://github.com/JaouadiOussama/pixora-user-service/blob/main/src/main/java/io/github/jaouadioussama/pixora/user/config/PixoraJwtValidator.java)). An ID token fails the audience check        | 9.1.1, 9.1.2, 9.2.3 |
| S      | A client chooses whose data it gets by sending a user id                     | The user is the token's `sub`; no endpoint takes a user id for "me" ([ADR-0026](../decisions/0026-user-id-is-the-keycloak-subject.md))                                                                                                                                                                                    | 10.3.3              |
| T      | Cross-site request changes data with the victim's cookie                     | CSRF token required on POST, PUT, PATCH and DELETE, kept in the session and compared with `X-XSRF-TOKEN` ([SessionCsrfTokenRepository](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/SessionCsrfTokenRepository.java)); `SameSite=Lax`; no CORS | 3.5.1, 3.4.2        |
| I      | The session cookie leaks to a service or its logs                            | `RemoveRequestHeader=Cookie` on every route; `TokenRelay` only on the routes that need it                                                                                                                                                                                                                                 | 10.1.1              |
| I      | Error answers reveal internals (stack traces, Keycloak hosts, OAuth2 errors) | `/api/**` answers RFC 9457 problem JSON: `401`, never a redirect, and `503` with no cause when Keycloak fails; the cause goes to the gateway log only                                                                                                                                                                     | 16.5.1              |
| E      | A session outlives the Keycloak session (user disabled, password reset)      | Each API call refreshes the token when needed; `invalid_grant` ends the Pixora session ([ApiSessionRefreshFilter](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/ApiSessionRefreshFilter.java)). Idle timeout 30 min on both sides               | 7.3.1, 7.4.2        |

### 3.3 Sign-up (section 6)

| STRIDE | Threat                                                                   | Control today                                                                                                                                              | ASVS 5.0     |
| ------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S      | Look-alike usernames (`admin` with a Cyrillic `а`, trailing newline)     | Username pattern `^[a-zA-Z0-9._]+$`, 3–30 characters, `up-username-not-idn-homograph`; unique ignoring case                                                | 2.2.1        |
| S      | A user signs up with someone else's email                                | Email is unique but **not verified** in v1 (`verifyEmail: false`). Nothing in Pixora may treat `email` as proof of identity. Open: R6                      | V6.8         |
| E      | Mass assignment: extra form fields set roles, `emailVerified` or names   | Declarative user profile: unmanaged attributes off, first and last name admin-only, default role only `user`. Tested by hand in the PR #25 security review | 15.3.3       |
| T      | Weak passwords at creation                                               | `length(8) and notUsername`; 64- and 200-character passwords accepted. Open: R2                                                                            | 6.2.1, 6.2.9 |
| T      | Script in the username or the theme's messages                           | The username pattern allows no markup; the `register.ftl` theme uses FreeMarker's default escaping (no `?no_esc`)                                          | 3.2.2        |
| I      | Finding out which usernames and emails have an account                   | The form says "already used" by design (story AC4 and AC5). Accepted: hiding it is ASVS level 3                                                            | 6.3.8 (L3)   |
| D      | Bots create thousands of accounts, or fill Redis with anonymous sessions | None in dev. Open: R1; the go-live checklist limits sign-up for the demo ([deployment.md](../deployment.md#4-go-live-checklist-at-the-feed-milestone))     | 2.4.1        |

### 3.4 Forgot password (section 7, not built yet)

Today the realm has `resetPasswordAllowed: false` and no SMTP, so this flow doesn't exist yet; section 7 describes the plan. When it is built, the review checks that: the reset link is single-use and expires (30 min planned); the form gives the same answer whether the email exists or not; a reset ends the user's other Keycloak sessions, so the gateway session ends at its next refresh; no reset token reaches a log or the `Referer` header of a third party (ASVS 6.4.3, 7.4.3).

### 3.5 Logout (section 8, not built yet)

Today `POST /logout` is Spring Security's default, because the gateway's [SecurityConfig](https://github.com/JaouadiOussama/pixora-gateway/blob/main/src/main/java/io/github/jaouadioussama/pixora/gateway/config/SecurityConfig.java) doesn't configure logout: with the CSRF token it clears the security context, but the session and its tokens stay in Redis until the 30 min idle timeout, the `SESSION` and `XSRF-TOKEN` cookies aren't cleared, the Keycloak session stays alive (`prompt=login` limits the harm), and the redirect to `/login?logout` answers `404`. Open: R9.

The design in section 8 needs: `POST /logout` with the CSRF token only (a `GET` would let any page log the user out); the Redis session deleted, not just emptied; both cookies cleared; RP-initiated logout at Keycloak with `id_token_hint` and the exact `post.logout.redirect.uris` already in the realm, so the Keycloak session ends too (ASVS 7.4.1, 7.6.1, 10.6.2).

## 4. Settings this model relies on

A PR that changes one of these needs a security review against this page:

- Realm: `bruteForceProtected`, `permanentLockout`, `passwordPolicy`, `registrationAllowed`, `verifyEmail`, `resetPasswordAllowed`, `ssoSessionIdleTimeout`, the user profile validators, and client `pixora-bff` (`publicClient: false`, `implicitFlowEnabled: false`, `directAccessGrantsEnabled: false`, PKCE S256, exact `redirectUris`, the `pixora-api` audience mapper).
- Gateway: the cookie settings, `RemoveRequestHeader=Cookie`, the request cache, the authorization request resolver, the CSRF repository, `/api/**` → `401`.
- Services: `PixoraJwtValidator` and the JWKS URI.
- Secrets (`PIXORA_BFF_SECRET`, admin and database passwords) only from the environment; `compose/.env` is git-ignored.

## 5. Open risks

| Id  | Risk                                                                                                                                                                                                                                                               | ASVS 5.0             | Severity | Where it is handled                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| R1  | No rate limit on login, sign-up or the gateway's anonymous entry points. The go-live checklist puts it "on the gateway", but the login and registration forms post to Keycloak directly, so the limit must sit in front of Keycloak too. Also covers lockout abuse | 2.4.1, 6.1.1, 6.3.1  | Medium   | Go-live checklist, to be corrected (follow-up issue)                                             |
| R2  | Common passwords accepted                                                                                                                                                                                                                                          | 6.2.4                | Medium   | Planned: `passwordBlacklist` in the realm                                                        |
| R3  | Password only: no second factor, no breached-password check                                                                                                                                                                                                        | 6.3.3, 6.2.12        | Medium   | Two-factor is "later" ([authentication.md](../authentication.md#11-later)); a Tech Lead decision |
| R4  | `SESSION` and `XSRF-TOKEN` have no `__Host-` prefix, so a sibling subdomain could overwrite them                                                                                                                                                                   | 3.3.1, 3.3.3         | Low      | Follow-up issue                                                                                  |
| R5  | Successful logins and sign-ups aren't logged; the SSO absolute lifetime is Keycloak's default (10 h), not set in the realm; the account console is reachable but not part of Pixora                                                                                | 16.3.1, 7.1.1, 7.3.2 | Low      | Follow-up issue                                                                                  |
| R6  | Unverified emails: anyone can claim an address. Dangerous once Google login links accounts by email, or once emails are sent to users                                                                                                                              | V6.8                 | Low      | Before Google login or any email to users                                                        |
| R7  | Dev runs on plain HTTP; Keycloak in `start-dev`; admin console public; production redirect URIs not in the realm                                                                                                                                                   | 3.4.1, V13           | (dev)    | Go-live checklist                                                                                |
| R8  | Refresh tokens and sessions sit unencrypted in Redis: anyone with Redis access can act as any signed-in user                                                                                                                                                       | V14                  | Low      | Redis is internal and password-protected; go-live checklist                                      |
| R9  | Logging out leaves the session with live access and refresh tokens in Redis until the 30 min idle timeout, and the Keycloak session stays alive                                                                                                                    | 7.4.1, 10.6.2        | Low      | The logout story (PIXO-5)                                                                        |
