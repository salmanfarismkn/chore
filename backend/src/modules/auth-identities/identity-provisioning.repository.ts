import { and, eq } from "drizzle-orm";

import { db } from "../../db";
import { authIdentities, identityLinkAuditEvents, users } from "../../db/schema";
import { IdentityMappingConflictError } from "./identity.errors";
import type { ExternalIdentity } from "./identity.repository";

export type IdentityProvisioningRejectionCode =
  | "target_not_found"
  | "target_inactive"
  | "identity_already_linked"
  | "user_already_has_identity";

export type IdentityProvisioningResult =
  | { status: "linked"; userId: number }
  | { status: "rejected"; code: IdentityProvisioningRejectionCode }
  | { status: "approval_replayed" };

export interface IdentityProvisioningAuditContext {
  operatorSid: string;
  grantId: string;
  targetUserId: number;
  identity: ExternalIdentity;
  reason: string;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

class ProvisioningRejection extends Error {
  constructor(readonly code: IdentityProvisioningRejectionCode) {
    super(code);
  }
}

const isUniqueViolation = (
  error: unknown,
): error is { code: string; constraint?: string } =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "23505";

export class IdentityProvisioningRepository {
  async findTargetUser(userId: number) {
    const [user] = await db
      .select({
        id: users.id,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.id, userId));

    return user ?? null;
  }

  async provisionFirstIdentity(
    identity: ExternalIdentity,
    context: IdentityProvisioningAuditContext,
  ): Promise<IdentityProvisioningResult> {
    try {
      return await db.transaction(async (tx) => {
        const [usedGrant] = await tx
          .select({ id: identityLinkAuditEvents.id })
          .from(identityLinkAuditEvents)
          .where(eq(identityLinkAuditEvents.grantId, context.grantId));
        if (usedGrant) {
          return { status: "approval_replayed" };
        }

        const [target] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, context.targetUserId))
          .for("update");

        if (!target) {
          throw new ProvisioningRejection("target_not_found");
        }
        if (!target.isActive) {
          throw new ProvisioningRejection("target_inactive");
        }

        const [existingIdentity] = await tx
          .select({ id: authIdentities.id })
          .from(authIdentities)
          .where(
            and(
              eq(authIdentities.issuer, identity.issuer),
              eq(authIdentities.subject, identity.subject),
            ),
          );
        if (existingIdentity) {
          throw new ProvisioningRejection("identity_already_linked");
        }

        const [existingUserIdentity] = await tx
          .select({ id: authIdentities.id })
          .from(authIdentities)
          .where(eq(authIdentities.userId, context.targetUserId));
        if (existingUserIdentity) {
          throw new ProvisioningRejection("user_already_has_identity");
        }

        await tx.insert(authIdentities).values({
          userId: context.targetUserId,
          issuer: identity.issuer,
          subject: identity.subject,
        });

        await this.insertAudit(tx, context, "linked", "linked");
        return { status: "linked", userId: context.targetUserId };
      });
    } catch (error) {
      if (error instanceof ProvisioningRejection) {
        return this.recordRejection(context, error.code);
      }

      if (!isUniqueViolation(error)) {
        throw error;
      }

      const [usedGrant] = await db
        .select({ id: identityLinkAuditEvents.id })
        .from(identityLinkAuditEvents)
        .where(eq(identityLinkAuditEvents.grantId, context.grantId));
      if (usedGrant) {
        return { status: "approval_replayed" };
      }

      const [existingIdentity] = await db
        .select({ id: authIdentities.id })
        .from(authIdentities)
        .where(
          and(
            eq(authIdentities.issuer, identity.issuer),
            eq(authIdentities.subject, identity.subject),
          ),
        );
      if (existingIdentity) {
        return this.recordRejection(context, "identity_already_linked");
      }

      const [existingUserIdentity] = await db
        .select({ id: authIdentities.id })
        .from(authIdentities)
        .where(eq(authIdentities.userId, context.targetUserId));
      if (existingUserIdentity) {
        return this.recordRejection(context, "user_already_has_identity");
      }

      const [target] = await db
        .select({ id: users.id, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, context.targetUserId));
      if (!target) {
        return this.recordRejection(context, "target_not_found");
      }
      if (!target.isActive) {
        return this.recordRejection(context, "target_inactive");
      }

      throw error;
    }
  }

  private async recordRejection(
    context: IdentityProvisioningAuditContext,
    code: IdentityProvisioningRejectionCode,
  ): Promise<IdentityProvisioningResult> {
    try {
      await db.transaction((tx) =>
        this.insertAudit(tx, context, "rejected", code),
      );
      return { status: "rejected", code };
    } catch (error) {
      if (isUniqueViolation(error)) {
        const [usedGrant] = await db
          .select({ id: identityLinkAuditEvents.id })
          .from(identityLinkAuditEvents)
          .where(eq(identityLinkAuditEvents.grantId, context.grantId));
        if (usedGrant) {
          return { status: "approval_replayed" };
        }
      }
      throw error;
    }
  }

  private async insertAudit(
    tx: Transaction,
    context: IdentityProvisioningAuditContext,
    outcome: "linked" | "rejected",
    outcomeCode: "linked" | IdentityProvisioningRejectionCode,
  ) {
    await tx.insert(identityLinkAuditEvents).values({
      operatorSid: context.operatorSid,
      grantId: context.grantId,
      targetUserId: context.targetUserId,
      issuer: context.identity.issuer,
      subject: context.identity.subject,
      reason: context.reason,
      outcome,
      outcomeCode,
    });
  }
}
