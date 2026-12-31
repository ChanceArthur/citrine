import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, AuthRequiredError, apiGet, apiPost } from "../api";
import { ago } from "../format";
import { AppPreviewDTO, Level, PasskeyDTO, SecretGroupDTO } from "../types";
import {
  CreationOptionsJSON,
  createPasskeyCredential,
  formatPasskeyError,
  isWebAuthnSupported,
  suggestPasskeyName,
} from "../webauthn";
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconClose,
  IconEye,
  IconEyeOff,
  IconKey,
  IconPasskey,
  IconPlus,
  IconTrash,
} from "./Icons";
import { Badge, CopyCode, LoadingState, ProgressBar, SearchInput, Spinner } from "./Widgets";

const modalStack: symbol[] = [];

export function ModalFrame({
  title,
  subtitle,
  danger,
  wide,
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  danger?: boolean;
  wide?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const id = Symbol("modal");
    modalStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && modalStack[modalStack.length - 1] === id) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      const idx = modalStack.lastIndexOf(id);
      if (idx >= 0) modalStack.splice(idx, 1);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${danger ? " danger" : ""}${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div className="modal-title-group">
            <h3 className="modal-title">{title}</h3>
            {subtitle && <p className="modal-sub">{subtitle}</p>}
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmModal({
  title,
  body,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ModalFrame
      title={title}
      danger={danger}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? "btn-danger-solid" : "btn-primary"}`}
            onClick={onConfirm}
            disabled={busy}
            autoFocus
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="modal-prose">{body}</div>
    </ModalFrame>
  );
}

export function TypedConfirmModal({
  title,
  body,
  word,
  confirmLabel,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  word: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: (typed: string) => void;
  onClose: () => void;
}) {
  const [val, setVal] = useState("");
  const match = val.trim() === word;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (match && !busy) onConfirm(val.trim());
  };

  return (
    <ModalFrame
      title={title}
      danger
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger-solid"
            onClick={() => match && onConfirm(val.trim())}
            disabled={!match || busy}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="notice-box bad">
        <IconAlertTriangle size={16} className="notice-icon" />
        <div className="modal-prose">{body}</div>
      </div>
      <form onSubmit={submit} className="field">
        <label className="field-label" htmlFor="typed-confirm-input">
          Type <code className="inline-code accent">{word}</code> to confirm this destructive action
        </label>
        <input
          id="typed-confirm-input"
          className="input mono"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={word}
          spellCheck={false}
          autoComplete="off"
          autoFocus
        />
      </form>
    </ModalFrame>
  );
}

export function SudoModal({
  reason,
  onUnlocked,
  onClose,
}: {
  reason?: string;
  onUnlocked: (expiresAt?: string, sessionExpiresAt?: string) => void;
  onClose: () => void;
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
    if (!password || busy) return;
    setBusy(true);
    setErr("");
    setReveal(false);
    try {
      const res = await apiPost<{
        unlocked: boolean;
        authenticated?: boolean;
        expiresAt?: string;
        sessionExpiresAt?: string;
      }>("/api/sudo/unlock", { password });
      onUnlocked(res.expiresAt, res.sessionExpiresAt ?? res.expiresAt);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 429 &&
        error.retryAfter &&
        !/\b\d+\s*s/i.test(error.message)
      ) {
        setErr(`${error.message} (try again in ${error.retryAfter}s)`);
      } else {
        setErr(error instanceof Error ? error.message : "Authentication failed");
      }
    } finally {
      setPw("");
      if (pwRef.current) pwRef.current.value = "";
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Confirm Server Password"
      subtitle="Privileged host operations run via sudo"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="sudo-form" className="btn btn-primary" disabled={!pw || busy}>
            {busy ? "Verifying…" : "Unlock"}
          </button>
        </>
      }
    >
      <p className="modal-prose">
        {reason ||
          "Actions that modify the host execute as root. Your session remains unlocked for 15 minutes of activity."}
      </p>
      <form id="sudo-form" onSubmit={submit} className="field">
        <label className="field-label" htmlFor="sudo-pw">
          Account password
        </label>
        <div className="password-wrap">
          <input
            ref={pwRef}
            id="sudo-pw"
            type={reveal ? "text" : "password"}
            className="input password-input"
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
        {err && <span className="field-error">{err}</span>}
      </form>
    </ModalFrame>
  );
}

export function SecretsModal({
  authenticated,
  onRequireAuth,
  onRunAction,
  onClose,
}: {
  authenticated: boolean;
  onRequireAuth?: () => void;
  onRunAction: (fn: () => Promise<void>) => void;
  onClose: () => void;
}) {
  const [groups, setGroups] = useState<SecretGroupDTO[] | null>(null);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"list" | "paste" | "edit">("list");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ name: string; note: string; set: boolean } | null>(null);
  const [val, setVal] = useState("");
  const [reveal, setReveal] = useState(false);
  const [block, setBlock] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const valRef = useRef<HTMLInputElement>(null);
  const blockRef = useRef<HTMLTextAreaElement>(null);

  const clearInputs = () => {
    setVal("");
    setBlock("");
    setReveal(false);
    if (valRef.current) valRef.current.value = "";
    if (blockRef.current) blockRef.current.value = "";
  };

  useEffect(() => {
    return () => {
      setVal("");
      setBlock("");
      if (valRef.current) valRef.current.value = "";
      if (blockRef.current) blockRef.current.value = "";
    };
  }, []);

  const closeModal = () => {
    if (busy) return;
    clearInputs();
    onClose();
  };

  useEffect(() => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    void (async () => {
      setErr("");
      try {
        const res = await apiGet<{ groups: SecretGroupDTO[] }>("/api/secrets");
        setGroups(res.groups ?? []);
      } catch (e) {
        if (e instanceof AuthRequiredError) return;
        setErr(e instanceof Error ? e.message : "Failed to load secrets");
      }
    })();
  }, [authenticated, onRequireAuth]);

  const counts = useMemo(() => {
    let set = 0;
    let total = 0;
    for (const g of groups ?? []) {
      for (const k of g.keys) {
        total++;
        if (k.set) set++;
      }
    }
    return { set, total };
  }, [groups]);

  const filteredGroups = useMemo(() => {
    if (!groups) return null;
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        keys: g.keys.filter(
          (k) => k.name.toLowerCase().includes(q) || (g.note && g.note.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.keys.length > 0);
  }, [groups, search]);

  const submitBlock = () => {
    const payload = block;
    if (!payload.trim() || busy) return;
    clearInputs();
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setBusy(true);
    onRunAction(async () => {
      try {
        await apiPost("/api/secrets/set", { block: payload });
        onClose();
      } finally {
        setBusy(false);
      }
    });
  };

  const submitValue = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const trimmed = val.trim();
    if (!trimmed || busy) return;
    const name = editing.name;
    clearInputs();
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setBusy(true);
    onRunAction(async () => {
      try {
        await apiPost("/api/secrets/set", { values: { [name]: trimmed } });
        onClose();
      } finally {
        setBusy(false);
      }
    });
  };

  if (confirmRemove) {
    return (
      <ConfirmModal
        title={`Unset ${confirmRemove}?`}
        body="Removes this secret from /etc/citrine/secrets.env and restarts containers or services that depend on it."
        confirmLabel="Remove secret"
        danger
        busy={busy}
        onClose={() => {
          if (!busy) setConfirmRemove(null);
        }}
        onConfirm={() => {
          if (busy) return;
          const name = confirmRemove;
          setConfirmRemove(null);
          if (!authenticated) {
            onRequireAuth?.();
            return;
          }
          setBusy(true);
          onRunAction(async () => {
            try {
              await apiPost("/api/secrets/unset", { name });
              onClose();
            } finally {
              setBusy(false);
            }
          });
        }}
      />
    );
  }

  return (
    <ModalFrame
      title="Secrets Vault"
      subtitle="Write-only credentials stored in /etc/citrine/secrets.env — existing values are never readable"
      wide
      onClose={closeModal}
      footer={
        mode === "list" ? (
          <button key="done" type="button" className="btn btn-primary" onClick={closeModal} disabled={busy}>
            Done
          </button>
        ) : mode === "paste" ? (
          <>
            <button
              key="back-paste"
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                clearInputs();
                setMode("list");
              }}
            >
              Back to keys
            </button>
            <button
              key="apply-paste"
              type="button"
              className="btn btn-primary"
              disabled={!block.trim() || busy}
              onClick={submitBlock}
            >
              {busy ? "Applying secrets…" : "Apply secrets"}
            </button>
          </>
        ) : (
          <>
            <button
              key="back-edit"
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                clearInputs();
                setEditing(null);
                setMode("list");
              }}
            >
              Back to keys
            </button>
            <button
              key="save-edit"
              type="submit"
              form="secret-edit-form"
              className="btn btn-primary"
              disabled={!val.trim() || busy}
            >
              {busy ? "Saving…" : "Save & apply"}
            </button>
          </>
        )
      }
    >
      {mode !== "edit" && (
        <div className="secrets-toolbar">
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn${mode === "list" ? " active" : ""}`}
              onClick={() => setMode("list")}
            >
              Declared Keys {counts.total > 0 ? `(${counts.set}/${counts.total})` : ""}
            </button>
            <button
              type="button"
              className={`seg-btn${mode === "paste" ? " active" : ""}`}
              onClick={() => setMode("paste")}
            >
              Bulk .env Import
            </button>
          </div>
          {mode === "list" && counts.total > 0 && (
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Filter secret keys…"
              className="secrets-search"
            />
          )}
        </div>
      )}

      {mode === "list" && (
        <>
          {counts.total > 0 && (
            <div className="secrets-progress">
              <div className="secrets-progress-head">
                <span className="muted">
                  <strong>{counts.set}</strong> of <strong>{counts.total}</strong> declared secrets configured
                </span>
                <span className="dim">Saving automatically restarts dependent workloads</span>
              </div>
              <ProgressBar frac={counts.set / counts.total} tone="ok" height={6} />
            </div>
          )}

          {err && <div className="notice-box bad">{err}</div>}
          {!groups && !err && <LoadingState label="Reading declared secret keys…" />}
          {filteredGroups && filteredGroups.length === 0 && (
            <div className="empty-inline">
              {search ? `No declared secret keys matching "${search}"` : "No secrets declared by this site."}
            </div>
          )}

          {filteredGroups?.map((g, i) => (
            <div key={i} className="secret-group">
              {g.note && <div className="secret-group-note">{g.note}</div>}
              {g.keys.map((k) => (
                <div key={k.name} className="secret-row">
                  <div className="secret-key-cell">
                    <IconKey size={14} className={k.set ? "lv-ok" : "dim"} />
                    <code className="cell-main mono">{k.name}</code>
                    <Badge level={k.set ? "ok" : "none"}>{k.set ? "Configured" : "Not set"}</Badge>
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className={`btn btn-sm${!k.set ? " btn-accent-soft" : ""}`}
                      disabled={busy}
                      onClick={() => {
                        setEditing({ name: k.name, note: g.note, set: k.set });
                        clearInputs();
                        setMode("edit");
                      }}
                    >
                      {k.set ? "Rotate" : "Configure"}
                    </button>
                    {k.set && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy}
                        onClick={() => setConfirmRemove(k.name)}
                      >
                        Unset
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </>
      )}

      {mode === "edit" && editing && (
        <form id="secret-edit-form" className="field" onSubmit={submitValue}>
          <div className="secret-edit-banner">
            <div className="secret-edit-head">
              <IconKey size={16} className="accent" />
              <code className="mono" style={{ fontSize: 14, fontWeight: 600 }}>
                {editing.name}
              </code>
              <Badge level={editing.set ? "ok" : "none"}>
                {editing.set ? "Replacing existing value" : "Setting new value"}
              </Badge>
            </div>
            {editing.note && <p className="field-help" style={{ margin: "6px 0 0" }}>{editing.note}</p>}
          </div>

          <label className="field-label" htmlFor="secret-val">
            Secret value
          </label>
          <div className="password-wrap">
            <input
              ref={valRef}
              id="secret-val"
              type={reveal ? "text" : "password"}
              className="input mono password-input"
              placeholder={editing.set ? "Paste replacement value…" : "Paste secret value…"}
              value={val}
              onChange={(e) => setVal(e.target.value)}
              disabled={busy}
              autoComplete="new-password"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              autoFocus
            />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setReveal((r) => !r)}
              tabIndex={-1}
              aria-label={reveal ? "Hide value" : "Show value"}
            >
              {reveal ? <IconEyeOff size={15} /> : <IconEye size={15} />}
            </button>
          </div>
          <span className="field-help">
            Single-line value. Passed via root stdin directly to <code>secrets set</code> without touching argv or journal logs.
          </span>
        </form>
      )}

      {mode === "paste" && (
        <div className="field">
          <label className="field-label" htmlFor="secret-block">
            Paste <code>KEY=value</code> assignments
          </label>
          <span className="field-help">
            Standard <code>.env</code> format. Blank keys and undeclared keys are rejected or skipped safely by <code>secrets</code>.
          </span>
          <textarea
            ref={blockRef}
            id="secret-block"
            className="textarea"
            placeholder={"CF_API_TOKEN=...\nCF_ZONE_ID=...\nRESTIC_PASSWORD=..."}
            value={block}
            onChange={(e) => setBlock(e.target.value)}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            autoFocus
          />
        </div>
      )}
    </ModalFrame>
  );
}

export function InstallAppModal({
  onRunAction,
  onClose,
}: {
  onRunAction: (fn: () => Promise<void>) => void;
  onClose: () => void;
}) {
  const [imageInput, setImageInput] = useState("");
  const [joinInput, setJoinInput] = useState("");
  const [envInput, setEnvInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState<AppPreviewDTO | null>(null);

  const composeLine = () => {
    const base = imageInput.trim();
    if (!base) return "";
    const parts = [base];
    if (joinInput.trim() && !base.includes("--join")) {
      parts.push("--join", joinInput.trim().replace(/\s+/g, ""));
    }
    if (envInput.trim() && !base.includes("--env")) {
      parts.push("--env", envInput.trim().replace(/\s+/g, ""));
    }
    return parts.join(" ");
  };

  const inspect = async (e: FormEvent) => {
    e.preventDefault();
    const line = composeLine();
    if (!line || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await apiPost<AppPreviewDTO>("/api/apps/preview", { line });
      setPreview(res);
    } catch (e) {
      if (e instanceof AuthRequiredError) return;
      setErr(e instanceof Error ? e.message : "Couldn't inspect app image");
    } finally {
      setBusy(false);
    }
  };

  if (preview) {
    const pinned = Boolean(preview.resolved && preview.resolved.includes("@sha256:"));
    return (
      <ModalFrame
        title={preview.name ? `Review & Install ${preview.name}` : "Review App Installation"}
        subtitle="Step 2 of 2 · Verify pinned OCI digest and generated Quadlet units"
        danger
        wide
        onClose={() => {
          if (!installing) onClose();
        }}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPreview(null)} disabled={installing}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-danger-solid"
              disabled={!pinned || installing}
              onClick={() => {
                if (!pinned || installing) return;
                setInstalling(true);
                onRunAction(async () => {
                  try {
                    await apiPost("/api/apps/install", {
                      image: preview.image,
                      resolved: preview.resolved,
                      join: preview.join,
                      env: preview.env,
                    });
                    onClose();
                  } finally {
                    setInstalling(false);
                  }
                });
              }}
            >
              {installing ? "Installing app…" : "Confirm & install app"}
            </button>
          </>
        }
      >
        <div className="wizard-steps">
          <span className="wizard-step done">
            <IconCheckCircle size={14} /> 1. Configure Image
          </span>
          <span className="wizard-sep" />
          <span className="wizard-step active">2. Verify Digest & Units</span>
        </div>

        <div className="field">
          <span className="field-label">Pinned OCI Image Digest</span>
          <div className="preview-digest">
            {preview.resolved ? <CopyCode value={preview.resolved} /> : <span className="lv-bad">Unavailable</span>}
          </div>
        </div>

        {(preview.join || preview.env) && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {preview.join && <Badge level="info">Joins networks: {preview.join}</Badge>}
            {preview.env && <Badge level="accent">Env files: {preview.env}</Badge>}
          </div>
        )}

        {!pinned && (
          <div className="notice-box bad">
            <IconAlertTriangle size={16} className="notice-icon" />
            <div>
              Preview did not return a digest-pinned image reference (<code>@sha256:</code>). Installation is blocked.
            </div>
          </div>
        )}

        {preview.summary && (
          <div className="field">
            <span className="field-label">Package Summary</span>
            <pre className="pre-box">{preview.summary}</pre>
          </div>
        )}

        <div className="field">
          <span className="field-label">Generated Systemd & Quadlet Units</span>
          <pre className="pre-box pre-scroll">{preview.units || "(no unit files returned)"}</pre>
        </div>

        <div className="notice-box warn">
          <IconAlertTriangle size={16} className="notice-icon" />
          <div>
            Inspect every Quadlet directive above carefully. Installed apps execute under the pool user account.
          </div>
        </div>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Install Citrine App"
      subtitle="Step 1 of 2 · Pull and inspect an OCI image containing a Citrine app definition"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            form="install-app-form"
            className="btn btn-primary"
            disabled={!imageInput.trim() || busy}
          >
            {busy ? "Inspecting image…" : "Inspect & preview →"}
          </button>
        </>
      }
    >
      <div className="wizard-steps">
        <span className="wizard-step active">1. Configure Image</span>
        <span className="wizard-sep" />
        <span className="wizard-step">2. Verify Digest & Units</span>
      </div>

      <form id="install-app-form" onSubmit={inspect} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="field">
          <label className="field-label" htmlFor="app-line">
            Container Image Reference
          </label>
          <input
            id="app-line"
            className="input mono"
            placeholder="ghcr.io/owner/app:latest"
            value={imageInput}
            onChange={(e) => setImageInput(e.target.value)}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            autoFocus
          />
          <span className="field-help">
            Registry image reference (you may also include inline <code>--join</code> or <code>--env</code> flags).
          </span>
        </div>

        <div className="grid-2" style={{ gap: 12 }}>
          <div className="field">
            <label className="field-label" htmlFor="app-join">
              Join Existing Containers <span className="dim">(optional)</span>
            </label>
            <input
              id="app-join"
              className="input mono"
              placeholder="web,db"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              disabled={busy}
              spellCheck={false}
            />
            <span className="field-help">Comma-separated containers attached to this app's network.</span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="app-env">
              Environment Files <span className="dim">(optional)</span>
            </label>
            <input
              id="app-env"
              className="input mono"
              placeholder="app.env"
              value={envInput}
              onChange={(e) => setEnvInput(e.target.value)}
              disabled={busy}
              spellCheck={false}
            />
            <span className="field-help">Comma-separated env files under <code>/etc/citrine/env/</code>.</span>
          </div>
        </div>

        {err && <div className="notice-box bad">{err}</div>}
      </form>
    </ModalFrame>
  );
}

export function VersionsModal({
  onPick,
  onClose,
}: {
  onPick: (tag: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<{ currentTag: string; runningVersion: string; tags: string[] } | null>(null);
  const [err, setErr] = useState("");
  const [selected, setSelected] = useState("latest");
  const initRef = useRef(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await apiGet<{ currentTag: string; runningVersion: string; tags: string[] }>(
          "/api/system/versions",
        );
        setData(res);
        if (!initRef.current) {
          initRef.current = true;
          setSelected(res.currentTag || "latest");
        }
      } catch (e) {
        if (e instanceof AuthRequiredError) return;
        setErr(e instanceof Error ? e.message : "Couldn't list OS versions from GHCR");
      }
    })();
  }, []);

  return (
    <ModalFrame
      title="Switch or Pin Citrine OS Version"
      subtitle="Choose automatic rolling updates or pin this host to a specific signed release"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!data}
            onClick={() => onPick(selected)}
          >
            Stage selected release
          </button>
        </>
      }
    >
      {err && <div className="notice-box bad">{err}</div>}
      {!data && !err && <LoadingState label="Querying GHCR for signed Citrine OS releases…" />}
      {data && (
        <div className="version-list">
          <label className={`version-option${selected === "latest" ? " selected" : ""}`}>
            <div className="version-option-main">
              <input
                type="radio"
                name="citrine-version"
                checked={selected === "latest"}
                onChange={() => setSelected("latest")}
              />
              <div>
                <div className="cell-main">
                  Rolling channel <code className="inline-code">:latest</code>
                </div>
                <div className="field-help">Automatically tracks and applies signed OS builds</div>
              </div>
            </div>
            {data.currentTag === "latest" && <Badge level="ok">Active track</Badge>}
          </label>

          <div className="version-divider">Pinned Releases (disables automatic upgrades)</div>

          {(data.tags ?? []).map((v) => (
            <label key={v} className={`version-option${selected === v ? " selected" : ""}`}>
              <div className="version-option-main">
                <input
                  type="radio"
                  name="citrine-version"
                  checked={selected === v}
                  onChange={() => setSelected(v)}
                />
                <span className="mono cell-main">{v}</span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {data.runningVersion === v && <Badge level="info">Booted</Badge>}
                {data.currentTag === v && <Badge level="warn">Pinned</Badge>}
              </div>
            </label>
          ))}
        </div>
      )}
    </ModalFrame>
  );
}

