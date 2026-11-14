import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Evidence is a frozen record and is not linted.
    ignores: ["**/dist/**", "**/coverage/**", "node_modules/**", "docs/kiroween-2026/evidence/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Evidence scripts run directly under Node.
    files: [".kiro/scripts/**/*.mjs", ".kiro/skills/**/*.mjs", "powers/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", setTimeout: "readonly", clearTimeout: "readonly" },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
);
