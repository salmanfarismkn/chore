import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { VerifiedAuth0Identity } from "./auth0-id-token-verifier";
import {
  Auth0IdTokenVerificationError,
  type Auth0IdTokenVerifier,
} from "./auth0-id-token-verifier";

export const AUTH0_IDENTITY_PROVISIONING_CALLBACK =
  "https://localhost:3101/identity-provision/callback";
export const AUTH0_IDENTITY_PROVISIONING_TTL_MS = 5 * 60 * 1000;

const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const AUTH0_REQUEST_TIMEOUT_MS = 5_000;

export type ProvisioningCallback =
  | { state: string; code: string }
  | { state: string; error: string };

export type Auth0IdentityProvisioningFailure =
  | "invalid_callback"
  | "expired_transaction"
  | "provider_failure"
  | "verification_failed"
  | "jwks_unavailable"
  | "replayed_transaction";

export class Auth0IdentityProvisioningError extends Error {
  constructor(
    readonly failure: Auth0IdentityProvisioningFailure,
  ) {
    super("Auth0 identity proof could not be completed");
    this.name = "Auth0IdentityProvisioningError";
  }
}

type Fetcher = typeof fetch;
type Verifier = Pick<Auth0IdTokenVerifier, "verify">;

interface Transaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  createdAt: number;
  expiresAt: number;
}

const randomSecret = () => randomBytes(32).toString("base64url");
const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier, "ascii").digest("base64url");

const constantTimeEqual = (left: string, right: string) => {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
};

export interface Auth0IdentityProvisioningConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
}

export class Auth0IdentityProvisioningFlow {
  private transaction: Transaction | undefined;

  constructor(
    private readonly config: Auth0IdentityProvisioningConfig,
    private readonly verifier: Verifier,
    private readonly fetcher: Fetcher = fetch,
    private readonly now: () => number = Date.now,
  ) {
    const issuer = new URL(config.issuer);
    const redirect = new URL(config.redirectUri);
    if (
      issuer.protocol !== "https:" ||
      issuer.pathname !== "/" ||
      issuer.search !== "" ||
      issuer.hash !== "" ||
      !config.issuer.endsWith("/") ||
      redirect.href !== AUTH0_IDENTITY_PROVISIONING_CALLBACK ||
      redirect.protocol !== "https:" ||
      redirect.hostname !== "localhost" ||
      config.clientId.length === 0 ||
      config.clientId.trim() !== config.clientId ||
      config.clientId.includes("*")
    ) {
      throw new Error("Auth0 identity provisioning configuration is invalid");
    }
  }

  start() {
    if (this.transaction) {
      throw new Auth0IdentityProvisioningError("replayed_transaction");
    }

    const createdAt = this.now();
    const transaction: Transaction = {
      state: randomSecret(),
      nonce: randomSecret(),
      codeVerifier: randomSecret(),
      createdAt,
      expiresAt: createdAt + AUTH0_IDENTITY_PROVISIONING_TTL_MS,
    };
    this.transaction = transaction;

    const authorizationUrl = new URL("authorize", this.config.issuer);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", this.config.clientId);
    authorizationUrl.searchParams.set("redirect_uri", this.config.redirectUri);
    authorizationUrl.searchParams.set("scope", "openid");
    authorizationUrl.searchParams.set("state", transaction.state);
    authorizationUrl.searchParams.set("nonce", transaction.nonce);
    authorizationUrl.searchParams.set(
      "code_challenge",
      pkceChallenge(transaction.codeVerifier),
    );
    authorizationUrl.searchParams.set("code_challenge_method", "S256");

    return authorizationUrl.href;
  }

  async complete(callback: ProvisioningCallback): Promise<VerifiedAuth0Identity> {
    const transaction = this.transaction;
    if (!transaction) {
      throw new Auth0IdentityProvisioningError("replayed_transaction");
    }

    if (
      typeof callback.state !== "string" ||
      callback.state.length !== transaction.state.length ||
      !constantTimeEqual(callback.state, transaction.state)
    ) {
      throw new Auth0IdentityProvisioningError("invalid_callback");
    }

    this.transaction = undefined;
    const now = this.now();
    if (
      transaction.expiresAt <= now ||
      transaction.createdAt > now ||
      transaction.expiresAt - transaction.createdAt !==
        AUTH0_IDENTITY_PROVISIONING_TTL_MS
    ) {
      throw new Auth0IdentityProvisioningError("expired_transaction");
    }

    if ("error" in callback) {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }

    if (typeof callback.code !== "string" || callback.code.length === 0) {
      throw new Auth0IdentityProvisioningError("invalid_callback");
    }

    const idToken = await this.exchangeAuthorizationCode(
      callback.code,
      transaction,
    );

    try {
      return await this.verifier.verify(
        idToken,
        transaction.nonce,
        this.config.clientId,
      );
    } catch (error) {
      throw new Auth0IdentityProvisioningError(
        error instanceof Auth0IdTokenVerificationError &&
          error.failure === "jwks_unavailable"
          ? "jwks_unavailable"
          : "verification_failed",
      );
    }
  }

  private async exchangeAuthorizationCode(
    code: string,
    transaction: Transaction,
  ): Promise<string> {
    const tokenUrl = new URL("oauth/token", this.config.issuer);
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: this.config.clientId,
      code,
      redirect_uri: this.config.redirectUri,
      code_verifier: transaction.codeVerifier,
    });

    let response: Response;
    try {
      response = await this.fetcher(tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(AUTH0_REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }

    if (
      !response.ok ||
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json"
    ) {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }

    let responseBytes: ArrayBuffer;
    try {
      responseBytes = await response.arrayBuffer();
    } catch {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }
    if (responseBytes.byteLength > MAX_TOKEN_RESPONSE_BYTES) {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }

    let tokenResponse: unknown;
    try {
      tokenResponse = JSON.parse(
        Buffer.from(responseBytes).toString("utf8"),
      ) as unknown;
    } catch {
      throw new Auth0IdentityProvisioningError("provider_failure");
    } finally {
      Buffer.from(responseBytes).fill(0);
    }

    if (
      typeof tokenResponse !== "object" ||
      tokenResponse === null ||
      !("id_token" in tokenResponse) ||
      typeof tokenResponse.id_token !== "string" ||
      tokenResponse.id_token.length === 0 ||
      tokenResponse.id_token.length > MAX_TOKEN_RESPONSE_BYTES
    ) {
      throw new Auth0IdentityProvisioningError("provider_failure");
    }

    return tokenResponse.id_token;
  }
}
