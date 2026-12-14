# Authentication workflow

Decision: [ADR-0006: Keycloak with the gateway as a BFF](decisions/0006-keycloak-with-gateway-bff.md).

## 1. The idea in one paragraph

**BFF = Backend For Frontend.** The gateway logs the user in with Keycloak on the browser's behalf, using the OIDC authorization code flow as a _confidential client_ (it has a client secret). It keeps the access and refresh tokens **in a server-side session in Redis** and gives the browser only an **httpOnly session cookie**. On every API call it looks up the session and forwards the request to the service with `Authorization: Bearer <access token>` (`TokenRelay`). The Angular app never sees a token, so an XSS bug can't steal one.

```
Browser ──(cookie SESSION=abc)──► Gateway ──(Bearer <JWT>)──► services
                                     │
                           Redis: abc → {access, refresh, id tokens}
```

## 2. Actors

| Actor                         | Role                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| **pixora-web** (Angular)      | Shows the UI. Holds no tokens. Sends the session cookie automatically and the CSRF header on writes. |
| **pixora-gateway**            | OAuth2 client (`oauth2Login`), session owner, CSRF check, `TokenRelay`.                              |
| **Keycloak** (realm `pixora`) | Login, sign-up, logout and forgot-password pages; issues tokens.                                     |
| **Services**                  | OAuth2 resource servers. They validate the JWT and keep no session.                                  |
| **Redis**                     | Gateway sessions (Spring Session).                                                                   |
| **Mailpit** (dev only)        | Catches Keycloak's emails (forgot password); inbox and API on `localhost:8025`.                      |

## 3. Login

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant R as Redis
    participant K as Keycloak

    U->>W: Click "Log in"
    W->>G: Full-page navigation to /oauth2/authorization/keycloak
    G->>R: Create session, store state, nonce and PKCE verifier
    G-->>W: 302 to Keycloak authorize endpoint (client pixora-bff, code challenge, prompt=login)
    W->>K: Open the Pixora login page
    U->>K: Username and password
    K-->>W: 302 to /login/oauth2/code/keycloak with code and state
    W->>G: Callback (with session cookie)
    G->>K: POST token endpoint (code, client secret, PKCE verifier)
    K-->>G: Access token, refresh token, ID token
    G->>G: Check state and ID token, change session id
    G->>R: Store tokens in the session
    G-->>W: 302 to the start page /, Set-Cookie SESSION (HttpOnly, Secure, SameSite=Lax)
    W->>G: GET /api/v1/me
    G-->>W: Current user (see section 5)
```

Notes:

- Login is a **full-page navigation**, not an `HttpClient` call: the browser must follow the redirects to Keycloak and back.
- **Every login asks for the password.** The gateway adds `prompt=login` to every authorization request, so Keycloak shows the login form even when its own SSO session is still alive. This is what makes an expired Pixora session end in a password prompt; the matching idle timeouts (section 9) make the two sessions usually end together, but don't guarantee it.
- The session id changes after login, which blocks session fixation.
- PKCE is used even though the gateway is a confidential client (defence in depth, as OAuth 2.1 recommends).
- The tokens are kept in the Redis session (Spring Security's `WebSessionServerOAuth2AuthorizedClientRepository`), not in the gateway's memory, so they end with the session and any gateway instance can use them.
- After login the user always lands on the start page `/`; the gateway doesn't remember the page asked before login.

## 4. Calling the API

```mermaid
sequenceDiagram
    autonumber
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant R as Redis
    participant K as Keycloak
    participant S as A service

    W->>G: POST /api/v1/posts (cookie SESSION, header X-XSRF-TOKEN)
    G->>R: Load the session
    G->>G: Check the CSRF token against the one in the session
    opt Access token about to expire
        G->>K: Refresh token grant
        alt Refreshed
            K-->>G: New access token (and refresh token)
            G->>R: Update the session
        else Rejected with invalid_grant (Keycloak session over)
            G->>R: Delete the session
            G-->>W: 401 UNAUTHENTICATED, the call stops here
        else Any other failure (Keycloak down)
            G-->>W: 503 SERVICE_UNAVAILABLE, session kept, the call stops here
        end
    end
    G->>S: POST /v1/posts with Authorization Bearer JWT (Cookie header removed)
    S->>S: Validate signature (Keycloak JWKS, cached), iss, aud, exp
    S-->>G: 201 Created
    G-->>W: 201 Created
