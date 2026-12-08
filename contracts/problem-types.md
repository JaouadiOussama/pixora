# Problem types

The catalog of Pixora's specific errors. Every error response is `application/problem+json` ([conventions 4.5](../docs/conventions.md#45-errors-rfc-9457-problem-details)); an error whose status code says it all uses `type: about:blank` and has no entry here.

Each entry is a `##` heading that is the last part of its `type` URL (`https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#<heading>`). It gives the status, the stable `code` Angular chooses its message from, when the problem happens, what the client should do, and an example body. A service adds its entry in the contract PR that introduces the error.

## csrf-token-invalid

**Code:** `CSRF_TOKEN_INVALID`
**Status:** 403
**Title:** CSRF token missing or invalid

**When:** The gateway returns it for a `POST`, `PUT`, `PATCH` or `DELETE` on `/api/**` without a valid `X-XSRF-TOKEN` header matching the `XSRF-TOKEN` cookie ([authentication.md](../docs/authentication.md)). The request never reaches a service.

**What the client does:** Angular's `HttpClient` sends the header by itself on same-origin writes, so this means the cookie is missing or stale (for example after the session expired). Reload the page to get a fresh cookie, then let the user repeat the action. Don't retry the request automatically.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#csrf-token-invalid",
  "title": "CSRF token missing or invalid",
  "status": 403,
  "detail": "The X-XSRF-TOKEN header is missing or doesn't match the XSRF-TOKEN cookie.",
  "instance": "/api/v1/posts",
  "code": "CSRF_TOKEN_INVALID",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```
