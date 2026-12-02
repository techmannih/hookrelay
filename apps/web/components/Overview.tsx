"use client";
import { useEffect, useState } from "react";
import {
  Activity,
  Braces,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  Inbox,
  Layers2,
  RadioTower,
  Send,
  Webhook,
  Waypoints,
} from "lucide-react";
import {
  call,
  ConsoleRequestError,
  type Bucket,
  type DeliverySummary,
  type OverviewData,
  type View,
} from "./model";

function formatTime(s: string) {
  return new Date(s).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
function fmt(n: number) {
  return n.toLocaleString();
}
export function Status({ value }: { value: string }) {
  const val = value.toLowerCase();
  const text =
    val === "delivered"
      ? "Delivered"
      : val === "retrying"
        ? "Retrying"
        : val[0]?.toUpperCase() + val.slice(1).replaceAll("_", " ");
  return (
    <span className={"k-status k-status-" + val}>
      <i />
      {text}
    </span>
  );
}
function Volumes({ buckets }: { buckets: Bucket[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const wide = buckets.length > 24;
  const groups: Bucket[] = wide
    ? buckets.reduce<Bucket[]>((a, b, i) => {
        if (i % 7 === 0) a.push({ ...b });
        else {
          const g = a[a.length - 1];
          g.delivered += b.delivered;
          g.failed += b.failed;
          g.queued += b.queued;
          g.retrying += b.retrying;
        }
        return a;
      }, [])
    : buckets;
  const total = (b: Bucket) => b.delivered + b.failed + b.retrying + b.queued;
  const max = Math.max(4, ...groups.map(total));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const date = (b: Bucket) =>
    wide
      ? new Date(b.hour).toLocaleDateString([], { weekday: "short" }) +
        " " +
        formatTime(b.hour)
      : formatTime(b.hour);
  return (
    <div className="k-volume">
      <div className="k-chart" onMouseLeave={() => setHover(null)}>
        <div className="k-yaxis">
          {[4, 3, 2, 1, 0].map((i) => (
            <span key={i}>{i * step}</span>
          ))}
        </div>
        <div className="k-plot">
          <div className="k-gridlines">
            {[0, 1, 2, 3, 4].map((i) => (
              <i key={i} />
            ))}
          </div>
          <div className="k-bars">
            {groups.map((b, i) => (
              <button
                key={b.hour}
                aria-label={date(b) + ", " + total(b) + " deliveries"}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onMouseEnter={() => setHover(i)}
                onClick={() => setHover(hover === i ? null : i)}
                className={"k-bar-column" + (hover === i ? " k-bar-hover" : "")}
              >
                <span
                  className="k-bar-stack"
                  style={{ height: Math.max(0, (total(b) / top) * 100) + "%" }}
                >
                  {["failed", "retrying", "queued", "delivered"].map((key) => (
                    <i
                      key={key}
                      className={"k-bar-" + key}
                      style={{ flexGrow: b[key as keyof Omit<Bucket, "hour">] }}
                    />
                  ))}
                </span>
              </button>
            ))}
          </div>
          {hover !== null && groups[hover] && (
            <div
              className="k-tooltip"
              style={{
                left:
                  Math.max(
                    16,
                    Math.min(82, ((hover + 0.5) / groups.length) * 100),
                  ) + "%",
              }}
            >
              <strong>{date(groups[hover])}</strong>
              <span>
                {total(groups[hover])} deliveries · {groups[hover].failed}{" "}
                failed
              </span>
            </div>
          )}
        </div>
      </div>
      <div className="k-xaxis">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const b = groups[Math.round(f * (groups.length - 1))];
          return (
            <span key={f}>
              {b
                ? wide
                  ? new Date(b.hour).toLocaleDateString([], {
                      weekday: "short",
                    })
                  : formatTime(b.hour)
                : "—"}
            </span>
          );
        })}
      </div>
    </div>
  );
}
function RouteMap({ count }: { count: number }) {
  // Three lanes represent the first three configured receiver routes.
  return (
    <div className="k-route-map" aria-hidden="true">
      <svg viewBox="0 0 330 68" preserveAspectRatio="xMidYMid meet">
        <defs>
          <pattern
            id="relay-dots"
            width="8"
            height="8"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="2" cy="2" r=".65" fill="#7f8197" />
          </pattern>
        </defs>
        <rect
          x="0"
          y="0"
          width="330"
          height="68"
          fill="url(#relay-dots)"
          opacity=".5"
        />
        <g fill="none" stroke="#a392ff" strokeWidth="1.8">
          <path d="M63 34H136" />
          {count > 0 && <path d="M170 34h25q9 0 16-7l7-6q6-6 15-6h37" />}
          {count > 1 && <path d="M170 34h100" />}
          {count > 2 && <path d="M170 34h25q9 0 16 7l7 6q6 6 15 6h37" />}
        </g>
        <rect
          x="38"
          y="23"
          width="26"
          height="22"
          rx="4"
          fill="#302e48"
          stroke="#aba4d7"
        />
        <path
          d="m48 28-5 6 5 6m5-12 5 6-5 6"
          fill="none"
          stroke="#e1dbff"
          strokeWidth="1.6"
        />
        <rect
          x="135"
          y="19"
          width="36"
          height="30"
          rx="7"
          fill="#7661ff"
          stroke="#bbacff"
        />
        <path
          d="m142 35 5-9h7l-5 9zm10 6 5-9h7l-5 9z"
          fill="none"
          stroke="white"
          strokeWidth="1.7"
        />
        {[15, 34, 53].slice(0, Math.max(0, Math.min(3, count))).map((y) => (
          <g key={y}>
            <rect
              x="270"
              y={y - 5}
              width="18"
              height="10"
              rx="3"
              fill="#323443"
              stroke="#aca6cb"
            />
            <circle cx="284" cy={y} r="1.2" fill="#aff1c9" />
          </g>
        ))}
      </svg>
    </div>
  );
}
type Props = {
  revision: number;
  send: () => void;
  go: (v: View) => void;
  open: (id: string) => void;
};
export default function Overview({ revision, send, go, open }: Props) {
  const [hours, setHours] = useState(24),
    [data, setData] = useState<OverviewData | null>(null),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    let loading = false;
    const ctl = new AbortController();
    setData(null);
    async function update() {
      if (loading) return;
      loading = true;
      try {
        const d = await call<OverviewData>(
          "overview?hours=" + hours,
          "GET",
          undefined,
          ctl.signal,
        );
        if (alive) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (alive) {
          if (
            e instanceof ConsoleRequestError &&
            [401, 403, 404].includes(e.status)
          )
            setData(null);
          setError((e as Error).message);
        }
      } finally {
        loading = false;
      }
    }
    void update();
    const timer = setInterval(() => {
      if (!document.hidden) void update();
    }, 5000);
    return () => {
      alive = false;
      ctl.abort();
      clearInterval(timer);
    };
  }, [hours, revision, retry]);
  const t = data?.totals;
  const stats = [
    {
      title: "Events accepted",
      val: t ? fmt(t.events) : "—",
      note: "Persisted submissions",
      icon: Braces,
      color: "purple",
    },
    {
      title: "Deliveries",
      val: t ? fmt(t.deliveries) : "—",
      note: "Across subscribed endpoints",
      icon: Send,
      color: "blue",
    },
    {
      title: "Success rate",
      val: t?.successRate != null ? t.successRate.toFixed(1) + "%" : "—",
      note: "Of completed deliveries",
      icon: CheckCheck,
      color: "green",
    },
    {
      title: "Failed deliveries",
      val: t ? fmt(t.failed) : "—",
      note: "Available for replay",
      icon: CircleAlert,
      color: "orange",
    },
  ];
  return (
    <section className="k-overview">
      <header className="k-page-head">
        <div>
          <h1>Delivery overview</h1>
          <p>Monitor webhook traffic and inspect delivery outcomes.</p>
        </div>
        <div className="k-page-actions">
          <label className="k-select-range">
            <CalendarDays size={16} />
            <select
              aria-label="Overview time range"
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
            >
              <option value={24}>Last 24 hours</option>
              <option value={168}>Last 7 days</option>
            </select>
            <ChevronDown size={14} />
          </label>
          <button className="button primary" onClick={send}>
            <Send size={16} />
            Send event
          </button>
        </div>
      </header>
      {error && (
        <div role="alert" className="k-error">
          {error}
          <button
            className="button small"
            onClick={() => setRetry((r) => r + 1)}
          >
            Retry
          </button>
        </div>
      )}
      <div className="k-stats">
        {stats.map((s) => (
          <article className="k-stat" key={s.title}>
            <div className="k-stat-top">
              <span>{s.title}</span>
              <span className={"k-icon-bg " + s.color}>
                <s.icon size={17} />
              </span>
            </div>
            <strong>{s.val}</strong>
            <small>{s.note}</small>
          </article>
        ))}
      </div>
      <div className="k-middle">
        <article className="k-panel k-volume-card">
          <header className="k-panel-head">
            <div>
              <h2>Delivery volume</h2>
              <p>Outcomes by time of submission</p>
            </div>
            <div className="k-legend">
              <span>
                <i />
                Delivered
              </span>
              <span>
                <i />
                Failed
              </span>
              <span>
                <i />
                In flight
              </span>
            </div>
          </header>
          {data ? (
            <Volumes buckets={data.series} />
          ) : (
            <div className="k-chart-loading">Loading delivery history…</div>
          )}
        </article>
        <article className="k-panel k-receivers">
          <header className="k-panel-head">
            <h2>Receiver routes</h2>
            <button
              className="k-icon-button"
              aria-label="Manage endpoints"
              onClick={() => go("endpoints")}
            >
              <ChevronRight size={18} />
            </button>
          </header>
          <RouteMap
            count={
              data?.endpoints.filter((e) => e.verified && e.active).length ?? 0
            }
          />
          <div className="k-receiver-list">
            {data?.endpoints.slice(0, 3).map((e) => (
              <button key={e.id} onClick={() => go("endpoints")}>
                <Webhook size={15} />
                <span>{e.name}</span>
                <small className={e.active && e.verified ? "k-confirmed" : ""}>
                  {!e.active
                    ? "Paused"
                    : e.verified
                      ? "Verified"
                      : "Unverified"}
                </small>
              </button>
            ))}
            {data && !data.endpoints.length && (
              <button onClick={() => go("endpoints")}>
                <Webhook size={15} />
                Add your first endpoint
              </button>
            )}
          </div>
        </article>
      </div>
      <article className="k-panel">
        <header className="k-panel-head k-table-head">
          <div>
            <h2>Recent deliveries</h2>
            <p>Latest delivery activity across your endpoints</p>
          </div>
          <button className="button small" onClick={() => go("events")}>
            View events
          </button>
        </header>
        <div className="k-tablewrap">
          <table className="k-table">
            <thead>
              <tr>
                <th>Event type</th>
                <th>Endpoint</th>
                <th>Status</th>
                <th>HTTP</th>
                <th>Attempts</th>
                <th>Last update</th>
                <th>
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data?.deliveries.map((row) => (
                <DeliveryRow key={row.id} row={row} open={open} />
              ))}
            </tbody>
          </table>
        </div>
        {!data && !error && <p className="k-empty">Loading deliveries…</p>}
        {data && !data.deliveries.length && (
          <p className="k-empty">
            Send an event to see its delivery attempts here.
          </p>
        )}
      </article>
    </section>
  );
}
function DeliveryRow({
  row,
  open,
}: {
  row: DeliverySummary;
  open: (id: string) => void;
}) {
  return (
    <tr onClick={() => open(row.id)}>
      <td>
        <button
          className="k-event-name"
          onClick={(e) => {
            e.stopPropagation();
            open(row.id);
          }}
        >
          <span className="k-event-icon">
            <Activity size={14} />
          </span>
          {row.eventType}
        </button>
      </td>
      <td>{row.endpointName}</td>
      <td>
        <Status value={row.status} />
      </td>
      <td className="k-mono">{row.lastStatusCode ?? "—"}</td>
      <td className="k-mono">{row.attemptCount}</td>
      <td className="k-datetime">{formatTime(row.updatedAt)}</td>
      <td>
        <ChevronRight size={14} />
      </td>
    </tr>
  );
}
