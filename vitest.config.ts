import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "src/**/*.test.ts",
      "apps/**/*.test.ts",
      "apps/**/*.test.tsx",
      "packages/**/*.test.ts",
      ".kiro/scripts/**/*.test.mjs",
    ],
    passWithNoTests: false,
    // Records what the property-based tests catch; see .kiro/scripts/property-reporter.mjs.
    reporters: ["default", "./.kiro/scripts/property-reporter.mjs"],
    // Database integration tests share one queue and seed World; run files one at a time against a real database.
    fileParallelism: !process.env.POSTGRES_TEST_DATABASE_URL,
  },
});
