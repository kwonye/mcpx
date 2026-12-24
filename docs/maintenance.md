# Bounded engineering routines

Use one scheduled weekly review and a short, individually verifiable queue.
Deduplicate existing Dependabot jobs. Check current main and CI, work in isolated
checkouts, do not overlap heavy builds on the signing host, and stop after one
bounded batch or if an active release, conflict, or unavailable fixture blocks
verification. Do not auto-publish or change security policy as part of a routine.

| Work | Baseline and success evidence |
| --- | --- |
| Flaky tests | Identify repeated failures in CI, reproduce in isolated state, run fixed case repeatedly; never add retries to hide failures. |
| Untrusted input | Exercise malformed or oversized local fixture configurations/protocol messages; no external service or live user data. Assert graceful rejection. |
| Dead code/simplification | Identify reachable callers and policy tests; remove only demonstrably unused paths; rerun affected checks and confirm behavior. |
| Dependencies | Inspect existing Dependabot status and tested exact head; do not compete with merge guards or auto-merge release-bearing updates. |
| CI speed/package size | Record exact check durations and artifact size before and after; no reduced coverage, skipped tests or relaxed release checks. |
| Docs | Compare commands and compatibility statements with source and fixtures; fix only verified drift. |

Report commit, baseline, result, passed/failed/skipped tests, and outstanding
risk; notify only on a meaningful finding or a required decision. A green unit
suite alone is not permission to ship.
