# 0036. Limit a JPEG's table segments before the first scan

- Status: Accepted
- Date: 2026-12-25

## Context

[ADR-0032](0032-photo-checks-before-decoding.md) section 1 checks a JPEG's structure before a decoder gets the file. It allows any number of `DHT` (Huffman table) and `DQT` (quantization table) segments. The [security review of the check](https://github.com/JaouadiOussama/pixora-user-service/pull/34#issuecomment-8044170368) found that this lets a 40 KB file fill the heap. The question: **how many table segments may a JPEG have?**

- **The cause.** To find the image's size, TwelveMonkeys turns every segment before the first `SOS` (the start of a scan) into an object. The object for a `DHT` or `DQT` always has room for all the tables of its kind, even when the segment is empty.
- **Measured** with TwelveMonkeys 3.15.3, JDK 25.0.5 and `-Xmx512m`, calling `getWidth()` on a 3 KB photo with the segments added:

  | Segments before the first `SOS` | Heap for each | Accepted              | `OutOfMemoryError`  |
  | ------------------------------- | ------------- | --------------------- | ------------------- |
  | Empty `DHT`                     | About 55 KB   | 9,250 (40 KB file)    | 10,000 (43 KB file) |
  | Empty `DQT`                     | About 1.2 KB  | 375,000 (1.5 MB file) | 750,000 (3 MB file) |

- **A segment with a real table costs the same as an empty one.** 10,000 real `DHT` segments (a 333 KB file) also run out of memory.
- **After the first `SOS` there is no problem.** The reader makes no objects there. Files with 2,500,000 empty `DHT` or `DQT` segments after the scan (10 MB) were decoded, and took no more heap than the size of the file.
- **A JPEG needs very few.** It has 8 places for Huffman tables and 4 for quantization tables ([ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf), sections B.2.4.1 and B.2.4.2), and one segment can fill several. In 462 photos from three public sets ([1](https://github.com/drewnoakes/metadata-extractor-images), [2](https://github.com/ianare/exif-samples), [3](https://github.com/recurser/exif-orientation-examples)), the most we found before the first scan was 4 `DHT` and 3 `DQT`.
- **No release fixes it.** 3.15.3 is the [newest one](https://github.com/haraldk/TwelveMonkeys/releases), and the two classes allocate the same tables on the library's main branch.

Everything was checked on 2026-12-25.

## Decision

This adds one rule to the JPEG part of ADR-0032 section 1. Its other rules stay as they are.

**Before the first `SOS`, a JPEG may have at most 100 `DHT` segments and at most 100 `DQT` segments.** Each kind has its own count, and empty segments count too. A file with more is refused as `PHOTO_UNSUPPORTED`.

Segments after the first `SOS` are not counted.

**post-service follows the same rule** when it is built.

## Consequences

- **Easier:** at both limits, the tables take about 6 MB of heap. A small photo with 100 real segments of each kind is decoded with a 16 MB heap. The memory budget of ADR-0032 section 3 (tens of MB for a JPEG) doesn't change.
- **Easier:** the check already walks these segments, so the rule is two counters.
- **The other segments need no limit.** With the tables near their limits, we filled the rest of a 10 MB file with the smallest `APPn`, `COM` or `DRI` segments. It was decoded with a 512 MB heap.
- **Harder:** the limit follows from how one library works. A new decoder, or a new version of this one, may need another. The tests below run on every Dependabot update, but they only cover the check, not the library's memory use.
- **Accepted:** a valid JPEG with more than 100 such segments before its first scan is refused. We know of no camera or tool that writes one.
- **What must now be done:** PIXO-192 builds the rule. Its tests: 100 segments pass and 101 are refused, for each kind, and a file with 10,000 empty `DHT` is refused.

## Alternatives considered

- **At most 8 `DHT` and 4 `DQT`,** one for each place. Just as safe. Rejected: the standard lets a file define a table again, so a stricter limit could refuse a valid photo, to save only about 5 MB.
- **Refuse empty segments.** Rejected: segments with real tables cost the same.
- **Count over the whole file.** Rejected: tables after the first scan cost nothing, and a progressive JPEG normally has new ones before many of its scans.
- **Catch the `OutOfMemoryError`.** Rejected: the heap is shared, so another request can fail first.
- **A bigger heap.** Rejected: a 10 MB file has room for 2.6 million empty `DHT` segments, which would need more than 100 GB.
- **Wait for a fix in the library.** Rejected: we know of none planned, and the endpoint (PIXO-123) needs this now.

We found no standard that sets this number. [OWASP ASVS 5.0](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x14-V5-File-Handling.md) (requirement 5.2.1) asks for the general rule: accept only files the application can process without a denial of service.
