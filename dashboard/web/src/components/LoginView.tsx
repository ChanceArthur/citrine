import { FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "../api";
import { SudoMode } from "../types";
import {
  RequestOptionsJSON,
  formatPasskeyError,
  getPasskeyAssertion,
  isWebAuthnSupported,
} from "../webauthn";
import {
  CitrineMark,
  IconAlertTriangle,
  IconEye,
  IconEyeOff,
  IconLock,
  IconMoon,
  IconPasskey,
  IconRefresh,
  IconShield,
  IconSun,
} from "./Icons";
import { Spinner } from "./Widgets";

export function LoginView({
  mode,
  passkeysAvailable,
  statusError,
  notice,
  checking,
  theme,
  onToggleTheme,
  onRetry,
  onAuthenticated,
}: {
  mode: SudoMode;
  passkeysAvailable: boolean;
  statusError: string;
  notice: string;
  checking: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onRetry: () => void;
  onAuthenticated: (expiresAt: string | null, unlocked: boolean, sessionExpiresAt: string | null) => void;
}) {
  const [pw, setPw] = useState("");
  const [reveal, setReveal] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const pwRef = useRef<HTMLInputElement>(null);

  const showPasskey = mode === "asks" && passkeysAvailable && isWebAuthnSupported();
  const anyBusy = busy || passkeyBusy;

  useEffect(() => {
    return () => {
      setPw("");
      if (pwRef.current) pwRef.current.value = "";
    };
  }, []);

  const formatApiError = (error: unknown, fallback: string) => {
    if (error instanceof ApiError) {
      if (error.status === 429 && error.retryAfter && !/\b\d+\s*s/i.test(error.message)) {
        return `${error.message} (try again in ${error.retryAfter}s)`;
      }
      return error.message;
    }
    return formatPasskeyError(error, fallback);
  };

  const signInWithPasskey = async () => {
    if (anyBusy || !showPasskey) return;
    setPasskeyBusy(true);
    setErr("");
    try {
      const begin = await apiPost<{
        challengeId?: string;
        options?: RequestOptionsJSON;
        authenticated?: boolean;
        unlocked?: boolean;
        sessionExpiresAt?: string;
      }>("/api/passkeys/login/begin", {});
      if (begin.authenticated) {
        onAuthenticated(null, Boolean(begin.unlocked), begin.sessionExpiresAt ?? null);
        return;
      }
      if (!begin.challengeId || !begin.options) {
        throw new Error("Server returned an incomplete passkey challenge");
      }
      const credential = await getPasskeyAssertion(begin.options);
      const res = await apiPost<{
        authenticated?: boolean;
        unlocked?: boolean;
        sessionExpiresAt?: string;
      }>("/api/passkeys/login/finish", {
        challengeId: begin.challengeId,
        credential,
      });
      onAuthenticated(null, Boolean(res.unlocked), res.sessionExpiresAt ?? null);
    } catch (error) {
      setErr(formatApiError(error, "Passkey sign-in failed"));
    } finally {
      setPasskeyBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const password = pw;
    if (!password || anyBusy || mode !== "asks") return;
    setBusy(true);
    setErr("");
    setReveal(false);
    let failed = false;
    try {
      const res = await apiPost<{
        unlocked: boolean;
        authenticated?: boolean;
        expiresAt?: string;
        sessionExpiresAt?: string;
      }>("/api/sudo/unlock", { password });
      onAuthenticated(res.expiresAt ?? null, res.unlocked, res.sessionExpiresAt ?? res.expiresAt ?? null);
    } catch (error) {
      failed = true;
      setErr(formatApiError(error, "Sign-in failed"));
    } finally {
      setPw("");
      if (pwRef.current) pwRef.current.value = "";
      setBusy(false);
      if (failed) {
        setTimeout(() => pwRef.current?.focus(), 0);
      }
    }
  };

  return (
    <div className="login-shell">
      <div className="login-ambient" aria-hidden="true" />

      <button
        type="button"
        className="btn btn-icon login-theme-btn"
        onClick={onToggleTheme}
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        aria-label="Toggle theme"
      >
        {theme === "dark" ? <IconSun /> : <IconMoon />}
      </button>

      <main className="login-card" aria-label="Sign in to Citrine">
        <div className="login-head">
          <div className="login-emblem">
            <CitrineMark size={74} />
          </div>
          <div className="login-title-wrap">
            <h1 className="login-title">Citrine Console</h1>
            <p className="login-sub">
              {showPasskey
                ? "Sign in with a passkey or enter the server account password to unlock Citrine."
                : "Enter the server account password to unlock host telemetry, workloads, and administration."}
            </p>
          </div>
        </div>

        {notice && (
          <div className="notice-box info" role="status">
            <span>{notice}</span>
          </div>
        )}

        {mode === "absent" ? (
          <div className="login-form">
            <div className="notice-box bad" role="alert">
              <IconAlertTriangle size={16} className="notice-icon" />
              <div>
                Web sign-in is unavailable because <code>sudo</code> is not configured on this host.
              </div>
            </div>
            <button type="button" className="btn login-submit" onClick={onRetry} disabled={checking}>
              {checking ? <Spinner /> : <IconRefresh size={14} />}
              <span>{checking ? "Checking host…" : "Retry connection"}</span>
            </button>
          </div>
        ) : mode === "asks" ? (
          <div className="login-form">
            {showPasskey && (
              <>
                <button
                  type="button"
                  className="btn btn-primary login-submit"
                  onClick={() => void signInWithPasskey()}
                  disabled={anyBusy}
                >
                  {passkeyBusy ? <Spinner /> : <IconPasskey size={15} />}
                  <span>{passkeyBusy ? "Waiting for passkey…" : "Sign in with passkey"}</span>
                </button>
                <div className="login-divider" aria-hidden="true">
                  <span>or use server password</span>
                </div>
              </>
            )}

            <form onSubmit={submit} className="login-form">
              <div className="field">
                <label className="field-label" htmlFor="login-pw">
                  Server account password
                </label>
                <div className="password-wrap">
                  <input
                    ref={pwRef}
                    id="login-pw"
                    type={reveal ? "text" : "password"}
                    className="input password-input"
                    placeholder="Enter sudo password"
                    autoComplete="current-password"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={pw}
                    onChange={(e) => setPw(e.target.value)}
                    disabled={anyBusy}
                    autoFocus={!showPasskey}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setReveal((r) => !r)}
                    tabIndex={-1}
                    aria-label={reveal ? "Hide password" : "Show password"}
                    title={reveal ? "Hide password" : "Show password"}
                  >
                    {reveal ? <IconEyeOff size={15} /> : <IconEye size={15} />}
                  </button>
                </div>
              </div>

              {err && (
                <div className="notice-box bad" role="alert">
                  <IconAlertTriangle size={16} className="notice-icon" />
                  <div>{err}</div>
                </div>
              )}

              <button
                type="submit"
                className={`btn ${showPasskey ? "" : "btn-primary "}login-submit`}
                disabled={!pw || anyBusy}
              >
                {busy ? <Spinner /> : <IconLock size={14} />}
                <span>{busy ? "Verifying credentials…" : showPasskey ? "Unlock with password" : "Unlock dashboard"}</span>
              </button>
            </form>
          </div>
        ) : (
          <div className="login-form">
            <div className="notice-box bad" role="alert">
              <IconAlertTriangle size={16} className="notice-icon" />
              <div>{statusError || "Unable to verify host authentication status right now."}</div>
            </div>
            <button type="button" className="btn login-submit" onClick={onRetry} disabled={checking}>
              {checking ? <Spinner /> : <IconRefresh size={14} />}
              <span>{checking ? "Checking host…" : "Retry connection"}</span>
            </button>
          </div>
        )}

        <div className="login-foot">
          <IconShield size={13} />
          <span>Session auto-locks after 15 minutes of inactivity</span>
        </div>
      </main>
    </div>
  );
}
