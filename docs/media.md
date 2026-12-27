# Photo upload and serving workflow

Decisions: [ADR-0009: S3 API for photo storage, SeaweedFS in dev](decisions/0009-s3-api-with-seaweedfs-in-dev.md), [ADR-0030: profile photos](decisions/0030-profile-photos.md), [ADR-0032: the checks before decoding](decisions/0032-photo-checks-before-decoding.md), [ADR-0033: only lossy WebP](decisions/0033-lossy-webp-only.md), [ADR-0035: reading the EXIF orientation](decisions/0035-read-only-the-exif-orientation.md), [ADR-0036: the limits on JPEG segments](decisions/0036-limit-jpeg-segments.md) and [ADR-0038: processing on platform threads](decisions/0038-process-photos-on-platform-threads.md).

## 1. The idea

Photos never pass through the gateway on the way in. The service that owns the photo hands the browser **presigned PUT URLs**: short-lived links that allow uploading exactly one file to one place. The browser uploads straight to object storage. Then the service checks each photo, removes its metadata, makes the sizes it needs, and writes them to the `media` bucket.

Two services store photos: **post-service** (post photos, section 3) and **user-service** (profile photos, section 5). They follow the same rules (section 4) and use the same libraries, without sharing code.

## 2. Buckets

| Bucket    | Content                                              | Access                                                                                     |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `uploads` | Raw files just uploaded by the browser               | Private. Written only through presigned PUT URLs. CORS allows the app's origin, `PUT` only |
| `media`   | Processed photos, as JPEG, never changed once stored | Read through the gateway only (`/media/**`)                                                |

Each service writes only its own key prefix:

| Owner        | `uploads` key        | `media` key                         | Sizes (px)           |
| ------------ | -------------------- | ----------------------------------- | -------------------- |
| post-service | `posts/<uploadId>`   | `posts/<postId>/<index>-<size>.jpg` | 1080 wide, 320 wide  |
| user-service | `profiles/<photoId>` | `profiles/<photoId>/<size>.jpg`     | 400 × 400, 128 × 128 |

Ids are lowercase UUIDv7s and `<index>` is 0 to 9. A new photo always gets a new id, so a key is never reused.

## 3. Upload and create a post

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant P as post-service
    participant DB as post database
    participant S3 as Object storage

    U->>W: Pick 1 to 10 photos, write a caption
    W->>G: POST /api/v1/posts/uploads (count, content types, sizes)
    G->>P: Same, with Bearer JWT
    P->>P: Check count (1 to 10), types and sizes
    P->>DB: Insert upload records (status PENDING)
    P->>P: Presign one PUT per photo (5 minutes, content type and length signed)
    P-->>W: uploadIds and presigned URLs
    par For each photo
        W->>S3: PUT the file to its presigned URL (direct, CORS)
        S3-->>W: 200
    end
    W->>G: POST /api/v1/posts (caption, uploadIds, header Idempotency-Key)
    G->>P: Same, with Bearer JWT
    P->>DB: Check the uploads belong to this user and are PENDING
    par For each photo
        P->>S3: GET the raw file
        P->>P: Check it really is an image (decode, not just the extension)
        P->>P: Apply EXIF orientation, then re-encode without metadata
        P->>P: Make the feed size and the thumbnail
        P->>S3: PUT to the media bucket
    end
    P->>DB: BEGIN, insert post and photos, mark uploads USED, outbox PostCreated, COMMIT
    P->>S3: Delete the raw files from uploads
    P-->>W: 201 Created (the post)
