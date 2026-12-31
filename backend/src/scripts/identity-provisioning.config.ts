import { isAbsolute, relative, resolve, sep } from "node:path";

import { AUTH0_IDENTITY_PROVISIONING_CALLBACK } from "../modules/auth/auth0-identity-provisioning-flow";

export const APPROVED_TEST_AUTH0_ISSUER =
  "https://dev-ig1nnynuxofpzzig.us.auth0.com/";

export interface IdentityProvisioningConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  certificatePath: string;
  privateKeyPath: string;
}

const required = (values: Record<string, string>, name: string) => {
  const value = values[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured in backend/.env.test`);
  }
  return value;
};

const localFilePath = (
  value: string | undefined,
  name: string,
  repositoryRoot: string,
) => {
  if (!value || !isAbsolute(value)) {
    throw new Error(`${name} must be an absolute local certificate path`);
  }

  const path = resolve(value);
  const fromRepository = relative(repositoryRoot, path);
  if (
    fromRepository === "" ||
    (!fromRepository.startsWith(`..${sep}`) && fromRepository !== "..")
  ) {
    throw new Error(`${name} must be outside the repository`);
  }
  return path;
};

export const parseIdentityProvisioningConfig = (
  values: Record<string, string>,
  processEnvironment: NodeJS.ProcessEnv,
  repositoryRoot: string,
): IdentityProvisioningConfig => {
  if (
    processEnvironment.NODE_ENV === "production" ||
    values.NODE_ENV === "production"
  ) {
    throw new Error("Identity provisioning is disabled in production");
  }
  if (
    processEnvironment.NODE_ENV !== "test" ||
    values.CHORE_TEST_IDENTITY_PROVISIONING_ENABLED !== "1"
  ) {
    throw new Error(
      "Identity provisioning requires NODE_ENV=test and explicit test-only enablement",
    );
  }

  const issuer = required(values, "CHORE_TEST_AUTH0_ISSUER");
  if (issuer !== APPROVED_TEST_AUTH0_ISSUER) {
    throw new Error("Identity provisioning issuer is not the approved test issuer");
  }

  const clientId = required(values, "CHORE_TEST_AUTH0_WEB_CLIENT_ID");
  if (
    clientId.trim() !== clientId ||
    clientId.includes("*") ||
    /(?:replace-with|change-me|your[-_])/i.test(clientId)
  ) {
    throw new Error("Chore test Auth0 web client ID is invalid");
  }

  return {
    issuer,
    clientId,
    redirectUri: AUTH0_IDENTITY_PROVISIONING_CALLBACK,
    certificatePath: localFilePath(
      values.CHORE_TEST_IDENTITY_TLS_CERT,
      "CHORE_TEST_IDENTITY_TLS_CERT",
      repositoryRoot,
    ),
    privateKeyPath: localFilePath(
      values.CHORE_TEST_IDENTITY_TLS_KEY,
      "CHORE_TEST_IDENTITY_TLS_KEY",
      repositoryRoot,
    ),
  };
};
