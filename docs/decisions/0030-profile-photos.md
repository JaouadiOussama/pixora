# 0030. Profile photos: user-service owns them, the browser sends the crop, the server makes the files

- Status: Accepted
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

Versions and project status checked at the source on 2026-12-16: TwelveMonkeys ImageIO 3.15.3 (2026-10-06, BSD-3-Clause, [releases](https://github.com/haraldk/TwelveMonkeys/releases)); metadata-extractor 2.22.0 (2026-10-20, Apache-2.0, [releases](https://github.com/drewnoakes/metadata-extractor/releases)); vips-ffm 1.11.2 (2026-12-13, bindings for libvips 8.19, [repository](https://github.com/lopcode/vips-ffm)).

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

A user has at most 3 `PENDING` photos: a fourth request deletes the oldest one (row and file). That bounds what one user can park in storage to 30 MB without a new error to show.

### 3. Framing: the browser sends a square, the server crops

The browser shows the chosen file in the frame and, on save, sends the square the user picked: `PUT /api/v1/me/photo` with `uploadId` and `crop: { x, y, size }`, **integer pixels of the upright image** (after EXIF orientation is applied), origin at the top left. Browsers draw images upright by default (CSS `image-orientation: from-image`, [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/image-orientation)), so these are the pixels the user sees.

The server checks `x ≥ 0`, `y ≥ 0`, `size ≥ 1`, `x + size ≤ width`, `y + size ≤ height` against its own upright dimensions, and refuses the request otherwise. The original file is never cropped or re-encoded in the browser.

### 4. Processing, in the set-photo request

On a virtual thread, at most two photos decoded at a time per instance (a semaphore; the others wait):

1. The row must be the caller's and `PENDING`. `HEAD` the raw file: missing, or over 10 MB, is refused; then read at most 10 MB.
2. **Decide the format from the first bytes, not the declared type:** `FF D8 FF` JPEG, the 8-byte PNG signature, `RIFF....WEBP` WebP. Anything else is refused as not a JPEG, PNG or WebP photo (a GIF or TIFF is refused too, even though Image I/O could read it). Use that format's reader only.
3. **Read the size from the header and refuse images over 100 megapixels** before decoding (a small file can hold a huge image). These get the same answer as an undecodable file.
4. **Read the EXIF orientation** (tag 0x0112) with metadata-extractor; no tag means 1.
5. **Decode only the crop**: map the upright square back to the stored pixels, then read it with `ImageReadParam.setSourceRegion` and `setSourceSubsampling` (factor `max(1, size / 400)`), so memory stays near the output size, not the photo size. Apply the orientation to that small image. Animated WebP or PNG: the first frame only.
6. **Convert to sRGB, flatten transparency onto white, scale with bicubic interpolation to 400 × 400 and 128 × 128** (scaled up when the square is smaller).
7. **Encode as JPEG, quality 0.85, with the JDK's JPEG writer and no metadata** (`new IIOImage(image, null, null)`): the output has a JFIF header and nothing else, no EXIF, XMP or ICC.
8. `PUT` both files to `media` under `profiles/<photoId>/`, with `Content-Type: image/jpeg`.
9. **One transaction:** this row becomes `CURRENT`, the previous `CURRENT` (if any) becomes `RETIRED`, the profile points at the new `photoId`, and the profile's `@Version` goes up by one.
10. **After the commit, best effort:** delete this photo's raw file, and the retired photo's files and row.

Any failure in steps 1 to 9 leaves the old photo: nothing visible changed until the commit (AC7). Files written before a failed commit are cleaned up (section 6).

**Libraries:** the JDK's Image I/O, plus **TwelveMonkeys ImageIO** (`com.twelvemonkeys.imageio:imageio-jpeg` and `imageio-webp`, 3.15.x) for WebP and for the JPEGs the JDK reader rejects (CMYK, YCCK, broken ICC profiles), plus **metadata-extractor** (`com.drewnoakes:metadata-extractor`, 2.22.x) for the orientation in all three formats. post-service uses the same three when it is built.

### 5. Remove

`DELETE /api/v1/me/photo`: in one transaction, `CURRENT` becomes `RETIRED`, the profile's photo is cleared and its `@Version` goes up; after the commit, delete the files and the row (best effort). With no photo it answers `204` too (`DELETE` is idempotent, RFC 9110).

### 6. Cleanup: the database knows every file

Every file user-service writes is named after a `profile_photo` row, so cleanup never lists the bucket. A scheduled job in user-service, every hour:

- **`PENDING` rows older than 24 hours:** delete the raw file and both `media` files (a failed commit may have written them), then the row.
- **`RETIRED` rows:** delete the raw file and both `media` files, then the row.

S3 `DELETE` of a missing key succeeds, so the job can repeat any step. If deleting a `CURRENT` photo's raw file fails after the commit, the file stays until that photo is retired; that's at most one file per user.

### 7. Serving and the API

- The gateway serves `GET`/`HEAD` `/media/<key>` from the `media` bucket to signed-in users only, with `Cache-Control: public, max-age=31536000, immutable`, the stored content type and `X-Content-Type-Options: nosniff` ([media.md section 7](../media.md#7-serving-photos)). It accepts only keys in the layout of section 1 and answers `404` for anything else, without calling storage.
- `CurrentUser` and `UserProfile` get an optional `photo` object with one URL per size, relative to the app origin, for example `{ "url": "/media/profiles/0193…/400.jpg", "smallUrl": "/media/profiles/0193…/128.jpg" }`. Clients use the URLs as given and never build them, so a CDN or another host later changes nothing in the clients. The contract (PIXO-119) fixes the names.
- **No `photo` means no photo**: pixora-web shows its default picture.

### 8. ETag

The set and remove operations don't take `If-Match`: each replaces one value as a whole, and the last save is what the user meant. But they **increase the profile's `@Version` in the same transaction**, so `GET /api/v1/me` returns a new `ETag` and a `PATCH` sent with the old one gets `412`.

### 9. Dev storage

The spike of ADR-0009 (a presigned PUT from the browser, with CORS, on SeaweedFS) is done by the Compose sub-issue of this story (PIXO-120), in `compose/smoke.sh`. If SeaweedFS fails it, the Garage fallback comes back to the Architect.

## Consequences

- One upload path for every photo in Pixora. The browser does the framing UI only; all image work, and every security check, stays on the server.
- The original file goes from the browser to storage untouched, so the 10 MB limit and the content check apply to what the user chose (AC5, AC6), and the server sees the real EXIF orientation.
- Decoding only the cropped region with subsampling keeps memory near the output size, even for a 48-megapixel phone photo. The 100-megapixel cap and the format check from the first bytes guard against decompression bombs and unexpected formats.
- The upload of a large photo is slower than uploading a browser-cropped square (up to 10 MB instead of a few hundred kB). Profile photos are rare, so this is accepted.
- The browser and the server must agree on the upright size. They do for JPEG; an orientation tag in a PNG or WebP is rare, and a disagreement gives a refused crop (the AC7 message), never a wrong photo. PIXO-123 tests all eight JPEG orientations; PIXO-125 sends the crop in upright pixels.
- Two third-party libraries enter user-service (then post-service), parsing untrusted files. TwelveMonkeys still hands the JPEG decoding itself to the JDK's native decoder. Dependabot keeps them current; the Security Engineer reviews PIXO-123.
- Profile photos are JPEG only, so a transparent PNG gets a white background. WebP or AVIF output stays a later change (media.md section 8).
- Cleanup needs no bucket listing: the ADR-0009 list of S3 features (put, get, head, delete, presign, CORS) still holds.
- Files that failed to delete wait up to an hour (retired) or a day (pending) before the job removes them. Retired photos are still served until then to anyone who has the old URL, signed in.
- **What must now be done** (the story's sub-issues): the contract (PIXO-119), SeaweedFS with both buckets and the spike (PIXO-120), the gateway's `/media/**` (PIXO-121), the upload request and the cleanup job (PIXO-122), processing (PIXO-123), remove (PIXO-124), and the web app (PIXO-125, PIXO-126). [media.md](../media.md) and [architecture.md](../architecture.md) now describe both services; ADR-0009's spike line and the "written only by post-service" rule are replaced by sections 1 and 9.

## Alternatives considered

- **The browser crops and uploads the square** (canvas `toBlob`). Smaller, faster uploads and a simpler server. Rejected: the server must decode and re-encode anyway (AC5, AC8), so it saves little there; the server would check the browser's output instead of the user's file, so the 10 MB rule would only hold in the client; and canvas output differs between browsers (colour profile handling, WebP encoding not in Safari).
- **libvips through vips-ffm.** Fast, low memory, with orientation and metadata stripping built in. Rejected for now: it needs libvips installed in every image that uses it (native code parsing untrusted files, a larger multi-arch image) and the code then depends on that library's API instead of the JDK's standard Image I/O. A good candidate if processing becomes a bottleneck.
- **ImageMagick (as a process).** The usual tool elsewhere. Rejected: a large native install, a process per photo, and a long record of security problems with untrusted input (ImageTragick) that needs a locked-down policy file.
- **JDK Image I/O only.** No dependencies. Rejected: no WebP, which the story accepts, and it fails on CMYK JPEGs.
- **TwelveMonkeys' own EXIF helper** (`contrib` module) instead of metadata-extractor. One library fewer, but it reads the orientation from Image I/O metadata, which the JDK's PNG reader and the WebP reader don't fill in for EXIF. metadata-extractor reads it from all three formats.
- **Keep the old photo id and overwrite its files.** Simpler cleanup. Rejected: the files are cached as immutable for a year, so viewers would keep the old photo (AC3).
- **A cleanup job that lists the `media` bucket and deletes files without a row.** Rejected: it grows with every photo stored and relies on listing, which ADR-0009 kept out; the rows already name every file.
- **Require `If-Match` on set and remove.** Rejected: a photo is replaced whole, and an extra `412` path in the frame UI adds nothing for the user.
