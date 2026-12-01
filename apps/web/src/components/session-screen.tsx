"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AuthClientError,
  fetchSessionCsrf,
  logoutWebSession,
} from "../lib/auth-client";
import styles from "./auth.module.css";

type SessionState =
  | "checking"
  | "authenticated"
  | "unauthenticated"
  | "unavailable";

export function SessionScreen() {
  const [sessionState, setSessionState] = useState<SessionState>("checking");
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  const checkSession = useCallback(async () => {
    setSessionState("checking");
    setLogoutError(null);
    setSignedOut(false);

    try {
      setCsrfToken(await fetchSessionCsrf());
      setSessionState("authenticated");
    } catch (error) {
      setCsrfToken(null);
      setSessionState(
        error instanceof AuthClientError && error.kind === "unauthenticated"
          ? "unauthenticated"
          : "unavailable",
      );
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  async function signOut() {
    if (!csrfToken) return;

    setLogoutPending(true);
    setSessionState("checking");
    setLogoutError(null);

    try {
      await logoutWebSession(csrfToken);
      setCsrfToken(null);
      setSessionState("unauthenticated");
      setSignedOut(true);
    } catch {
      setLogoutError("Sign-out could not be confirmed. Checking your session…");

      try {
        setCsrfToken(await fetchSessionCsrf());
        setSessionState("authenticated");
        setLogoutError("Sign-out failed. Please try again.");
      } catch (error) {
        setCsrfToken(null);
        if (
          error instanceof AuthClientError &&
          error.kind === "unauthenticated"
        ) {
          setSessionState("unauthenticated");
          setLogoutError("Your session has ended. Please sign in again.");
        } else {
          setSessionState("unavailable");
          setLogoutError("Your session status could not be confirmed.");
        }
      }
    } finally {
      setLogoutPending(false);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="app-title">
        <p className={styles.eyebrow}>Pronto+</p>
        <h1 id="app-title">Your account</h1>

        {sessionState === "checking" && (
          <p role="status">Checking your session…</p>
        )}

        {sessionState === "authenticated" && (
          <>
            <p role="status">You’re signed in.</p>
            {logoutError && (
              <p className={styles.error} role="alert">
                {logoutError}
              </p>
            )}
            <button
              className={styles.secondaryButton}
              type="button"
              onClick={signOut}
              disabled={logoutPending}
            >
              {logoutPending ? "Signing out…" : "Sign out"}
            </button>
          </>
        )}

        {sessionState === "unauthenticated" && (
          <>
            {signedOut ? (
              <p role="status">You’ve signed out.</p>
            ) : (
              <p role="status">You’re not signed in.</p>
            )}
            {logoutError && (
              <p className={styles.error} role="alert">
                {logoutError}
              </p>
            )}
            <Link className={styles.link} href="/">
              Go to sign in
            </Link>
          </>
        )}

        {sessionState === "unavailable" && (
          <>
            <p className={styles.error} role="alert">
              {logoutError ??
                "Your session could not be verified. Check your connection and try again."}
            </p>
            <button
              className={styles.secondaryButton}
              type="button"
              onClick={() => void checkSession()}
            >
              Try again
            </button>
          </>
        )}
      </section>
    </main>
  );
}
