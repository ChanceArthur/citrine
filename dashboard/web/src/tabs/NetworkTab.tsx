import { useMemo, useState } from "react";
import { NetworkDTO } from "../types";
import { linkSpeed, rate } from "../format";
import {
  IconActivity,
  IconAlertTriangle,
  IconExternalLink,
  IconGlobe,
  IconServer,
} from "../components/Icons";
import {
  Badge,
  Card,
  CopyCode,
  Dot,
  EmptyState,
  ErrorNotice,
  LoadingState,
  SearchInput,
  Sparkline,
} from "../components/Widgets";

export function NetworkTab({ data }: { data?: NetworkDTO }) {
  const [peerSearch, setPeerSearch] = useState("");
  const [onlineOnly, setOnlineOnly] = useState(false);

  const peers = data?.peers ?? [];
  const filteredPeers = useMemo(() => {
    const q = peerSearch.trim().toLowerCase();
    return peers.filter((p) => {
      if (onlineOnly && !p.online) return false;
      if (!q) return true;
      return `${p.name} ${p.os} ${p.ip} ${p.status}`.toLowerCase().includes(q);
    });
  }, [peers, peerSearch, onlineOnly]);

  if (!data) {
    return <LoadingState label="Inspecting Tailnet mesh and host interfaces…" />;
  }

  return (
    <div className="page-stack">
      <Card
        title="Tailnet Mesh Identity"
        sub={data.version ? `Tailscale ${data.version}` : "Encrypted WireGuard mesh node"}
        icon={<IconGlobe size={18} />}
        actions={
          data.tailnetOk ? (
            <Badge level={data.level} dot>
              {data.state}
            </Badge>
          ) : undefined
        }
      >
        {data.tailnetLoading ? (
          <LoadingState label="Querying tailscaled daemon…" />
        ) : data.tailnetError ? (
          <ErrorNotice message={data.tailnetError} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="tailnet-identity-bar">
              <div>
                <span className="mini-stat-label">MagicDNS Hostname</span>
                <div style={{ marginTop: 4 }}>
                  <CopyCode value={data.dns} className="copy-code-lg" />
                </div>
              </div>

              {(data.ips ?? []).length > 0 && (
                <div>
                  <span className="mini-stat-label">Tailnet Addresses</span>
                  <div className="chip-list" style={{ marginTop: 4 }}>
                    {(data.ips ?? []).map((ip) => (
                      <CopyCode key={ip} value={ip} />
                    ))}
                  </div>
                </div>
              )}

              {((data.tags ?? []).length > 0 || data.exitOption) && (
                <div>
                  <span className="mini-stat-label">ACL Tags & Capabilities</span>
                  <div className="chip-list" style={{ marginTop: 4 }}>
                    {(data.tags ?? []).map((tag) => (
                      <Badge key={tag} level="accent">
                        {tag}
                      </Badge>
                    ))}
                    {data.exitOption && <Badge level="info">Exit node advertised</Badge>}
                  </div>
                </div>
              )}
            </div>

            {data.health && data.health.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {data.health.map((h, i) => (
                  <div key={i} className="notice-box warn">
                    <IconAlertTriangle size={16} className="notice-icon" />
                    <div>{h}</div>
                  </div>
                ))}
              </div>
            )}

            {data.routes && data.routes.length > 0 ? (
              <div className="detail-section">
                <div className="detail-section-title">Published Tailscale Serve Endpoints</div>
                <div className="routes-grid">
                  {data.routes.map((rt) => {
                    const isHTTP = !rt.target.startsWith("tcp ") && Boolean(data.dns);
                    const portNum = rt.port.split("/")[0];
                    const href = isHTTP
                      ? `https://${data.dns}${portNum === "443" ? "" : ":" + portNum}${rt.port.includes("/") ? rt.port.slice(rt.port.indexOf("/")) : ""}`
                      : undefined;
                    const inner = (
                      <>
                        <div className="route-card-top">
                          <span className="mono accent" style={{ fontWeight: 600 }}>
                            :{rt.port}
                          </span>
                          {href && <IconExternalLink size={13} className="muted" />}
                        </div>
                        <div className="route-card-target">{rt.servedBy}</div>
                        <div className="route-card-raw mono">{rt.target}</div>
                      </>
                    );
                    return href ? (
                      <a
                        key={rt.port}
                        className="route-card interactive"
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {inner}
                      </a>
                    ) : (
                      <div key={rt.port} className="route-card">
                        {inner}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : data.serveError ? (
              <div className="field-help">Tailscale Serve: {data.serveError}</div>
            ) : null}
          </div>
        )}
      </Card>

      <Card
        title="Network Interfaces"
        sub="Host links, assigned addresses, and live throughput"
        icon={<IconActivity size={18} />}
      >
        {data.ifacesLoading ? (
          <LoadingState label="Reading host network interfaces…" />
        ) : data.ifacesError ? (
          <ErrorNotice message={data.ifacesError} />
        ) : !data.interfaces || data.interfaces.length === 0 ? (
          <EmptyState title="No network interfaces reported" />
        ) : (
          <div className="iface-grid">
            {data.interfaces.map((it) => (
              <div key={it.name} className="iface-card">
                <div className="iface-card-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Dot level={it.level} pulse={it.level === "ok"} />
                    <span className="mono cell-main" style={{ fontSize: 14 }}>
                      {it.name}
                    </span>
                    <Badge level={it.level}>{it.state}</Badge>
                  </div>
                  {it.speed > 0 && <span className="num muted">{linkSpeed(it.speed)}</span>}
                </div>

                <div className="iface-addrs">
                  {(it.addrs ?? []).length > 0 ? (
                    (it.addrs ?? []).map((addr) => (
                      <code key={addr} className="inline-code mono">
                        {addr}
                      </code>
                    ))
                  ) : (
                    <span className="dim">No IP address assigned</span>
                  )}
                </div>

                <div className="iface-rates num">
                  <span>
                    <span className="dim">↓ </span>
                    {rate(it.rxRate)}
                  </span>
                  <span>
                    <span className="dim">↑ </span>
                    {rate(it.txRate)}
                  </span>
                </div>

                <Sparkline values={it.hist} color="var(--info)" height={28} responsive />
              </div>
            ))}
          </div>
        )}
      </Card>

      {peers.length > 0 && (
        <Card
          title="Tailnet Peers"
          sub={`${data.onlinePeers} of ${peers.length} mesh devices online`}
          icon={<IconServer size={18} />}
          actions={
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div className="segmented">
                <button
                  type="button"
                  className={`seg-btn${!onlineOnly ? " active" : ""}`}
                  onClick={() => setOnlineOnly(false)}
                >
                  All <span className="seg-count">{peers.length}</span>
                </button>
                <button
                  type="button"
                  className={`seg-btn${onlineOnly ? " active" : ""}`}
                  onClick={() => setOnlineOnly(true)}
                >
                  Online <span className="seg-count">{data.onlinePeers}</span>
                </button>
              </div>
              <SearchInput
                value={peerSearch}
                onChange={setPeerSearch}
                placeholder="Filter peers…"
              />
            </div>
          }
          flush
        >
          {filteredPeers.length === 0 ? (
            <EmptyState title="No peers match your filter" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Peer Device</th>
                    <th>Operating System</th>
                    <th>Tailnet IP</th>
                    <th>Connection Path</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPeers.map((p) => (
                    <tr key={p.name + p.ip}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Dot level={p.level} pulse={p.active} />
                          <span className="cell-main">{p.name}</span>
                          {p.exitNode && <Badge level="info">Exit node</Badge>}
                        </div>
                      </td>
                      <td>
                        {p.os ? <Badge>{p.os}</Badge> : <span className="dim">—</span>}
                      </td>
                      <td>{p.ip ? <CopyCode value={p.ip} /> : <span className="dim">—</span>}</td>
                      <td>
                        <span className={`lv-${p.level}`}>{p.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
