import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

export const identityLinkAuditEvents = pgTable(
  "identity_link_audit_events",
  {
    id: serial("id").primaryKey(),
    operatorSid: varchar("operator_sid", { length: 184 }).notNull(),
    grantId: varchar("grant_id", { length: 64 }).notNull(),
    targetUserId: integer("target_user_id").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    reason: varchar("reason", { length: 500 }).notNull(),
    outcome: varchar("outcome", { length: 16 }).notNull(),
    outcomeCode: varchar("outcome_code", { length: 48 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    grantUnique: uniqueIndex("identity_link_audit_grant_id_unique").on(
      table.grantId,
    ),
    targetTimelineIdx: index("identity_link_audit_target_time_idx").on(
      table.targetUserId,
      table.createdAt,
    ),
    operatorTimelineIdx: index("identity_link_audit_operator_time_idx").on(
      table.operatorSid,
      table.createdAt,
    ),
    operatorSidCheck: check(
      "identity_link_audit_operator_sid_check",
      sql`${table.operatorSid} ~ '^S-1-[0-9]+(-[0-9]+)+$'`,
    ),
    grantIdCheck: check(
      "identity_link_audit_grant_id_check",
      sql`${table.grantId} ~ '^[0-9a-f]{64}$'`,
    ),
    outcomeCheck: check(
      "identity_link_audit_outcome_check",
      sql`(${table.outcome} = 'linked' AND ${table.outcomeCode} = 'linked') OR (${table.outcome} = 'rejected' AND ${table.outcomeCode} IN ('target_not_found', 'target_inactive', 'identity_already_linked', 'user_already_has_identity'))`,
    ),
    reasonCheck: check(
      "identity_link_audit_reason_check",
      sql`length(btrim(${table.reason})) > 0`,
    ),
  }),
);
