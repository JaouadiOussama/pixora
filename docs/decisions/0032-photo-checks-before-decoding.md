# 0032. Drop unusable colour profiles and refuse lossless JPEGs before a photo is decoded

- Status: Accepted
- Date: 2026-12-23

## Context

[ADR-0030](0030-profile-photos.md) section 4 bounds the memory of photo processing with a 50-megapixel cap and one permit. The security review of the image libraries ([pixora-user-service#28](https://github.com/JaouadiOussama/pixora-user-service/pull/28#issuecomment-7999111192)) found two kinds of tiny file that pass both limits and still end in an `OutOfMemoryError`. The question: **what do we check before a decoder gets the file, and what does the memory budget really cover?**

Measured on 2026-12-23 with TwelveMonkeys 3.15.3 (still the [newest release](https://github.com/haraldk/TwelveMonkeys/releases)), JDK 25.0.5 and `-Xmx512m`:

- **ICC profile.** TwelveMonkeys allocates the size written inside the profile without comparing it to the data. A 246-byte WebP fails in `getWidth()` and a 360-byte JPEG in `read()`. The [upstream fix](https://github.com/haraldk/TwelveMonkeys/pull/1439) isn't released and still accepts sizes up to 2 GB.
- **Lossless JPEG** (`SOF3`). The whole image is decoded with 4 bytes per colour component: about 600 MB at 50 megapixels.
- **Broken profiles exist in real photos.** For a JPEG, TwelveMonkeys ignores a cut-off profile and decodes the photo ("Broken tools store truncated ICC profiles", says its source). For a WebP, it fails. libjpeg-turbo also warns and carries on without a profile when its chunks are inconsistent ([`jdicc.c`](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/jdicc.c)).
- **Real print profiles are over 1 MB.** All 18 CMYK profiles we downloaded are: the [ECI](https://www.eci.org/doku.php?id=en:downloads) offset profiles are 1.5 to 2.2 MB (ISO Coated v2 1.8 MB, PSO Coated v3 2.2 MB), and in the [ICC registry](https://registry.color.org/profile-registry/) GRACoL 2006 and SWOP 2006 are 2.7 MB and a FOGRA39 one 8.7 MB. RGB profiles are far smaller (sRGB is 7 kB in the JDK).
- **PNG is safe here.** The JDK's reader keeps the `iCCP` chunk compressed and never applies it. A PNG with a profile that inflates to 200 MB, and PNGs whose chunks declare 2 GB, did not exhaust the heap.
- **A progressive JPEG needs more native memory than ADR-0030 says:** at 49 megapixels about 145 MB with 4:2:0 colour, 290 MB with 4:4:4 and 385 MB with four full-size components (CMYK).

## Decision

This amends ADR-0030 section 4. Its other steps stay as they are.

### 1. A structure check, between steps 4 and 5

It runs on the bytes in memory, once the format is known and **before any Image I/O reader gets them**. It covers both JPEG and WebP, so everything after it can trust the file's structure.

- **JPEG:** walk the segments from the start to the first `SOS`.
  - Every frame header must be `SOF0`, `SOF1` or `SOF2` (baseline, extended, progressive: [ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf), table B.1). **Any other one, `SOF3` included, is refused** as `PHOTO_UNSUPPORTED`. The JDK can't decode the others anyway.
  - A walk that fails (no marker where one must be, an unknown marker, a length past the end) is refused the same way. Otherwise TwelveMonkeys, which skips over such bytes, could find a segment that the check missed.
  - An unusable ICC profile (below) is dropped: all `APP2` `ICC_PROFILE` segments are left out of the bytes passed on.
- **WebP:** if the `VP8X` header has its ICC flag set, check the first `ICCP` chunk. If the profile is unusable, clear the flag: the reader then skips the chunk.
- **PNG:** nothing here. The rule below applies in step 8, where our own code inflates `iCCP`.

### 2. An unusable profile is dropped, not refused

A profile is usable when all of these hold:

- its declared size is at least 128 bytes (the ICC header), at most **1 MB**, and not larger than the data that is really there. For a JPEG, that data is the chunks 1 to n, each present exactly once with the same count; for a PNG, it is at most 1 MB of inflated data;
- `ICC_Profile.getInstance` accepts it, given exactly the declared number of bytes.

Otherwise the photo is processed **as if it had no profile**: sRGB for RGB images (what the [WebP specification](https://developers.google.com/speed/webp/docs/riff_container) asks for when there is none), and TwelveMonkeys' built-in conversion for CMYK. So a CMYK photo with a large print profile is accepted, with approximate colours.

### 3. The memory budget, corrected

One photo at a time, at the 50-megapixel cap:

| Format                        | Heap                                                             | Native memory                                                        |
| ----------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| JPEG (`SOF0`, `SOF1`, `SOF2`) | The file and the decoded crop: tens of MB                        | Up to **400 MB** (4 components × 2 bytes × 50 MP) with several scans |
| PNG                           | The file and the decoded crop: tens of MB                        | Little                                                               |
| WebP, lossless or with alpha  | About **200 MB** (50 MP × 4 bytes) **plus the decoder's tables** | Little                                                               |
| WebP, lossy without alpha     | Less than lossless (read from the source, not measured)          | Little                                                               |

- TwelveMonkeys also keeps the last 16 profiles: about 60 MB of native memory with 1 MB profiles (250 MB with 4 MB ones).
- **The heap stays at 512 MB or more. The container limit goes from at least 1 GB to at least 1.5 GB:** a full heap and one progressive CMYK JPEG reached 977 MB in a bare JVM, before Spring and the cached profiles.
- **Lossless WebP is not bounded yet.** The size of the decoder's tables depends on the file's content, not on its pixels, so the 200 MB is not a worst case. Neither rule above catches it. It needs its own decision **before PIXO-123 exposes the endpoint**.

## Consequences

- **Easier:** one gate in front of the decoders, in one ticket. A new kind of JPEG is refused by default.
- **Easier:** photos with a cut-off or oversized profile are still accepted, and the reader never sees the bad profile.
- **Harder:** we own two small parsers of untrusted bytes. They need tests for truncated, repeated and out-of-order segments.
- **Accepted:** a photo whose profile is dropped can look different from the preview in the browser, most of all a CMYK one. If users notice, raising the cap is a one-line change that costs native memory.
- **Accepted:** a few damaged JPEGs that a tolerant decoder would open are refused.
- **What must now be done:** the whole check, the JPEG profile included, moves into PIXO-184, which passes the checked bytes on; PIXO-185 keeps only the PNG profile rule. `compose.yaml` and `smoke.sh` move user-service to 1.5 GB. The lossless WebP decision is planned.
- post-service does the same when it is built.

## Alternatives considered

- **Refuse the photo when the profile is unusable** (the security review's proposal). Just as safe, and simpler: no bytes to change. Rejected: it turns away every CMYK photo with one of the print profiles above and photos with a cut-off profile, which ADR-0030 chose TwelveMonkeys to accept.
- **Raise the cap to 4 MB.** Right colours for all but one of the measured profiles. Rejected for now: about 190 MB more native memory kept by the profile cache, for a rare kind of profile photo.
- **Drop every profile.** The simplest rule. Rejected: many phones save photos in Display P3, and without the profile their colours come out dull.
- **Refuse only `SOF3`.** Enough today. Rejected: a list of what is allowed also covers a decoder added later.
- **Wait for a TwelveMonkeys release.** Rejected: the merged fix doesn't cover a size of 2 GB, and lossless JPEG works as designed there.
- **A bigger heap.** Rejected: a profile can declare 2 GB, so no heap we can afford is enough.
