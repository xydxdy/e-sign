import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(__dirname, "src") } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    globalSetup: ["tests/helpers/global-setup.ts"],
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/esign_test",
      AUTH_SECRET: "test-secret",
      APP_URL: "https://sign.test",
      STORAGE_DRIVER: "local",
      LOCAL_STORAGE_DIR: ".data/test-storage",
      EMAIL_DRIVER: "memory",
      DB_POOL_MAX: "12",
    },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Each file owns its rows, but the in-memory mailbox is shared per process.
    fileParallelism: false,
  },
});
