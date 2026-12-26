# 0037. Limit request bodies to 32 KB at the gateway

- Status: Accepted
- Date: 2026-12-26

## Context

Nothing limits the size of a request body at the gateway. user-service refuses JSON over 32 KB when it parses it, but the gateway still passes all of it on, and the next service has to remember its own limit. The question: **how large may a request body be, who checks it, and what does the client get when it is too large?**

Photos are not concerned: the browser sends them straight to the object storage ([ADR-0030](0030-profile-photos.md)). What goes through the gateway is JSON, plus the small logout form.

**What happens today**, tested on 2026-12-26 on the gateway's `main` (Spring Cloud Gateway 5.0.4, Reactor Netty 1.3.9), signed in:

| Body                                        | Result                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20 MB of JSON, with a `Content-Length`      | All of it reaches the service                                                                                                                                 |
| 20 MB of JSON, chunked (no length given)    | All of it reaches the service                                                                                                                                 |
| 20 MB on a `GET`, with a `Content-Length`   | All of it reaches the service                                                                                                                                 |
| 20 MB on a `GET`, chunked                   | The same, but the gateway first collects all of it in memory, to send it with a `Content-Length`. **On the app's public pages this works without signing in** |
| A form of 300 KB, on `/api/**` or `/logout` | `500`, without a problem body                                                                                                                                 |

