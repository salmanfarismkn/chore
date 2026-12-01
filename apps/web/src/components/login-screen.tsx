"use client";

import { useState } from "react";
import { startWebLogin } from "../lib/auth-client";
import styles from "./auth.module.css";

type LoginScreenProps = {
  onNavigate?: (authorizationUrl: string) => void;
};

export function LoginScreen({ onNavigate }: LoginScreenProps) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function beginSignIn() {
    setPending(true);
    setFailed(false);

    try {
      const authorizationUrl = await startWebLogin();
      if (onNavigate) {
        onNavigate(authorizationUrl);
      } else {
        window.location.assign(authorizationUrl);
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="login-title">
        <p className={styles.eyebrow}>Pronto+</p>
        <h1 id="login-title">Sign in to your account</h1>
        <p>
          Continue securely with your Pronto+ account. Your sign-in is verified
          by Pronto+ before a local session is created.
        </p>
        <button
          className={styles.primaryButton}
          type="button"
          onClick={beginSignIn}
          disabled={pending}
        >
          {pending ? "Connecting…" : "Sign in"}
        </button>
        {failed && (
          <p className={styles.error} role="alert">
            Sign-in is unavailable or could not be completed. Please try again.
          </p>
        )}
      </section>
    </main>
  );
}
