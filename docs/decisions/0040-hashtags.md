# 0040. Hashtags: one regex finds them, NFKC_Casefold compares them, and nothing extra is stored

- Status: Accepted
- Date: 2026-12-31

## Context

PIXO-238 adds a caption to a post, and its hashtags stand out. Its criterion 6 says what a hashtag is: a `#` followed directly by letters of any language (accents included), digits or underscores, with at least one letter. The `#` must not come directly after a letter, a digit or an underscore. Search will later list the posts of a hashtag, including posts shared before search exists.

The question: **what exactly is a hashtag, when are two the same, and who finds them in a caption?** If the app and the services answer differently, a hashtag stands out on the page but search doesn't find it.

What the words leave open:

- **Marks aren't letters in Unicode.** An accent typed as its own code point (`e` + U+0301) and the vowel signs of Hindi, Thai or Arabic are in the categories `Mn` and `Mc`. With letters only, `#हिन्दी` would stop after `ह`.
- **Invisible characters.** Persian and some Indian languages use joiners (U+200C, U+200D) inside words. Emoji use U+FE0F, which is also an `Mn` mark: the keycap emoji `#️⃣` is `#` + U+FE0F + U+20E3.
- **Case and spelling.** `é` can be one code point or two, and `ß` in capitals is `SS`. Text is stored as typed, so the comparison has to handle this ([ADR-0029](0029-user-entered-text-is-counted-in-grapheme-clusters.md), step 5).

