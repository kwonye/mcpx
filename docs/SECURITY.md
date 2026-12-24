# Security boundaries

Apply the [architecture](architecture.md), [gateway controls](local-gateway.md),
and [privacy commitments](../PRIVACY.md). MCPX runs locally but handles
potentially sensitive credentials and untrusted upstreams.

- Treat servers, skill text, external config, and model-produced input as
  untrusted. Validate with Zod; no permission widening through plugin content.
- Keep raw upstream secrets in the canonical credential store, never client
  projections, renderer logs, screenshots, test fixtures using real data,
  telemetry, or Git. Preserve consumer-specific gateway authentication and
  management-plane authorization.
- Maintain loopback/data-plane and control-plane separation, lock ordering,
  ownership fingerprints, reversible adoption and conflict-safe undo.
- Use isolated fixture homes/config/data/state with telemetry and auto-update
  disabled. Never change real installed clients or credential storage while
  validating a task.
- Require explicit authorization for live credentials, privacy or telemetry
  changes, expanding access, and publishing. No force-push or release guard
  bypass; inspect workflow filters and active release status.