```

- 1 to 10 photos per post, each processed on its own platform thread, within the decoding permits of section 4.
- Two sizes per photo: the feed size (1080 px wide) and the thumbnail (320 px wide). If processing gets too slow, it moves to an asynchronous step (post status `PROCESSING`) through a new ADR.

## 4. Rules

These hold for every photo, post or profile.

- **Accepted input:** JPEG, PNG and WebP (lossy, without transparency), up to **10 MB** (10 × 1024 × 1024 bytes) per photo, at most **50 megapixels** and 65,535 pixels per side.
- **The check is on the content.** The format comes from the file's first bytes (`FF D8 FF` JPEG, the PNG signature, `RIFF....WEBP` WebP); the extension and the declared type are not trusted. Any other format is refused, even one Java can read (GIF, TIFF, BMP). The size in pixels is read from the header and checked before decoding, so a small file can't expand into a huge image.
- **The structure is checked before any decoder gets the file**, and a file that fails is refused. The exact rules are in [ADR-0032](decisions/0032-photo-checks-before-decoding.md#1-a-structure-check-between-steps-4-and-5) and, for WebP, [ADR-0033](decisions/0033-lossy-webp-only.md#1-the-rule):
  - a JPEG must be baseline, extended or progressive (`SOF0`, `SOF1`, `SOF2`), hold only the usual segments, and have at most 100 scans up to the end of the image (a video that a phone appends after it doesn't count);
  - a JPEG has at most 100 `DHT` and 100 `DQT` segments before the first scan, and at most 1,000 `APP1` and `APP2` segments together over the whole image, whatever they hold ([ADR-0036](decisions/0036-limit-jpeg-segments.md)): many tables fill the heap, and many `APP1` or `APP2` segments make the native decoder very slow;
  - a WebP has exactly one lossy image chunk (`VP8 `; in its first frame when its animation flag is set), as big as its canvas or frame. A lossless image (`VP8L`) or transparency (`ALPH`, compressed or not) is refused: the lossless decoder's cost isn't bounded by the pixels, and the reader ignores uncompressed transparency.
- **An unusable colour profile is dropped, and the photo is processed as if it had none.** A profile is usable when its declared size is at least 128 bytes, at most 1 MB and not larger than its data, and Java accepts it. For JPEG and WebP this is part of the structure check, because the decoder allocates the declared size. For PNG it happens at the sRGB conversion, where at most 1 MB is inflated. A CMYK photo with a large print profile is accepted, with approximate colours. An error while a usable profile is applied refuses the photo.
- **Libraries:** the JDK's Image I/O, [TwelveMonkeys ImageIO](https://github.com/haraldk/TwelveMonkeys) (`imageio-jpeg`, `imageio-webp`) for WebP and unusual JPEGs (CMYK, broken colour profiles), and [metadata-extractor](https://github.com/drewnoakes/metadata-extractor) for the EXIF orientation. Animated files keep their first frame.
- **Only the orientation is read from the EXIF block**, with metadata-extractor's TIFF reader and our own handler ([ADR-0035](decisions/0035-read-only-the-exif-orientation.md)). The block is the first JPEG `APP1` segment that holds EXIF, the PNG `eXIf` chunk or the WebP `EXIF` chunk, read from after its `Exif\0\0` prefix when it has one (some WebP files do). The handler takes tag 0x0112 of the first directory and copies no other value. No tag, or a block that can't be read, means upright. The library's `ExifReader` is not used: it copies every value, and entries can share the same bytes, so a 64 KB block can fill a 512 MB heap. Its whole-file readers are never used either: they inflate compressed PNG text chunks without a limit.
- **Memory:** a JPEG with several scans (every progressive one) is held whole whatever region is asked for, so the pixel cap sets the memory per photo being decoded: up to 400 MB of native memory. Other files need tens of MB of heap. Reading a colour profile can take about 500 MB of native memory in any format, but not on top of the 400 MB. user-service needs a heap of at least 512 MB and a container limit of at least 1.5 GB ([ADR-0032](decisions/0032-photo-checks-before-decoding.md#3-the-memory-budget-corrected)). A semaphore limits how many decode at once, sized to that memory; the request waits at most 2 seconds for it, then gets `503` with `Retry-After`. user-service has one permit.
- **Metadata removal:** the EXIF orientation is applied first, so photos don't end up rotated. Then photos are converted to sRGB and re-encoded as JPEG (quality 0.85) with no metadata at all: no EXIF (including **GPS location**), XMP or colour profile. Transparency is flattened onto white.
- **The original upload is not kept.**
- **Presigned URLs:** 5 minutes, one per file, with content type and length signed, so the browser can't upload something else or something bigger. The service still checks the stored size before reading the file.
- **Ownership:** an upload can be used only by the user who requested it, and only once. A save that is refused once the decoding permit is held (format, pixel cap, crop, decoding) uses up the upload too, if it is still `PENDING` (a photo that a concurrent save made `CURRENT` stays `CURRENT`); a save sent twice gets the current profile.
- **Rate limit:** upload requests per user per hour are limited ([authentication.md section 9](authentication.md#9-security-settings)); the count and the insert run under a lock on the user's profile row, so parallel requests can't all pass it. Since every save that takes the decoding permit uses up an upload, that limit also bounds the work and the storage one user can cause.
- **Processing runs in the request** that uses the upload: the request waits for the result. The work itself runs on a **platform thread**, started once the permit is held, never on a virtual thread ([ADR-0038](decisions/0038-process-photos-on-platform-threads.md)). Decoding doesn't block, so on virtual threads a slow photo could stall every other request, and its own time limit. If processing gets too slow, it moves to an asynchronous step through a new ADR.

## 5. Set, replace and remove a profile photo

The browser shows the chosen file in a square frame. On save, it sends the square the user picked, in **pixels of the upright image** (after EXIF orientation, which browsers apply by default). The server crops; the browser never re-encodes the file.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as pixora-web
    participant G as Gateway (BFF)
    participant US as user-service
    participant DB as user database
    participant S3 as Object storage

    U->>W: Choose a photo
    W->>G: POST /api/v1/me/photo/uploads (content type, size)
    G->>US: Same, with Bearer JWT
    US->>US: Check type and size
    US->>DB: Insert profile_photo (PENDING)
    US-->>W: uploadId and presigned URL (5 minutes, type and length signed)
    W->>S3: PUT the file to its presigned URL (direct, CORS)
    S3-->>W: 200
    U->>W: Move and zoom in the frame, save
    W->>G: PUT /api/v1/me/photo (uploadId, crop x, y, size)
    G->>US: Same, with Bearer JWT
    US->>DB: Check the upload is this user's, PENDING and under 30 minutes old
    US->>US: Take the decoding permit (wait at most 2 s)
    US->>S3: HEAD, then GET the raw file
    US->>US: Check the format and structure from the bytes, then the pixel count
    US->>US: Read the orientation from the EXIF block, decode the square, turn it upright
    US->>US: Make 400 and 128 px JPEGs without metadata
    US->>S3: PUT profiles/<photoId>/400.jpg and 128.jpg to media
    US->>DB: BEGIN, photo CURRENT if still PENDING, previous photo RETIRED, profile points at it, version + 1, COMMIT
    US-->>W: 200 (the profile, with a new ETag)
    Note over US,S3: No file is deleted here: the hourly cleanup does it (section 6)
```

