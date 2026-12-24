# 0032. Check a photo's structure before decoding it, and drop unusable colour profiles

- Status: Accepted (the WebP rules and the WebP rows of the memory budget amended by [0033](0033-lossy-webp-only.md); the JPEG rules of section 1 by [0036](0036-limit-jpeg-table-segments.md))
- Date: 2026-12-23

## Context

[ADR-0030](0030-profile-photos.md) section 4 bounds the memory of photo processing with a 50-megapixel cap and one permit. The security review of the image libraries ([pixora-user-service#28](https://github.com/JaouadiOussama/pixora-user-service/pull/28#issuecomment-7999111192)) found two kinds of tiny file that pass both limits and still end in an `OutOfMemoryError`. Work on this ADR and [its review](https://github.com/JaouadiOussama/pixora/pull/75) found more. The question: **what do we check before a decoder gets the file, and what does the memory budget really cover?**

Measured on 2026-12-23 with TwelveMonkeys 3.15.3 (still the [newest release](https://github.com/haraldk/TwelveMonkeys/releases)), JDK 25.0.5 and `-Xmx512m`:

- **ICC profile.** TwelveMonkeys allocates the size written inside the profile without comparing it to the data. A 246-byte WebP fails in `getWidth()` and a 360-byte JPEG in `read()`. The [upstream fix](https://github.com/haraldk/TwelveMonkeys/pull/1439) isn't released and still accepts sizes up to 2 GB.
- **Lossless JPEG** (`SOF3`). The whole image is decoded with 4 bytes per colour component: about 600 MB at 50 megapixels.
- **Broken profiles exist in real photos.** For a JPEG, TwelveMonkeys ignores a cut-off profile and decodes the photo ("Broken tools store truncated ICC profiles", says its source). For a WebP, it fails. libjpeg-turbo also warns and carries on without a profile when its chunks are inconsistent ([`jdicc.c`](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/jdicc.c)).
- **Real print profiles are over 1 MB.** All 18 CMYK profiles we downloaded are: the [ECI](https://www.eci.org/doku.php?id=en:downloads) offset profiles are 1.5 to 2.2 MB (ISO Coated v2 1.8 MB, PSO Coated v3 2.2 MB), and in the [ICC registry](https://registry.color.org/profile-registry/) GRACoL 2006 and SWOP 2006 are 2.7 MB and a FOGRA39 one 8.7 MB. RGB profiles are far smaller (sRGB is 7 kB in the JDK).
- **A PNG's colour profile is safe.** The JDK's reader keeps the `iCCP` chunk compressed and never applies it. A PNG with a profile that inflates to 200 MB, and PNGs whose chunks declare 2 GB, did not exhaust the heap.
- **A very wide PNG isn't.** A 191 kB file of 49,000,000 × 1 pixels ends in an `OutOfMemoryError`, even for a 1 × 1 crop.
- **Time isn't bounded either.** A progressive JPEG at 49 megapixels took 19 seconds with 100 scans and 39 with 200 (2.5 kB), and 10 MB has room for hundreds of thousands. The 60-second limit of ADR-0030 doesn't help: the permit is only free again when the decoder has stopped.
- **A progressive JPEG needs more native memory than ADR-0030 says:** at 49 megapixels about 145 MB with 4:2:0 colour, 290 MB with 4:4:4 and 385 MB with four full-size components (CMYK).

## Decision

This amends ADR-0030 section 4. Its other steps stay as they are.

### 1. A structure check, between steps 4 and 5

It runs on the bytes in memory, once the format is known and **before any Image I/O reader gets them**. It covers both JPEG and WebP, so everything after it can trust the file's structure. **A file that fails it is refused as `PHOTO_UNSUPPORTED`**; only a bad colour profile is dropped instead (section 2).

**JPEG:** walk the segments from the start of the image to its end.

- **Allowed markers before the first `SOS`:** `APP0` to `APP15`, `COM`, `DQT`, `DHT`, `DRI`, and exactly one frame header, which must be `SOF0`, `SOF1` or `SOF2` (baseline, extended, progressive: [ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf), table B.1). Any other marker is refused, `SOF3` and `TEM` included. So are bytes where a marker must be (`FF` fill bytes are fine), a length under 2 or past the end, and a file without `SOS`. TwelveMonkeys reads such files in its own way, and could find a segment that the check missed.
- **At most 100 scans.** Each scan of a progressive JPEG goes over the whole image again; normal files have about 10. libjpeg-turbo's own tools have the same kind of limit ([`-maxscans`](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/djpeg.c)). To count them, keep walking after the first `SOS`:
  - in the compressed data after each `SOS`, go to the next marker (`FF 00`, `RST0` to `RST7` and `FF` fill bytes are part of the data);
  - the same markers are allowed there, without a second frame header, and each segment is skipped by its length;
  - stop at the first `EOI` the walk reaches, as the decoder does, or at the end of the file if the data is cut off.

  Searching the bytes for `FF DA` or `FF D9` is not enough. The video that some phones append after `EOI` contains `FF DA` by chance, so good photos would be refused. And an `FF D9` inside a `COM` segment doesn't end the image, so it could hide scans.

- **Colour profile:** every `APP2` that starts with the 11 letters `ICC_PROFILE` is a profile segment, whatever byte follows. If the profile is unusable, all of them are left out of the bytes passed on.

**WebP:** walk the RIFF chunks. A chunk that runs past the end of the file is refused. A file is **animated when the animation flag of its `VP8X` header is set**, never because it has an `ANMF` chunk: the reader only looks at the flag.

- **One image:** at most one image chunk (`VP8 ` or `VP8L`) and one `ALPH`, counted inside the first `ANMF` frame when the file is animated. The reader decodes every one it finds.
- **One size:** the image chunk's own width and height must equal the canvas, or the `ANMF` frame when animated. The reader reports the canvas but decodes a `VP8 ` frame at its own size, so a big frame could hide behind a small canvas. libwebp refuses this too ([`webp_dec.c`](https://github.com/webmproject/libwebp/blob/main/src/dec/webp_dec.c)).
- **Colour profile:** the ICC flag of the `VP8X` header is cleared unless the first `ICCP` chunk holds a usable profile. The reader then skips the chunk.

**PNG:** no structure check. The profile rule below applies in step 8, where our own code inflates `iCCP`.

**Step 5 also refuses an image with a side over 65,535 pixels**, the most a JPEG can have, in every format. The JDK's PNG reader allocates whole rows, whatever region is asked for.

### 2. An unusable profile is dropped, not refused

A profile is usable when all of these hold:

- for a JPEG, the byte after `ICC_PROFILE` is `00` in every profile segment;
- its declared size is at least 128 bytes (the ICC header), at most **1 MB**, and not larger than the data that is really there. For a JPEG, that data is the chunks 1 to n, each present exactly once with the same count; for a PNG, it is at most 1 MB of inflated data;
- `ICC_Profile.getInstance` accepts it, given exactly the declared number of bytes.

Otherwise the photo is processed **as if it had no profile**: sRGB for RGB images (what the [WebP specification](https://developers.google.com/speed/webp/docs/riff_container) asks for when there is none), and TwelveMonkeys' built-in conversion for CMYK. So a CMYK photo with a large print profile is accepted, with approximate colours.

A usable profile can still fail when it is applied. **Any exception from the reader or from our own colour conversion, `CMMException` included, is refused as `PHOTO_UNSUPPORTED`**, never a `500`.

### 3. The memory budget, corrected

One photo at a time, at the 50-megapixel cap:

| Format                        | Heap                                                             | Native memory                                                        |
| ----------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| JPEG (`SOF0`, `SOF1`, `SOF2`) | The file and the decoded crop: tens of MB                        | Up to **400 MB** (4 components × 2 bytes × 50 MP) with several scans |
| PNG                           | The file and the decoded crop: tens of MB                        | Little                                                               |
| WebP, lossless or with alpha  | About **200 MB** (50 MP × 4 bytes) **plus the decoder's tables** | Little                                                               |
| WebP, lossy without alpha     | Less than 64 MB in total                                         | Little                                                               |

- **Reading one colour profile can take about 500 MB of native memory, in any format:** a 316-byte profile can declare a huge colour table. It doesn't add to the 400 MB above: a progressive CMYK JPEG with such a profile peaked no higher than one without.
- TwelveMonkeys also keeps the last 16 profiles: about 60 MB of native memory with 1 MB profiles (250 MB with 4 MB ones).
- **The heap stays at 512 MB or more. The container limit goes from at least 1 GB to at least 1.5 GB:** in a bare JVM with a full heap, a progressive CMYK JPEG reached 0.98 GB and a costly profile 1.07 GB, before Spring and the cached profiles.
- **Lossless WebP is not bounded yet.** The size of the decoder's tables depends on the file's content, not on its pixels, so the 200 MB is not a worst case. No rule above catches it. It needs its own decision **before PIXO-123 exposes the endpoint**.

## Consequences

- **Easier:** one gate in front of the decoders, in one ticket. A new kind of JPEG is refused by default.
- **Easier:** photos with a cut-off or oversized profile are still accepted, and the reader never sees the bad profile.
- **Easier:** a JPEG at both limits held the decoder for about 20 seconds in our tests, not hours.
- **Harder:** we own two small parsers of untrusted bytes. They need tests for truncated, repeated and out-of-order segments, and for each rule above. Among them: a photo with a video after `EOI` (accepted), `FF D9` inside a `COM` segment followed by more than 100 scans (refused), and an `ANMF` chunk without the animation flag.
- **Accepted:** a photo whose profile is dropped can look different from the preview in the browser, most of all a CMYK one. If users notice, raising the cap is a one-line change that costs native memory.
- **Accepted:** a few damaged files that a tolerant decoder would open are refused, and so are panoramas over 65,535 pixels wide.
- **What must now be done:** the whole check, the JPEG profile included, moves into PIXO-184, which passes the checked bytes on; PIXO-185 keeps only the PNG profile rule. `compose.yaml` and `smoke.sh` move user-service to 1.5 GB. The lossless WebP decision is planned.
- post-service does the same when it is built.

## Alternatives considered

- **Refuse the photo when the profile is unusable** (the security review's proposal). Just as safe, and simpler: no bytes to change. Rejected: it turns away every CMYK photo with one of the print profiles above and photos with a cut-off profile, which ADR-0030 chose TwelveMonkeys to accept.
- **Raise the cap to 4 MB.** Right colours for all but one of the measured profiles. Rejected for now: about 190 MB more native memory kept by the profile cache, for a rare kind of profile photo.
- **Drop every profile.** The simplest rule. Rejected: many phones save photos in Display P3, and without the profile their colours come out dull.
- **Refuse only `SOF3`.** Rejected: the reader has its own reading of other markers (`TEM`), and a list of what is allowed also covers a decoder added later.
- **Stop a slow decode with a timeout.** Rejected as the only limit: a timeout doesn't stop a thread that is inside the native JPEG decoder, so the permit would stay taken.
- **Wait for a TwelveMonkeys release.** Rejected: the merged fix doesn't cover a size of 2 GB, and lossless JPEG works as designed there.
- **A bigger heap.** Rejected: a profile can declare 2 GB, so no heap we can afford is enough.
