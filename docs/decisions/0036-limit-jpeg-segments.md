# 0036. Limit a JPEG's table segments, and its APP1 and APP2 segments

- Status: Accepted
- Date: 2026-12-25

## Context

[ADR-0032](0032-photo-checks-before-decoding.md) section 1 checks a JPEG's structure before a decoder gets the file. It limits the scans, but not the segments. Two reviews of the check found small files that pass it and still do harm. The question: **which kinds of segment need a limit, and how many may a JPEG have?**

Everything was measured on 2026-12-25 with TwelveMonkeys 3.15.3, JDK 25.0.5 and `-Xmx512m`, on a tiny photo with segments added.

**Tables fill the heap** ([security review](https://github.com/JaouadiOussama/pixora-user-service/pull/34#issuecomment-8044170368)). To find the image's size, TwelveMonkeys turns every segment before the first `SOS` (the start of a scan) into an object. The object for a `DHT` (Huffman table) or `DQT` (quantization table) always has room for all the tables of its kind, even when the segment is empty.

| Segments before the first `SOS` | Heap for each | Accepted              | `OutOfMemoryError`  |
| ------------------------------- | ------------- | --------------------- | ------------------- |
| Empty `DHT`                     | About 55 KB   | 9,250 (40 KB file)    | 10,000 (43 KB file) |
| Empty `DQT`                     | About 1.2 KB  | 375,000 (1.5 MB file) | 750,000 (3 MB file) |

After the first `SOS` the reader makes no such objects: 2,500,000 empty `DHT` or `DQT` segments there (10 MB) were decoded, and took no more heap than the size of the file.

**`APP1` and `APP2` hold the decoder** ([code review](https://github.com/JaouadiOussama/pixora-user-service/pull/34#issuecomment-8049521884), which found it for EXIF). The JDK's native decoder keeps these two kinds in one list, and walks the whole list to add each new one ([`jdmarker.c`](https://github.com/openjdk/jdk25u/blob/master/src/java.desktop/share/native/libjavajpeg/jdmarker.c), `save_marker`). So twice as many segments take about four times as long. A timeout can't stop native code, so the one decoding permit stays taken.

| Segments                                      | 1,000        | 60,000             |
| --------------------------------------------- | ------------ | ------------------ |
| EXIF `APP1`, before the first `SOS`           | Under 0.05 s | 14 s (600 KB file) |
| `APP1` or `APP2`, empty, after the first scan | Under 0.05 s | 5 s (240 KB file)  |

- **Before the first `SOS`, only EXIF is slow,** because TwelveMonkeys removes the other `APP1` and `APP2` segments. It takes any segment that starts with `Exif` and one zero byte as EXIF.
- **After it, every `APP1` and `APP2` is slow, whatever it holds:** TwelveMonkeys passes the rest of the file on unchanged. This needs a file with several scans, such as a progressive one: with a single scan, the decoder stops before it reaches them. A 10 MB file has room for 2.6 million of them, which would take hours.

**The other kinds are cheap.** We filled a 10 MB file with the smallest `APP0`, `APP3` to `APP15`, `COM` or `DRI` segments before the first `SOS`. Each file fitted in the heap and was decoded in about 3 seconds or less. After the first scan, the ones we tried took under 0.1 seconds.

**Real photos need few segments.** A JPEG has 8 places for Huffman tables and 4 for quantization tables ([ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf), sections B.2.4.1 and B.2.4.2). A colour profile has at most 255 `APP2` chunks, because one byte holds their number. In 467 photos from three public sets ([1](https://github.com/drewnoakes/metadata-extractor-images), [2](https://github.com/ianare/exif-samples), [3](https://github.com/recurser/exif-orientation-examples)), the most we found was 4 `DHT`, 3 `DQT`, and 12 `APP1` and `APP2` together.

## Decision

This adds two rules to the JPEG part of ADR-0032 section 1. Its other rules stay as they are. A file that breaks one is refused as `PHOTO_UNSUPPORTED`.

1. **Tables:** at most 100 `DHT` segments and at most 100 `DQT` segments **before the first `SOS`**. Each kind has its own count. Later ones are not counted.
2. **`APP1` and `APP2`:** at most 1,000 of them, **both kinds together, over the whole image** (up to the `EOI` where the walk of ADR-0032 stops).

Every segment of these kinds counts, whatever it holds, even an empty one. No other kind gets a limit.

**post-service follows the same rules** when it is built.

## Consequences

- **Easier:** at both table limits, the tables take about 6 MB of heap, so the memory budget of ADR-0032 section 3 doesn't change.
- **Easier:** at the `APP1` and `APP2` limit, the segments add less than 0.1 seconds, even in a 10 MB file.
- **Easier:** the check already walks every segment, so the rules are three counters. They don't look inside a segment, so its content can't get around them.
- **Harder:** the limits follow from how two libraries work. A new decoder, or a new version of these, may need others. The tests cover our check, not the libraries' cost.
- **Accepted:** a valid JPEG over a limit is refused. We know of no camera or tool that writes one.
- **What must now be done:** PIXO-192 builds rule 1 and PIXO-198 builds rule 2. For each limit, a test shows that the last allowed segment passes and one more is refused. For rule 2, the tests also mix both kinds, put segments on both sides of the first scan, and use segments that hold no EXIF.

## Alternatives considered

- **At most 8 `DHT` and 4 `DQT`,** one for each place. Just as safe. Rejected: the standard lets a file define a table again, so it could refuse a valid photo, to save about 5 MB.
- **Refuse empty tables only.** Rejected: 10,000 segments with a real table (333 KB) also run out of memory.
- **Count only EXIF segments.** Rejected: it misses every other `APP1` and `APP2` after the first scan.
- **Count only the slow ones, at most 100:** EXIF before the first scan, and every `APP1` and `APP2` after it (the [security review](https://github.com/JaouadiOussama/pixora/pull/84#issuecomment-8049850474) of this ADR). Just as safe, and a close second. Rejected: it has to look inside the segments the way the library does. Counting them all is simpler, but then the limit must leave room for the 255 chunks of a colour profile. 1,000 does, and costs almost nothing.
- **One limit on all segments together.** The simplest rule, and a close second. Rejected: 1,000 `DHT` would take 55 MB, so the tables need their own limit anyway, and the other kinds cost little.
- **Remove the extra segments instead of refusing.** Rejected: more code that rewrites untrusted files, for photos nobody has.
- **Catch the `OutOfMemoryError`, or use a bigger heap.** Rejected: the heap is shared, so another request can fail first, and a 10 MB file of empty `DHT` would need more than 100 GB.
- **Wait for fixes in the libraries.** Rejected: [3.15.3](https://github.com/haraldk/TwelveMonkeys/releases) is the newest TwelveMonkeys, and the main branches of both projects still have the same code. libjpeg-turbo has fixed the slow list ([`jdmarker.c`](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/jdmarker.c)), but the JDK builds its own older copy. The endpoint (PIXO-123) needs this now.

We found no standard that sets these numbers. [OWASP ASVS 5.0](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x14-V5-File-Handling.md) (requirement 5.2.1) asks for the general rule: accept only files the application can process without a denial of service.