The last row comes from the CSRF check. Spring Security looks for the token in the form before it looks at the header ([`ServerCsrfTokenRequestHandler`](https://github.com/spring-projects/spring-security/blob/7.0.9/web/src/main/java/org/springframework/security/web/server/csrf/ServerCsrfTokenRequestHandler.java)), so it reads the whole form, and fails over 256 KB, Spring's default for a body kept in memory. Without a session there is no token to compare, so nothing is read.

**The largest valid body today is about 24 KB:** a `PATCH /api/v1/me` whose name and bio are at their caps (500 and 1,500 code points, [ADR-0029](0029-user-entered-text-is-counted-in-grapheme-clusters.md)), with every code point written as `\u` escapes (12 bytes). The app doesn't escape text, so it sends at most about 8 KB.

**What the standards say:** [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html) asks for a request size limit, answered with `413`. [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.14) defines `413 Content Too Large`. No standard gives a number.

## Decision

1. **The limit is 32 KB (32,768 bytes)** for the body of every request the gateway routes, whatever the method, the path or the content type. A body of exactly 32,768 bytes passes.
2. **The gateway checks it before the service gets anything,** in one global filter of our own:
   - A `Content-Length` over the limit is refused without reading the body.
   - A body without a `Content-Length` is read into memory up to the limit, then passed on. One byte more and it is refused.
   - While it reads, the filter copies each chunk into one byte array of at most 32,768 bytes and releases the chunk at once. So a body in many tiny chunks costs about as much memory as one in large chunks. Spring's `DataBufferUtils.join` doesn't do this: it keeps every chunk until the end.
3. **The answer is `413`** as `application/problem+json`, with `type: about:blank` and the code **`CONTENT_TOO_LARGE`**. It has no `Retry-After`: sending the same body again can't work.
4. **The login and CSRF checks come first:** `401`, then `403`, then `413`, then everything the service checks (`415`, `400`...). So on `/api/**`, the gateway never reads a body from someone who isn't signed in. The app's own pages are public, so there only the limit protects it.
5. **On `/api/**`, the CSRF token is read only from the `X-XSRF-TOKEN` header.** The `_csrf` form field counts only on `POST /logout`, the one form we have. Without this rule the CSRF check reads a form before the filter can limit it.
6. **`POST /logout` has the same limit,** set with `spring.http.codecs.max-in-memory-size: 32KB`. The CSRF check reads this form before any route, so the filter never sees it. The setting alone gives a `500`, so our CSRF handler must also **treat a form it can't read, for any reason, as a missing token**: too large (`DataBufferLimitException`) or badly encoded (`_csrf=%zz`). The answer is then `403` `CSRF_TOKEN_INVALID`, and the session is kept.
7. **Each service also limits what it parses,** to the same number, with `spring.jackson.factory.constraints.read.max-document-length: 32768`. It counts the bytes it reads, so it needs no `Content-Length`. A service that is called without the gateway answers `400` `BAD_REQUEST`, as for any body it can't read.
8. **An operation can get a higher limit** when its largest valid body doesn't fit: every text field at its `maxLength`, 12 bytes for each code point, plus the member names. The contract PR states the limit and the calculation in the operation's description. The gateway's route and the service then use that number. No operation needs one today, so the filter gets no setting per route until the first one does.

## Consequences

- **Easier:** nobody can fill the gateway's memory with one request any more, signed in or not.
- **Easier:** one number for the gateway and the services. Through the gateway, a body that is too large always gets `413`, never the service's `400`.
- **Easier:** a new service is protected even if it forgets its own limit.
- **Easier:** two existing errors go away. A large form no longer gets a `500`. A signed-in form post to `/api/**` no longer reaches the service with an empty body, because the CSRF check has read it.
- **Harder:** the gateway has one more filter of our own to maintain, and it keeps the body of each request without a `Content-Length` in memory. The worst case, 32 KB in chunks of 1 byte, took about 360 KB per request in the [security review](https://github.com/JaouadiOussama/pixora/pull/89#issuecomment-8102799698). With `DataBufferUtils.join` it took about 8 MB.
- **Harder:** captions and comments have no limit yet, and long ones won't fit. A caption of 2,200 characters, for example, needs up to 264 KB when it is fully escaped. That contract PR has to use rule 8.
- **Not covered:** many requests (rate limits), and a body sent very slowly, which keeps its connection and memory open ([threat model](../security/login-and-sign-up.md#5-open-risks), R11).
- **What must now be done:**

| Repository            | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pixora`              | PIXO-225: `413` `CONTENT_TOO_LARGE` on the three operations with a body (`PATCH /me`, `PUT /me/photo`, `POST /me/photo/uploads`). No entry in `problem-types.md`, because the type is `about:blank`                                                                                                                                                                                                                                                                                                                                                             |
| `pixora-gateway`      | PIXO-226: the filter, the CSRF rule and the logout setting (rules 1 to 6). Tests: 32,768 bytes pass and 32,769 are refused, with a `Content-Length` and chunked; a chunked `GET` over the limit, on `/api/**` and signed out on a public page; a body of 32,768 chunks of 1 byte passes, and the filter releases each chunk as it arrives; `401` and `403` before `413`; a form over the limit on `/api/**`; on `/logout`, a form over the limit and one with `_csrf=%zz` get `403` and keep the session; the service receives nothing when the body is refused |
| `pixora-user-service` | Nothing: its limit is already 32,768                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| The other services    | Rule 7, with the first operation that has a body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

We tried rules 1 to 6 in a throwaway version of the gateway. All these cases passed. That each chunk is released was measured in the security review, not in our test.

## Alternatives considered

- **Limits in the services only (what we have).** Rejected: the gateway still carries bodies of any size, and one service that forgets its limit is open.
- **Spring Cloud Gateway's `RequestSize` filter.** The built-in option, one line per route. Rejected: it [reads only `Content-Length`](https://github.com/spring-cloud/spring-cloud-gateway/blob/v5.0.4/spring-cloud-gateway-server-webflux/src/main/java/org/springframework/cloud/gateway/filter/factory/RequestSizeGatewayFilterFactory.java), so a chunked body passes, and its `413` has no body.
- **Refuse a body without a `Content-Length`,** with [`411 Length Required`](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.12). A close second: simpler, and nothing is kept in memory. Rejected: such a body is valid HTTP. HTTP/2 clients and some proxies leave the length out, so a proxy added at go-live could break every write.
- **Count the bytes while passing them on.** Nothing is kept in memory. Rejected: the service has already received part of the body, and may have answered, when the limit is reached.
- **Check the size before the login.** Saves a session lookup in Redis. Rejected: without a `Content-Length`, the gateway would have to read bodies from anyone, and an expired session would get `413` instead of the `401` that starts the login.
- **A higher limit for everything,** such as Express's [100 KB](https://github.com/expressjs/body-parser#limit) or nginx's [1 MB](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size). Rejected: no operation needs it. The error list also grows with the body: 60 KB of unknown members gave about 670 KB of `errors` in user-service.
- **A lower limit in the services than at the gateway.** Rejected: a body between the two would get the service's `400`, which says nothing about its size.
- **`413` from the services too.** Rejected: each service would need code to tell this Jackson error from the others, for an answer the app never sees.
- **A limit in the reverse proxy.** Good as an extra layer at go-live. Rejected as the only one: development has no proxy, and its answer isn't a problem body.

Sources checked on 2026-12-26.
