---
name: simplify
description: Reduce MCPX complexity without weakening shared semantics, validation, authorization, recovery or tests.
---
Trace callers and reuse the shared core rather than adding duplicate IPC, CLI,
or renderer code. Preserve observable behavior and compatibility unless the task
explicitly requests a product change. Remove dead paths only with evidence, keep
policy allowlists shrinking, and do not remove tests to obtain a green run.
Measure the improvement where possible and run the relevant verify workflow.
