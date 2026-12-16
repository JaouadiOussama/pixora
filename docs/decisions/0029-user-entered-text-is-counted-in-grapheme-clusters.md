# 0029. User-entered text is cleaned the same way everywhere and counted in grapheme clusters

- Status: Accepted
- Date: 2026-12-16

## Context

PIXO-108 lets a user set a display name of 1 to 50 characters and a bio of up to 150 characters, "including line breaks (an emoji counts as one character)". Captions and comments will have limits too. The app shows a counter and refuses text that is too long; the service refuses it again with a `400`. If the two count differently, the counter says "150/150" and the server answers `400`.

The question: **what is a "character" in a length limit, and how is user-entered text cleaned and checked before it is counted and stored?**

There is no single count today:

| Text                                         | Code points | Java `String.length()` (UTF-16 units) | What a person sees |
| -------------------------------------------- | ----------- | ------------------------------------- | ------------------ |
| `é` typed as `e` + U+0301 (combining accent) | 2           | 2                                     | 1                  |
| 👍🏽 (thumbs up + skin tone)                   | 2           | 4                                     | 1                  |
| 👩‍👩‍👧 (three emoji joined by U+200D)            | 5           | 8                                     | 1                  |
| 🏴󠁧󠁢󠁥󠁮󠁧󠁿 (flag of England, a tag sequence)         | 7           | 14                                    | 1                  |

