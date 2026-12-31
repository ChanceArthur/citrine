import { FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "../api";
import { SudoMode } from "../types";
import {
  CitrineMark,
  IconAlertTriangle,
  IconEye,
  IconEyeOff,
  IconLock,
  IconMoon,
  IconRefresh,
  IconShield,
  IconSun,
} from "./Icons";
import { Spinner } from "./Widgets";

export function LoginView({
  mode,
  statusError,
  notice,
  checking,
  theme,
  onToggleTheme,
  onRetry,
  onAuthenticated,
}: {
  mode: SudoMode;
  statusError: string;
  notice: string;
  checking: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onRetry: () => void;
  onAuthenticated: (expiresAt: string | null, unlocked: boolean) => void;
}) {
  const [pw, setPw] = useState("");
  const [reveal, setReveal] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      setPw("");
      if (pwRef.current) pwRef.current.value = "";
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const password = pw;
    if (!password || busy || mode !== "asks") return;
    setBusy(true);
    setErr("");
    setReveal(false);
    let failed = false;
    try {
      const res = await apiPost<{ unlocked: boolean; authenticated?: boolean; expiresAt?: string }>(
        "/api/sudo/unlock",
        { password },
      );
      onAuthenticated(res.expiresAt ?? null, res.unlocked);
    } catch (error) {
      failed = true;
      if (error instanceof ApiError) {
        if (error.status === 429 && error.retryAfter && !/\b\d+\s*s/i.test(error.message)) {
          setErr(`${error.message} (try again in ${error.retryAfter}s)`);
        } else {
          setErr(error.message);
        }
      } else {
        setErr(error instanceof Error ? error.message : "Sign-in failed");
      }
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
              Enter the server account password to unlock host telemetry, workloads, and administration.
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
                  disabled={busy}
                  autoFocus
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

            <button type="submit" className="btn btn-primary login-submit" disabled={!pw || busy}>
              {busy ? <Spinner /> : <IconLock size={14} />}
              <span>{busy ? "Verifying credentials…" : "Unlock dashboard"}</span>
            </button>
          </form>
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
