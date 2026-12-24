# 0033. Accept only lossy WebP without transparency in v1

- Status: Accepted
- Date: 2026-12-24

## Context

[ADR-0032](0032-photo-checks-before-decoding.md) checks a photo's structure before a decoder gets it, so that a small file can't exhaust user-service. Its section 3 left one case open: what a lossless WebP costs the decoder depends on the file's content, not on its pixels, so no rule there bounds it. The question: **which WebP files does v1 accept?**

- **A WebP stores its image in one of two ways** ([container specification](https://developers.google.com/speed/webp/docs/riff_container)): lossy (a `VP8 ` chunk) or lossless (`VP8L`). A lossy image can have its transparency in an extra `ALPH` chunk, either uncompressed or compressed **with the lossless format**. So compressed transparency goes through the same decoder as a lossless image.
- **TwelveMonkeys doesn't read uncompressed `ALPH`.** It warns "Uncompressed WebP alpha not implemented" and makes the photo opaque ([source](https://github.com/haraldk/TwelveMonkeys/blob/twelvemonkeys-3.15.3/imageio/imageio-webp/src/main/java/com/twelvemonkeys/imageio/plugins/webp/WebPImageReader.java)). A fully transparent test file came out solid red instead of white. Its `main` branch does the same.
- **Lossy WebP is bounded by its pixels.** At 49 megapixels, a 10 MB file of random noise took 3.5 seconds, and a similar one (12 MB) was decoded with a 64 MB heap.
- **The story agrees.** The Product Owner accepts that v1 refuses lossless WebP and WebP with transparency: phone and camera photos are rarely either (PIXO-109, criterion 5).

Checked on 2026-12-24 with TwelveMonkeys 3.15.3 (the [newest release](https://github.com/haraldk/TwelveMonkeys/releases)) and JDK 25.0.5.

## Decision

This amends the WebP part of ADR-0032 sections 1 and 3. Its other rules stay as they are.

### 1. The rule

**The image we decode is exactly one `VP8 ` chunk, with no `VP8L` and no `ALPH`.** Anything else is refused as `PHOTO_UNSUPPORTED`. This replaces "at most one image chunk (`VP8 ` or `VP8L`) and one `ALPH`".

It is part of the structure check, on the bytes, before any Image I/O reader gets them:

- **Where it looks:** at the chunks of the file and, when the animation flag of `VP8X` is set, at the chunks inside the first `ANMF` frame. An animated file needs its one `VP8 ` in that frame. Later frames are not opened, because we never decode them.
- **By chunk, not by flag.** The alpha flag of `VP8X` is ignored: the reader decodes an `ALPH` chunk even when the flag is not set. A file with the flag and no `ALPH` is opaque, and is accepted.
- **All `ALPH` chunks are refused**, uncompressed ones too.
- **A chunk must end inside its frame, its 8-byte header included**, or the file is refused. The same holds at the top level for the size in the RIFF header, where the check stops like the reader does. The reader follows a chunk that starts just before either end, so it could hide one that the check didn't see.
- **A file without an image chunk is refused.** The reader returns a black image for it.

### 2. The memory budget

The two WebP rows of ADR-0032 become one:

| Format | Heap                     | Native memory |
| ------ | ------------------------ | ------------- |
| WebP   | Less than 64 MB in total | Little        |

The limits don't change. The heap stays at 512 MB or more and the container at 1.5 GB or more: the JPEG and colour profile rows of ADR-0032 set the container limit. **The point that section 3 left open is closed.**

## Consequences

- **Easier:** every photo we accept now has a bounded cost, so the endpoint (PIXO-123) can be exposed.
- **Easier:** the rule needs only chunk names and lengths. We never read compressed data ourselves.
- **Harder:** some valid files are refused, mostly graphics and screenshots saved as lossless or transparent WebP. The user is told to save the photo as a JPEG and try again. PNG still works, with or without transparency.
- **Harder:** the decoder still contains the lossless code, and only our check keeps files away from it. The check needs a test for each rule above, above all `VP8L` and `ALPH` inside the first frame, `ALPH` without the alpha flag, a chunk that runs past its frame or the RIFF size, and a chunk header cut off by either.
- **What must now be done:** the check in PIXO-191 follows this rule. post-service does the same when it is built.
- **When to look again:** if users miss these files, or when photos are decoded in a separate, limited process.

## Alternatives considered

- **Accept lossless WebP, with a lower pixel cap or file size.** Rejected: neither bounds what the decoder does.
- **Accept it, with limits on its content.** Rejected: the content is compressed, so checking it means writing a good part of a decoder ourselves, for untrusted bytes.
- **Decode in a separate process with its own memory and time limits.** The strongest option, and what [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) describes for image processing: restricted formats, resource limits and sandboxing. It would allow every WebP. Rejected for v1: a second process to build, run and monitor, for a rare kind of profile photo. Restricting the formats is the part we can do now.
- **Use libwebp, the reference decoder, through a native binding.** It reads every WebP. Rejected: a memory error in native code hits the whole service, not one request, and libwebp has had a critical one ([CVE-2023-4863](https://nvd.nist.gov/vuln/detail/CVE-2023-4863)).
- **Accept uncompressed `ALPH`.** It is harmless to decode. Rejected: the reader ignores the transparency, so the photo would come out wrong, and the story would need an exception for a kind of file that is hardly used.
- **Refuse every WebP.** The simplest rule. Rejected: lossy WebP is common on the web, and its cost is bounded.
