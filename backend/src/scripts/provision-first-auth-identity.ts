import { execFile, execFileSync } from "node:child_process";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { resolve } from "node:path";
import dotenv from "dotenv";

import {
  Auth0IdentityProvisioningFlow,
} from "../modules/auth/auth0-identity-provisioning-flow";
import { Auth0IdTokenVerifier } from "../modules/auth/auth0-id-token-verifier";
import {
  createIdentityProvisioningAuthorization,
  IdentityProvisioningService,
} from "../modules/auth-identities/identity-provisioning.service";
import {
  loadIsolatedTestEnvironment,
  verifyIsolatedTestInfrastructure,
} from "../../test-environment";
import { parseIdentityProvisioningConfig } from "./identity-provisioning.config";
import { listenForIdentityProvisioningCallback } from "./identity-provisioning-loopback";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(process.cwd(), "..");

const assertNotProduction = () => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Identity provisioning is disabled in production");
  }
};

const getWindowsPrincipalSid = () => {
  if (process.platform !== "win32") {
    throw new Error("Identity provisioning requires the authorized Windows host");
  }

  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) {
    throw new Error("Windows process identity is unavailable");
  }
  const executable = resolve(
    systemRoot,
    "System32",
    "whoami.exe",
  );
  const output = execFileSync(executable, ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const sid = output.match(/\bS-1-[0-9]+(?:-[0-9]+)+\b/)?.[0];
  if (!sid) {
    throw new Error("Windows process identity is unavailable");
  }
  return sid;
};

const ask = async (prompt: string) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Identity provisioning requires an interactive terminal");
  }

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise<string>((resolveAnswer) => {
      readline.question(prompt, resolveAnswer);
    });
  } finally {
    readline.close();
  }
};

const readHiddenBytes = async (prompt: string): Promise<Buffer> => {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) {
    throw new Error("Approval must be entered through a hidden interactive prompt");
  }

  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return await new Promise<Buffer>((resolveAnswer, reject) => {
    const bytes: number[] = [];
    const finish = (error?: Error) => {
      process.stdin.removeListener("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolveAnswer(Buffer.from(bytes));
      bytes.fill(0);
    };
    const onData = (chunk: Buffer) => {
      for (const byte of chunk) {
        if (byte === 3) {
          finish(new Error("Operator approval cancelled"));
          return;
        }
        if (byte === 13 || byte === 10) {
          finish();
          return;
        }
        if (byte === 8 || byte === 127) {
          bytes.pop();
          continue;
        }
        if (byte >= 32 && byte <= 126 && bytes.length < 256) {
          bytes.push(byte);
        }
      }
    };
    process.stdin.on("data", onData);
  });
};

const decodeApproval = (input: Buffer) => {
  try {
    const encoded = input.toString("ascii");
    if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
      throw new Error("Approval is invalid");
    }
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.length !== 32 || decoded.toString("base64url") !== encoded) {
      decoded.fill(0);
      throw new Error("Approval is invalid");
    }
    return decoded;
  } finally {
    input.fill(0);
  }
};

const openBrowser = async (authorizationUrl: string) => {
  if (process.platform !== "win32") {
    throw new Error("Identity provisioning requires the authorized Windows host");
  }
  const executable = resolve(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe");
  try {
    await execFileAsync(
      executable,
      ["url.dll,FileProtocolHandler", authorizationUrl],
      { windowsHide: true, timeout: 5_000 },
    );
  } catch {
    throw new Error("Could not open the Auth0 sign-in browser");
  }
};

const parseTargetUserId = (value: string) => {
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error("Target user ID must be a positive integer");
  }
  const userId = Number(value);
  if (!Number.isSafeInteger(userId)) {
    throw new Error("Target user ID is outside the supported range");
  }
  return userId;
};

const validateCertificate = (
  certificate: Buffer,
  privateKey: Buffer,
) => {
  const x509 = new X509Certificate(certificate);
  const now = Date.now();
  if (
    !x509.checkHost("localhost") ||
    Date.parse(x509.validFrom) > now ||
    Date.parse(x509.validTo) <= now ||
    !x509.checkPrivateKey(createPrivateKey(privateKey))
  ) {
    throw new Error("Loopback HTTPS certificate is invalid for localhost");
  }
};

