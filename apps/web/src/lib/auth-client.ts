export type AuthClientErrorKind =
  | "configuration"
  | "unavailable"
  | "unauthenticated"
  | "rejected"
  | "invalid_response";

export class AuthClientError extends Error {
  constructor(
    readonly kind: AuthClientErrorKind,
    readonly status?: number,
  ) {
    super(kind);
    this.name = "AuthClientError";
  }
}

type AuthConfiguration = {
  backendOrigin: string;
  callbackUrl: string;
  issuer: URL;
};

function parseConfiguredUrl(
  value: string | undefined,
  kind: "origin" | "callback" | "issuer",
): URL {
  if (!value) {
    throw new AuthClientError("configuration");
  }

  try {
    const url = new URL(value);
    const exactAbsoluteUrl =
      kind === "origin" ? url.origin === value : url.href === value;
    const noCredentials = url.username === "" && url.password === "";

    if (!exactAbsoluteUrl || !noCredentials) {
      throw new Error();
    }

    if (kind === "origin") {
      if (
        url.protocol !== "https:" ||
        url.pathname !== "/" ||
        url.search !== "" ||
        url.hash !== ""
      ) {
        throw new Error();
      }
    } else if (kind === "callback") {
      if (
        url.protocol !== "https:" ||
        url.pathname !== "/auth/callback" ||
        url.search !== "" ||
        url.hash !== "" ||
        value.includes("*")
      ) {
        throw new Error();
      }
    } else if (
      url.protocol !== "https:" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== "" ||
      !value.endsWith("/")
    ) {
      throw new Error();
    }

    return url;
  } catch {
    throw new AuthClientError("configuration");
  }
}

function getAuthConfiguration(): AuthConfiguration {
  const backendOrigin = parseConfiguredUrl(
    process.env.NEXT_PUBLIC_BACKEND_ORIGIN,
    "origin",
  ).origin;
  const callbackUrl = parseConfiguredUrl(
    process.env.NEXT_PUBLIC_AUTH_CALLBACK_URL,
    "callback",
  ).href;
  const issuer = parseConfiguredUrl(
    process.env.NEXT_PUBLIC_AUTH0_ISSUER,
    "issuer",
  );

  return { backendOrigin, callbackUrl, issuer };
}

async function request(
  backendOrigin: string,
  path: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(new URL(path, backendOrigin), {
      ...init,
      cache: "no-store",
      credentials: "include",
    });
  } catch {
    throw new AuthClientError("unavailable");
  }

  if (!response.ok) {
    const kind =
      response.status === 401
        ? "unauthenticated"
        : response.status >= 500
          ? "unavailable"
          : "rejected";
    throw new AuthClientError(kind, response.status);
  }

  return response;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new AuthClientError("invalid_response", response.status);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validateAuthorizationUrl(
  rawUrl: unknown,
  configuration: AuthConfiguration,
): string {
  if (typeof rawUrl !== "string") {
    throw new AuthClientError("invalid_response");
  }

  try {
    const authorizationUrl = new URL(rawUrl);
    const expectedPath = new URL("authorize", configuration.issuer).pathname;
    const params = authorizationUrl.searchParams;

    if (
      authorizationUrl.protocol !== "https:" ||
      authorizationUrl.origin !== configuration.issuer.origin ||
      authorizationUrl.pathname !== expectedPath ||
      params.get("response_type") !== "code" ||
      params.get("code_challenge_method") !== "S256" ||
      !params.get("code_challenge") ||
      !params.get("state") ||
      !params.get("nonce") ||
      !params.get("scope")?.split(" ").includes("openid") ||
      params.get("redirect_uri") !== configuration.callbackUrl
    ) {
      throw new Error();
    }

    return authorizationUrl.href;
  } catch {
    throw new AuthClientError("invalid_response");
  }
}

export async function startWebLogin(): Promise<string> {
  const configuration = getAuthConfiguration();
  const response = await request(
    configuration.backendOrigin,
    "/v1/auth/oidc/transactions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientType: "web",
        redirectUri: configuration.callbackUrl,
      }),
    },
  );
  const payload = await readJson(response);

  if (
    !isRecord(payload) ||
    typeof payload.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(payload.expiresAt))
  ) {
    throw new AuthClientError("invalid_response");
  }

  return validateAuthorizationUrl(payload.authorizationUrl, configuration);
}

export async function completeWebLogin(
  callback:
    | { state: string; code: string }
    | { state: string; error: "provider_error" },
): Promise<void> {
  const { backendOrigin } = getAuthConfiguration();
  const response = await request(backendOrigin, "/v1/auth/oidc/callback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(callback),
  });
  const payload = await readJson(response);

  if (
    !isRecord(payload) ||
    payload.status !== "authenticated" ||
    typeof payload.csrfToken !== "string" ||
    payload.csrfToken.length === 0 ||
    typeof payload.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(payload.expiresAt))
  ) {
    throw new AuthClientError("invalid_response");
  }
}

export async function fetchSessionCsrf(): Promise<string> {
  const { backendOrigin } = getAuthConfiguration();
  const response = await request(
    backendOrigin,
    "/v1/auth/sessions/csrf",
    { method: "GET" },
  );
  const payload = await readJson(response);

  if (
    !isRecord(payload) ||
    typeof payload.csrfToken !== "string" ||
    payload.csrfToken.length === 0
  ) {
    throw new AuthClientError("invalid_response");
  }

  return payload.csrfToken;
}

export async function logoutWebSession(csrfToken: string): Promise<void> {
  const { backendOrigin } = getAuthConfiguration();
  const response = await request(backendOrigin, "/v1/auth/logout", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
  });

  if (response.status !== 204) {
    throw new AuthClientError("invalid_response", response.status);
  }
}
