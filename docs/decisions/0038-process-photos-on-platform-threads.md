# 0038. Process photos on platform threads, not on virtual threads

- Status: Accepted
- Date: 2026-12-27

## Context

[ADR-0030](0030-profile-photos.md) section 4 processes a photo "on a virtual thread", and gives up after 60 seconds. The reviews of that code in user-service ([security](https://github.com/JaouadiOussama/pixora-user-service/pull/41#issuecomment-8106803482), [code](https://github.com/JaouadiOussama/pixora-user-service/pull/41#issuecomment-8106866149)) found that on one CPU, one slow photo stops the whole service. The question: **which kind of thread does the photo work run on, so that a slow photo can't stall the others and the time limit always fires?**

**Why it happens.** Java runs virtual threads on a few carrier threads, by default as many as there are processors ([`Thread`, JDK 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/Thread.html)). A virtual thread leaves its carrier when it blocks, and decoding doesn't block. So a photo keeps its carrier until it is done. When every carrier has a photo, no other request runs, and neither does the caller that should give up.

**Measured** on 2026-12-27 with JDK 25.0.5.1, the process pinned to the CPUs shown. The work is a 10 s busy loop and the caller's limit is 3 s. "Other requests" are new virtual threads, one about every 5 ms; the wait is until they start.

| CPUs | Photos at once | Work runs on     | Callers give up after | Longest wait of other requests |
| ---- | -------------- | ---------------- | --------------------- | ------------------------------ |
| 1    | 1              | Virtual thread   | Never: 10 s, the end  | 10 s                           |
| 1    | 1              | Platform thread  | 3.0 s                 | 14 ms                          |
| 2    | 1              | Virtual thread   | 3.0 s                 | 3 ms                           |
| 2    | 2              | Virtual threads  | 10 s                  | 10 s                           |
| 2    | 2              | Platform threads | 3.0 s                 | 8 ms                           |
| 4    | 4              | Virtual threads  | 10 s                  | 10 s                           |
| 4    | 4              | Platform threads | 3.0 s                 | 9 ms                           |

- **A real photo does the same.** On one CPU, the JDK's reader took 3 to 5 seconds for a progressive JPEG of about 50 megapixels. On a virtual thread, the other requests waited all that time, and a limit of 0.3 s didn't fire. On a platform thread it fired on time, and they waited at most 12 ms.
- **A container limited to one CPU** (`docker run --cpus=1`) does the same too: 10 s on a virtual thread, 40 ms on a platform thread.
- **More CPUs don't fix it for post-service**, which may process several photos at once: it stalls as soon as there are as many photos as CPUs.

Compose sets no CPU limit today, so this shows only on a small machine or container.

## Decision

This replaces "on a virtual thread" in ADR-0030 section 4. The permit, the 2 s wait, the 60 s limit and the memory budget don't change.

1. **The work done with a decoding permit runs on a platform thread**, never on a virtual one. That is everything from reading the file to storing the result.
2. **The request stays on its virtual thread.** It takes the permit, starts the work, and waits for the result up to its time limit.
3. **A thread starts only once its permit is held, and the permit is free again only when the work has ended.** So there are never more of these threads than permits.
4. **The threads are daemon threads**, as virtual threads always are, so work that nobody waits for can't keep the service from stopping. They have a name (`photo-processing`), so they are easy to find in a thread dump.
5. **post-service follows the same rules** when it is built: one platform thread per photo being processed, within its permits. The memory still sets how many permits it has.

This is what the JDK's documentation advises: virtual threads "aren't intended for long-running CPU-intensive operations" ([Oracle, Virtual Threads, JDK 25](https://docs.oracle.com/en/java/javase/25/core/virtual-threads.html)). It also helps with [OWASP ASVS 5.0](https://github.com/OWASP/ASVS/tree/v5.0.0/5.0/en) requirement 15.2.2, which the security review names: stay available when a feature is slow or heavy.

## Consequences

- **Easier:** the operating system shares the CPU between platform threads, so other requests keep running and the time limit fires, whatever the number of CPUs.
- **Easier:** there is no rule about the machine to remember when we deploy.
- **Harder:** a second kind of thread in services that otherwise use virtual threads. The code needs a comment that says why, or someone will "fix" it back.
- **Accepted:** a slow photo still uses CPU. On one CPU the other requests share it with the photo, so they are slower, but they are answered.
- **Accepted:** giving up doesn't stop the work, because native decoding can't be interrupted. The permit stays taken until the work ends, and other saves get `503` meanwhile, as before.
- **Accepted:** a platform thread costs more memory than a virtual one. With one thread per permit, that is small next to the photo itself.
- **What must now be done:** PIXO-123 starts the work in `PhotoProcessing` on a named daemon platform thread, with a test that the work doesn't run on a virtual thread. post-service's plan includes the same rule.

## Alternatives considered

- **Keep virtual threads, and require at least two CPUs for user-service.** No code change, and enough for one permit. Rejected: nothing in the code enforces it, a small container breaks it silently, and it doesn't hold for post-service: every permit needs a CPU, plus one.
- **Keep virtual threads, and add carriers** (`jdk.virtualThreadScheduler.parallelism=2`). It works for one photo: on one CPU the caller gave up after 3.0 s and the others waited 5 ms. Rejected: it is a setting of the whole JVM, described only for the JDK's own implementation, and it has to stay above the number of permits. If someone forgets it, the stall is back.
- **Call `Thread.yield()` during the work.** Rejected: the time is spent inside the decoders, which we don't control.
- **A fixed pool of platform threads**, as large as the number of permits. Just as safe, and common for CPU-heavy work. Not needed: the permits already limit the threads, and starting one costs very little next to decoding a photo.
- **Process photos outside the request** (a queue or a separate worker). Rejected for now: [media.md](../media.md#4-rules) keeps it for when processing gets too slow. The worker would still need this rule if it served requests too.
