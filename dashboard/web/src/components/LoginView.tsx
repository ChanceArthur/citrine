import { FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "../api";
import { SudoMode } from "../types";
import { CitrineMark, IconLock, IconMoon, IconRefresh, IconSun } from "./Icons";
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
      <button
        type="button"
        className="btn btn-icon login-theme-btn"
        onClick={onToggleTheme}
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        aria-label="Toggle theme"
      >
        {theme === "dark" ? <IconSun /> : <IconMoon />}
      </button>

      <main className="login-card" aria-label="Sign in">
        <div className="login-head">
          <div className="login-brand">
            <CitrineMark size={32} />
            <span className="wordmark login-wordmark">Citrine</span>
          </div>
          <p className="login-sub">Sign in with the server account password to access this dashboard.</p>
        </div>

        {notice && (
          <div className="notice-box info" role="status">
            {notice}
          </div>
        )}

        {mode === "absent" ? (
          <div className="login-form">
            <div className="notice-box bad" role="alert">
              Web sign-in is unavailable because <code>sudo</code> is not configured on this host.
            </div>
            <button type="button" className="btn login-submit" onClick={onRetry} disabled={checking}>
              {checking ? <Spinner /> : <IconRefresh size={14} />}
              <span>{checking ? "Checking…" : "Retry"}</span>
            </button>
          </div>
        ) : mode === "asks" ? (
          <form onSubmit={submit} className="login-form">
            <div className="field">
              <label className="field-label" htmlFor="login-pw">
                Account password
              </label>
              <input
                ref={pwRef}
                id="login-pw"
                type="password"
                className="input"
                autoComplete="current-password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                disabled={busy}
                autoFocus
              />
            </div>

            {err && (
              <div className="notice-box bad" role="alert">
                {err}
              </div>
            )}

            <button type="submit" className="btn btn-primary login-submit" disabled={!pw || busy}>
              {busy ? <Spinner /> : <IconLock size={14} />}
              <span>{busy ? "Signing in…" : "Sign in"}</span>
            </button>
          </form>
        ) : (
          <div className="login-form">
            <div className="notice-box bad" role="alert">
              {statusError || "Unable to verify host authentication status right now."}
            </div>
            <button type="button" className="btn login-submit" onClick={onRetry} disabled={checking}>
              {checking ? <Spinner /> : <IconRefresh size={14} />}
              <span>{checking ? "Checking…" : "Retry"}</span>
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
