---
name: review
description: Independently review MCPX changes for correctness, security, portability, test gaps and release implications.
---
Review the exact diff and source, not the implementing agent's summary. Trace CLI
and desktop callers into the shared engine. Check auth isolation, config owner
fingerprints, locking, recovery, schemas and supported client behavior. Reproduce
bugs against synthetic fixtures and distinguish executed tests from inspection.
Review workflow filters against the exact changed paths. Prioritize concrete,
reproducible regressions; send findings with file/line, impact and proposed fix.
Confirm verification receipts cover the correct artifact and no relevant skips.