export function PasskeysModal({
  sudoUnlocked,
  onRunAction,
  onCountChange,
  onNotify,
  onClose,
}: {
  sudoUnlocked: boolean;
  onRunAction: (fn: () => Promise<void>) => void;
  onCountChange: (count: number) => void;
  onNotify: (level: Level, text: string) => void;
  onClose: () => void;
}) {
  const [passkeys, setPasskeys] = useState<PasskeyDTO[] | null>(null);
  const [supported, setSupported] = useState(true);
  const [rpId, setRpId] = useState("");
  const [name, setName] = useState(() => suggestPasskeyName());
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<PasskeyDTO | null>(null);

  const browserSupported = isWebAuthnSupported();

  useEffect(() => {
    let active = true;
    void (async () => {
      setErr("");
      try {
        const res = await apiGet<{ supported: boolean; rpId: string; passkeys: PasskeyDTO[] }>(
          "/api/passkeys",
        );
        if (!active) return;
        const list = res.passkeys ?? [];
        setPasskeys(list);
        setSupported(Boolean(res.supported) && browserSupported);
        setRpId(res.rpId || "");
        onCountChange(list.length);
      } catch (e) {
        if (!active || e instanceof AuthRequiredError) return;
        setErr(e instanceof Error ? e.message : "Failed to load passkeys");
      }
    })();
    return () => {
      active = false;
    };
  }, [browserSupported, onCountChange]);

  const registerPasskey = (e: FormEvent) => {
    e.preventDefault();
    if (!supported || busy) return;
    const label = name.trim() || suggestPasskeyName();
    setErr("");
    setBusy(true);
    onRunAction(async () => {
      setBusy(true);
      setErr("");
      try {
        const begin = await apiPost<{ challengeId: string; options: CreationOptionsJSON }>(
          "/api/passkeys/register/begin",
          {},
        );
        let credential: Record<string, unknown>;
        try {
          credential = await createPasskeyCredential(begin.options);
        } catch (webErr) {
          setErr(formatPasskeyError(webErr, "Passkey enrollment failed"));
          return;
        }
        const done = await apiPost<{ passkey: PasskeyDTO }>("/api/passkeys/register/finish", {
          challengeId: begin.challengeId,
          name: label,
          credential,
        });
        setPasskeys((prev) => {
          const next = [...(prev ?? []), done.passkey];
          onCountChange(next.length);
          return next;
        });
        setName(suggestPasskeyName());
        onNotify("ok", `Passkey "${done.passkey.name}" added`);
      } catch (error) {
        if (error instanceof AuthRequiredError) {
          throw error;
        }
        setErr(error instanceof Error ? error.message : "Couldn't add passkey");
      } finally {
        setBusy(false);
      }
    });
  };

  if (confirmRemove) {
    return (
      <ConfirmModal
        title={`Remove "${confirmRemove.name}"?`}
        body="This passkey will no longer sign in to this Citrine host. Your server account password always remains available."
        confirmLabel="Remove passkey"
        danger
        busy={busy}
        onClose={() => {
          if (!busy) setConfirmRemove(null);
        }}
        onConfirm={() => {
          if (busy) return;
          const target = confirmRemove;
          setConfirmRemove(null);
          setErr("");
          setBusy(true);
          onRunAction(async () => {
            setBusy(true);
            try {
              await apiPost("/api/passkeys/delete", { id: target.id });
              setPasskeys((prev) => {
                const next = (prev ?? []).filter((p) => p.id !== target.id);
                onCountChange(next.length);
                return next;
              });
              onNotify("ok", `Passkey "${target.name}" removed`);
            } catch (error) {
              if (error instanceof AuthRequiredError) {
                throw error;
              }
              setErr(error instanceof Error ? error.message : "Couldn't remove passkey");
            } finally {
              setBusy(false);
            }
          });
        }}
      />
    );
  }

  return (
    <ModalFrame
      title="Passkeys"
      subtitle="Biometric and hardware key sign-in for this dashboard — root actions still confirm your sudo password"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose} disabled={busy}>
          Done
        </button>
      }
    >
      {!supported && (
        <div className="notice-box info">
          <IconAlertTriangle size={16} className="notice-icon" />
          <div>
            Passkey enrollment requires opening this dashboard over your Tailscale HTTPS URL (
            <code>https://…ts.net</code>) or <code>localhost</code> in a WebAuthn-capable browser — raw IP addresses are not supported by WebAuthn.
          </div>
        </div>
      )}

      {supported && (
        <form onSubmit={registerPasskey} className="passkey-add-form">
          <div className="field" style={{ flex: 1, minWidth: 180 }}>
            <label className="field-label" htmlFor="passkey-name">
              Add a passkey{rpId ? ` for ${rpId}` : ""}
            </label>
            <input
              id="passkey-name"
              className="input"
              placeholder="e.g. MacBook Pro or YubiKey"
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? <Spinner size={14} /> : <IconPlus size={14} />}
            <span>{busy ? "Waiting for authenticator…" : "Add passkey"}</span>
          </button>
        </form>
      )}

      {!sudoUnlocked && (
        <span className="field-help">
          Adding or removing a passkey will ask for your server account password once to unlock sudo.
        </span>
      )}

      {err && (
        <div className="notice-box bad" role="alert">
          <IconAlertTriangle size={16} className="notice-icon" />
          <div>{err}</div>
        </div>
      )}

      {!passkeys && !err && <LoadingState label="Loading registered passkeys…" />}

      {passkeys && passkeys.length === 0 && (
        <div className="empty-inline">
          No passkeys registered yet. Add one above to unlock the dashboard with Touch ID, Face ID, or a security key.
        </div>
      )}

      {passkeys && passkeys.length > 0 && (
        <div className="secret-group">
          <div className="secret-group-note">
            Registered passkeys ({passkeys.length}) · Stored in <code>~/.config/citrine/passkeys.json</code>
          </div>
          {passkeys.map((pk) => (
            <div key={pk.id} className="secret-row">
              <div className="passkey-main">
                <div className="secret-key-cell">
                  <IconPasskey size={15} className={pk.currentOrigin ? "accent" : "dim"} />
                  <span className="cell-main">{pk.name}</span>
                  {pk.backedUp && <Badge level="ok">Synced</Badge>}
                  {!pk.currentOrigin && <Badge level="warn">Other host</Badge>}
                </div>
                <div className="passkey-sub">
                  <span className="mono">{pk.rpId}</span>
                  <span>·</span>
                  <span>Added {ago(pk.createdAt)}</span>
                  <span>·</span>
                  <span>{pk.lastUsedAt ? `Used ${ago(pk.lastUsedAt)}` : "Never used"}</span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={() => setConfirmRemove(pk)}
              >
                <IconTrash size={13} /> Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <span className="field-help">
        Your server account password always remains available for sign-in, recovery, and privileged root operations.
      </span>
    </ModalFrame>
  );
}

export function HelpModal({ shieldEnabled, onClose }: { shieldEnabled: boolean; onClose: () => void }) {
  const rows: [string, string][] = [
    ["⌘K / Ctrl+K", "Open command palette & quick jump"],
    [shieldEnabled ? "1–9, 0" : "1–9", "Jump directly to navigation section"],
    ["R", "Refresh active section telemetry"],
    ["T", "Toggle activity & tasks drawer"],
    ["`", "Toggle docked terminal workspace"],
    ["/", "Focus search / filter input"],
    ["?", "Open keyboard shortcuts reference"],
    ["Esc", "Close active dialog or drawer"],
  ];
  return (
    <ModalFrame
      title="Keyboard Shortcuts"
      subtitle="Navigate and operate Citrine without leaving the keyboard"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="shortcut-list">
        {rows.map(([k, desc]) => (
          <div key={k} className="shortcut-row">
            <span className="soft">{desc}</span>
            <kbd className="kbd">{k}</kbd>
          </div>
        ))}
      </div>
    </ModalFrame>
  );
}
