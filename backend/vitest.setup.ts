import postgres from "postgres";
import { readTestMigrationJournal } from "./test-environment";

export default async function setup() {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL was not configured by vitest.config.ts");
  }

  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    const [identity] = await sql`
      SELECT current_database() AS database_name, current_user AS database_user
    `;
    if (
      identity?.database_name !== "chore_test" ||
      identity?.database_user !== "chore_test"
    ) {
      throw new Error(
        "Vitest connected to an unexpected database; expected chore_test as chore_test",
      );
    }

    const expectedTables = [
      "users",
      "worker_profiles",
      "service_categories",
      "worker_services",
      "bookings",
      "idempotency_keys",
      "auth_identities",
      "app_sessions",
      "admin_bootstrap_state",
      "worker_approval_audit_events",
    ];
    const tables = await sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = ANY(${expectedTables})
    `;
    const existingTables = new Set(tables.map((row) => row.table_name));
    const missingTables = expectedTables.filter(
      (table) => !existingTables.has(table),
    );
    if (missingTables.length > 0) {
      throw new Error(
        `Isolated test database is missing migrated tables: ${missingTables.join(", ")}. Run pnpm --filter backend db:migrate:test.`,
      );
    }

    const journal = readTestMigrationJournal();
    const [history] = await sql`
      SELECT count(*)::int AS applied
      FROM drizzle.__drizzle_migrations
    `;
    if (history?.applied !== journal.entries.length) {
      throw new Error(
        `Isolated test database has ${history?.applied ?? 0} of ${journal.entries.length} migrations applied. Run pnpm --filter backend db:migrate:test.`,
      );
    }
  } finally {
    await sql.end();
  }
}
