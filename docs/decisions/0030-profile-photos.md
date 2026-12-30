# 0030. Profile photos: user-service owns them, the browser sends the crop, the server makes the files

- Status: Accepted (section 4: the checks before decoding and the memory budget amended by [0032](0032-photo-checks-before-decoding.md); step 6, the EXIF orientation, by [0035](0035-read-only-the-exif-orientation.md); the kind of thread by [0038](0038-process-photos-on-platform-threads.md); post-service's keys in sections 1 and 7 by [0039](0039-photo-posts.md))
- Date: 2026-12-16

## Context

Story PIXO-109 lets a signed-in user add, change or remove a square profile photo. The photo must keep only the square the user framed, come out upright, carry no location or camera details, and stay unchanged when a save fails.

[ADR-0009](0009-s3-api-with-seaweedfs-in-dev.md) and [media.md](../media.md) cover post photos only: post-service presigns the uploads, processes the files and is the only writer of the `media` bucket. Profiles belong to user-service ([architecture.md](../architecture.md#2-components)). Nothing of the photo path is built yet: no object storage in `compose/`, no post-service code, no `/media/**` route in the gateway. So this story builds the storage foundation, and ADR-0009's "the first post-service task is a spike" no longer fits.

The forces:

- **Photos never pass through the gateway on the way in** (ADR-0009). Upload rules stay the same for every photo: JPEG, PNG or WebP, up to 10 MB, checked on the content.
- **No shared code library** ([architecture.md section 3](../architecture.md#3-cross-cutting-rules)): post-service will need the same decoding later, so the choice of library has to hold for both services.
- **Java has no WebP decoder in the JDK.** JDK 25's Image I/O reads JPEG and PNG (and GIF, BMP, TIFF, which we don't accept), and it doesn't apply EXIF orientation.
- Story AC7: a failed save leaves the old photo. AC8: upright, no metadata. AC3/AC4: replace and remove are visible to everyone.
- `PATCH /api/v1/me` (PIXO-115) uses `ETag`/`If-Match` ([conventions 4.6](../conventions.md#46-pagination-concurrency-and-retries)), so the photo has to fit that.
- The dev laptop has little disk ([architecture.md section 8](../architecture.md#8-local-environment-notes)).
- The files are untrusted input. The standard for handling them is the [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) and OWASP ASVS 5.0 (V5 file handling, V2.4 anti-automation), the level the security reviews use.

Versions and project status checked at the source on 2026-12-16 (the security review checked OSV for known vulnerabilities on 2026-12-17: none): TwelveMonkeys ImageIO 3.15.3 (2026-10-06, BSD-3-Clause, [releases](https://github.com/haraldk/TwelveMonkeys/releases)); metadata-extractor 2.22.0 (2026-10-20, Apache-2.0, [releases](https://github.com/drewnoakes/metadata-extractor/releases)); vips-ffm 1.11.2 (2026-12-13, bindings for libvips 8.19, [repository](https://github.com/lopcode/vips-ffm)).

## Decision

### 1. Owner and storage

- **user-service stores and processes profile photos.** It gets S3 access the same way as post-service: AWS SDK for Java v2 (`S3Client`, `S3Presigner`), endpoint, region, keys and bucket names from configuration (ADR-0009).
- Both services share the two buckets, and **each writes only its own key prefix**:

  | Bucket    | user-service                    | post-service                        |
  | --------- | ------------------------------- | ----------------------------------- |
  | `uploads` | `profiles/<photoId>`            | `posts/<uploadId>`                  |
  | `media`   | `profiles/<photoId>/<size>.jpg` | `posts/<postId>/<index>-<size>.jpg` |

  `photoId` is a UUIDv7 that user-service creates for each upload request; the processed files reuse it, so a new photo always gets new keys. The post layout gains the `posts/` prefix; nothing of it is built yet.

### 2. Upload: the same presigned PUT as posts

`POST /api/v1/me/photo/uploads` with the declared content type and size. user-service refuses a type other than `image/jpeg`, `image/png` or `image/webp`, and a size over 10 MB (10 × 1024 × 1024 bytes), then stores a `profile_photo` row (`PENDING`, owner, created at) and presigns **one PUT for 5 minutes, with the content type and the content length signed**. The browser uploads straight to storage.

**At most 10 upload requests per user in any hour**, counted from the user's `profile_photo` rows (cleanup keeps every row for at least an hour, section 6). The count and the insert run in one transaction that first locks the user's profile row (`SELECT … FOR UPDATE`, `@Lock(PESSIMISTIC_WRITE)` in Spring Data), so one user's upload requests run one after another and parallel requests can't all pass the count. The eleventh gets `429` with `Retry-After`. Every set-photo attempt that takes the processing permit uses up its row (section 4), so this one limit also bounds the decoding work and the storage one user can fill (about 100 MB an hour). The limit is listed with the other limits in [authentication.md section 9](../authentication.md#9-security-settings).

### 3. Framing: the browser sends a square, the server crops

The browser shows the chosen file in the frame and, on save, sends the square the user picked: `PUT /api/v1/me/photo` with `uploadId` and `crop: { x, y, size }`, **integer pixels of the upright image** (after EXIF orientation is applied), origin at the top left. Browsers draw images upright by default (CSS `image-orientation: from-image`, [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/image-orientation)), so these are the pixels the user sees.

The server checks `x ≥ 0`, `y ≥ 0`, `size ≥ 1`, `x + size ≤ width`, `y + size ≤ height` against its own upright dimensions, read from the header before decoding, and refuses the request otherwise. That refusal uses up the upload like any other (section 4). The original file is never cropped or re-encoded in the browser.

### 4. Processing, in the set-photo request

On a virtual thread, **one photo at a time per instance**:

1. The row must be the caller's, `PENDING`, and **created less than 30 minutes ago**; an older one is refused as expired. If it is already the caller's `CURRENT` photo (a save sent twice, arriving after the first one committed), answer the current profile at once, with no permit and no decoding.
2. **Take the processing permit first** (a semaphore with one permit), waiting at most 2 seconds; otherwise answer `503` with `Retry-After`. Nothing is read before the permit is held.
3. `HEAD` the raw file: missing, or over 10 MB, is refused; then read at most 10 MB.
4. **Decide the format from the first bytes, not the declared type:** `FF D8 FF` JPEG, the 8-byte PNG signature, `RIFF....WEBP` WebP. Anything else is refused as not a JPEG, PNG or WebP photo (a GIF or TIFF is refused too, even though Image I/O could read it). Use that format's reader only.
5. **Read the size from the header and refuse images over 50 megapixels** before decoding (a small file can hold a huge image; 50 MP still covers 48 MP phone cameras). These get the same answer as an undecodable file.
6. **Read the EXIF orientation (tag 0x0112) from the EXIF block only**, never with metadata-extractor's whole-file readers, which inflate compressed PNG text chunks without a limit. JPEG: `JpegMetadataReader.readMetadata(in, List.of(new ExifReader()))` (APP1 only). PNG: only the `eXIf` chunk (`PngChunkReader` asked for `PngChunkType.eXIf`), passed to `ExifReader`. WebP: only the RIFF `EXIF` chunk, passed to `ExifReader`. No tag means 1. Check the crop now (section 3).
7. **Decode the crop**: map the upright square back to the stored pixels and read it with `ImageReadParam.setSourceRegion` and `setSourceSubsampling` (factor `max(1, size / 800)`, so bicubic scaling does the last step and fine patterns don't turn into moiré). Apply the orientation. Animated WebP or PNG: the first frame only. If the photo can't be decoded, the request is refused like any other refusal after step 2 (below).
8. **Convert to sRGB, flatten transparency onto white, scale with bicubic interpolation to 400 × 400 and 128 × 128** (scaled up when the square is smaller). If the sRGB conversion needs the embedded ICC profile, read it with a 1 MB cap.
9. **Encode as JPEG, quality 0.85, with the JDK's JPEG writer and no metadata** (`new IIOImage(image, null, null)`): the output has a JFIF header and nothing else, no EXIF, XMP or ICC.
10. `PUT` both files to `media` under `profiles/<photoId>/`, with `Content-Type: image/jpeg`.
11. **One transaction:** this row becomes `CURRENT` only if it is still `PENDING` (a conditional update), the previous `CURRENT` (if any) becomes `RETIRED`, the profile points at the new `photoId`, and the profile's `@Version` goes up by one. If the row is already `CURRENT` (the same save sent twice), answer the current profile. If it was retired meanwhile, refuse it as expired and leave the files to cleanup.

**Any refusal or failure once the permit is held** (the file missing or too big, the format, the pixel cap, the crop, decoding) **makes the row `RETIRED` if it is still `PENDING`** (a conditional update, like step 11: a row that became `CURRENT` through a concurrent save of the same upload stays `CURRENT`), so the same upload can't be tried again and every attempt that takes the permit is counted by the hourly limit. The AC7 message tells the user to try again, which starts a new upload.

The whole request gives up after 60 seconds. Any failure in steps 1 to 11 leaves the old photo: nothing visible changed until the commit (AC7). The request deletes no file; cleanup does (section 6).

**Memory budget.** Region decoding doesn't bound memory for every format: TwelveMonkeys' lossless WebP decoder always decodes the whole image, and the JDK's libjpeg keeps a progressive JPEG's coefficients for the whole image until the last scan. So the bound is the pixel cap: about **200 MB of heap** (50 MP × 4 bytes) plus about **150 MB of native memory** (a progressive JPEG's coefficients), with one permit. user-service runs with a heap of at least 512 MB and a container limit of at least 1 GB (Compose, PIXO-120), and a second permit only comes with more memory.

**Libraries:** the JDK's Image I/O, plus **TwelveMonkeys ImageIO** (`com.twelvemonkeys.imageio:imageio-jpeg` and `imageio-webp`, 3.15.x) for WebP and for the JPEGs the JDK reader rejects (CMYK, YCCK, broken ICC profiles), plus **metadata-extractor** (`com.drewnoakes:metadata-extractor`, 2.22.x) for the EXIF block in all three formats. post-service uses the same three, the same way, when it is built.

### 5. Remove

`DELETE /api/v1/me/photo`: in one transaction, `CURRENT` becomes `RETIRED`, the profile's photo is cleared and its `@Version` goes up. Files are left to cleanup. With no photo it answers `204` too (`DELETE` is idempotent, RFC 9110).

### 6. Cleanup: nothing deletes a row's files while the row can still be used

Every file user-service writes is named after a `profile_photo` row, so cleanup never lists the bucket. **Only the cleanup job deletes files**, never a request, because a presigned URL stays valid for 5 minutes and a set-photo request may still be writing. A row can't be used once it is an hour old: its URL has expired (5 minutes), set-photo refuses it (30 minutes), and any request on it has given up (60 seconds). Requests only change a row's status.

The job runs in user-service every hour:

- **Rows that are not `CURRENT` and are older than 1 hour** (`PENDING` or `RETIRED`): delete the raw file and both `media` files (a failed request may have written them), then the row.
- **`CURRENT` rows older than 1 hour that still have their raw file:** delete it and record `raw_deleted_at`.

S3 `DELETE` of a missing key succeeds, so a failed run, or two running at once, is harmless: the next run repeats it.

### 7. Serving and the API

- The gateway serves `GET`/`HEAD` `/media/<key>` from the `media` bucket to signed-in users only ([media.md section 7](../media.md#7-serving-photos)), with:
  - `Cache-Control: private, max-age=31536000, immutable`: browsers keep the photo for a year, shared caches never store it, since only signed-in users may see it;
  - `Content-Type: image/jpeg` set from the matched pattern (not from storage), `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.
- **The key allow-list:** match the decoded, normalized path against exact patterns (`profiles/<uuid>/(400|128).jpg`, `posts/<uuid>/[0-9]-(1080|320).jpg`, `<uuid>` a lowercase UUIDv7). Refuse `..`, `%2F`, `%5C` and double encoding. Build the S3 key from the matched groups, never from the raw path, against the hard-coded `media` bucket. Anything else gets `404` without a call to storage.
- `CurrentUser` and `UserProfile` get an optional `photo` object with one URL per size, relative to the app origin, for example `{ "url": "/media/profiles/0193…/400.jpg", "smallUrl": "/media/profiles/0193…/128.jpg" }`. Clients use the URLs as given and never build them. The contract (PIXO-119) fixes the names.
- **No `photo` means no photo**: pixora-web shows its default picture.

### 8. ETag

The set and remove operations don't take `If-Match`: each replaces one value as a whole, and the last save is what the user meant. But they **increase the profile's `@Version` in the same transaction**, so `GET /api/v1/me` returns a new `ETag` and a `PATCH` sent with the old one gets `412`.

### 9. Storage access and dev storage

- **No anonymous access.** The store accepts only signed requests. Browsers can reach it only with a presigned PUT to `uploads`; every read goes through the gateway.
- **One key per component, least privilege:** user-service and post-service read and write `uploads` and `media`, the gateway only reads `media`. Each key is limited to its owner's prefix where the store supports it (a criterion for the production store, D8).
- The spike of ADR-0009 (a presigned PUT from the browser, with CORS, on SeaweedFS) is done by the Compose sub-issue of this story (PIXO-120), in `compose/smoke.sh`. SeaweedFS allows anonymous S3 requests when no identities are configured, so PIXO-120 configures them. `smoke.sh` also checks that anonymous `GET`, `LIST` and `PUT` on both buckets are refused, and that a presigned PUT with another `Content-Length` or `Content-Type` than signed gets `403`. If SeaweedFS fails any of it, the Garage fallback comes back to the Architect.

## Consequences

- One upload path for every photo in Pixora. The browser does the framing UI only; all image work, and every security check, stays on the server.
- The original file goes from the browser to storage untouched, so the 10 MB limit and the content check apply to what the user chose (AC5, AC6), and the server sees the real EXIF orientation.
- Memory is bounded by the 50-megapixel cap and one permit, not by the output size: about 350 MB in the worst case. Photo saves queue behind each other per instance; a busy instance answers `503` after 2 seconds instead of piling up requests. Profile photos are rare, so this is accepted.
- The upload of a large photo is slower than uploading a browser-cropped square (up to 10 MB instead of a few hundred kB).
- The browser and the server must agree on the upright size. They do for JPEG; an orientation tag in a PNG or WebP is rare, and a disagreement gives a refused crop (the AC7 message), never a wrong photo. PIXO-123 tests all eight JPEG orientations; PIXO-125 sends the crop in upright pixels.
- Two third-party libraries enter user-service (then post-service), parsing untrusted files. Using only their EXIF readers keeps the parsing small. TwelveMonkeys still hands JPEG decoding to the JDK's native decoder. Dependabot keeps them current; the Security Engineer reviews PIXO-123.
- Profile photos are JPEG only, so a transparent PNG gets a white background. WebP or AVIF output stays a later change (media.md section 8).
- user-service's cleanup needs no bucket listing. post-service's orphan check in media.md section 6 still does; it is decided again when post-service is built, and may take this row rule.
- A replaced or removed photo's files stay up to two hours (the hour of grace, then the next run). Only signed-in users who already have the old URL can fetch it meanwhile; the profiles show the new photo or the default at once (AC3, AC4).
- A CDN in front of `/media/**` (D8) now has to check the session, or a signed cookie or URL, because responses are `private`. Making photos public instead is a product decision.
- **What must now be done** (the story's sub-issues): the contract (PIXO-119: the `429`, `503` and expired codes), SeaweedFS with identities, both buckets, the memory limits and the spike (PIXO-120), the gateway's `/media/**` with the allow-list and headers of section 7 (PIXO-121), the upload request, the hourly limit and the cleanup job (PIXO-122, with a test: 20 parallel requests from one user get exactly 10 URLs and 10 `429`s), processing (PIXO-123, with tests for a PNG `zTXt` bomb, for worst-case files at the cap under the real heap, for a refused crop retiring the upload, for a save sent twice getting the current profile, and for a second save on an upload that became `CURRENT` meanwhile, then failing, leaving the photo `CURRENT`), remove (PIXO-124), and the web app (PIXO-125, PIXO-126). [media.md](../media.md), [architecture.md](../architecture.md) and [authentication.md](../authentication.md) now say the same thing; ADR-0009's spike line and the "written only by post-service" rule are replaced by sections 1 and 9.

## Alternatives considered

- **The browser crops and uploads the square** (canvas `toBlob`). Smaller, faster uploads and a simpler server. Rejected: the server must decode and re-encode anyway (AC5, AC8), so it saves little there; the server would check the browser's output instead of the user's file, so the 10 MB rule would only hold in the client; and canvas output differs between browsers (colour profile handling, WebP encoding not in Safari).
- **libvips through vips-ffm.** Fast, low memory, with orientation and metadata stripping built in. Rejected for now: it needs libvips installed in every image that uses it (native code parsing untrusted files, a larger multi-arch image) and the code then depends on that library's API instead of the JDK's standard Image I/O. A good candidate if processing becomes a bottleneck.
- **ImageMagick (as a process).** The usual tool elsewhere. Rejected: a large native install, a process per photo, and a long record of security problems with untrusted input (ImageTragick) that needs a locked-down policy file.
- **JDK Image I/O only.** No dependencies. Rejected: no WebP, which the story accepts, and it fails on CMYK JPEGs.
- **TwelveMonkeys' own EXIF helper** (`contrib` module) instead of metadata-extractor. One library fewer, but it reads the orientation from Image I/O metadata, which the JDK's PNG reader and the WebP reader don't fill in for EXIF. metadata-extractor reads it from all three formats.
- **Keep the old photo id and overwrite its files.** Simpler cleanup. Rejected: the files are cached as immutable for a year, so viewers would keep the old photo (AC3).
- **Requests delete files right after the commit**, with the job as a safety net. Old files go sooner. Rejected: a presigned URL still valid, or a request still writing, can put a file back after its row is gone, and nothing would ever find it.
- **A cleanup job that lists the `media` bucket and deletes files without a row.** Rejected: it grows with every photo stored, and the rows already name every file.
- **A gateway rate limit in Redis** instead of counting rows. Rejected for now: the gateway has no rate limiter yet, and the rows already give an exact count per user.
- **Require `If-Match` on set and remove.** Rejected: a photo is replaced whole, and an extra `412` path in the frame UI adds nothing for the user.