- **Until the commit nothing visible changes.** Any failure before it (a bad file, storage, the database) leaves the previous photo. The request gives up after 60 seconds.
- **Remove:** `DELETE /api/v1/me/photo` marks the photo `RETIRED` and clears it on the profile in one transaction; cleanup deletes the files. It answers `204`, also when there was no photo.
- **ETag:** set and remove don't take `If-Match`, but they increase the profile's version, so `GET /api/v1/me` returns a new `ETag` ([conventions 4.6](conventions.md#46-pagination-concurrency-and-retries)).
- The same save sent twice gets the current profile; an upload retired meanwhile is refused as expired.
- No `photo` in the profile means no photo: pixora-web shows its default picture.

## 6. Cleanup

Lifecycle rules are not used: S3-compatible stores don't all support them the same way. Each service runs its own scheduled job. S3 `DELETE` of a missing key succeeds, so every step can be repeated.

- **post-service** deletes `PENDING` uploads older than 24 hours, and their files. If the database commit fails after the media files were written, those files have no post: the same job deletes `posts/<postId>/` files that have no post row. That needs listing the bucket; it is decided again when post-service is built, and may take user-service's rule below.
- **user-service** never lists the bucket: every file it writes is named after a `profile_photo` row. **Nothing deletes a row's files while the row can still be used**, so only the job deletes files; requests only change a row's status. A row is unusable after an hour: its presigned URL has expired (5 minutes), set-photo refuses it (30 minutes) and any request on it has given up (60 seconds). Every hour the job:
  - deletes the raw and both `media` files of every row that is not `CURRENT` and is older than 1 hour (a failed request may have written them), then the row;
  - deletes the raw file of every `CURRENT` row older than 1 hour that still has one, and records `raw_deleted_at`.

## 7. Serving photos

```mermaid
sequenceDiagram
    autonumber
    participant W as Browser (img tag)
    participant G as Gateway (BFF)
    participant S3 as Object storage

    W->>G: GET /media/posts/<postId>/0-1080.jpg (session cookie)
    G->>G: Check the session (logged-in users only in v1)
    G->>S3: GET from the media bucket
    S3-->>G: The photo
    G-->>W: The photo, Cache-Control private, max-age 1 year, immutable
```

- **Same origin**, so no CORS for reading photos.
- The gateway serves `GET` and `HEAD` only, with `Cache-Control: private, max-age=31536000, immutable` (browsers keep photos; shared caches don't, since only signed-in users may see them), `Content-Type: image/jpeg` set from the matched pattern, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.
- **Key allow-list:** the gateway matches the decoded, normalized path against the exact layout of section 2 (`profiles/<uuid>/(400|128).jpg`, `posts/<uuid>/[0-9]-(1080|320).jpg`, lowercase UUIDv7s). It refuses `..`, `%2F`, `%5C` and double encoding, and builds the S3 key from the matched parts, never from the raw path, against the fixed `media` bucket. Anything else gets `404` without a call to storage.
- The APIs return photo URLs relative to the app origin (for example `/media/profiles/<photoId>/400.jpg`). Clients use them as given and never build them.
- Object keys are never reused (a new photo gets a new key), so the browser can cache photos forever.
- **Storage access:** no anonymous access. Browsers reach storage only with a presigned PUT to `uploads`; every read goes through the gateway. Each component has its own key: user-service and post-service read and write `uploads` and `media` (limited to their prefix where the store supports it), the gateway only reads `media`.
- In a deployment, a CDN can be put in front of `/media/**` (decided in D8). Because responses are `private`, it has to check the session or a signed cookie or URL; serving photos without a session would be a product decision.

## 8. Later

- Videos (v2) will need transcoding and probably asynchronous processing.
- WebP or AVIF output for smaller files.
