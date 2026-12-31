import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";

import {
  AUTH0_IDENTITY_PROVISIONING_CALLBACK,
  Auth0IdentityProvisioningError,
  type Auth0IdentityProvisioningFlow,
  type ProvisioningCallback,
} from "../modules/auth/auth0-identity-provisioning-flow";
import type { VerifiedAuth0Identity } from "../modules/auth/auth0-id-token-verifier";
import { APPROVED_TEST_AUTH0_ISSUER } from "./identity-provisioning.config";

const callbackUrl = new URL(AUTH0_IDENTITY_PROVISIONING_CALLBACK);

const isLoopbackAddress = (address: string | undefined) =>
  address === "::1" ||
  address === "127.0.0.1" ||
  address === "::ffff:127.0.0.1";

const respond = (
  reply: ServerResponse,
  statusCode: number,
  message: string,
  path = callbackUrl.pathname,
) => {
  const nonce = randomBytes(18).toString("base64url");
  const safePath = JSON.stringify(path);
  const html = `<!doctype html><meta charset="utf-8"><title>Chore identity verification</title><p>${message}</p><script nonce="${nonce}">history.replaceState(null,"",${safePath})</script>`;
  reply.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "content-type": "text/html; charset=utf-8",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  reply.end(html);
};

const parseCallback = (
  request: IncomingMessage,
): { callback: ProvisioningCallback; path: string } | null => {
  if (
    request.method !== "GET" ||
    request.headers.host !== callbackUrl.host ||
    (request.headers.origin !== undefined &&
      request.headers.origin !== new URL(APPROVED_TEST_AUTH0_ISSUER).origin) ||
    !isLoopbackAddress(request.socket.remoteAddress)
  ) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(request.url ?? "", AUTH0_IDENTITY_PROVISIONING_CALLBACK);
  } catch {
    return null;
  }
  if (
    url.origin !== callbackUrl.origin ||
    url.pathname !== callbackUrl.pathname
  ) {
    return null;
  }

  const allowed = new Set([
    "state",
    "code",
    "error",
    "error_description",
    "error_uri",
    "iss",
  ]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return null;
    }
  }

  const states = url.searchParams.getAll("state");
  const codes = url.searchParams.getAll("code");
  const errors = url.searchParams.getAll("error");
  const issuer = url.searchParams.get("iss");
  if (
    states.length !== 1 ||
    !states[0] ||
    (issuer !== null && issuer !== APPROVED_TEST_AUTH0_ISSUER)
  ) {
    return null;
  }

  const hasCode = codes.length === 1 && Boolean(codes[0]);
  const hasError = errors.length === 1 && Boolean(errors[0]);
  if (hasCode === hasError) {
    return null;
  }
  if (hasCode) {
    if (url.searchParams.has("error_description") || url.searchParams.has("error_uri")) {
      return null;
    }
    return {
      callback: { state: states[0], code: codes[0] },
      path: url.pathname,
    };
  }

  return {
    callback: { state: states[0], error: "provider_error" },
    path: url.pathname,
  };
};

export interface IdentityProvisioningCallbackListener {
  identity: Promise<VerifiedAuth0Identity>;
  close: () => Promise<void>;
}

export const listenForIdentityProvisioningCallback = async (
  flow: Auth0IdentityProvisioningFlow,
  certificate: Buffer,
  privateKey: Buffer,
  timeoutMs = 5 * 60 * 1000,
): Promise<IdentityProvisioningCallbackListener> => {
  const server: Server = createServer(
    { cert: certificate, key: privateKey },
    (request, reply) => {
      const parsed = parseCallback(request);
      if (!parsed) {
        respond(reply, 400, "Authentication callback rejected.");
        return;
      }

      void flow
        .complete(parsed.callback)
        .then((identity) => {
          respond(reply, 200, "Identity verified. Return to the Chore terminal.");
          settle(identity);
        })
        .catch((error: unknown) => {
          const retryable =
            error instanceof Auth0IdentityProvisioningError &&
            error.failure === "invalid_callback";
          respond(
            reply,
            retryable ? 400 : 401,
            "Authentication could not be completed. Return to the Chore terminal.",
          );
          if (!retryable) {
            fail(error);
          }
        });
    },
  );

  let resolveIdentity!: (identity: VerifiedAuth0Identity) => void;
  let rejectIdentity!: (error: Error) => void;
  let settled = false;
  const identity = new Promise<VerifiedAuth0Identity>((resolve, reject) => {
    resolveIdentity = resolve;
    rejectIdentity = reject;
  });
  const finish = () => {
    if (!server.listening) return;
    server.close();
  };
  const settle = (verified: VerifiedAuth0Identity) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    finish();
    resolveIdentity(verified);
  };
  const fail = (error: unknown) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    finish();
    rejectIdentity(
      error instanceof Error
        ? error
        : new Error("Auth0 identity proof failed"),
    );
  };

  const timeout = setTimeout(
    () => fail(new Error("Auth0 identity proof timed out")),
    timeoutMs,
  );
  timeout.unref();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(callbackUrl.port), "localhost", () => {
      server.removeListener("error", reject);
      resolve();
    });
  }).catch((error: unknown) => {
    clearTimeout(timeout);
    throw error;
  });

  return {
    identity,
    close: async () => {
      clearTimeout(timeout);
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
};

export const isLoopbackCallbackRequest = (request: IncomingMessage) =>
  isIP(request.socket.remoteAddress ?? "") > 0 &&
  isLoopbackAddress(request.socket.remoteAddress);
