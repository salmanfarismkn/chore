"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { completeWebLogin } from "../../../src/lib/auth-client";
import styles from "../../../src/components/auth.module.css";

export default function AuthCallbackPage() {
  const router = useRouter();
  const started = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const callbackUrl = new URL(window.location.href);
    const states = callbackUrl.searchParams.getAll("state");
    const codes = callbackUrl.searchParams.getAll("code");
    const providerErrors = callbackUrl.searchParams.getAll("error");

    window.history.replaceState(null, "", callbackUrl.pathname);

    if (states.length !== 1 || !states[0]) {
      setFailed(true);
      return;
    }

    const callback:
      | { state: string; code: string }
      | { state: string; error: "provider_error" }
      | undefined =
      codes.length === 1 && codes[0] && providerErrors.length === 0
        ? { state: states[0], code: codes[0] }
        : codes.length === 0 &&
            providerErrors.length === 1 &&
            providerErrors[0]
          ? { state: states[0], error: "provider_error" }
          : undefined;

    if (!callback) {
      setFailed(true);
      return;
    }

    void completeWebLogin(callback)
      .then(() => router.replace("/app"))
      .catch(() => setFailed(true));
  }, [router]);

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="callback-title">
        <p className={styles.eyebrow}>Pronto+</p>
        <h1 id="callback-title">
          {failed ? "Sign-in could not be completed" : "Signing you in"}
        </h1>
        <p role={failed ? "alert" : "status"}>
          {failed
            ? "Please return to the sign-in page and try again."
            : "Verifying your sign-in securely…"}
        </p>
        {failed && (
          <Link className={styles.link} href="/">
            Return to sign in
          </Link>
        )}
      </section>
    </main>
  );
}
