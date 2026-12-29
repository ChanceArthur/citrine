import { NetworkDTO } from "../types";
import { linkSpeed, rate } from "../format";
import { Badge, Card, Dot, ErrorNotice, LoadingState, Sparkline } from "../components/Widgets";

export function NetworkTab({ data }: { data?: NetworkDTO }) {
  if (!data) {
    return <LoadingState label="Reading network…" />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Card
        title="Tailnet"
        sub={data.version ? `tailscale ${data.version}` : undefined}
        actions={
          data.tailnetOk ? (
            <Badge level={data.level}>
              <Dot level={data.level} />
              {data.state}
            </Badge>
          ) : undefined
        }
      >
        {data.tailnetLoading ? (
          <LoadingState label="Asking tailscaled…" />
        ) : data.tailnetError ? (
          <ErrorNotice message={data.tailnetError} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="mono cell-main" style={{ fontSize: 14 }}>
                {data.dns}
              </span>
              {(data.ips ?? []).map((ip) => (
                <Badge key={ip}>{ip}</Badge>
              ))}
              {(data.tags ?? []).map((tag) => (
                <Badge key={tag} level="accent">
                  {tag}
                </Badge>
              ))}
              {data.exitOption && <Badge level="info">exit node offered</Badge>}
            </div>

            {data.health && data.health.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {data.health.map((h, i) => (
                  <div key={i} className="notice-box warn">
                    ! {h}
                  </div>
                ))}
              </div>
            )}

            {data.routes && data.routes.length > 0 ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", paddingTop: 6, borderTop: "1px solid var(--border)" }}>
                <span className="dim" style={{ fontSize: 12 }}>
                  Serves
                </span>
                {data.routes.map((rt) => {
                  const isHTTP = !rt.target.startsWith("tcp ") && data.dns;
                  const portNum = rt.port.split("/")[0];
                  const href = isHTTP
                    ? `https://${data.dns}${portNum === "443" ? "" : ":" + portNum}${rt.port.includes("/") ? rt.port.slice(rt.port.indexOf("/")) : ""}`
                    : undefined;
                  const content = (
                    <>
                      <span className="accent mono">:{rt.port}</span>
                      <span className="dim">→</span>
                      <span>{rt.servedBy}</span>
                    </>
                  );
                  return href ? (
                    <a
                      key={rt.port}
                      className="route-pill"
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {content}
                    </a>
                  ) : (
                    <span key={rt.port} className="route-pill">
                      {content}
                    </span>
                  );
                })}
              </div>
            ) : data.serveError ? (
              <div className="dim" style={{ fontSize: 12 }}>
                Serves: {data.serveError}
              </div>
            ) : null}
          </div>
        )}
      </Card>

      <Card title="Interfaces" flush>
        {data.ifacesLoading ? (
          <div style={{ padding: 14 }}>
            <LoadingState label="Reading interfaces…" />
          </div>
        ) : data.ifacesError ? (
          <div style={{ padding: 14 }}>
            <ErrorNotice message={data.ifacesError} />
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Interface</th>
                  <th>State</th>
                  <th>Addresses</th>
                  <th className="right">Speed</th>
                  <th>Traffic</th>
                  <th className="right">Activity</th>
                </tr>
              </thead>
              <tbody>
                {(data.interfaces ?? []).map((it) => (
                  <tr key={it.name}>
                    <td className="mono cell-main">{it.name}</td>
                    <td>
                      <span className={`cell-state lv-${it.level}`}>
                        <Dot level={it.level} />
                        {it.state}
                      </span>
                    </td>
                    <td className="mono cell-muted">{(it.addrs ?? []).join(", ") || "—"}</td>
                    <td className="right mono cell-muted">{linkSpeed(it.speed)}</td>
                    <td className="mono cell-muted" style={{ whiteSpace: "nowrap" }}>
                      <span className="dim">↓ </span>
                      {rate(it.rxRate)}
                      <span className="dim" style={{ marginLeft: 10 }}>↑ </span>
                      {rate(it.txRate)}
                    </td>
                    <td className="right">
                      <div style={{ display: "inline-flex", justifyContent: "flex-end" }}>
                        <Sparkline values={it.hist} color="var(--info)" width={92} height={18} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {data.peers && data.peers.length > 0 && (
        <Card title="Peers" sub={`${data.onlinePeers} of ${data.peers.length} online`} flush>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Peer</th>
                  <th>OS</th>
                  <th>Address</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.peers.map((p) => (
                  <tr key={p.name + p.ip}>
                    <td>
                      <span className="cell-state">
                        <Dot level={p.level} />
                        <span className="cell-main">{p.name}</span>
                      </span>
                    </td>
                    <td className="cell-dim">{p.os}</td>
                    <td className="mono cell-muted">{p.ip || "—"}</td>
                    <td className={`lv-${p.level}`}>{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