There is a standard: [UAX #31](https://www.unicode.org/reports/tr31/#hashtag_identifiers), section 6 (revision 45, Unicode 18.0.0). It builds a hashtag from `XID_Continue` (letters, marks, digits, joiners), doesn't start one just after such a character, lets a product declare its own profile, and says: "Comparison and matching should be done after converting to NFKC_CF format". X's open-source [twitter-text](https://github.com/twitter/twitter-text/tree/master/js/src/regexp) also asks for a letter, refuses `#️⃣`, and allows a hashtag just after U+FE0F.

All sources checked on 2026-12-31.

## Decision

### 1. The rule

A hashtag follows UAX #31 (R8-2) with a profile that keeps to criterion 6:

| Part                    | Characters                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Letter**              | `\p{L}`, and `\p{Nl}` (letter numbers: `〇`, `Ⅷ`). At least one is needed. The invisible Hangul fillers (U+115F, U+1160, U+3164, U+FFA0) don't count as that one. |
| **Digit**               | `\p{Nd}`: the decimal digits of every script (`7`, `٧`, `७`). Not `²` or `½`. A digit or letter that is part of a keycap emoji (`1️⃣`) belongs to the emoji.       |
| **Underscore**          | `_` (U+005F) only                                                                                                                                                 |
| **Inside a word**       | Marks (`\p{Mn}`, `\p{Mc}`) and the joiners U+200C and U+200D. They can't come first.                                                                              |
| **Just before the `#`** | None of the characters above, except the emoji selectors U+FE0E and U+FE0F: `❤️#love` has a hashtag.                                                              |
| **The sign**            | `#` (U+0023) only                                                                                                                                                 |

Everything else ends the hashtag. This regex is the rule, and the same text works in TypeScript and Java:

```text
(?:(?<=[\uFE0E\uFE0F])|(?<![\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}_\u200C\u200D]{1,2}))#(?![\p{Mn}\p{Mc}\u200C\u200D])[\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}_\u200C\u200D]*(?![\u115F\u1160\u3164\uFFA0])[\p{L}\p{Nl}][\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}_\u200C\u200D]*(?!\uFE0F?\u20E3)
```

- **TypeScript:** flags `g` and `u`. **Java:** `Pattern.compile` with no flag, and `Matcher.find()`. Each match is one hashtag, with its `#`.
- **Keep the `{1,2}`.** It looks useless, but without it Java 25 goes back only one UTF-16 unit, misses a letter outside the basic plane, and finds a hashtag in `𠮷#food`.
- It runs on the caption as stored: cleaned, not normalized.

### 2. When two hashtags are the same

Two hashtags are the same when their **keys** are equal. The key is the text after the `#`, converted with Unicode's **`toNFKC_Casefold`**. That one operation ignores case, joins `e` + U+0301 into `é`, turns full-width letters into normal ones, and removes invisible characters. It doesn't depend on a language. A hashtag written twice in a caption counts once for that post.

Only search compares hashtags, so only search-service computes keys. `toLowerCase()` is not a replacement: it gives another key than the standard for 4,159 of the 144,512 characters a hashtag can contain in Unicode 16, and still for 522 after NFKC. Elasticsearch has the real operation: the `icu_normalizer` character filter, whose default is `nfkc_cf`, in the official [`analysis-icu` plugin](https://www.elastic.co/docs/reference/elasticsearch/plugins/analysis-icu-normalization-charfilter). A `keyword` field whose [normalizer](https://www.elastic.co/docs/reference/elasticsearch/mapping-reference/normalizer) uses it converts both the indexed hashtags and the searched one.

### 3. Who finds them, and when

- **Now, the app.** The API returns only the caption. The app finds the hashtags to show them, as text and never as HTML. post-service stores nothing extra and the contract has no `hashtags` field.
- **With the search story, post-service too.** It runs the same rule on the stored caption when it writes `PostCreated`, and in the paged export that loads older posts ([search.md section 5](../search.md#5-rebuilding-an-index)). A caption can't be edited after sharing, so finding them later gives the same result. Both send the hashtags as typed, and search-service never parses a caption.

### 4. Test cases

The app tests the first table, and post-service will too. `<U+0301>` stands for that one code point.

| In the caption             | Hashtags                      | Why                                  |
| -------------------------- | ----------------------------- | ------------------------------------ |
| `Sunset in #Paris!`        | `#Paris`                      | criterion 6                          |
| `#été #東京 #trip_2026`    | `#été`, `#東京`, `#trip_2026` | criterion 6                          |
| `#street-food`             | `#street`                     | criterion 6                          |
| `(#food),#travel`          | `#food`, `#travel`            | criterion 6                          |
| `#food#travel`             | `#food`                       | criterion 6                          |
| `We are #1 in #2026`       | none                          | criterion 6                          |
| `C# and mail#home`         | none                          | criterion 6                          |
| `# food`                   | none                          | criterion 6                          |
| `#e<U+0301>te<U+0301>`     | `#e<U+0301>te<U+0301>`        | accents typed apart                  |
| `cafe<U+0301>#home`        | none                          | the accent belongs to a letter       |
| `#हिन्दी #ภาษาไทย`         | `#हिन्दी`, `#ภาษาไทย`         | vowel signs                          |
| `#می<U+200C>خواهم`         | `#می<U+200C>خواهم`            | a joiner inside a word               |
| `#<U+FE0F><U+20E3>`        | none                          | the keycap emoji                     |
| `#<U+FE0F><U+20E3>food`    | none                          | the `#` belongs to the emoji         |
| `##food`                   | `#food`                       | `#` isn't a letter, digit or `_`     |
| `❤<U+FE0F>#love`           | `#love`                       | an emoji before the `#`              |
| `#food❤<U+FE0F>`           | `#food`                       | an emoji ends it                     |
| `#top1<U+FE0F><U+20E3>`    | `#top`                        | the `1` belongs to the emoji         |
| `#٢٠٢٦`                    | none                          | digits only, in another script       |
| `#रेल२०२६`                 | `#रेल२०२६`                    | letters and digits of another script |
| `#x²`                      | `#x`                          | `²` isn't a decimal digit            |
| `#二〇二六`                | `#二〇二六`                   | `〇` is a letter number              |
| `#___`                     | none                          | no letter                            |
| `#<U+3164>`                | none                          | only an invisible filler             |
| `𠮷#food`                  | none                          | a letter outside the basic plane     |
| `https://example.com/#top` | `#top`                        | `/` isn't a letter, digit or `_`     |

search-service will test the second one:

| Hashtags                               | Same? |
| -------------------------------------- | ----- |
| `#Paris`, `#paris`, `#PARIS`           | yes   |
| `#été`, `#e<U+0301>te<U+0301>`, `#ÉTÉ` | yes   |
| `#Straße`, `#STRASSE`                  | yes   |
| `#Ｐａｒｉｓ`, `#paris`                | yes   |
| `#می<U+200C>خواهم`, `#میخواهم`         | yes   |
| `#été`, `#ete`                         | no    |
| `#İstanbul`, `#istanbul`               | no    |
| `#trip_2026`, `#trip2026`              | no    |

I ran the regex on both sides, with Node 26.13.1 (Unicode 17) and Temurin 25.0.5.1 (Unicode 16): the first table, 300,000 random strings, and every code point placed before, inside and at the start of a hashtag. The results differ only for characters added after Unicode 16. On the longest captions we accept (22,000 code points), built to be slow, it took at most 81 ms in Node and 22 ms in Java. I checked the second table with ICU4J 79.1.

## Consequences

- The app and post-service share one line and one table, with no new dependency. Changing the rule later needs no migration: change the regex on both sides, then rebuild the index.
- Two copies of the regex exist, in two repositories. The shared table keeps them equal.
- **Residual risk:** a letter newer than the service's Unicode version can stand out in the app and be missed by search, until Java is updated.
- **Some words are cut.** `#col·lecció` gives `#col` and `#rock'n'roll` gives `#rock`, because criterion 6 stops at any other character. A web address ending in `/#top` shows `#top` as a hashtag.
- **Accents and Turkish letters matter.** `#été` and `#ete` have different pages, and so do `#İstanbul` and `#istanbul`. Suggestions in the search story can bring them closer.
- **For the search story:** the Elasticsearch image needs the `analysis-icu` plugin, in the same version as Elasticsearch. Counts and suggestions read from the index give keys (`strasse`), not what people typed (`#Straße`), so that story chooses the spelling to show.
- **Very long hashtags can't be searched.** Lucene refuses a term over 32,766 bytes, and then the whole post isn't indexed. So the field needs [`ignore_above`](https://www.elastic.co/docs/reference/elasticsearch/mapping-reference/ignore-above) of **at most 992**: longer hashtags are left out of the index, but still stand out in the app. The usual 8,191 is too high, because Elasticsearch checks the length before it computes the key, and a key can be much longer than the text. The worst character, `ﷺ` (U+FDFA), becomes 33 bytes, and 32,766 / 33 is 992.
- **Follow-up:** PIXO-271 implements the regex and the first table in the app. PIXO-268 adds no `hashtags` field. No new ticket is needed in post-service now.

## Alternatives considered

- **UAX #31's default hashtag (R8-1), unchanged.** The plain standard, but it also accepts emoji, `-` and `+`, and doesn't ask for a letter: `#1` and `#street-food` would be whole hashtags, against criterion 6. It also accepts the full-width `＃` of Japanese keyboards, which the story doesn't mention. Adding `＃` later is one character in the regex.
- **`\p{XID_Continue}` in the regex.** Shorter, and the standard's own property. But Java's regex doesn't have it, and it adds `·` and other connectors that criterion 6 excludes.
- **The twitter-text library.** Proven on a huge scale, but it adds a dependency on both sides, its own lists of characters, and rules that differ from criterion 6 (`·` and `・` are allowed inside).
- **Lower case only** (`toLowerCase()`, or Elasticsearch's `lowercase` filter). No plugin, but `#Straße` and `#STRASSE`, or a Persian word with and without its joiner, become different hashtags.
- **ICU4J in search-service to compute the keys.** The same result as the plugin, but a 15 MB library, and every query must remember to call it. With the normalizer, the index does it. It stays the fallback if the plugin can't be used.
- **post-service finds the hashtags on sharing and stores them.** Search would read them ready-made. But nothing reads them before search exists, and a change of the rule would need a migration of every post.
- **The API returns the hashtags with their positions.** Only one implementation of the rule. But positions need a shared unit (JavaScript counts UTF-16 units, PostgreSQL code points), and every post would carry data the app can find in one line.
- **search-service parses the captions.** The event would carry the whole caption to a service that needs only the hashtags, and the rule would live in a third repository.
