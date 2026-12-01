import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthClientError,
  completeWebLogin,
  fetchSessionCsrf,
  logoutWebSession,
  startWebLogin,
} from "./auth-client";

const callbackUrl = "https://web.example.test/auth/callback";
const authorizationUrl =
  "https://tenant.example.test/authorize?response_type=code&client_id=web-client&redirect_uri=https%3A%2F%2Fweb.example.test%2Fauth%2Fcallback&scope=openid%20profile&state=opaque-state&nonce=opaque-nonce&code_challenge=challenge&code_challenge_method=S256";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("web auth client", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_BACKEND_ORIGIN", "https://api.example.test");
    vi.stubEnv("NEXT_PUBLIC_AUTH_CALLBACK_URL", callbackUrl);
    vi.stubEnv("NEXT_PUBLIC_AUTH0_ISSUER", "https://tenant.example.test/");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  it("starts the configured web flow without accepting client IDs or user roles", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        authorizationUrl,
        expiresAt: "2026-12-01T10:00:00.000Z",
      }),
    );

    await expect(startWebLogin()).resolves.toBe(authorizationUrl);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://api.example.test/v1/auth/oidc/transactions",
    );
    expect(init?.credentials).toBe("include");
    expect(JSON.parse(String(init?.body))).toEqual({
      clientType: "web",
      redirectUri: callbackUrl,
    });
  });

  it("rejects an authorization URL outside the configured issuer", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        authorizationUrl: authorizationUrl.replace(
          "tenant.example.test",
          "attacker.example.test",
        ),
        expiresAt: "2026-12-01T10:00:00.000Z",
      }),
    );

    await expect(startWebLogin()).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });

  it("consumes the callback response without persisting session or provider tokens", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        status: "authenticated",
        csrfToken: "csrf-in-memory-only",
        expiresAt: "2026-12-01T10:00:00.000Z",
      }),
    );
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");

    await expect(
      completeWebLogin({ state: "opaque-state", code: "authorization-code" }),
    ).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.example.test/v1/auth/oidc/callback");
    expect(init?.credentials).toBe("include");
    expect(JSON.parse(String(init?.body))).toEqual({
      state: "opaque-state",
      code: "authorization-code",
    });
    expect(storageWrite).not.toHaveBeenCalled();
  });

  it("uses the authoritative session endpoint and includes the HttpOnly cookie", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { csrfToken: "csrf-token" }));

    await expect(fetchSessionCsrf()).resolves.toBe("csrf-token");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.example.test/v1/auth/sessions/csrf");
    expect(init?.method).toBe("GET");
    expect(init?.credentials).toBe("include");
  });

  it("surfaces expired sessions and unavailable backends as distinct generic errors", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: "secret-detail" }));
    await expect(fetchSessionCsrf()).rejects.toMatchObject({
      kind: "unauthenticated",
      status: 401,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse(503, { error: "internal-detail" }));
    await expect(fetchSessionCsrf()).rejects.toMatchObject({
      kind: "unavailable",
      status: 503,
    });
  });

  it("sends logout with the current in-memory CSRF token", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(logoutWebSession("csrf-token")).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.example.test/v1/auth/logout");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("x-csrf-token")).toBe("csrf-token");
  });

  it("does not interpret a failed CSRF-protected logout as success", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: "secret-detail" }));

    await expect(logoutWebSession("stale-csrf")).rejects.toBeInstanceOf(
      AuthClientError,
    );
  });

  it("rejects API base URLs containing paths", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_BACKEND_ORIGIN",
      "https://api.example.test/untrusted-path",
    );

    await expect(fetchSessionCsrf()).rejects.toMatchObject({
      kind: "configuration",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
