import fs from "node:fs";
import path from "node:path";

const euHost = "https://eu.i.posthog.com";
const token = process.env.MCPX_POSTHOG_PROJECT_TOKEN;

// Public project tokens can be compiled in. Personal and private project
// keys must never reach the bundler or be included in a release.
if (!token && process.env.MCPX_POSTHOG_REQUIRED !== "1") {
  console.log("No PostHog project token configured; analytics will not be enabled in this build.");
  process.exit(0);
}
if (!token || !/^phc_[A-Za-z0-9_-]+$/.test(token)) {
  console.error("Set the MCPX_POSTHOG_PROJECT_TOKEN Actions secret to the EU PostHog public project token (phc_...).");
  process.exit(1);
}
if (process.env.MCPX_POSTHOG_HOST !== euHost) {
  console.error("MCPX releases must use the EU PostHog ingestion host.");
  process.exit(1);
}

function* bundles(target) {
  if (fs.statSync(target).isDirectory()) {
    for (const name of fs.readdirSync(target)) yield* bundles(path.join(target, name));
  } else if (/\.(?:[cm]?js|asar)$/.test(target)) {
    yield target;
  }
}

for (const target of process.argv.slice(2)) {
  try {
    const wired = Array.from(bundles(target)).some((file) => {
      const bytes = fs.readFileSync(file);
      return bytes.includes(token) && bytes.includes(euHost);
    });
    if (wired) {
      console.log(`Verified EU PostHog project token in ${target}.`);
      continue;
    }
  } catch {
    // Fail with an actionable artifact path, not a dump of build contents.
  }
  console.error(`Could not verify the EU PostHog project token in ${target}.`);
  process.exit(1);
}
