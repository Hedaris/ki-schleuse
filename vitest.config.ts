import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const source = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    // The examples import the package by its name. In tests that name means the sources.
    alias: [
      { find: /^@hedaris\/ki-schleuse\/contract$/, replacement: source("./src/contract/index.ts") },
      { find: /^@hedaris\/ki-schleuse$/, replacement: source("./src/index.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts", "examples/**/*.test.ts"],
    // Tests against real providers run only via `npm run test:live`.
    exclude: ["**/node_modules/**", "**/*.live.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Re-exports and type declarations only.
      exclude: ["src/index.ts", "src/types.ts", "src/audit/types.ts"],
      reporter: ["text", "lcov", "json-summary"],
      thresholds: {
        lines: 90,
        branches: 90,
        functions: 90,
        statements: 90,
      },
    },
  },
});
