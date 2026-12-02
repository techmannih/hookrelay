"use client";
import { useState, type FormEvent } from "react";
import {
  Activity,
  Braces,
  CheckCircle2,
  Clock3,
  CircleAlert,
  Inbox,
  Plus,
  RotateCcw,
  Send,
} from "lucide-react";
import {
  Badge,
  Copy,
  Empty,
  eventTypes,
  errorText,
  formatDate,
  Modal,
  Notice,
  request,
  SearchBox,
  shortId,
  useData,
  useSearch,
  useCursors,
  Pagination,
  type Attempt,
  type Delivery,
  type RelayEvent,
} from "./shared";

type EventDetails = {
  event: RelayEvent;
  deliveries: Delivery[];
  attempts: Attempt[];
};
type DeliveryDetails = {
  event: RelayEvent;
  delivery: Delivery;
  attempts: Attempt[];
};

function Attempts({
  attempts,
  endpoints = {},
}: {
  attempts: Attempt[];
  endpoints?: Record<string, string>;
}) {
  const ordered = [...attempts].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
  );
  return (
    <section className="hr-block">
      <h3>
        <Activity size={16} /> Attempt history
      </h3>
      {ordered.length ? (
        <ol className="hr-attempts">
          {ordered.map((a) => (
            <li key={a.id}>
              <span
                className={
                  "hr-attempt-pin " +
                  (!a.finishedAt
                    ? "hr-pin-waiting"
                    : a.statusCode && a.statusCode >= 200 && a.statusCode < 300
                      ? "hr-pin-ok"
                      : "hr-pin-error")
                }
              >
                {!a.finishedAt ? (
                  <Clock3 size={15} />
                ) : a.statusCode &&
                  a.statusCode >= 200 &&
                  a.statusCode < 300 ? (
                  <CheckCircle2 size={15} />
                ) : (
                  <CircleAlert size={15} />
                )}
              </span>
              <div>
                <strong>
                  Attempt {a.number}
                  {a.replayNumber ? " · Replay " + a.replayNumber : ""}
                </strong>
                {endpoints[a.deliveryId] && (
                  <small>{endpoints[a.deliveryId]}</small>
                )}
                <p>
                  {formatDate(a.createdAt, true)}
                  {a.durationMs !== null && (
                    <>
                      {" "}
                      <span>·</span> {Math.round(a.durationMs)} ms
                    </>
                  )}
                </p>
                {a.error && <small>{a.error}</small>}
              </div>
              <code>
                {!a.finishedAt
                  ? "In progress"
                  : (a.statusCode ?? "No response")}
              </code>
            </li>
          ))}
        </ol>
      ) : (
        <p className="hr-muted">No attempts recorded yet.</p>
      )}
    </section>
  );
}