- Java `String.length()`, and so Bean Validation's `@Size`, count UTF-16 units. JavaScript's `s.length` does too; `[...s].length` counts code points.
- JSON Schema `maxLength`, which our OpenAPI 3.1 contracts use, counts "characters as defined by RFC 8259", that is code points ([JSON Schema validation, 6.3.1](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.3.1)).
- Unicode defines what a person sees as one character: the **extended grapheme cluster**. "The extended grapheme clusters should be used in implementations in preference to legacy grapheme clusters" ([UAX #29](https://www.unicode.org/reports/tr29/), revision 49, Unicode 18.0.0).

Both sides can count grapheme clusters without a new library:

- **The app:** `Intl.Segmenter` with `granularity: 'grapheme'`, Baseline in all browsers since April 2024 ([MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter)).
- **The services:** `java.text.BreakIterator.getCharacterInstance()`, whose default implementation "conforms to the Unicode Consortium's Extended Grapheme Cluster breaks" since JDK 20 ([JDK-8291660](https://bugs.openjdk.org/browse/JDK-8291660); the Java 25 Javadoc). Java 25 supports Unicode 16.0 ([`Character`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/Character.html)).

I ran both on 21 strings (the four above, flags, keycaps, the rainbow flag, Hangul and Devanagari clusters, Thai, Arabic, a Unicode 16 emoji, a letter with five accents, `\r\n`), with Temurin 25.0.5.1 and Node 26.13.1 (ICU 78, Unicode 17.0): every count was the same. The same run showed that the two languages' trims differ: Java's `String.strip()` keeps U+00A0, U+2007 and U+202F (no-break spaces) and removes U+001C–U+001F; JavaScript's `trim()` removes U+FEFF and keeps U+0085. The Unicode `White_Space` property, `\p{IsWhite_Space}` in Java and `\p{White_Space}` in JavaScript, matched the same 25 code points in both.

Other forces:

- PostgreSQL can't store U+0000 in `text` ([PostgreSQL: character types](https://www.postgresql.org/docs/current/datatype-character.html)): today it would end in a `500`.
- Explicit bidirectional controls (U+202A–U+202E, U+2066–U+2069) change how text is shown, for example a name shown backwards. Unicode notes they are used for spoofing ([UTS #55](https://www.unicode.org/reports/tr55/), 1.2.3, revision 5).
- The IETF standard for nicknames, PRECIS ([RFC 8264](https://www.rfc-editor.org/rfc/rfc8264), [RFC 8266](https://www.rfc-editor.org/rfc/rfc8266)), applies NFKC, collapses inner spaces, and disallows default-ignorable and unassigned code points.
- W3C: "Implementations MUST NOT alter the normalization form of syntactic content (including user-supplied values)" ([Character Model: String Matching](https://www.w3.org/TR/charmod-norm/), 3.2.5, draft of 2026-07-16). OWASP asks for one policy "before validation, storage, and comparison", and says an allowlist "can permit broad Unicode text while limiting its length" ([Input Validation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)).

All sources checked on 2026-12-16.

## Decision

The rule applies to every field where a user types free text (display name, bio, and later captions and comments), in the app and in the service, in this order:

1. **Line breaks.** Multi-line fields normalize newlines as the WHATWG defines it: every `\r\n`, then every remaining `\r`, becomes `\n` ([Infra: normalize newlines](https://infra.spec.whatwg.org/#normalize-newlines)). A line break is stored and counted as one `\n`. Single-line fields allow no line break.
2. **Trim.** Leading and trailing Unicode `White_Space` is removed from every field: `\p{IsWhite_Space}` in a Java regex, `\p{White_Space}` with the `u` flag in TypeScript. Never `String.strip()`, `String.trim()` or JavaScript's `trim()`. Inner spaces and line breaks stay as typed.
3. **Empty means no value.** A field that is empty after trimming is removed: stored as `NULL` and omitted from responses (conventions 4.3), exactly like `null` in a merge patch.
4. **Rejected characters.** The field gets a `400` field error with code `INVALID_CHARACTERS` if it contains: a control character (general category `Cc`, which includes U+0000) other than `\n` in a multi-line field; U+2028 or U+2029; an explicit bidi embedding, override or isolate (U+202A–U+202E, U+2066–U+2069); or an unpaired surrogate. Nothing is stripped silently. Everything else is allowed, including emoji joiners (U+200D), variation selectors, the bidi marks U+200E, U+200F and U+061C, and code points unassigned in the server's Unicode version.
5. **No normalization.** Text is stored as sent, without NFC or NFKC. Grapheme counts don't depend on it (`é` and `e` + U+0301 both count 1). Anything that compares text normalizes at comparison time, for example the search index's analyzer.
6. **Length.** A field is too long, with field error code `TOO_LONG`, if it has more grapheme clusters than its limit (`Intl.Segmenter` in the app, `BreakIterator.getCharacterInstance()` in the services), or more code points than **10 × the limit**. The second check, the safety cap, bounds storage: one grapheme cluster can hold any number of accents.
7. **In the contract,** each such field has `maxLength` set to the safety cap (10 × the limit, in code points), and its `description` gives the real limit in characters and links this ADR. `minLength` isn't used: an empty value means "remove" (step 3).
8. **In the app,** the counter and the client-side check use the text as it will be sent, after steps 1 and 2. The app sends the cleaned text; the service cleans it again and its answer wins.
9. **In the services,** one helper per service has a `clean` step (steps 1 to 3) that returns the cleaned text, and a `check` step (steps 4 to 6) that runs on it. The service cleans the request value first (for example in the request record's compact constructor), validates the cleaned value with a custom Bean Validation constraint instead of `@Size`, and stores that same cleaned value.
10. **In the database,** the column is `text` with a `CHECK` that holds the invariant the service already enforces: no empty string, and at most the safety cap in code points (`CONSTRAINT profile_bio_length_check CHECK (char_length(bio) BETWEEN 1 AND 1500)`; PostgreSQL's `char_length` counts code points in UTF-8, and a `NULL` passes). The constraint is named `<table>_<column>_length_check`. On a new column it goes in the `ADD COLUMN` statement; on a column that already holds data it is added `NOT VALID`, then checked with `VALIDATE CONSTRAINT` in a later migration, so the full-table scan doesn't block writes. PostgreSQL can't count grapheme clusters, so the real limit stays in the service.

Both sides test the same cases:

| Input                                   | Field       | Result                                   |
| --------------------------------------- | ----------- | ---------------------------------------- |
| `Sara`                                  | single-line | 4                                        |
| `␠␠Sara␠` (U+0020, U+00A0)              | single-line | `Sara`, 4                                |
| `é` (U+00E9) / `e` + U+0301             | single-line | 1 / 1, stored as sent                    |
| 👍🏽 / 👩‍👩‍👧 / 🇫🇷 / 🏴󠁧󠁢󠁥󠁮󠁧󠁿 / 1️⃣                  | single-line | 1 each                                   |
| `क्षि` (U+0915 U+094D U+0937 U+093F)    | single-line | 1                                        |
| `a\r\nb`                                | multi-line  | `a\nb`, 3                                |
| `a\nb`                                  | single-line | `INVALID_CHARACTERS`                     |
| `Sara` + U+202E, or `a` + U+0000        | either      | `INVALID_CHARACTERS`                     |
| `␠\n␠`                                  | multi-line  | no value                                 |
| 51 × 👩‍👩‍👧 (255 code points)               | limit 50    | `TOO_LONG` (graphemes)                   |
| `a` + 600 × U+0301 (1 grapheme cluster) | limit 50    | `TOO_LONG` (over the 500 code-point cap) |

## Consequences

- The app's counter and the service agree on every case above, with no dependency added on either side. An emoji counts as one character, as PIXO-108 asks.
- **Residual risk:** a browser with an older Unicode version than the service may count a new sequence differently. The service's answer wins, and the form shows its error under the field (PIXO-108 AC5).
- The OpenAPI `maxLength` no longer states the limit; generated clients and request validators only enforce the cap. Readers find the limit in the field's `description`.
- A user can't paste text with bidi controls or control characters; they get an error to fix, not a silent change. A display name can still look empty (only zero-width characters) or imitate another user's; the username next to it is what identifies a user.
- The bio is trimmed too, so a bio of spaces and blank lines counts as empty (PIXO-108 AC6).
- Each service that accepts user text carries the same small helper (multi-repo, [ADR-0003](0003-microservices-and-multi-repo.md)); the shared test cases keep the copies honest.
- Changing a limit changes the contract, the service, the app and a migration for the `CHECK`. Raising a cap is a `DROP` and an `ADD` of the named constraint in one migration; lowering it needs a data check first, through the same `NOT VALID` route.
- **Follow-up:** PIXO-115 (contract) adds `TOO_LONG` and `INVALID_CHARACTERS` to the field errors and the caps (`displayName` 500, `bio` 1500); PIXO-116 and PIXO-117 implement the steps and test the cases above. The story gives no UI message for `INVALID_CHARACTERS`; the Product Owner provides it.

## Alternatives considered

- **Count code points** (JSON Schema `maxLength` as the limit, `[...s].length` in the app, `codePointCount` in Java). Simplest, and the contract would state the real limit. But 👩‍👩‍👧 counts 5 and 🏴󠁧󠁢󠁥󠁮󠁧󠁿 7, which breaks "an emoji counts as one character".
- **Count UTF-16 units** (`@Size`, `s.length`). What both languages do by default; 👍🏽 counts 4. Rejected for the same reason, and it is an artefact of an encoding, not a unit people see.
- **ICU4J in the services** (`com.ibm.icu.text.BreakIterator`). Newer Unicode data than the JDK, but a dependency of more than 10 MB of Unicode data for what the JDK already does, and no difference on the 21 cases tested.
- **`maxLength` left out of the contract.** The contract would no longer state anything wrong, but nothing would bound the size of a request field. A cap above the real limit is never wrong, only loose.
- **PRECIS (RFC 8264 FreeformClass, RFC 8266 Nickname profile).** The IETF standard for this problem, but it disallows U+200D in emoji (CONTEXTJ), variation selectors and tag characters (default-ignorable) and unassigned code points, so most emoji and every emoji newer than the server's Unicode version would be refused. Its NFKC and space collapsing also contradict "saved as typed".
- **NFC before counting and storing.** Common for comparison and search, but it changes what the user sent (against W3C charmod-norm) and makes no difference to a grapheme count.
- **Strip rejected characters instead of refusing them.** The user sees no error, but the stored text differs from what they typed and from what the app counted.
- **Allow bidi controls and rely on isolation in the app** (`<bdi>`, `dir="auto"`), as UTS #55 recommends for source code. Isolation stops a name from scrambling the text around it but not from showing itself backwards; right-to-left names need no explicit controls. The app still shows user text isolated.
- **No database `CHECK`.** One less thing to migrate when a limit changes, but a bug or a manual fix could store an empty string or an oversized value that the API then returns.
