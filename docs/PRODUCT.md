# Product principles

MCPX is a local-first way to manage MCP servers and portable Agent Skills once
and use them in supported coding clients. Its gateway and canonical catalog
should make multi-harness setups simpler, not expose another layer of internals.

- Start from a human outcome: discover, install, connect, verify, organize, undo.
- Show what will change before adoption; keep unrelated local configuration
  intact. Don't silently adopt conflicts or unsupported components.
- Share upstream credentials through the gateway rather than copying them into
  client config; make each consumer's access explicit.
- The CLI and desktop should share the same engine, semantics, and recovery path.
- Unsupported plugin features stay explicitly unsupported; don't imply full
  compatibility or successful synchronization without evidence.
- Prefer fewer choices and reliable automation over new dashboards for every
  internal detail.

## Measuring improvement

Record the exact source and runtime, supported harnesses, setup-to-first-call
time, sync success/failure counts, and undo preservation. Establish a local
synthetic baseline before promising a target. Aim to reduce setup effort and
failures while retaining authorization and recovery guarantees. No telemetry
change is needed to measure fixture timings. See [architecture](architecture.md)
and [standards](standards.md).
