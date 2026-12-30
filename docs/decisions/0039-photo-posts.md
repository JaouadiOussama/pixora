# 0039. Photo posts: files named after the upload, one key per post, the app joins the author

- Status: Accepted
- Date: 2026-12-30

## Context

Five stories build photo posts: share a photo (PIXO-236), a person's posts (PIXO-237), captions (PIXO-238), several photos (PIXO-239) and deleting (PIXO-240). [media.md](../media.md) was written before any of it existed and leaves gaps. The question: **how does post-service store, create, list and delete a post, so that a retry never makes a second post, one user can't take all the capacity, and no file is left behind?**

What we have to respect:

- The checks before decoding and the memory they need ([ADR-0030](0030-profile-photos.md), [ADR-0032](0032-photo-checks-before-decoding.md)), and platform threads ([ADR-0038](0038-process-photos-on-platform-threads.md)).
- Services don't read each other's database, and a synchronous call needs a good reason ([architecture.md section 3](../architecture.md#3-cross-cutting-rules)).
- The original photo isn't kept, so the sizes we choose now can't be changed for older posts.
- A user can share at least 10 posts in any hour, with 10 photos each.

**Measured** on 2026-12-30 with user-service's checks and colour code, JDK 25.0.5.1, a 768 MB heap and the sizes of section 4. Generated photos, without storage, on a laptop that was doing other work, so the times are rough.

| Photo                         | Time for one | Two at once: time for both | Two at once: peak memory of the JVM |
| ----------------------------- | ------------ | -------------------------- | ----------------------------------- |
| 12 MP JPEG, baseline          | 1.6 s        | 2.9 s                      | 0.8 GB                              |
| 49 MP JPEG, baseline          | 1.9 s        | 2.4 s                      | 0.9 GB                              |
| 49 MP JPEG, progressive       | 4.3 s        | 9.1 s                      | 1.1 GB                              |
| 49 MP JPEG, progressive, CMYK | 8.9 s        | 19 s                       | 1.5 GB                              |
| 49 MP PNG with transparency   | 1.7 s        | 3.3 s                      | 0.9 GB                              |

So ten ordinary photos take about 20 seconds, and ten of the heaviest don't fit in 60. One JPEG built to be slow takes 25 to 32 seconds, in the [security review](https://github.com/JaouadiOussama/pixora/pull/96#issuecomment-8221880543) of this ADR.

## Decision

### 1. One row per photo, and files named after it

This replaces post-service's keys in ADR-0030, sections 1 and 7.

- Each upload request creates a row in `photo`, with a UUIDv7. That id is the `uploadId`, and it names every file: `posts/<photoId>` in `uploads`, `posts/<photoId>/large.jpg` and `posts/<photoId>/small.jpg` in `media`. The post's id is in no key.
- A row's status only moves forward:

  | Status       | Meaning                                                                                 |
  | ------------ | --------------------------------------------------------------------------------------- |
  | `PENDING`    | Upload requested                                                                        |
  | `PROCESSING` | A share has taken it. Set in its own transaction, before any file read                  |
  | `READY`      | Both JPEGs are stored. Width and height are on the row                                  |
  | `USED`       | In a post, with the post's id and its place (0 to 9)                                    |
  | `RETIRED`    | Refused, failed, or its post was deleted. A refused photo keeps the code of its refusal |

- **So each upload is processed at most once.** A photo that was good stays `READY`, and the next try uses it as it is. This is what makes the limit in section 3 a real bound, and lets a slow post continue where it stopped.
- A share accepts `PENDING` and `READY` uploads of the caller that are **under 30 minutes old**.

### 2. Sharing: one key per post being made

**The app** makes one `Idempotency-Key` (a UUID) when the user starts a new post. It sends that same key with every try, whatever changed, until the post exists or the user leaves.

**The service** keeps keys in its database: the user, the key, a SHA-256 of the content (the upload ids in order and the cleaned caption, no caption being the same as an empty one), and the post's id. A key belongs to its user.

`POST /api/v1/posts` checks in this order, after the usual `401`, `403`, `413` and `415`:

1. The body can't be read, or the key is missing or not a UUID: `400` `BAD_REQUEST`.
2. The fields: caption, 1 to 10 uploads, none twice. `400` `VALIDATION_FAILED`. Nothing is kept, and the uploads stay usable.
3. The key:

   | The key                                              | Answer                                                                |
   | ---------------------------------------------------- | --------------------------------------------------------------------- |
   | Made a post, same content                            | `201` with that post and its `Location`. Nothing is done again        |
   | Made a post, other content                           | `422` `IDEMPOTENCY_KEY_REUSED`, with the `postId`                     |
   | Made a post that was deleted since, whatever content | `404` `POST_NOT_FOUND`, with the `postId`                             |
   | New, but another share of this user is still running | `409` `SHARE_IN_PROGRESS`, with `Retry-After` (also for the same key) |
   | New                                                  | The share takes the key and goes on                                   |

4. All uploads, before any photo work: each one that is unknown, someone else's, expired or used up is named, and nothing is processed. A photo refused earlier doesn't count here: step 5 repeats its refusal.
5. The photos (section 5), then the post.

- **Only success keeps the key.** Any other end frees it, so the user can fix the caption or a photo and send the same key again.
- **One share at a time per user.** Taking the key runs under the lock of section 3, and a unique index on the user, for keys without a post, backs it up. Two parallel requests give one `201` and one `409`.
- **A crash can't block a user.** Under the lock, a share first deletes the user's key without a post that is over **5 minutes** old, whatever that key is, then inserts its own. 5 minutes is more than the longest try: 60 seconds, then one last photo with four storage calls of 20 seconds and a slow decode, about 170 seconds.
- **Each try has its own id, and completes or frees only the row with that id.** So a late try can't add a second post or free a newer try's key.
- **After a crash**, the app gives up after 3 minutes and shows "Try again". The next "Share" waits for the rest of the 5 minutes, then goes through.
- The final transaction inserts the post, marks its photos `USED` and puts the post's id on the key. No database connection is held while photos are processed.
- **Keys are deleted 24 hours after they were made.** Deleting the post doesn't delete its key.

**What the app does with the answer:**

| Answer                                    | The app                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `201`, or any answer with a `postId`      | Opens that post's page. A deleted one shows "This post doesn't exist."                                |
| `409` or `503` with `Retry-After`         | Still shows that it is working, and sends the same request again after that time, for up to 3 minutes |
| Uploads missing, unknown, expired or used | Uploads those files again without telling the user, once for each time they choose "Share"            |
| Refused photos or caption                 | Shows each message in its place                                                                       |
| `429`                                     | Shows its message and keeps everything                                                                |
| Anything else, or no answer               | "Your post could not be shared. Try again."                                                           |

If the answer was lost, the first try had worked, and the user then edits the caption, they land on the post **with the first caption**. Captions can't be edited, so they can only delete it and share again. There is still exactly one post.

**Standards.** `400`, `409` and `422` are the ones of the IETF draft [Idempotency-Key](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) (draft 09, 2026-11-21, not an RFC yet). Finishing failed work on a retry is what [Stripe's API v2](https://docs.stripe.com/api/idempotent_requests) does. We leave the draft on one point: it says a client must not send a key with another body. Ours may, because it can't always know whether the first try worked. A new key there could make a second post.

### 3. The limits per user in any hour: 150 photos and 10 minutes of processing

- `POST /api/v1/posts/uploads` asks for **one** upload, like the profile photo, so each photo has its own answer. The limit counts `photo` rows, whatever became of them.
- **150** is ten full posts plus 50 photos for refused and failed tries. The next one gets `429` `RATE_LIMITED`, with `Retry-After`.
- The count and the insert run in one transaction, after `pg_advisory_xact_lock` on a hash of the user id. PostgreSQL has [advisory locks](https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS) for exactly this: a lock with no row to lock. Two users with the same hash only wait for each other.
- **A count doesn't limit the time:** 150 photos built to be slow keep a permit busy for 60 to 80 minutes, so one account could hold it without end. So each row also keeps **when its processing started and how long it held a permit**, whatever became of the photo. No photo starts for a user whose photos **started in the last hour** add up to **10 minutes**: the share ends with the same `429`, and `Retry-After` says when enough of them started over an hour ago. Photos already done stay `READY`. The upload request's time would not do: an upload can wait 30 minutes before it is shared, so its time would leave the sum too early, and allow about 20 minutes.
- **Ten full posts fit** with 12-megapixel photos (3 to 5 minutes). A hundred progressive ones of 49 megapixels take about 7 minutes alone and 15 when both permits are busy, and a hundred in CMYK take 15, so about 65 of those fit. The 10 minutes must be checked again on the real server.
- **What one user can cost in an hour:** 10 minutes of a permit plus one photo, 1.5 GB of raw files for up to two hours, and, with pictures of pure noise, about 300 MB of JPEGs that stay. A daily limit is on the [go-live checklist](../deployment.md#4-go-live-checklist-at-the-feed-milestone).

### 4. The two sizes

Both keep the whole photo and its proportions, and **a photo is never scaled up**:

| File        | Fits in                                        | 4:3 portrait | 16:9 landscape | 10 × 65,535 |
| ----------- | ---------------------------------------------- | ------------ | -------------- | ----------- |
| `large.jpg` | 1080 wide and 2400 high                        | 1080 × 1440  | 1080 × 608     | 1 × 2400    |
| `small.jpg` | 480 on the shorter side and 1440 on the longer | 480 × 640    | 853 × 480      | 1 × 1440    |

- 2400 high keeps a phone's full-screen picture (9:20) at the full 1080 wide.
- **480, not 320:** a third of a phone's width is up to about 440 real pixels (440 points at 3×), so a 320 square would look soft there. It costs about twice the bytes: 40 to 70 kB each in our test.
- **Both files are made from the decoded photo, never one from the other.** For a photo wider than 2.25:1 the small file is the larger one: 6000 × 2000 gives 1080 × 360 and 1440 × 480. The grid needs that height for its square.
- A side is at least 1 pixel.
- The API returns each photo as `url`, `smallUrl`, and the `width` and `height` of the large file, so the page can keep its space and not jump ([web.dev, CLS](https://web.dev/articles/optimize-cls)).
- **Up to 12.5 megapixels every pixel is decoded; above, every second one in both directions.** At the 50-megapixel cap that is again 12.5, so the memory per photo is bounded. A photo over 12.5 megapixels is always at least twice as large as either file, so skipping pixels never makes it too small.

### 5. Permits, memory and time

- **Two decoding permits**, given in the order asked. **A post holds one at a time** and gives it back after each photo. With one share per user (section 2), nobody holds both.
- **Heap 768 MB, container limit 2.5 GB.** Two of the heaviest photos peaked at 1.5 GB in a bare JVM. Spring, the cached profiles and a costly colour profile (ADR-0032) come on top.
- The first photo waits at most 2 seconds for a permit, then `503` with `Retry-After`. The next ones wait as long as the request has time.
- **The request answers within 60 seconds.** After that no new photo starts, and the answer is `503` with `Retry-After`. The photo being processed finishes and becomes `READY`, then the key is free. The app's next try continues from there.
- **Every storage call has its own limit**, as in user-service: 10 seconds per attempt, 20 in all. The first one that fails ends the share with `503`, this time without `Retry-After`, so a storage that hangs holds a permit once, not once per photo.
- **On a slow line**, the app sends 3 files at a time and **asks for each upload just before its `PUT`**. S3 checks a URL's 5 minutes [when the request starts](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), so a slow `PUT` may end later. Ten photos of 10 MB fit in the 30 minutes from about 0.5 Mbit/s. Asked for all at once, the last URLs would run out below about 3 Mbit/s.

### 6. Refused photos

- `400` `VALIDATION_FAILED`, with **one entry in `errors` per photo**, also for a post with one photo: `field` is `uploadIds[2]` (from 0), and `code` is `PHOTO_UNSUPPORTED`, `UPLOAD_FILE_TOO_LARGE`, `UPLOAD_FILE_MISSING`, `UPLOAD_NOT_FOUND` or `UPLOAD_EXPIRED` (also when it was already used). Someone else's upload is `UPLOAD_NOT_FOUND`, like an unknown one.
- A refused photo doesn't stop the others: they are all processed, so the answer names every refused one. The good ones are `READY` for the next try.
- **The reason isn't lost** when the time runs out or the answer never arrives. The row keeps `PHOTO_UNSUPPORTED` or `UPLOAD_FILE_TOO_LARGE`, and the next try gives it again without processing that photo, together with what it finds in the others.

### 7. Reading: the app joins the author

- **A post carries `authorId`, nothing else about the author.** The app gets the username and the photo of today from a **new read in user-service**: `GET /api/v1/users?ids=<id>,<id>`, 1 to 50 ids, answering `{ "items": [UserSummary] }`. Unknown ids are left out. More than 50, or an id that isn't a UUID, is `400` `BAD_REQUEST`.
- This is [API composition](https://microservices.io/patterns/data/api-composition.html). One call covers a page of up to 50 posts of the feed later, and a longer page takes two. The profile grid doesn't need it.
- **If user-service is down, the post still shows,** with its photo and date. The author's place has the default picture, no name and no link.
- `GET /api/v1/posts/{postId}`: an id that isn't a UUID gets the same `404` `POST_NOT_FOUND` as an unknown one.
- `GET /api/v1/posts?authorId=<userId>` lists a person's posts, newest first (`createdAt`, then id), with a cursor. **The first page also has the exact `postCount`**, read in the same database snapshot. An item has the post's id, its first photo and the number of photos. An unknown author gets an empty list and 0: post-service doesn't know who exists.

### 8. Deleting a post

- `DELETE /api/v1/posts/{postId}`: one transaction makes its photos `RETIRED` and deletes the post's row. There is no `deleted_at`, so no query can forget it.
- `204`, also when no post has this id. `403` for someone else's post, since every post is public.

### 9. Cleanup, by rows

Every hour, like user-service, and never by listing a bucket. **Only this job deletes files.** After an hour no request can still use a row.

- Rows that aren't `USED` (uploads nobody used, failed shares, deleted posts): after **1 hour** the raw file and both JPEGs, after **2 hours** the same again, then the row. The row stays longer for the sum of section 3: its photo can start up to 31 minutes after the upload request, and then counts for an hour.
- `USED` rows older than 1 hour that still have their raw file: that file.
- Keys older than 24 hours, and keys without a post older than 5 minutes.

A deleted post's files are gone within two hours. If storage fails, the row stays and the next run tries again.

### 10. No events until something reads them

`PostCreated` and `PostDeleted` wait for their first consumer, like the profile and follow events. That story adds the outbox to post-service. From then on, creating and deleting write their event in the same transaction. The posts that already exist are loaded through the paged export of [search.md section 5](../search.md#5-rebuilding-an-index). A reader that still holds the id of a deleted post finds nothing in post-service, and skips it.

## Consequences

- **Easier:** cleanup, deleting, retries and slow posts all rest on one idea, the photo row. No job lists a bucket.
- **Easier:** no service calls another, so none can take another down.
- **Harder:** the app does more: two reads for a post's page, several uploads at a time, and the answers of section 2.
- **Harder:** post-service needs more memory than user-service, and the dev stack grows by up to 2.5 GB.
- **Accepted:** a user who edits the caption after a lost answer can land on the first version.
- **Accepted:** a retry more than 24 hours later can make a second post.
- **Accepted:** many accounts together can still slow sharing down. In the security review's simulation with the 10 minutes, 1% of normal shares fail with 4 accounts sending only slow photos, and 8% with 8 (27% and 56% without). If it happens, processing moves out of the request, through a new ADR.
- **Accepted for now:** a `PUT` so slow that it ends after its row is gone leaves its raw file for good. PIXO-211 decides this for user-service, and post-service follows it.
- **Accepted:** for up to two hours, someone who kept the address of a deleted post's photo can still open it.
- **What must now be done:**

| Ticket                       | Change                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New, contract and service    | `GET /api/v1/users?ids=` in user-service, before PIXO-256                                                                                                                                                                                                                                                       |
| PIXO-243, PIXO-254           | One upload per request, 150 an hour. Test: parallel requests at the limit                                                                                                                                                                                                                                       |
| PIXO-244, PIXO-258           | Sections 2, 6 and 7. Tests: two parallel shares; a crash, then a share with the same key and with another; a late try that lost its key, ending well and badly; a refused photo among good ones; time running out after a refusal; a post that needs a second try; someone else's upload, `PENDING` and `READY` |
| PIXO-245                     | `-Xmx768m`, 2.5 GB                                                                                                                                                                                                                                                                                              |
| PIXO-248                     | The gateway's `/media/posts/` pattern becomes `<uuid>/(large\|small).jpg`                                                                                                                                                                                                                                       |
| PIXO-250, PIXO-255, PIXO-257 | Keys, limits and sizes of sections 1, 3, 4 and 5. Tests: a storage that hangs; a user over 10 minutes gets `429` while another can still share; uploads shared 29 minutes after they were requested count for a full hour; a 3:1 photo                                                                          |
| PIXO-259                     | Section 9                                                                                                                                                                                                                                                                                                       |
| PIXO-260                     | The app's side of sections 2 and 5                                                                                                                                                                                                                                                                              |
| PIXO-238's contract          | Its own body limit: a caption can be larger than 32 KB ([ADR-0037](0037-limit-request-bodies.md), rule 8)                                                                                                                                                                                                       |

## Alternatives considered

- **post-service asks user-service for the author** (Resilience4j). One read for the app. Rejected: every post and feed page would wait for user-service, and the app can do the same join without tying the services together.
- **post-service keeps a copy of usernames and photos**, fed by events. Fast reads. Rejected for now: it needs Kafka and an outbox first, and the copy can be behind, while the story asks for the photo of today.
- **Files named after the post** (`posts/<postId>/<index>-<size>.jpg`, the old layout). Rejected: a failed try leaves files with no row, so cleanup has to list the bucket, and a good photo has to be processed again on every try.
- **A new key after each refusal** (the plan's proposal, and what the draft expects). Rejected: the app would have to tell "surely failed" from "maybe worked" for every error, and one mistake makes two posts.
- **Store every answer under the key**, errors too, like Stripe's v1. Rejected: after a passing storage failure, the same key would repeat the error for 24 hours.
- **Make a second request wait for the first** instead of `409`. Simpler for the app. Rejected: it has to work across several instances, so it would poll the database, and the draft says `409`.
- **Several uploads in one request.** Fewer calls. Rejected: the last URLs can expire on a slow line, and one wrong file complicates the answer for all.
- **A table row per user to lock.** Works like user-service. Rejected: a table with nothing in it but ids.
- **One permit.** 1.5 GB would do. Rejected: one user with slow photos would block everyone. **More than two:** about 500 MB more for each, which the laptop doesn't have to spare.
- **Process photos after the answer** (status `PROCESSING` on the post). Rejected for now: the story wants the finished post, and ordinary posts take seconds.
- **A separate read for the post count.** Rejected: a second call, and the count could disagree with the list next to it.
- **`deleted_at` on the post.** Rejected: every query must remember it, for a feature (getting a post back) that is out of scope.
