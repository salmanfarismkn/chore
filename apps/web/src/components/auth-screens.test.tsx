import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthClientError } from "../lib/auth-client";
import {
  completeWebLogin,
  fetchSessionCsrf,
  logoutWebSession,
  startWebLogin,
} from "../lib/auth-client";
import { LoginScreen } from "./login-screen";
import { SessionScreen } from "./session-screen";

const { routerReplace } = vi.hoisted(() => ({ routerReplace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace }),
}));

vi.mock("../lib/auth-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../lib/auth-client")>();
  return {
    ...actual,
    completeWebLogin: vi.fn(),
    fetchSessionCsrf: vi.fn(),
    logoutWebSession: vi.fn(),
    startWebLogin: vi.fn(),
  };
});

import AuthCallbackPage from "../../app/auth/callback/page";

const startLoginMock = vi.mocked(startWebLogin);
const completeLoginMock = vi.mocked(completeWebLogin);
const sessionCsrfMock = vi.mocked(fetchSessionCsrf);
const logoutMock = vi.mocked(logoutWebSession);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

beforeEach(() => {
  routerReplace.mockReset();
  startLoginMock.mockReset();
  completeLoginMock.mockReset();
  sessionCsrfMock.mockReset();
  logoutMock.mockReset();
});

describe("web authentication screens", () => {
  it("initiates login and navigates to the backend authorization URL", async () => {
    const authorizationUrl = "https://tenant.example.test/authorize";
    const navigate = vi.fn();
    startLoginMock.mockResolvedValue(authorizationUrl);
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");

    render(<LoginScreen onNavigate={navigate} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith(authorizationUrl));
    expect(startLoginMock).toHaveBeenCalledOnce();
    expect(storageWrite).not.toHaveBeenCalled();
  });

  it("shows a generic login failure without exposing backend details", async () => {
    startLoginMock.mockRejectedValue(new Error("provider token leaked"));

    render(<LoginScreen onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sign-in is unavailable or could not be completed.",
    );
    expect(screen.queryByText(/provider token leaked/)).not.toBeInTheDocument();
  });

  it("consumes a successful callback, removes its query, and loads the app", async () => {
    window.history.replaceState(
      null,
      "",
      "/auth/callback?state=opaque-state&code=authorization-code",
    );
    completeLoginMock.mockResolvedValue();
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");

    render(<AuthCallbackPage />);

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/app"));
    expect(completeLoginMock).toHaveBeenCalledWith({
      state: "opaque-state",
      code: "authorization-code",
    });
    expect(window.location.search).toBe("");
    expect(storageWrite).not.toHaveBeenCalled();
  });

  it("sends a generic provider error to consume the transaction without displaying details", async () => {
    window.history.replaceState(
      null,
      "",
      "/auth/callback?state=opaque-state&error=access_denied&error_description=private-detail",
    );
    completeLoginMock.mockRejectedValue(new Error("private-detail"));

    render(<AuthCallbackPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please return to the sign-in page and try again.",
    );
    expect(completeLoginMock).toHaveBeenCalledWith({
      state: "opaque-state",
      error: "provider_error",
    });
    expect(window.location.search).toBe("");
    expect(screen.queryByText(/private-detail|access_denied/)).not.toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("rejects malformed or failed callbacks without claiming authentication", async () => {
    window.history.replaceState(
      null,
      "",
      "/auth/callback?state=opaque-state&code=authorization-code",
    );
    completeLoginMock.mockRejectedValue(
      new AuthClientError("unauthenticated", 401),
    );

    render(<AuthCallbackPage />);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("shows the authenticated landing only after the backend session check", async () => {
    sessionCsrfMock.mockResolvedValue("csrf-in-memory");

    render(<SessionScreen />);

    expect(await screen.findByText("You’re signed in.")).toBeInTheDocument();
    expect(sessionCsrfMock).toHaveBeenCalledOnce();
  });

  it("shows the unauthenticated state for a missing or expired session", async () => {
    sessionCsrfMock.mockRejectedValue(
      new AuthClientError("unauthenticated", 401),
    );

    render(<SessionScreen />);

    expect(await screen.findByText("You’re not signed in.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute(
      "href",
      "/",
    );
  });

  it("reports an unavailable backend and allows a new authoritative check", async () => {
    sessionCsrfMock
      .mockRejectedValueOnce(new AuthClientError("unavailable", 503))
      .mockResolvedValueOnce("csrf-after-recovery");

    render(<SessionScreen />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session could not be verified.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("You’re signed in.")).toBeInTheDocument();
    expect(sessionCsrfMock).toHaveBeenCalledTimes(2);
  });

  it("shows logout success only after server revocation returns successfully", async () => {
    sessionCsrfMock.mockResolvedValue("csrf-in-memory");
    logoutMock.mockResolvedValue();

    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByText("You’ve signed out.")).toBeInTheDocument();
    expect(logoutMock).toHaveBeenCalledWith("csrf-in-memory");
  });

  it("keeps the session state authoritative after a CSRF failure", async () => {
    sessionCsrfMock
      .mockResolvedValueOnce("old-csrf")
      .mockResolvedValueOnce("renewed-csrf");
    logoutMock.mockRejectedValue(new AuthClientError("rejected", 403));

    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    await waitFor(() => {
      expect(logoutMock).toHaveBeenCalledWith("old-csrf");
    });
    await waitFor(() => {
      expect(sessionCsrfMock).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText("Sign-out failed. Please try again."),
    ).toBeInTheDocument();
    expect(screen.queryByText("You’ve signed out.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(sessionCsrfMock).toHaveBeenCalledTimes(2);
  });

  it("does not report logout success when the outcome and session status are unavailable", async () => {
    sessionCsrfMock
      .mockResolvedValueOnce("csrf-in-memory")
      .mockRejectedValueOnce(new AuthClientError("unavailable", 503));
    logoutMock.mockRejectedValue(new AuthClientError("unavailable", 503));

    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByText("Your session status could not be confirmed."),
    ).toBeInTheDocument();
    expect(screen.queryByText("You’ve signed out.")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
