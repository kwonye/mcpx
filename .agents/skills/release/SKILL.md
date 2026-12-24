---
name: release
description: Inspect MCPX release readiness, exact source and package evidence; never dispatch or publish without authorization.
---
Read current main and .github/workflows/release.yml before pushing or releasing.
The workflow assigns versions; don't hand-edit them. Check actual path filters
(including app/e2e), current workflow status and matching SHA. Run verify;
distinguish unsigned local artifact QA from signed/notarized release, and
macOS from Windows/Linux. Use a single integration owner with fresh main and
authorized fast-forward push. Keep existing Dependabot guard unchanged if it
reports a release-policy mismatch. Never dispatch releases, change telemetry
credentials or publish covered builds without authorization. Verify actual
hosted results and report only confirmed outcomes.
