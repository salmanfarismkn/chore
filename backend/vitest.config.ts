// vitest.config.ts
import { defineConfig } from "vitest/config";
import {
  loadIsolatedTestEnvironment,
  verifyIsolatedTestInfrastructure,
} from "./test-environment";

const testResources = loadIsolatedTestEnvironment();
verifyIsolatedTestInfrastructure(testResources);

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    globalSetup: ["./vitest.setup.ts"],
    include: ["src/**/*.test.ts"],
    exclude: ["**/dist/**", "**/node_modules/**"],
  },
});
