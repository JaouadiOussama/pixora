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

## validation-failed

**Code:** `VALIDATION_FAILED`
**Status:** 400
**Title:** Validation failed

**When:** A request has one or more invalid fields. `errors` lists each one as `{ "field", "code", "message" }`, and nothing is saved. A service adds its field codes to the table below in the contract PR that introduces them.

**What the client does:** Show the message for each field's `code` under that field and keep what the user typed. A client accepts codes it doesn't know yet (it shows a generic message for the field).

| Field `code`         | When                                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TOO_LONG`           | A text has more grapheme clusters than its limit, or more code points than the safety cap ([ADR-0029](../docs/decisions/0029-user-entered-text-is-counted-in-grapheme-clusters.md) step 6).                                                  |
| `INVALID_CHARACTERS` | A text has a character that is not allowed: a control character (other than `\n` in a multi-line field; a single-line field allows none), U+2028, U+2029, a bidi embedding, override or isolate, or an unpaired surrogate (ADR-0029 step 4). |
| `INVALID_TYPE`       | A value is not of the expected type, for example a number where a string or `null` is expected, or a required value is missing or `null`. Also a photo `size` that is not a positive integer (`POST /api/v1/me/photo/uploads`).              |
| `UNKNOWN_FIELD`      | The body has a member the operation doesn't accept, for example `username` in `PATCH /api/v1/me`. `field` is the member's name.                                                                                                              |
| `UNSUPPORTED_TYPE`   | The declared content type of a photo is not `image/jpeg`, `image/png` or `image/webp` (`POST /api/v1/me/photo/uploads`).                                                                                                                     |
| `TOO_LARGE`          | The declared size of a photo is over 10 MB, 10 × 1024 × 1024 bytes (`POST /api/v1/me/photo/uploads`).                                                                                                                                        |

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#validation-failed",
  "title": "Validation failed",
  "status": 400,
  "detail": "One or more fields are invalid.",
  "instance": "/api/v1/me",
  "code": "VALIDATION_FAILED",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "errors": [
    {
      "field": "displayName",
      "code": "TOO_LONG",
      "message": "The display name can be at most 50 characters."
    }
  ]
}
```
