import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, AuthRequiredError, apiGet, apiPost } from "../api";
import { AppPreviewDTO, SecretGroupDTO } from "../types";
import { IconClose } from "./Icons";
import { Badge, LoadingState } from "./Widgets";

export function ModalFrame({
  title,
  danger,
  wide,
  onClose,
  footer,
  children,
}: {
  title: string;
  danger?: boolean;
  wide?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${danger ? " danger" : ""}${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3 className="modal-title">{title}</h3>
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
      <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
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
      <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
      <form onSubmit={submit} className="field">
        <label className="field-label">
          Type <code className="accent">{word}</code> to go ahead
        </label>
        <input
          className="input mono"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={word}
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
  onUnlocked: (expiresAt?: string) => void;
  onClose: () => void;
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
    if (!password || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await apiPost<{ unlocked: boolean; authenticated?: boolean; expiresAt?: string }>(
        "/api/sudo/unlock",
        { password },
      );
      onUnlocked(res.expiresAt);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429 && error.retryAfter && !/\b\d+\s*s/i.test(error.message)) {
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
      title="Password for sudo"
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
      <p style={{ margin: 0 }}>
        {reason || "Actions that change the machine run as root. Your session stays unlocked for 15 minutes of activity."}
      </p>
      <form id="sudo-form" onSubmit={submit} className="field">
        <label className="field-label" htmlFor="sudo-pw">
          Account password
        </label>
        <input
          ref={pwRef}
          id="sudo-pw"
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
  const [editing, setEditing] = useState<{ name: string; note: string; set: boolean } | null>(null);
  const [val, setVal] = useState("");
  const [block, setBlock] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const valRef = useRef<HTMLInputElement>(null);
  const blockRef = useRef<HTMLTextAreaElement>(null);

  const clearInputs = () => {
    setVal("");
    setBlock("");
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
        title={`Remove ${confirmRemove}?`}
        body="Whatever reads it restarts without it."
        confirmLabel="Remove"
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
      title="Secrets"
      wide
      onClose={closeModal}
      footer={
        mode === "list" ? (
          <>
            <button type="button" className="btn" onClick={() => setMode("paste")} disabled={busy}>
              Paste .env block
            </button>
            <button type="button" className="btn btn-primary" onClick={closeModal} disabled={busy}>
              Done
            </button>
          </>
        ) : mode === "paste" ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setBlock("");
                if (blockRef.current) blockRef.current.value = "";
                setMode("list");
              }}
            >
              Back
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!block.trim() || busy}
              onClick={submitBlock}
            >
              {busy ? "Saving…" : "Save secrets"}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setVal("");
                if (valRef.current) valRef.current.value = "";
                setEditing(null);
                setMode("list");
              }}
            >
              Back
            </button>
            <button
              type="submit"
              form="secret-edit-form"
              className="btn btn-primary"
              disabled={!val.trim() || busy}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </>
        )
      }
    >
      {mode === "list" && (
        <>
          <div className="field-help">
            Saving a secret applies it and restarts the containers that read it. Values are write-only and never shown back.
          </div>
          {err && <div className="notice-box bad">{err}</div>}
          {!groups && !err && <LoadingState label="Reading secrets…" />}
          {groups && groups.length === 0 && <div className="dim">No secrets declared.</div>}
          {groups?.map((g, i) => (
            <div key={i} className="secret-group">
              {g.note && <div className="secret-group-note">{g.note}</div>}
              {g.keys.map((k) => (
                <div key={k.name} className="secret-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <code className="cell-main">{k.name}</code>
                    <Badge level={k.set ? "ok" : "none"}>{k.set ? "set" : "empty"}</Badge>
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => {
                        setEditing({ name: k.name, note: g.note, set: k.set });
                        setVal("");
                        setMode("edit");
                      }}
                    >
                      {k.set ? "Replace" : "Set"}
                    </button>
                    {k.set && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy}
                        onClick={() => setConfirmRemove(k.name)}
                      >
                        Remove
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
          <label className="field-label mono" htmlFor="secret-val">
            {editing.name}
          </label>
          {editing.note && <span className="field-help">{editing.note}</span>}
          <input
            ref={valRef}
            id="secret-val"
            type="password"
            className="input mono"
            placeholder={editing.set ? "Enter new value" : "Enter value"}
            value={val}
            onChange={(e) => setVal(e.target.value)}
            disabled={busy}
            autoComplete="new-password"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoFocus
          />
        </form>
      )}

      {mode === "paste" && (
        <div className="field">
          <label className="field-label" htmlFor="secret-block">
            Paste KEY=value lines
          </label>
          <span className="field-help">
            As in a .env file. Keys left empty are skipped.
          </span>
          <textarea
            ref={blockRef}
            id="secret-block"
            className="textarea"
            placeholder={"CF_API_TOKEN=...\nCF_ZONE_ID=..."}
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
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState<AppPreviewDTO | null>(null);

  const inspect = async (e: FormEvent) => {
    e.preventDefault();
    if (!line.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await apiPost<AppPreviewDTO>("/api/apps/preview", {
        line: line.trim(),
      });
      setPreview(res);
    } catch (e) {
      if (e instanceof AuthRequiredError) return;
      setErr(e instanceof Error ? e.message : "Couldn't read image");
    } finally {
      setBusy(false);
    }
  };

  if (preview) {
    const pinned = Boolean(preview.resolved && preview.resolved.includes("@sha256:"));
    return (
      <ModalFrame
        title={preview.name ? `Install ${preview.name}?` : "Install this app?"}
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
              {installing ? "Installing…" : "Install"}
            </button>
          </>
        }
      >
        <div className="field">
          <span className="field-label">Pinned image digest</span>
          <div className="preview-digest mono">{preview.resolved || "Unavailable"}</div>
        </div>
        {!pinned && (
          <div className="notice-box bad">
            Preview did not return a digest-pinned image reference (<code>@sha256:</code>). Installation is blocked.
          </div>
        )}
        {preview.summary && (
          <div className="field">
            <span className="field-label">Summary</span>
            <pre className="pre-box">{preview.summary}</pre>
          </div>
        )}
        <div className="field">
          <span className="field-label">Unit files</span>
          <pre className="pre-box pre-scroll">{preview.units || "(no unit files returned)"}</pre>
        </div>
        <div className="field-help">
          Review every systemd and Quadlet directive above. This app runs as the dashboard user and can read whatever this user can.
        </div>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Install an app"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="install-app-form" className="btn btn-primary" disabled={!line.trim() || busy}>
            {busy ? "Reading image…" : "Preview"}
          </button>
        </>
      }
    >
      <form id="install-app-form" onSubmit={inspect} className="field">
        <label className="field-label" htmlFor="app-line">
          Image reference and options
        </label>
        <span className="field-help">
          An image carrying a Citrine app, plus optional <code>--join &lt;containers&gt;</code> and <code>--env &lt;files&gt;</code>.
        </span>
        <input
          id="app-line"
          className="input mono"
          placeholder="ghcr.io/you/app:latest --join web,db"
          value={line}
          onChange={(e) => setLine(e.target.value)}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          autoFocus
        />
        {err && <span className="field-error">{err}</span>}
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
        const res = await apiGet<{ currentTag: string; runningVersion: string; tags: string[] }>("/api/system/versions");
        setData(res);
        if (!initRef.current) {
          initRef.current = true;
          setSelected(res.currentTag || "latest");
        }
      } catch (e) {
        if (e instanceof AuthRequiredError) return;
        setErr(e instanceof Error ? e.message : "Couldn't list versions");
      }
    })();
  }, []);

  return (
    <ModalFrame
      title="Move to which Citrine?"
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
            Continue
          </button>
        </>
      }
    >
      <div className="field-help">
        A version pins the machine there — nothing updates until you choose <code>latest</code> again.
      </div>
      {err && <div className="notice-box bad">{err}</div>}
      {!data && !err && <LoadingState label="Asking GHCR for versions…" />}
      {data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 320, overflowY: "auto" }}>
          {[
            { tag: "latest", label: "latest — follow every build" },
            ...(data.tags ?? []).map((v) => ({
              tag: v,
              label: v + (data.runningVersion === v ? " (running)" : ""),
            })),
          ].map((opt) => (
            <label
              key={opt.tag}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 10px",
                borderRadius: 6,
                border: `1px solid ${selected === opt.tag ? "var(--accent-border)" : "var(--border)"}`,
                background: selected === opt.tag ? "var(--surface-selected)" : "var(--bg-subtle)",
                cursor: "pointer",
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="radio"
                  name="citrine-version"
                  checked={selected === opt.tag}
                  onChange={() => setSelected(opt.tag)}
                />
                <span className="mono">{opt.label}</span>
              </span>
              {data.currentTag === opt.tag && <Badge level="ok">current</Badge>}
            </label>
          ))}
        </div>
      )}
    </ModalFrame>
  );
}

export function HelpModal({ shieldEnabled, onClose }: { shieldEnabled: boolean; onClose: () => void }) {
  const rows: [string, string][] = [
    [shieldEnabled ? "1–9, 0" : "1–9", "Switch tab"],
    ["r", "Refresh current view"],
    ["t", "Toggle tasks drawer"],
    ["`", "Toggle terminal drawer"],
    ["/", "Focus filter on Logs tab"],
    ["?", "Show this help"],
    ["Esc", "Close dialog or drawer"],
  ];
  return (
    <ModalFrame
      title="Keyboard shortcuts"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map(([k, desc]) => (
          <div key={k} style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span className="soft">{desc}</span>
            <kbd className="kbd">{k}</kbd>
          </div>
        ))}
      </div>
    </ModalFrame>
  );
}