```

Rules:

- For `/api/**`, an unauthenticated request gets **401**, never a redirect. Angular reacts to 401 by starting the login (section 3). The gateway's errors are RFC 9457 problem JSON ([conventions.md, section 4.5](conventions.md#45-errors-rfc-9457-problem-details)).
- Before routing a signed-in `/api/**` call, the gateway refreshes the access token if it is about to expire. If Keycloak rejects the refresh with `invalid_grant`, or the session holds no tokens, the Keycloak session is over: the gateway ends the Pixora session and answers **401** `UNAUTHENTICATED`. Any other refresh failure (Keycloak unreachable, an unreadable answer) answers **503** `SERVICE_UNAVAILABLE`, keeps the session and logs the cause; the body doesn't say it.
- A write without a valid `X-XSRF-TOKEN` header gets **403** [`CSRF_TOKEN_INVALID`](../contracts/problem-types.md#csrf-token-invalid).
- The gateway **removes the `Cookie` header** before routing to a service. Services only ever see the JWT.
- When a service calls another service synchronously during a request, it forwards the same JWT.

## 5. Current user and first-time profile creation

`/api/v1/me` is routed to user-service (`GET /v1/users/me`). This is also how a profile gets created: there is no separate "create profile" step after sign-up.

```mermaid
sequenceDiagram
    autonumber
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant U as user-service
    participant DB as user database

    W->>G: GET /api/v1/me
    G->>U: GET /v1/users/me with Bearer JWT
    U->>DB: Find profile by sub (the Keycloak user id)
    alt No profile yet
        U->>DB: Insert profile from claims sub, preferred_username, email (insert-if-absent)
        U->>DB: Same transaction: outbox row UserProfileCreated
    end
    U-->>G: Profile
    G-->>W: Profile
```

- The insert is **idempotent** (insert-if-absent on `sub`), so two parallel first requests can't create two profiles.
- The `sub` claim is the user's id everywhere in Pixora: the profile's primary key, the `userId` in other services, events and Redis keys. It is a UUID that Keycloak generates (v4, not the UUIDv7 other ids use); services read it from the JWT and never generate or look it up ([ADR-0026](decisions/0026-user-id-is-the-keycloak-subject.md)).
- The response includes the user's username and email, as signed up (section 6).

## 6. Sign-up

Sign-up is the login flow of section 3 with one extra parameter: the gateway asks Keycloak to open its **registration form** instead of the login form. Keycloak creates the account, signs the user in and sends them back to the same callback, so the gateway has no separate sign-up logic and Pixora never sees the password.

There are two ways in:

- **"Sign up" in the app** (the welcome page offers "Log in" and "Sign up"): a full-page navigation to **`/oauth2/signup/keycloak`**, the sign-up counterpart of `/oauth2/authorization/keycloak`.
- **"Register" on the Keycloak login page**, for a user who started with "Log in". It opens the same form, in the same login flow.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant R as Redis
    participant K as Keycloak

    U->>W: Click "Sign up"
    W->>G: Full-page navigation to /oauth2/signup/keycloak
    G->>R: Create session, store state, nonce and PKCE verifier
    G-->>W: 302 to Keycloak authorize endpoint (as login, plus prompt=create)
    W->>K: Open the Pixora registration form
    U->>K: Username, email, password twice
    K->>K: Check the rules, create the account, start the Keycloak session
    K-->>W: 302 to /login/oauth2/code/keycloak with code and state
    Note over W,K: From here it is login, section 3 steps 8–15:<br/>tokens, new session id, 302 to the start page /, GET /api/v1/me
```

How the gateway does it:

- The authorization request carries **`prompt=create`**, the standard [OpenID Connect "Initiating User Registration"](https://openid.net/specs/openid-connect-prompt-create-1_0.html) parameter. It needs **Keycloak 26.1 or later**, so the Keycloak image must not be pinned below 26.1. Keycloak supports it since 26.1 and recommends it over its own `/protocol/openid-connect/registrations` endpoint, which is deprecated ([Keycloak 26.1 release notes](https://www.keycloak.org/docs/latest/release_notes/index.html#support-for-promptcreate), checked 2026-12-02).
- In the gateway, `oauth2Login` gets one authorization request resolver that combines two Spring Security `DefaultServerOAuth2AuthorizationRequestResolver`s: the login one for `/oauth2/authorization/{registrationId}`, whose authorization request customizer adds `prompt=login` (section 3), and one matching `/oauth2/signup/{registrationId}` whose customizer adds `prompt=create` instead. A request carries one or the other, never both. Everything else (client `pixora-bff`, state, nonce, PKCE, the callback, the session id change, the redirect to `/`) is the login flow, unchanged.
- The path is fixed and the parameter is set by the gateway: the browser can't pass its own `prompt` value or other authorization parameters. `/oauth2/signup/keycloak` is public, like the login entry. The redirect URIs of `pixora-bff` don't change, because the callback is the login callback.
- `/oauth2/**` belongs to the gateway, so the Angular app has no route under it.

After sign-up the user is signed in with no extra step: no email to confirm, no "update profile" page. The app lands on the start page and its first `GET /api/v1/me` creates the Pixora profile from the token's claims (section 5).

### Registration rules

The form asks for a **username**, an **email** and a **password typed twice**, nothing else (no first or last name). Keycloak enforces the rules, set in the realm (section 10), and the form says which rule failed:

| Field    | Rule                                                                                                                                                                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Username | 3 to 30 characters: letters a–z (capitals accepted), digits, dots (`.`) and underscores (`_`), pattern `^[a-zA-Z0-9._]{3,30}$`. Unique ignoring capitals and stored in lower case: `Sara.K` becomes `sara.k`, and is taken if `sara.k` exists         |
| Email    | A valid address, unique ignoring capitals. Not verified in v1                                                                                                                                                                                         |
| Password | At least 8 characters, not equal to the username, not a common password (the 3300 most used passwords of 8 characters or more, [`keycloak/vendor/password-blacklists/`](../keycloak/vendor/password-blacklists/README.md)); the two fields must match |

The user can log in afterwards with their username or their email (the realm allows login with email).

The form is in English, in the Pixora look, and shows one sentence under the field that broke a rule. When a rule fails, the typed username and email stay and both password fields are emptied. Under "This email is already used." the form offers **Log in** and, only while the realm has forgot-password on, **Forgot password?**. The page is the theme's `register.ftl` ([keycloak/themes/README.md](../keycloak/themes/README.md)).

## 7. Forgot password

```mermaid
sequenceDiagram
    autonumber
    actor U as User (browser)
    participant G as Gateway (BFF)
    participant K as Keycloak
    participant M as Mail server (Mailpit in dev)

    U->>K: On the login page (section 3), click "Forgot password?"
    U->>K: Username or email
    opt An account matches
        K->>M: Email "Reset your Pixora password" with a one-time link, valid 30 minutes
    end
    K-->>U: Login page: "If an account matches, we have sent you an email..."
    U->>K: Open the link from the email
    K-->>U: New-password page
    U->>K: New password twice, and the hidden logout-sessions=on
    K->>K: Set the password, end the user's other sessions
    alt The login is still in progress in this browser
        K-->>U: 302 to /login/oauth2/code/keycloak with code and state
        U->>G: Callback, then as in login (section 3)
        G-->>U: 302 to the start page /, signed in
    else Another browser, or the login in progress has timed out
        K-->>U: "Password changed" page with "Back to Pixora" (/welcome)
    end
```

- **The link** lasts 30 minutes and works once. The lifetime is a realm setting, `PIXORA_RESET_LINK_LIFESPAN` (section 10), so a test can shorten it. A used link shows "This link is no longer valid." and an expired one "This link has expired."; both offer **Ask for a new link**, which opens the request form even in a browser with no login in progress. When a login is in progress in that browser, an expired link ends on the login page instead, which says to choose **Forgot password?**.
- **Unknown account.** The confirmation is the same and no email is sent, so the form doesn't tell anyone whether an account exists.
- **The email** comes from "Pixora" (the realm's SMTP settings, section 10) and is in the Pixora look (the `pixora` email theme). It gives the link as a button and as text, says how long it lasts, and says to ignore the email if the user didn't ask for a reset.
- **The new password** follows the sign-up policy (section 6). The page asks for it twice and says which rule failed: at least 8 characters, or the two fields don't match. Keycloak gives the user 5 minutes to fill it in after opening the link (its default).
- **Where the user lands.** In the browser that asked for the link, while its login is still in progress, Keycloak finishes that login: the gateway gets a code as in section 3 and the user lands on `/` signed in. Keycloak keeps a login in progress for 60 minutes (`accessCodeLifespanLogin`, section 10), longer than the link. In another browser, or after that, there is no login to finish: Keycloak shows "Password changed" with **Back to Pixora**, which goes to `/welcome`, and the user logs in with the new password.
- **Other sessions end.** The new-password page always sends a hidden `logout-sessions=on` instead of Keycloak's "Sign out from other devices" box, which Keycloak shows unchecked. So every reset ends the user's other Keycloak sessions and their refresh tokens ([threat model](security/login-and-sign-up.md), R10). The browser that set the password keeps the session the reset opened. Another device's gateway session keeps its access token until it expires, at most 5 minutes (section 9). Its next API call after that needs a refresh, which gets `invalid_grant`, so the gateway answers `401` and the app starts the login (section 4). In short, another device is signed out within 5 minutes, on its next action.
- **In dev** every email goes to Mailpit: the inbox is `http://localhost:8025`, and `curl -s localhost:8025/api/v1/message/latest` reads the newest one ([compose/README.md](../compose/README.md#forgot-password-and-mailpit), [hub commands](../CLAUDE.md#commands)). A production SMTP server is not set up yet.

The pages are the theme's `login-update-password.ftl`, `error.ftl` and the texts in `messages_en.properties` ([keycloak/themes/README.md](../keycloak/themes/README.md#the-forgot-password-pages)).

## 8. Logout

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant R as Redis
    participant K as Keycloak

    U->>W: Click "Log out" in the header
    W->>G: Form POST /logout with the _csrf field (full-page navigation)
    alt Live session
        G->>G: Check _csrf against the token in the session
        G->>R: Delete the session
        G-->>W: Expire SESSION and XSRF-TOKEN, 302 to Keycloak end-session endpoint (id_token_hint, post_logout_redirect_uri)
        W->>K: End the Keycloak session
        K-->>W: 302 to /welcome
    else No live session (expired, or logged out in another tab)
        G-->>W: Expire XSRF-TOKEN, 302 to /welcome (no CSRF check)
    end
    W->>G: GET /welcome
    G-->>W: The signed-out welcome page, with "Log in" and "Sign up"
```

This is **RP-initiated logout**: the user is logged out of both Pixora and Keycloak, so the next login really asks for a password.

- **A form POST, never a `GET`.** The app builds a hidden form and submits it, a full-page navigation so the browser follows the redirects. The form sends the CSRF token as the `_csrf` field, read from the `XSRF-TOKEN` cookie, and the gateway compares it with the session's token like the `X-XSRF-TOKEN` header (section 9). A wrong or missing token gets `403` `CSRF_TOKEN_INVALID` and the session is kept. `GET /logout` logs nobody out, so a link or an image on another site can't either.
- **What ends.** The Redis session and its tokens are deleted, not just emptied. `SESSION` and `XSRF-TOKEN` get `Max-Age=0`. Keycloak ends its SSO session, so its refresh token is dead too.
- **Where the user lands:** `/welcome`, the signed-out welcome page. Not `/`: the start page needs a session, so the app would go straight on to the login form. The gateway sends `post_logout_redirect_uri={baseUrl}/welcome`, and the realm allows exactly that one URI on `pixora-bff` (section 10), so Keycloak refuses any other.
- **No live session.** When the session has expired, or the user already logged out in another tab, there is nothing to end and no token to compare. For `POST /logout` only, and only then, the gateway skips the CSRF check and redirects to `/welcome`, so the user doesn't get a `403`. With a live session the token is always required. A forged cross-site POST arrives without the `SESSION` cookie (`SameSite=Lax`), so it ends nothing.
- **Other tabs** keep the page they show until they call the API. A `401` from any `/api/**` call except `/api/v1/me` (section 4) makes the app forget the user, so the private content disappears, and start the login. `/api/v1/me` is the "who is signed in?" call: `Auth` takes its `401` as the answer, and the route guard or the page-restore check (below) starts the login. Other browsers and devices stay signed in: v1 has no back-channel logout.
- **The Back button** can restore a page from the browser's back-forward cache, old content included, without asking the server. When a page is restored this way (`pageshow` with `persisted`), the app hides the private content and asks `GET /api/v1/me` again; a `401` starts the login. A reload asks the server anyway, and the route guard starts the login. `/api/**` answers carry `Cache-Control: no-store` (section 9), so the browser keeps no copy of private data.

## 9. Security settings

The threats these settings answer, and the risks still open, are in the [threat model for login and sign-up](security/login-and-sign-up.md).

| Item                         | Setting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session cookie               | `SESSION`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. `Secure` is on by default; only a plain-HTTP local run turns it off (`SESSION_COOKIE_SECURE=false`, as the dev stack does)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Session store                | Redis via Spring Session (namespace `pixora:gateway:session`). Idle timeout **30 minutes** (`SESSION_IDLE_TIMEOUT`), the same as the realm's SSO idle timeout (`ssoSessionIdleTimeout: 1800`). The session also ends when Keycloak's SSO session does: the next token refresh gets `invalid_grant` (section 4). The password prompt after an expiry comes from `prompt=login` (section 3), not from the timeouts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| CSRF                         | Required on POST, PUT, PATCH and DELETE. The token is kept in the Redis session; the gateway copies it into the JS-readable `XSRF-TOKEN` cookie on signed-in responses, and Angular's `HttpClient` sends it back as `X-XSRF-TOKEN` automatically (same origin only). The gateway compares the header with the session's token, so a planted cookie is useless. A missing or wrong header gets `403` `CSRF_TOKEN_INVALID`. The logout form sends the token as the `_csrf` form field instead, compared with the session's token the same way. One exception: `POST /logout` without a live session needs no token, because there is nothing to end (section 8)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Caching                      | `/api/**` answers carry `Cache-Control: no-cache, no-store, max-age=0, must-revalidate` (Spring Security's default headers on the gateway), so the browser keeps no copy of private data after logout. The app re-checks the session when the Back button restores a page from the back-forward cache (section 8)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| CORS                         | Not needed: the app and the API share one origin through the gateway                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Tokens                       | Never sent to the browser. Kept in the Redis session (section 3). Access tokens are short-lived (Keycloak default, 5 minutes) and refreshed by the gateway (section 4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Services                     | Stateless resource servers. They check signature, `iss`, `aud` = `pixora-api` and `exp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Keycloak client `pixora-bff` | Confidential, authorization code flow only, PKCE required, exact redirect URIs, no implicit or password grants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Audience                     | An audience mapper adds `pixora-api` to access tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Roles                        | Realm role `user` by default; `admin` later                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Sign-up                      | Open in dev (limiting it for the public demo is on the [go-live checklist](deployment.md#4-go-live-checklist-at-the-feed-milestone)). Realm switches: `registrationAllowed: true`, `loginWithEmailAllowed: true`, `duplicateEmailsAllowed: false`, `verifyEmail: false`, `registrationEmailAsUsername: false`. No required action after registration; password policy `length(8) and notUsername and passwordBlacklist(pixora-common-passwords.txt)` (section 6; Keycloak can't apply `notEmail` while the account is being created)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Login attempts               | Three limits. **Per account:** Keycloak's brute-force detection locks the account after 5 failures, never permanently. The realm keeps Keycloak's default strategy, _by multiples_: the lock lasts 60 s × (failures ÷ 5, rounded down), so 60 s at 5 to 9 failures, 120 s at 10 to 14, and so on up to 15 minutes; the count resets 12 hours after the last failure (`bruteForceProtected`, `failureFactor`, `waitIncrementSeconds`, `maxFailureWaitSeconds`, `maxDeltaTimeSeconds`, `permanentLockout: false`; `bruteForceStrategy` is not set, [Keycloak brute-force docs](https://www.keycloak.org/docs/latest/server_admin/index.html#password-guess-brute-force-attacks)). **Per IP in front of Keycloak** (go-live): the reverse proxy limits the form posts under `/realms/pixora/login-actions/` (login, registration, the password reset), which password spraying and mass sign-up go through without tripping a per-account lockout. It keys on the client address the proxy itself sees, never on an `X-Forwarded-For` or `X-Real-IP` header the client could set, and Keycloak is reachable from the internet only through the proxy ([Keycloak reverse proxy guide](https://www.keycloak.org/server/reverseproxy)). The token endpoint gets no per-IP limit, because a limit there would throttle every user at once; so it must take no passwords at all, only the gateway's authorization codes and refresh tokens. That needs a realm change before go-live: Keycloak creates a public `admin-cli` client in every realm with direct access grants on, so today a script can guess passwords at `/realms/pixora/protocol/openid-connect/token` with `grant_type=password` and never touch the login form. Turn off direct access grants on `admin-cli` in realm `pixora` (or disable the client); `pixora-bff` already has them off. **Per IP on the gateway** (go-live): `/oauth2/authorization/**` and `/oauth2/signup/**`, so a script can't fill Redis with anonymous sessions ([ADR-0018](decisions/0018-reactive-gateway-webflux.md)). **Lockout abuse:** anyone who knows a username can lock that account with 5 failed logins; after that, one failed login each time the lock ends keeps it locked, and the count only resets 12 hours after the last failure. Each lock is short and never permanent, and the per-IP limit caps how many accounts one address can keep locked; an attacker with many addresses still can (threat model R1) |

## 10. Realm as code

The `pixora` realm (clients, roles, mappers, registration settings, the user profile with the registration fields and their validators, the password policy, brute-force protection, the SSO idle timeout, the login and email themes, the post-logout redirect URI, the link back to the app on Keycloak's own pages) is the JSON file [`keycloak/pixora-realm.json`](../keycloak/pixora-realm.json) in this repo. The Pixora login and email themes are in [`keycloak/themes/pixora/`](../keycloak/themes/README.md). The dev stack mounts both into Keycloak, which imports the realm when it starts (`--import-realm`, [compose/README.md](../compose/README.md)). Any realm change goes through a pull request like code. Secrets are not stored in the file: the client secret is the placeholder `${PIXORA_BFF_SECRET}`, filled from the environment at import.

Forgot password is on (`resetPasswordAllowed: true`). The realm sends mail to the SMTP server named by `PIXORA_SMTP_HOST` and `PIXORA_SMTP_PORT` (Mailpit in dev, no credentials in the file), and the reset link lasts `PIXORA_RESET_LINK_LIFESPAN` seconds, 1800 by default, set per action so other action links keep Keycloak's defaults. The login timeout (`accessCodeLifespanLogin`) is 3600 s so that it outlasts the link: when it ended first, the link gave an error page in the browser that asked for it. A production SMTP server is not set up yet.

### Gateway settings

The gateway reads its login settings from the environment. The dev stack sets them ([compose/README.md](../compose/README.md)); a gateway run outside the stack needs them too.

| Variable                | What it is                                                                                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KEYCLOAK_ISSUER_URI`   | The realm's issuer, `http://keycloak.localhost:8180/realms/pixora` in dev                                                                                                                                                                    |
| `PIXORA_BFF_SECRET`     | The `pixora-bff` client secret, the same value the realm import gets                                                                                                                                                                         |
| `SESSION_IDLE_TIMEOUT`  | Session idle timeout, default `30m`; keep it equal to the realm's SSO idle timeout                                                                                                                                                           |
| `SESSION_COOKIE_SECURE` | `Secure` on the `SESSION` and `XSRF-TOKEN` cookies, default `true`; `false` only for plain-HTTP local runs                                                                                                                                   |
| `SERVER_PORT`           | Default `8080`. Set `8081` when the gateway runs outside the stack, because the dev realm's only redirect URI is `http://localhost:8081/login/oauth2/code/keycloak` and its only post-logout redirect URI is `http://localhost:8081/welcome` |

## 11. Later

- Login with Google (Keycloak identity provider).
- Two-factor authentication (OTP) in Keycloak. v1 is password-only, an accepted risk (threat model R3); it is decided again before go-live ([checklist](deployment.md#4-go-live-checklist-at-the-feed-milestone)) and before login with Google.
- A mobile app would get its own public Keycloak client using PKCE, because cookies don't fit native apps.
