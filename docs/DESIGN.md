# Design principles

- Put the user-facing action and result first. Use plain terms, meaningful
  empty/loading/error states, and actionable diagnostics.
- Keep desktop and CLI behavior consistent; the desktop should progressively
  disclose settings and implementation details.
- Preserve keyboard navigation, labels, focus, and existing accessibility.
  Make conflicts and destructive or security-sensitive actions explicit rather
  than hiding them behind optimistic status.
- Use existing components and the design assets in [design](../design).
  Verify new flows in a packaged Electron app, not only a renderer preview.
- A good adoption screen shows what is moving, what stays untouched, and how
  to undo it. A sync status must reflect actual persisted results.