const run = async () => {
  assertNotProduction();

  const resources = loadIsolatedTestEnvironment();
  verifyIsolatedTestInfrastructure(resources);

  const testEnv = dotenv.parse(
    await readFile(resolve(process.cwd(), ".env.test"), "utf8"),
  );
  const config = parseIdentityProvisioningConfig(
    testEnv,
    process.env,
    repositoryRoot,
  );
  const certificate = await readFile(config.certificatePath);
  const privateKey = await readFile(config.privateKeyPath);
  validateCertificate(certificate, privateKey);

  const operatorSid = getWindowsPrincipalSid();
  const targetUserId = parseTargetUserId(
    await ask("Existing Chore user ID: "),
  );
  const reason = (await ask("Provisioning reason (required, max 500 chars): "))
    .trim();
  if (reason.length === 0 || reason.length > 500) {
    throw new Error("Provisioning reason must contain 1 to 500 characters");
  }

  const verifier = new Auth0IdTokenVerifier({
    issuer: config.issuer,
    clientIds: [config.clientId],
  });
  const flow = new Auth0IdentityProvisioningFlow(
    {
      issuer: config.issuer,
      clientId: config.clientId,
      redirectUri: config.redirectUri,
    },
    verifier,
  );
  const callback = await listenForIdentityProvisioningCallback(
    flow,
    certificate,
    privateKey,
  );

  try {
    const authorizationUrl = flow.start();
    await openBrowser(authorizationUrl);
    const identity = await callback.identity;

    const { IdentityProvisioningRepository } = await import(
      "../modules/auth-identities/identity-provisioning.repository"
    );
    const { IdentityProvisioningService } = await import(
      "../modules/auth-identities/identity-provisioning.service"
    );
    const repository = new IdentityProvisioningRepository();
    const target = await repository.findTargetUser(targetUserId);

    console.info("");
    console.info("Verified Auth0 identity:");
    console.info(`  Issuer: ${identity.issuer}`);
    console.info(`  Subject: ${identity.subject}`);
    console.info("Selected Chore account:");
    console.info(`  User ID: ${targetUserId}`);
    console.info(`  Exists: ${target ? "yes" : "no"}`);
    console.info(`  Active: ${target ? String(target.isActive) : "not applicable"}`);
    console.info(`  Role: ${target?.role ?? "not applicable"}`);

    if ((await ask(`Type LINK ${targetUserId} to approve this exact request: `)) !== `LINK ${targetUserId}`) {
      throw new Error("Operator did not confirm the identity link");
    }

    const approvalInput = await readHiddenBytes(
      "One-time operator approval (hidden): ",
    );
    const approvalSecret = decodeApproval(approvalInput);
    const request = { identity, targetUserId, reason };
    const authorization = createIdentityProvisioningAuthorization(
      approvalSecret,
      operatorSid,
      request,
    );
    const service = new IdentityProvisioningService(
      config.issuer,
      repository,
    );
    const result = await service.provisionFirstIdentity(
      identity,
      targetUserId,
      reason,
      authorization,
    );

    if (result.status === "linked") {
      console.info(`PASS: identity linked to Chore user ${result.userId}; audit event committed.`);
      return;
    }
    if (result.status === "approval_replayed") {
      throw new Error("Operator approval has already been consumed");
    }
    throw new Error(`Identity link rejected: ${result.code}`);
  } finally {
    await callback.close();
    certificate.fill(0);
    privateKey.fill(0);
  }
};

if (
  process.argv[1]
    ?.replaceAll("\\", "/")
    .endsWith("/src/scripts/provision-first-auth-identity.ts")
) {
  void run().catch((error: unknown) => {
    const safeMessage =
      error instanceof Error &&
      /^(Identity provisioning|Approval|Target user|Provisioning reason|Loopback HTTPS|Operator approval|Could not open|Auth0 identity proof|Identity link rejected)/.test(
        error.message,
      )
        ? error.message
        : "Identity provisioning failed; protocol values and credentials were not logged.";
    console.error(safeMessage);
    process.exitCode = 1;
  });
}
