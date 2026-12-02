"use client";
import { useState, type FormEvent } from "react";
import { CheckCircle2, KeyRound, Plus, ShieldCheck } from "lucide-react";
import {
  Badge,
  Copy,
  Empty,
  errorText,
  formatDate,
  Modal,
  Notice,
  request,
  useData,
  type KeyRecord,
} from "./shared";
const scopes: Record<string, string> = {
  "events:write": "Submit events",
  "events:read": "Read events",
  "events:read-write": "Read and submit events",
};
export function Keys({
  revision = 0,
  onChange,
}: {
  revision?: number;
  onChange?: () => void;
}) {
  const [local, setLocal] = useState(0),
    [creating, setCreating] = useState(false),
    [revoking, setRevoking] = useState<KeyRecord | null>(null),
    [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState(""),
    [secret, setSecret] = useState(""),
    [createdName, setCreatedName] = useState(""),
    [notice, setNotice] = useState("");
  const { data, error, refresh } = useData<{ keys: KeyRecord[] }>(
    "api-keys",
    revision + local,
  );
  const changed = () => {
    setLocal((x) => x + 1);
    onChange?.();
  };
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setActionError("");
    setNotice("");
    const form = new FormData(e.currentTarget);
    try {
      const res = await request<{ key: KeyRecord; secret: string }>(
        "api-keys",
        "POST",
        {
          name: form.get("name"),
          scope: form.get("scope"),
          expiresInDays: Number(form.get("days")),
        },
      );
      setSecret(res.secret);
      setCreatedName(res.key.name);
      changed();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setActionError("");
    try {
      await request("api-keys/" + revoking.id, "DELETE");
      setNotice(revoking.name + " has been revoked.");
      setRevoking(null);
      changed();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const closeCreate = () => {
    setCreating(false);
    setSecret("");
    setActionError("");
  };
  return (
    <section className="hr-view">
      <header className="hr-page-head">
        <div>
          <h1>API keys</h1>
          <p>Give applications scoped access to workspace events.</p>
        </div>
        <button
          className="button primary"
          onClick={() => {
            setCreating(true);
            setSecret("");
            setActionError("");
          }}
        >
          <Plus size={16} /> Create API key
        </button>
      </header>
      <div className="hr-panel">
        <div className="hr-toolbar">
          <h2>Workspace keys</h2>
          {data && <span className="hr-count">{data.keys.length}</span>}
        </div>
        <Notice>{error}</Notice>
        {error && (
          <button className="button small" onClick={refresh}>
            Try again
          </button>
        )}
        {notice && (
          <p className="hr-feedback" role="status">
            <CheckCircle2 size={15} />
            {notice}
          </p>
        )}
        {!data ? (
          !error && (
            <p className="hr-loading" role="status">
              Loading keys…
            </p>
          )
        ) : data.keys.length ? (
          <div className="hr-table-scroll">
            <table className="hr-table">
              <thead>
                <tr>
                  <th>Name / prefix</th>
                  <th>Scope</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th>Last used</th>
                  <th>
                    <span className="hr-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.keys.map((k) => {
                  const state = k.revokedAt
                    ? "revoked"
                    : k.expiresAt && Date.parse(k.expiresAt) <= Date.now()
                      ? "expired"
                      : "active";
                  return (
                    <tr key={k.id}>
                      <td>
                        <span className="hr-key-name">
                          <KeyRound size={15} />
                          {k.name}
                        </span>
                        <small className="hr-key-prefix">{k.prefix}…</small>
                      </td>
                      <td>{scopes[k.scope] || k.scope}</td>
                      <td>
                        <Badge value={state} />
                      </td>
                      <td>{formatDate(k.expiresAt)}</td>
                      <td>
                        {k.lastUsedAt ? formatDate(k.lastUsedAt) : "Never"}
                      </td>
                      <td>
                        {state === "active" && (
                          <button
                            className="button small"
                            onClick={() => {
                              setRevoking(k);
                              setActionError("");
                            }}
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<KeyRound size={23} />} title="No API keys yet">
            Create a key to submit or inspect events from your application.
          </Empty>
        )}
      </div>
      {creating && (
        <Modal
          title={secret ? "API key created" : "Create API key"}
          close={closeCreate}
        >
          {secret ? (
            <div className="hr-success">
              <span>
                <ShieldCheck size={25} />
              </span>
              <p>
                Copy the secret for <strong>{createdName}</strong> now. This is
                the only time the full key is displayed.
              </p>
              <div className="hr-code-line">
                <code>{secret}</code>
                <Copy value={secret} label="Copy key" />
              </div>
              <div className="hr-actions">
                <button className="button primary" onClick={closeCreate}>
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form className="hr-form" onSubmit={create}>
              <label>
                Key name
                <input
                  autoFocus
                  required
                  name="name"
                  placeholder="Billing service"
                  maxLength={80}
                />
              </label>
              <label>
                Access scope
                <select name="scope" defaultValue="events:write">
                  {Object.entries(scopes).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Expires after (days)
                <input
                  name="days"
                  type="number"
                  min="1"
                  max="365"
                  required
                  defaultValue="90"
                />
              </label>
              <Notice>{actionError}</Notice>
              <div className="hr-actions">
                <button type="button" className="button" onClick={closeCreate}>
                  Cancel
                </button>
                <button className="button primary" disabled={busy}>
                  {busy ? "Creating…" : "Create key"}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
      {revoking && (
        <Modal title="Revoke API key?" close={() => setRevoking(null)}>
          <p className="hr-body-text">
            Applications using <strong>{revoking.name}</strong> will immediately
            lose access with this key.
          </p>
          <Notice>{actionError}</Notice>
          <div className="hr-actions">
            <button
              className="button"
              disabled={busy}
              onClick={() => setRevoking(null)}
            >
              Cancel
            </button>
            <button
              className="button hr-danger"
              disabled={busy}
              onClick={revoke}
            >
              {busy ? "Revoking…" : "Revoke key"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