function Payload({ event }: { event: RelayEvent }) {
  const text = JSON.stringify(event.payload, null, 2) ?? "{}";
  return (
    <section className="hr-block">
      <div className="hr-block-head">
        <h3>
          <Braces size={16} /> Event payload
        </h3>
        <Copy value={text} label="Copy JSON" />
      </div>
      <pre className="hr-payload">
        <code>{text}</code>
      </pre>
    </section>
  );
}
export function DeliveryDialog({
  deliveryId,
  onClose,
  onChange,
}: {
  deliveryId: string;
  onClose: () => void;
  onChange?: () => void;
}) {
  const { data, error, refresh } = useData<DeliveryDetails>(
    "deliveries/" + encodeURIComponent(deliveryId),
    0,
    2400,
  );
  const [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState("");
  async function replay() {
    setBusy(true);
    setActionError("");
    try {
      await request(
        "deliveries/" + encodeURIComponent(deliveryId) + "/replay",
        "POST",
        {},
      );
      refresh();
      onChange?.();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Delivery details"
      eyebrow={shortId(deliveryId)}
      close={onClose}
      wide
    >
      <Notice>{error || actionError}</Notice>
      {!data ? (
        !error && <p role="status">Loading delivery…</p>
      ) : (
        <>
          <div className="hr-detail-summary">
            <div>
              <span className="hr-muted">Event type</span>
              <strong>
                <code>{data.event.type}</code>
              </strong>
            </div>
            <Badge value={data.delivery.status} />
          </div>
          <dl className="hr-metadata">
            <div>
              <dt>Endpoint</dt>
              <dd>{data.delivery.endpointName}</dd>
            </div>
            <div>
              <dt>Last response</dt>
              <dd>{data.delivery.lastStatusCode ?? "—"}</dd>
            </div>
            <div>
              <dt>Next retry</dt>
              <dd>{formatDate(data.delivery.nextAttemptAt, true)}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{formatDate(data.delivery.createdAt, true)}</dd>
            </div>
          </dl>
          {data.delivery.status === "failed" && (
            <button
              className="button primary small"
              disabled={busy}
              onClick={replay}
            >
              <RotateCcw size={15} />
              {busy ? "Queueing…" : "Replay delivery"}
            </button>
          )}
          <Attempts attempts={data.attempts} />
          <Payload event={data.event} />
        </>
      )}
    </Modal>
  );
}
export function EventDialog({
  eventId,
  onClose,
  onChange,
}: {
  eventId: string;
  onClose: () => void;
  onChange?: () => void;
}) {
  const { data, error, refresh } = useData<EventDetails>(
    "events/" + encodeURIComponent(eventId),
    0,
    2600,
  );
  const [selected, setSelected] = useState("");
  return (
    <Modal
      title="Event details"
      eyebrow={shortId(eventId)}
      close={onClose}
      wide
    >
      <Notice>{error}</Notice>
      {!data ? (
        !error && <p role="status">Loading event…</p>
      ) : (
        <>
          <div className="hr-detail-summary">
            <div>
              <span className="hr-muted">Event type</span>
              <strong>
                <code>{data.event.type}</code>
              </strong>
            </div>
            {data.event.status && <Badge value={data.event.status} />}
          </div>
          <dl className="hr-metadata">
            <div>
              <dt>Event ID</dt>
              <dd>
                <code title={data.event.id}>{shortId(data.event.id)}</code>{" "}
                <Copy value={data.event.id} label="Copy" />
              </dd>
            </div>
            <div>
              <dt>Accepted at</dt>
              <dd>{formatDate(data.event.createdAt, true)}</dd>
            </div>
          </dl>
          <section className="hr-block">
            <h3>
              <Send size={16} /> Deliveries
            </h3>
            {data.deliveries.length ? (
              <div className="hr-del-targets">
                {data.deliveries.map((d) => (
                  <button
                    key={d.id}
                    className="hr-target"
                    onClick={() => setSelected(d.id)}
                  >
                    <span>
                      <strong>{d.endpointName}</strong>
                      <small>
                        {d.attemptCount}{" "}
                        {d.attemptCount === 1 ? "attempt" : "attempts"}
                        {d.nextAttemptAt
                          ? " · Next retry " + formatDate(d.nextAttemptAt, true)
                          : ""}
                      </small>
                    </span>
                    <Badge value={d.status} />
                  </button>
                ))}
              </div>
            ) : (
              <p className="hr-muted">
                {data.event.status === "no_matches"
                  ? "No active, verified endpoint was subscribed when this event was accepted."
                  : "The dispatcher has not created deliveries for this event yet."}
              </p>
            )}
          </section>
          <Attempts
            attempts={data.attempts}
            endpoints={Object.fromEntries(
              data.deliveries.map((d) => [d.id, d.endpointName]),
            )}
          />
          <Payload event={data.event} />
        </>
      )}
      {selected && (
        <DeliveryDialog
          deliveryId={selected}
          onClose={() => setSelected("")}
          onChange={() => {
            refresh();
            onChange?.();
          }}
        />
      )}
    </Modal>
  );
}
export function NewEventDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (eventId: string) => void;
}) {
  const [eventType, setEventType] = useState("order.created"),
    [json, setJson] = useState(
      '{\n  "orderId": "ord_2048",\n  "amount": 4200,\n  "currency": "USD"\n}',
    ),
    [key, setKey] = useState("");
  const [result, setResult] = useState<{
      event: { id: string };
      duplicate?: boolean;
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    let payload: unknown;
    try {
      payload = JSON.parse(json);
    } catch {
      setError(
        "The payload must be valid JSON. Check the commas, quotes and brackets.",
      );
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      setError("Use a JSON object for the event payload.");
      return;
    }
    if (new TextEncoder().encode(JSON.stringify(payload)).length > 16384) {
      setError("The payload must be 16 KiB or smaller.");
      return;
    }
    setBusy(true);
    try {
      setResult(
        await request<{ event: { id: string }; duplicate?: boolean }>(
          "events",
          "POST",
          { type: eventType.trim(), payload },
          { headers: key.trim() ? { "Idempotency-Key": key.trim() } : {} },
        ),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        result
          ? result.duplicate
            ? "Existing event returned"
            : "Event accepted"
          : "Send an event"
      }
      close={onClose}
    >
      {result ? (
        <div className="hr-success">
          <span>
            <CheckCircle2 size={26} />
          </span>
          <p>
            {result.duplicate
              ? "This key and payload already belong to an event. HookRelay returned its original ID."
              : "HookRelay saved the event. Follow its deliveries to see when each receiver responds."}
          </p>
          <div className="hr-code-line">
            <code>{result.event.id}</code>
            <Copy value={result.event.id} />
          </div>
          <div className="hr-actions">
            <button
              className="button primary"
              onClick={() => onCreated(result.event.id)}
            >
              View event
            </button>
          </div>
        </div>
      ) : (
        <form className="hr-form" onSubmit={send}>
          <label>
            Event type
            <input
              required
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              list="hr-event-types"
              placeholder="order.created"
              autoComplete="off"
              maxLength={80}
            />
          </label>
          <datalist id="hr-event-types">
            {eventTypes.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <label>
            JSON payload
            <textarea
              className="hr-json"
              rows={6}
              value={json}
              required
              spellCheck={false}
              onChange={(e) => setJson(e.target.value)}
            />
          </label>
          <label>
            Idempotency key <small>Optional</small>
            <input
              maxLength={160}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="order-2048-created"
            />
          </label>
          <p className="hr-hint">
            Repeat a key with the same payload to retrieve the original event.
          </p>
          <Notice>{error}</Notice>
          <div className="hr-actions">
            <button type="button" className="button" onClick={onClose}>
              Cancel
            </button>
            <button className="button primary" disabled={busy}>
              <Send size={15} />
              {busy ? "Sending…" : "Send event"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
export function Events({
  revision = 0,
  onChange,
}: {
  revision?: number;
  onChange?: () => void;
}) {
  const { search, setSearch, query } = useSearch(),
    [local, setLocal] = useState(0),
    [selected, setSelected] = useState(""),
    [compose, setCompose] = useState(false);
  const cursor = useCursors(query);
  const { data, error, refresh } = useData<{
    events: RelayEvent[];
    nextCursor: string | null;
  }>(
    "events?q=" +
      encodeURIComponent(query) +
      "&cursor=" +
      encodeURIComponent(cursor.cursor),
    revision + local,
    3200,
  );
  return (
    <section className="hr-view">
      <header className="hr-page-head">
        <div>
          <h1>Events</h1>
          <p>Inspect accepted events and follow their deliveries.</p>
        </div>
        <button className="button primary" onClick={() => setCompose(true)}>
          <Plus size={16} /> Send event
        </button>
      </header>
      <div className="hr-panel">
        <div className="hr-toolbar">
          <h2>Event log</h2>
          <SearchBox
            value={search}
            onChange={setSearch}
            label="Search events"
            placeholder="Search events…"
          />
        </div>
        <Notice>{error}</Notice>
        {error && (
          <button className="button small" onClick={refresh}>
            Try again
          </button>
        )}
        {!data ? (
          !error && (
            <p className="hr-loading" role="status">
              Loading events…
            </p>
          )
        ) : data.events.length ? (
          <div className="hr-table-scroll">
            <table className="hr-table">
              <thead>
                <tr>
                  <th>Event type</th>
                  <th>Status</th>
                  <th>Deliveries</th>
                  <th>Accepted</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <button
                        className="hr-rowlink"
                        aria-label={"Open " + e.type + " event " + e.id}
                        onClick={() => setSelected(e.id)}
                      >
                        <code>{e.type}</code>
                        <small>{shortId(e.id)}</small>
                      </button>
                    </td>
                    <td>
                      <Badge value={e.status} />
                    </td>
                    <td>
                      {e.delivered} / {e.deliveries} delivered
                    </td>
                    <td className="hr-nowr">{formatDate(e.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            icon={<Inbox size={22} />}
            title={query ? "No matching events" : "No events yet"}
          >
            {query
              ? "Try another event type or ID."
              : "Send an event to start tracking deliveries."}
          </Empty>
        )}
        <Pagination cursor={cursor} nextCursor={data?.nextCursor} />
      </div>
      {compose && (
        <NewEventDialog
          onClose={() => setCompose(false)}
          onCreated={(id) => {
            setCompose(false);
            setSelected(id);
            setLocal((x) => x + 1);
            onChange?.();
          }}
        />
      )}
      {selected && (
        <EventDialog
          eventId={selected}
          onClose={() => setSelected("")}
          onChange={onChange}
        />
      )}
    </section>
  );
}
export function Failed({
  revision = 0,
  onChange,
}: {
  revision?: number;
  onChange?: () => void;
}) {
  const { search, setSearch, query } = useSearch(),
    [selected, setSelected] = useState(""),
    [local, setLocal] = useState(0),
    [busy, setBusy] = useState(""),
    [actionError, setActionError] = useState(""),
    [notice, setNotice] = useState("");
  const cursor = useCursors(query);
  const { data, error, refresh } = useData<{
    deliveries: Delivery[];
    nextCursor: string | null;
  }>(
    "deliveries?status=failed&q=" +
      encodeURIComponent(query) +
      "&cursor=" +
      encodeURIComponent(cursor.cursor),
    revision + local,
    3000,
  );
  const changed = () => {
    setLocal((x) => x + 1);
    onChange?.();
  };
  async function replay(d: Delivery) {
    setBusy(d.id);
    setActionError("");
    setNotice("");
    try {
      await request("deliveries/" + d.id + "/replay", "POST", {});
      changed();
      setNotice(
        "Replay queued for " +
          d.endpointName +
          ". Its previous attempts are in the event log.",
      );
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="hr-view">
      <header className="hr-page-head">
        <div>
          <h1>Failed deliveries</h1>
          <p>
            Inspect terminal failures and replay a delivery after its receiver
            recovers.
          </p>
        </div>
      </header>
      <div className="hr-panel">
        <div className="hr-toolbar">
          <h2>Failure queue</h2>
          <SearchBox
            value={search}
            onChange={setSearch}
            label="Search failed deliveries"
            placeholder="Search failures…"
          />
        </div>
        <Notice>{error || actionError}</Notice>
        {notice && (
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
              Loading deliveries…
            </p>
          )
        ) : data.deliveries.length ? (
          <div className="hr-table-scroll">
            <table className="hr-table">
              <thead>
                <tr>
                  <th>Event / endpoint</th>
                  <th>Response</th>
                  <th>Attempts</th>
                  <th>Last update</th>
                  <th>
                    <span className="hr-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.deliveries.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <button
                        className="hr-rowlink"
                        onClick={() => setSelected(d.id)}
                      >
                        <code>{d.eventType}</code>
                        <small>{d.endpointName}</small>
                      </button>
                    </td>
                    <td>
                      <Badge
                        value="failed"
                        label={
                          d.lastStatusCode
                            ? String(d.lastStatusCode)
                            : "No response"
                        }
                      />
                    </td>
                    <td>{d.attemptCount}</td>
                    <td>{formatDate(d.updatedAt)}</td>
                    <td>
                      <button
                        className="button small"
                        onClick={() => replay(d)}
                        disabled={!!busy}
                      >
                        <RotateCcw size={13} />
                        {busy === d.id ? "Queueing…" : "Replay"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            icon={<CheckCircle2 size={24} />}
            title={query ? "No matching failures" : "No failed deliveries"}
          >
            {query
              ? "Try a different search."
              : "Deliveries that need manual attention will appear here."}
          </Empty>
        )}
        <Pagination cursor={cursor} nextCursor={data?.nextCursor} />
      </div>
      {selected && (
        <DeliveryDialog
          deliveryId={selected}
          onClose={() => setSelected("")}
          onChange={changed}
        />
      )}
    </section>
  );
}
