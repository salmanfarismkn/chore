import { createHash, timingSafeEqual } from "node:crypto";

import type { VerifiedAuth0Identity } from "../auth/auth0-id-token-verifier";
import {
  IdentityProvisioningRepository,
  type IdentityProvisioningAuditContext,
  type IdentityProvisioningResult,
} from "./identity-provisioning.repository";

const authorizationBrand: unique symbol = Symbol(
  "identity-provisioning-authorization",
);

export interface IdentityProvisioningAuthorization {
  readonly [authorizationBrand]: true;
  readonly operatorSid: string;
  readonly grantId: string;
  readonly requestDigest: string;
}

export interface IdentityProvisioningRequest {
  identity: VerifiedAuth0Identity;
  targetUserId: number;
  reason: string;
}

const operatorSidPattern = /^S-1-[0-9]+(?:-[0-9]+)+$/;
const grantPattern = /^[0-9a-f]{64}$/;

const requestDigest = (
  operatorSid: string,
  request: IdentityProvisioningRequest,
) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        operatorSid,
        request.identity.issuer,
        request.identity.subject,
        request.targetUserId,
        request.reason,
      ]),
      "utf8",
    )
    .digest("hex");

export const createIdentityProvisioningAuthorization = (
  approvalSecret: Buffer,
  operatorSid: string,
  request: IdentityProvisioningRequest,
): IdentityProvisioningAuthorization => {
  try {
    if (
      process.platform !== "win32" ||
      !operatorSidPattern.test(operatorSid) ||
      approvalSecret.length !== 32 ||
      !Number.isSafeInteger(request.targetUserId) ||
      request.targetUserId < 1 ||
      request.reason.length === 0 ||
      request.reason.length > 500 ||
      request.reason.trim() !== request.reason ||
      request.identity.issuer.length === 0 ||
      request.identity.subject.length === 0
    ) {
      throw new Error("Provisioning approval is invalid");
    }

    const authorization = {
      [authorizationBrand]: true as const,
      operatorSid,
      grantId: createHash("sha256").update(approvalSecret).digest("hex"),
      requestDigest: requestDigest(operatorSid, request),
    };
    return authorization;
  } finally {
    approvalSecret.fill(0);
  }
};

export class IdentityProvisioningService {
  constructor(
    private readonly approvedIssuer: string,
    private readonly repository = new IdentityProvisioningRepository(),
  ) {}

  async provisionFirstIdentity(
    identity: VerifiedAuth0Identity,
    targetUserId: number,
    reason: string,
    authorization: IdentityProvisioningAuthorization,
  ): Promise<IdentityProvisioningResult> {
    const request = { identity, targetUserId, reason };
    const expectedDigest =
      typeof authorization?.operatorSid === "string"
        ? requestDigest(authorization.operatorSid, request)
        : "";

    if (
      !authorization ||
      authorization[authorizationBrand] !== true ||
      !operatorSidPattern.test(authorization.operatorSid) ||
      !grantPattern.test(authorization.grantId) ||
      typeof authorization.requestDigest !== "string" ||
      authorization.requestDigest.length !== expectedDigest.length ||
      !timingSafeEqual(
        Buffer.from(authorization.requestDigest),
        Buffer.from(expectedDigest),
      ) ||
      identity.issuer !== this.approvedIssuer ||
      identity.subject.length === 0 ||
      !Number.isSafeInteger(targetUserId) ||
      targetUserId < 1 ||
      reason.length === 0 ||
      reason.length > 500 ||
      reason.trim() !== reason
    ) {
      throw new Error("Identity provisioning authorization is invalid");
    }

    const auditContext: IdentityProvisioningAuditContext = {
      operatorSid: authorization.operatorSid,
      grantId: authorization.grantId,
      targetUserId,
      identity: { issuer: identity.issuer, subject: identity.subject },
      reason,
    };

    return this.repository.provisionFirstIdentity(
      auditContext.identity,
      auditContext,
    );
  }
}
