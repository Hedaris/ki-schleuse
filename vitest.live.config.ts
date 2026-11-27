import { defineConfig } from "vitest/config";

/**
 * Tests against real providers. They cost money and need keys in the environment, so they are
 * never part of `npm test` or CI. Run them by hand: `npm run test:live`.
 */
export default defineConfig({
  test: {
    include: ["test/**/*.live.test.ts"],
    testTimeout: 60_000,
  },
});
