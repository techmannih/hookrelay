"use client";
import { useState, type FormEvent } from "react";
import {
  Cable,
  CheckCircle2,
  CirclePause,
  CirclePlay,
  Plus,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import {
  Badge,
  Copy,
  Empty,
  errorText,
  eventTypes,
  formatDate,
  Modal,
  modes,
  Notice,
  request,
  useData,
  type Endpoint,
  type Mode,
} from "./shared";

type EditorProps = {
  endpoint?: Endpoint;
  close: () => void;
  saved: (id: string) => void;
};
function EndpointEditor({ endpoint, close, saved }: EditorProps) {
  const [name, setName] = useState(endpoint?.name || ""),
    [types, setTypes] = useState(
      endpoint?.subscriptions.join(", ") || "order.created",
    ),
    [mode, setMode] = useState<Mode>(endpoint?.mode || "success"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    const subscriptions = [...new Set(types.split(/[\s,]+/).filter(Boolean))];
    if (!subscriptions.length || subscriptions.length > 20) {
      setError("Choose between 1 and 20 event types.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ endpoint?: Endpoint; id?: string }>(
        endpoint ? "endpoints/" + endpoint.id : "endpoints",
        endpoint ? "PATCH" : "POST",
        { name: name.trim(), subscriptions, mode },
      );
      saved(result.endpoint?.id || result.id || endpoint?.id || "");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={endpoint ? "Edit endpoint" : "Register endpoint"}
      close={close}
    >
      <form className="hr-form" onSubmit={save}>
        <label>
          Endpoint name
          <input
            autoFocus
            required
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder="Order processing"
          />
        </label>
        <label>
          Subscriptions
          <textarea
            rows={2}
            required
            value={types}
            onChange={(e) => setTypes(e.target.value)}
            placeholder="order.created, order.updated"
          />
        </label>
        <p className="hr-hint">
          Separate event types with commas, or use * to subscribe to every type.
        </p>
        <div className="hr-suggestions" aria-label="Suggested event types">
          {eventTypes
            .filter((t) => !types.split(/[\s,]+/).includes(t))
            .slice(0, 3)
            .map((t) => (
              <button
                key={t}
                type="button"
                onClick={() =>
                  setTypes((v) => v.trimEnd() + (v.trim() ? ", " : "") + t)
                }
              >
                <Plus size={11} />
                {t}
              </button>
            ))}
        </div>
        <label>
          Demo receiver response
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            {Object.entries(modes).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <p className="hr-hint">
          HookRelay creates a built-in receiver. Change its response to test
          retries and recovery.
        </p>
        <Notice>{error}</Notice>
        <div className="hr-actions">
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button disabled={busy} className="button primary">
            {busy ? "Saving…" : endpoint ? "Save changes" : "Register endpoint"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Endpoints({
  revision = 0,
  onChange,
}: {
  revision?: number;
  onChange?: () => void;
}) {
  const [local, setLocal] = useState(0),
    [selected, setSelected] = useState(""),
    [editing, setEditing] = useState<Endpoint | "new" | null>(null),
    [busy, setBusy] = useState(""),
    [actionError, setActionError] = useState(""),
    [notice, setNotice] = useState("");
  const { data, error, refresh } = useData<{ endpoints: Endpoint[] }>(
    "endpoints",
    revision + local,
    5000,
  );
  const ep = data?.endpoints.find((e) => e.id === selected);
  const changed = () => {
    setLocal((x) => x + 1);
    onChange?.();
  };
  async function change(
    endpoint: Endpoint,
    action: "verify" | "active" | "mode",
    value?: Mode,
  ) {
    setBusy(endpoint.id);
    setActionError("");
    setNotice("");
    try {
      await request(
        "endpoints/" + endpoint.id + (action === "verify" ? "/verify" : ""),
        action === "verify" ? "POST" : "PATCH",
        action === "verify"
          ? {}
          : action === "mode"
            ? { mode: value }
            : { active: !endpoint.active },
      );
      setNotice(
        action === "verify"
          ? endpoint.name + " is verified."
          : action === "mode"
            ? "Receiver response updated."
            : endpoint.active
              ? "Endpoint paused."
              : "Endpoint enabled.",
      );
      changed();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy("");
    }
  }
  function open(id: string) {
    setSelected(id);
    setActionError("");
    setNotice("");
  }
  return (
    <section className="hr-view">
      <header className="hr-page-head">
        <div>
          <h1>Endpoints</h1>
          <p>Manage verified receivers and their event subscriptions.</p>
        </div>
        <button
          className="button primary"
          onClick={() => {
            setEditing("new");
            setActionError("");
            setNotice("");
          }}
        >
          <Plus size={16} /> Register endpoint
        </button>
      </header>
      <div className="hr-panel">
        <div className="hr-toolbar">
          <h2>Registered endpoints</h2>
          {data && <span className="hr-count">{data.endpoints.length}</span>}
        </div>
        <Notice>{error || (!selected && actionError)}</Notice>
        {!selected && notice && (
          <p className="hr-feedback" role="status">
            <CheckCircle2 size={15} />
            {notice}
          </p>
        )}
        {error && (
          <button className="button small" onClick={refresh}>
            Try again
          </button>
        )}
        {!data ? (
          !error && (
            <p className="hr-loading" role="status">
              Loading endpoints…
            </p>
          )
        ) : data.endpoints.length ? (
          <div className="hr-table-scroll">
            <table className="hr-table">
              <thead>
                <tr>
                  <th>Endpoint</th>
                  <th>Verification</th>
                  <th>Subscriptions</th>
                  <th>Receiver mode</th>
                </tr>
              </thead>
              <tbody>
                {data.endpoints.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <button className="hr-rowlink" onClick={() => open(e.id)}>
                        <span className="hr-list-id">
                          <span className="hr-square-icon">
                            <Cable size={15} />
                          </span>
                          <strong>{e.name}</strong>
                        </span>
                        <small>{e.active ? "Enabled" : "Paused"}</small>
                      </button>
                    </td>
                    <td>
                      <Badge value={e.verified ? "verified" : "unverified"} />
                    </td>
                    <td>
                      <div className="hr-tags">
                        {e.subscriptions.slice(0, 2).map((s) => (
                          <code key={s}>{s}</code>
                        ))}
                        {e.subscriptions.length > 2 && (
                          <span>+{e.subscriptions.length - 2}</span>
                        )}
                      </div>
                    </td>
                    <td>{modes[e.mode] || e.mode}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<Cable size={24} />} title="No endpoints yet">
            Register a receiver and verify it to start delivering events.
          </Empty>
        )}
      </div>
      {ep && (
        <Modal
          title={ep.name}
          eyebrow="Receiver endpoint"
          close={() => setSelected("")}
          wide
        >
          <div className="hr-chip-row">
            <Badge value={ep.verified ? "verified" : "unverified"} />
            <Badge value={ep.active ? "enabled" : "paused"} />
          </div>
          <section className="hr-block">
            <h3>
              <Radio size={16} /> Receiver address
            </h3>
            <div className="hr-code-line">
              <code>{new URL(ep.url, window.location.origin).href}</code>
              <Copy value={new URL(ep.url, window.location.origin).href} />
            </div>
          </section>
          <section className="hr-block">
            <h3>Subscriptions</h3>
            <div className="hr-tags">
              {ep.subscriptions.map((s) => (
                <code key={s}>{s}</code>
              ))}
            </div>
          </section>
          <div className="hr-simulator">
            <div>
              <h3>
                <SlidersHorizontal size={16} /> Demo receiver
              </h3>
              <p>Choose the response returned on the next delivery attempt.</p>
            </div>
            <label className="hr-sr" htmlFor="hr-receiver-mode">
              Receiver response
            </label>
            <select
              id="hr-receiver-mode"
              value={ep.mode}
              disabled={busy === ep.id}
              onChange={(e) => change(ep, "mode", e.target.value as Mode)}
            >
              {Object.entries(modes).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <small className="hr-muted">
            Registered {formatDate(ep.createdAt)}
          </small>
          <Notice>{actionError}</Notice>
          {notice && (
            <p className="hr-feedback" role="status">
              <CheckCircle2 size={15} />
              {notice}
            </p>
          )}
          <div className="hr-actions hr-actions-wrap">
            <button
              className="button small"
              disabled={!!busy}
              onClick={() => change(ep, "active")}
            >
              {ep.active ? <CirclePause size={15} /> : <CirclePlay size={15} />}{" "}
              {ep.active ? "Pause endpoint" : "Enable endpoint"}
            </button>
            <button className="button small" onClick={() => setEditing(ep)}>
              Edit endpoint
            </button>
            {!ep.verified && (
              <button
                className="button primary small"
                disabled={!!busy}
                onClick={() => change(ep, "verify")}
              >
                <ShieldCheck size={15} /> Verify endpoint
              </button>
            )}
          </div>
        </Modal>
      )}
      {editing && (
        <EndpointEditor
          endpoint={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
          saved={(id) => {
            setEditing(null);
            changed();
            setActionError("");
            setNotice("Endpoint saved.");
            if (id) setSelected(id);
          }}
        />
      )}
    </section>
  );
}
