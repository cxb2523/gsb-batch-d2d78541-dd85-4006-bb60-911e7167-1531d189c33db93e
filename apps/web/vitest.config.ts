import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `.test.ts` suites run in the default node environment; component suites
    // opt into jsdom per file with a `// @vitest-environment jsdom` header.
    include: ["test/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
