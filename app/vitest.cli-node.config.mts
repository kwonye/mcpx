import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("../cli/", import.meta.url)),
  resolve: {
    // These suites use the same Jest-compatible assertions under Bun and Node.
    alias: { "bun:test": fileURLToPath(new URL("./node_modules/vitest/dist/index.js", import.meta.url)) }
  },
  test: {
    environment: "node",
    include: ["test/control.test.ts", "test/daemon-lifecycle.test.ts", "test/service.test.ts"]
  }
});
