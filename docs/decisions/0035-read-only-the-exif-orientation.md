# 0035. Read only the orientation from a photo's EXIF block

- Status: Accepted
- Date: 2026-12-24

## Context

[ADR-0030](0030-profile-photos.md) section 4, step 6 reads a photo's orientation by passing its EXIF block to metadata-extractor's `ExifReader`. That reader keeps every value of the block, not only the one we need. The question: **how do we read the orientation from an untrusted EXIF block with bounded memory?**

- **A small block can fill the heap.** An EXIF block is a list of 12-byte entries, and a large value is stored elsewhere in the block, at an offset the entry gives ([TIFF 6.0](https://www.itu.int/itudoc/itu-t/com16/tiff-fx/docs/tiff6.pdf), section 2). Nothing stops many entries from pointing at the same bytes. The library checks that each value lies inside the block, then copies it, once per entry.
- **Measured** with a JPEG of 65,518 bytes whose entries all share one value, which overlaps the entries themselves: with `-Xmx512m`, the exact call of step 6 ends in an `OutOfMemoryError`. With a larger heap, the result keeps about 1,500 MB. One JPEG has room for about 160 such blocks, and a PNG or WebP block can be as big as the file.
- **No release fixes it.** 2.22.0 is the [newest one](https://github.com/drewnoakes/metadata-extractor/releases), and the code that copies the values is the same on the library's main branch. Reading only chosen tags is an [open request](https://github.com/drewnoakes/metadata-extractor/issues/168).
- **The readers that find the block are fine.** `JpegSegmentReader` and `PngChunkReader` copy only the segments or chunks we ask for, each once. When they read from a byte array, they check the length against the file first. The worst 10 MB files we built hold only empty `APP1` segments or empty `eXIf` chunks (a few small objects for each). They need a heap of about 96 MB for the JPEG and 112 MB for the PNG, the file included.

Everything was checked on 2026-12-24 with metadata-extractor 2.22.0 and JDK 25.0.5.

## Decision

This amends ADR-0030 section 4, step 6. The crop check at the end of step 6 stays, and so do the other steps.

**Keep metadata-extractor's `TiffReader`, but give it our own handler, which takes the orientation and copies no other value.** `ExifReader` is not used on uploaded photos.

1. **Find the block** in the bytes that passed the structure check ([ADR-0032](0032-photo-checks-before-decoding.md)). Only the first EXIF block counts:
   - JPEG: `JpegSegmentReader`, asked for `APP1` only; the first segment that starts with `Exif\0\0`;
   - PNG: `PngChunkReader`, asked for `eXIf` only; the first chunk;
   - WebP: the first RIFF `EXIF` chunk, found by our own chunk walk.

   **The TIFF data starts after `Exif\0\0` when the block begins with it.** A JPEG block always does, and some WebP blocks do too (metadata-extractor's own WebP reader [skips it](https://github.com/drewnoakes/metadata-extractor/blob/2.22.0/Source/com/drew/metadata/webp/WebpRiffHandler.java)). Offsets inside the block count from there.

   Both library readers get the file as a byte array (`SequentialByteArrayReader`), never as a stream: the stream reader [allocates the declared length](https://github.com/drewnoakes/metadata-extractor/issues/756) before it reads.

2. **Read the first directory only.** The handler enters no sub-directory (EXIF, GPS, maker notes) and follows no link to a next directory (the thumbnail).
3. **Take tag 0x0112 only**, when its value is 2 bytes long and from 1 to 8. The handler answers "handled" for every entry (`customProcessTag` returns `true`), so the library never copies a value. It also drops the library's warnings and errors, which would otherwise be kept, one for each broken entry.
4. **Anything else means 1:** no block, no tag, another value, or a block that can't be read. The photo is not refused for it.

metadata-extractor's whole-file readers stay forbidden, as in ADR-0030.

**post-service follows the same rule** when it is built, with its own copy of the handler (no shared code library).

## Consequences

- **Easier:** memory no longer depends on what the entries say. The JPEG above is read with a 32 MB heap. A WebP with a 10 MB block of 524,000 entries takes under 0.3 seconds with a 48 MB heap.
- **Easier:** the memory budget of ADR-0032 doesn't change. The blocks are read before decoding, and not kept.
- **Same result on normal photos:** the handler and `ExifReader` agreed on all 39 JPEGs we compared: metadata-extractor's test files and a [public set](https://github.com/recurser/exif-orientation-examples) with every orientation.
- **Harder:** we own a small class that extends the library's `ExifTiffHandler`, and a new version could add a path that copies values again. So a unit test reads a hostile JPEG like the one above under the 512 MB heap. It must fail with plain `ExifReader`, and it runs on every Dependabot update.
- **Accepted:** the handler sees an entry's length but not its type, so two single bytes are read as one short number. The worst outcome is a wrongly turned photo for the person who made the file.
- **What must now be done:** PIXO-198 builds this rule, with tests for all three formats, a WebP block with and without `Exif\0\0`, a missing block, a broken block and the hostile one.

## Alternatives considered

- **Keep `ExifReader`, and limit the size of the block.** The smallest change. Rejected: blocks in the library's own test photos go up to 32 KB, and a hostile block of that size still costs about 400 MB of heap. A lower limit would leave good photos lying on their side.
- **Keep `ExifReader`, and raise the heap.** Rejected: one segment needs about 1,500 MB, and a file can hold many.
- **Write the TIFF parser ourselves.** Only the header, one directory and one tag: a few dozen lines, and nothing to inherit from the library. A close second. Rejected: byte order, offsets and lengths of untrusted data are where such parsers go wrong, and the library's reader already checks them. If a library update breaks the handler, this is the fallback.
- **Wait for a fix in the library.** Rejected: we know of none planned, and the endpoint (PIXO-123) needs this now.
- **Ignore the orientation.** Rejected: many phone photos would come out turned (story PIXO-109, AC8).

We found no standard for reading one tag safely. The [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) covers untrusted files in general; parsing only what we need is our way to apply it here.
