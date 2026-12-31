# Problem types

The catalog of Pixora's specific errors. Every error response is `application/problem+json` ([conventions 4.5](../docs/conventions.md#45-errors-rfc-9457-problem-details)); an error whose status code says it all uses `type: about:blank` and has no entry here.

Each entry is a `##` heading that is the last part of its `type` URL (`https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#<heading>`). It gives the status, the stable `code` Angular chooses its message from, when the problem happens, what the client should do, and an example body. A service adds its entry in the contract PR that introduces the error.

## csrf-token-invalid

**Code:** `CSRF_TOKEN_INVALID`
**Status:** 403
**Title:** CSRF token missing or invalid

**When:** The gateway returns it for a signed-in `POST`, `PUT`, `PATCH` or `DELETE` on `/api/**` without a valid `X-XSRF-TOKEN` header matching the `XSRF-TOKEN` cookie ([authentication.md](../docs/authentication.md)). With nobody signed in, for example after the session ended, the answer is `401` `UNAUTHENTICATED` instead. The request never reaches a service.

**What the client does:** Angular's `HttpClient` sends the header by itself on same-origin writes, so this means the cookie is missing or stale. Reload the page to get a fresh cookie, then let the user repeat the action. Don't retry the request automatically.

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

| Field `code`            | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TOO_LONG`              | A text has more grapheme clusters than its limit, or more code points than the safety cap ([ADR-0029](../docs/decisions/0029-user-entered-text-is-counted-in-grapheme-clusters.md) step 6).                                                                                                                                                                                                                                                                              |
| `INVALID_CHARACTERS`    | A text has a character that is not allowed: a control character (other than `\n` in a multi-line field; a single-line field allows none), U+2028, U+2029, a bidi embedding, override or isolate, or an unpaired surrogate (ADR-0029 step 4).                                                                                                                                                                                                                             |
| `INVALID_TYPE`          | A value is not of the expected type, for example a number where a string or `null` is expected, or a required value is missing or `null`. Also a photo `size` that is not a positive integer (`POST /api/v1/me/photo/uploads`, `POST /api/v1/posts/uploads`), and an `uploadId` that is not a UUID or a `crop` value that is not an integer (`PUT /api/v1/me/photo`). On `POST /api/v1/posts`, `uploadIds` that is missing or not a list, or an item that is not a UUID. |
| `UNKNOWN_FIELD`         | The body has a member the operation doesn't accept, for example `username` in `PATCH /api/v1/me`. `field` is the member's path, with dots for nested fields (`crop.depth` for a `depth` inside `crop`).                                                                                                                                                                                                                                                                  |
| `UNSUPPORTED_TYPE`      | The declared content type of a photo is not `image/jpeg`, `image/png` or `image/webp` (`POST /api/v1/me/photo/uploads`, `POST /api/v1/posts/uploads`).                                                                                                                                                                                                                                                                                                                   |
| `TOO_LARGE`             | The declared size of a photo is over 10 MB, 10 × 1024 × 1024 bytes (`POST /api/v1/me/photo/uploads`, `POST /api/v1/posts/uploads`).                                                                                                                                                                                                                                                                                                                                      |
| `TOO_FEW`               | A list has fewer items than it needs: no `uploadIds` (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                                             |
| `TOO_MANY`              | A list has more items than it takes: over 10 `uploadIds` (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                                         |
| `DUPLICATE`             | An item of a list is there twice; `field` names the second one (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                                   |
| `PHOTO_UNSUPPORTED`     | An uploaded file is refused as in [photo-unsupported](#photo-unsupported) (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                        |
| `UPLOAD_FILE_TOO_LARGE` | An uploaded file is over 10 MB, as in [upload-file-too-large](#upload-file-too-large) (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                            |
| `UPLOAD_FILE_MISSING`   | No file was uploaded, as in [upload-file-missing](#upload-file-missing) (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                          |
| `UPLOAD_NOT_FOUND`      | The caller has no such upload, as in [upload-not-found](#upload-not-found) (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                       |
| `UPLOAD_EXPIRED`        | The upload is too old or used up, as in [upload-expired](#upload-expired) (`POST /api/v1/posts`).                                                                                                                                                                                                                                                                                                                                                                        |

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

## photo-unsupported

**Code:** `PHOTO_UNSUPPORTED`
**Status:** 400
**Title:** Unsupported photo

**When:** `PUT /api/v1/me/photo`. The content of the file is not a JPEG, PNG or WebP photo, can't be decoded, has more than 50 megapixels or a side over 65,535 pixels, or has a structure we refuse (for example a lossless JPEG or WebP, or a JPEG with more than 100 scans). The full list is in [`docs/media.md` section 4](../docs/media.md#4-rules). An unusable colour profile does **not** refuse the photo. The file name and the declared content type don't count. On `POST /api/v1/posts` it is the `code` of an entry in `errors` of a `400` `VALIDATION_FAILED`; a later try with the same upload gets it again.

**What the client does:** For a post, show the message on each refused photo. For the profile photo: Keep the current photo and show the message for the file. The client tells the two cases apart from the file's first bytes. This upload is used up.

- Not a JPEG, PNG or WebP: "Choose a JPEG, PNG or WebP photo."
- A JPEG, PNG or WebP we can't use: "This photo can't be used. Choose another one, or save it as a JPEG and try again."

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#photo-unsupported",
  "title": "Unsupported photo",
  "status": 400,
  "detail": "The file can't be used as a photo.",
  "instance": "/api/v1/me/photo",
  "code": "PHOTO_UNSUPPORTED",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## photo-crop-invalid

**Code:** `PHOTO_CROP_INVALID`
**Status:** 400
**Title:** Invalid crop

**When:** `PUT /api/v1/me/photo`. The square doesn't fit in the upright image (after EXIF orientation): `x` or `y` is negative, `size` is under 1, or `x + size` or `y + size` goes past the edge.

**What the client does:** Keep the current photo, show "Your photo could not be saved. Try again." and start a new upload: this one is used up.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#photo-crop-invalid",
  "title": "Invalid crop",
  "status": 400,
  "detail": "The square doesn't fit in the photo.",
  "instance": "/api/v1/me/photo",
  "code": "PHOTO_CROP_INVALID",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## upload-file-missing

**Code:** `UPLOAD_FILE_MISSING`
**Status:** 400
**Title:** No file uploaded

**When:** `PUT /api/v1/me/photo`. Nothing was uploaded to the presigned URL of this `uploadId`. On `POST /api/v1/posts` it is the `code` of an entry in `errors` of a `400` `VALIDATION_FAILED`.

**What the client does:** Keep the current photo, show "Your photo could not be saved. Try again." and start a new upload: this one is used up. For a post, upload that file again without telling the user, once each time they choose "Share".

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#upload-file-missing",
  "title": "No file uploaded",
  "status": 400,
  "detail": "No file was uploaded for this upload.",
  "instance": "/api/v1/me/photo",
  "code": "UPLOAD_FILE_MISSING",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## upload-file-too-large

**Code:** `UPLOAD_FILE_TOO_LARGE`
**Status:** 400
**Title:** File too large

**When:** `PUT /api/v1/me/photo`. The uploaded file is over 10 MB (10 × 1024 × 1024 bytes). On `POST /api/v1/posts` it is the `code` of an entry in `errors` of a `400` `VALIDATION_FAILED`; a later try with the same upload gets it again.

**What the client does:** For a post, show the message on each refused photo. For the profile photo: Keep the current photo and show "The photo must be 10 MB or smaller." This upload is used up.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#upload-file-too-large",
  "title": "File too large",
  "status": 400,
  "detail": "The file can be at most 10 MB.",
  "instance": "/api/v1/me/photo",
  "code": "UPLOAD_FILE_TOO_LARGE",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## upload-not-found

**Code:** `UPLOAD_NOT_FOUND`
**Status:** 404
**Title:** Upload not found

**When:** `PUT /api/v1/me/photo`. No upload of the caller has this `uploadId`: it is unknown, it is someone else's, or it was cleaned up (from an hour after the request). On `POST /api/v1/posts` it is the `code` of an entry in `errors` of a `400` `VALIDATION_FAILED`.

**What the client does:** Keep the current photo, show "Your photo could not be saved. Try again." and start a new upload. For a post, upload that file again without telling the user, once each time they choose "Share".

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#upload-not-found",
  "title": "Upload not found",
  "status": 404,
  "detail": "You have no upload with this id.",
  "instance": "/api/v1/me/photo",
  "code": "UPLOAD_NOT_FOUND",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## upload-expired

**Code:** `UPLOAD_EXPIRED`
**Status:** 409
**Title:** Upload expired

**When:** `PUT /api/v1/me/photo`. The upload was requested 30 minutes ago or more, or was already used. An upload that is already the current photo is not refused: the answer is `200` with the current profile, whatever the `crop`, and a new `crop` is not applied. To crop again, request a new upload. On `POST /api/v1/posts` it is the `code` of an entry in `errors` of a `400` `VALIDATION_FAILED`.

**What the client does:** Keep the current photo, show "Your photo could not be saved. Try again." and start a new upload. For a post, upload that file again without telling the user, once each time they choose "Share".

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#upload-expired",
  "title": "Upload expired",
  "status": 409,
  "detail": "This upload expired or was already used.",
  "instance": "/api/v1/me/photo",
  "code": "UPLOAD_EXPIRED",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## cannot-follow-yourself

**Code:** `CANNOT_FOLLOW_YOURSELF`
**Status:** 409
**Title:** You can't follow yourself

**When:** `PUT /api/v1/me/following/{userId}`. `userId` is the caller's own id. Nothing changes.

**What the client does:** Show no Follow button on the signed-in user's own profile, so this doesn't happen. If it does, treat it like any follow that couldn't be saved: the button goes back to what it said before.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#cannot-follow-yourself",
  "title": "You can't follow yourself",
  "status": 409,
  "detail": "The id in the request is your own.",
  "instance": "/api/v1/me/following/0192f5e4-7c3a-7d2e-9b1a-3f4c5d6e7f80",
  "code": "CANNOT_FOLLOW_YOURSELF",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## idempotency-key-reused

**Code:** `IDEMPOTENCY_KEY_REUSED`
**Status:** 422
**Title:** Idempotency key already used

**When:** `POST /api/v1/posts`. The `Idempotency-Key` already made a post, from other `uploadIds`. No second post is made, and `postId` names the first one.

**What the client does:** Open that post's page.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#idempotency-key-reused",
  "title": "Idempotency key already used",
  "status": 422,
  "detail": "This key already made a post from other content.",
  "instance": "/api/v1/posts",
  "code": "IDEMPOTENCY_KEY_REUSED",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "postId": "01932b70-1a2b-7c3d-8e4f-5a6b7c8d9e0f"
}
```

## share-in-progress

**Code:** `SHARE_IN_PROGRESS`
**Status:** 409
**Title:** Another share is running

**When:** `POST /api/v1/posts`, with a `Retry-After` header. Another share of this user is still running, with this key or another one.

**What the client does:** Keep showing that the post is being shared, and send the same request again after `Retry-After`, for up to 3 minutes.

```json
{
  "type": "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#share-in-progress",
  "title": "Another share is running",
  "status": 409,
  "detail": "Wait for your other post to be shared.",
  "instance": "/api/v1/posts",
  "code": "SHARE_IN_PROGRESS",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```
