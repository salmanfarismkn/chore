import { defineConfig } from "drizzle-kit";
import {
  loadIsolatedTestEnvironment,
  verifyIsolatedTestInfrastructure,
} from "./test-environment";

const testResources = loadIsolatedTestEnvironment();
verifyIsolatedTestInfrastructure(testResources);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema",
  out: "./src/db/migrations",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
  verbose: true,
  strict: true,
});
