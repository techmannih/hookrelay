"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ConsoleRequestError,
  expectedWorkspace,
  requestFailure,
  requireCurrentWorkspace,
} from "../model";
import { Check, Copy as CopyGlyph, Search, X } from "lucide-react";

export type Mode =
  "success" | "failure" | "bad_request" | "rate_limit" | "timeout" | "redirect";
export type Endpoint = {
  id: string;
  name: string;
  url: string;
  subscriptions: string[];
  mode: Mode;
  verified: boolean;
  active: boolean;
  createdAt: string;
};
export type Status =
  "queued" | "processing" | "retrying" | "delivered" | "failed";
export type Delivery = {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointName: string;
  status: Status;
  attemptCount: number;
  lastStatusCode: number | null;
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type Attempt = {
  id: string;
  deliveryId: string;
  number: number;
  replayNumber?: number;
  statusCode: number | null;
  durationMs: number | null;
  finishedAt: string | null;
  error: string | null;
  createdAt: string;
};
export type RelayEvent = {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
  deliveries: number;
  delivered: number;
  failed: number;
  status: string;
};
export type KeyRecord = {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};
export const modes: Record<Mode, string> = {
  success: "Healthy · 200",
  failure: "Unavailable · 503",
  rate_limit: "Rate limited · 429",
  bad_request: "Bad request · 400",
  timeout: "Request timeout · 408",
  redirect: "Redirect · 302",
};
export const eventTypes = [
  "order.created",
  "order.updated",
  "payment.succeeded",
  "payment.failed",
  "customer.created",
];
export const displayStatus = (s: string) =>
  s ? s[0].toUpperCase() + s.slice(1).replaceAll("_", " ") : "Unknown";
export const formatDate = (v: string | null | undefined, full = false) =>
  v
    ? new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        ...(full ? { second: "2-digit" as const } : {}),
      }).format(new Date(v))
    : "—";
export const shortId = (id: string) =>
  id.length > 20 ? id.slice(0, 9) + "…" + id.slice(-5) : id;
export const errorText = (e: unknown) =>
  e instanceof Error
    ? e.message
    : "The request could not be completed. Try again.";
export async function request<T>(
  path: string,
  method = "GET",
  data?: unknown,
  opts: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<T> {
  const expected = expectedWorkspace(path);
  const res = await fetch("/api/" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    signal: opts.signal,
    headers: {
      ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
      ...opts.headers,
      ...(expected ? { "X-HookRelay-Workspace": expected } : {}),
    },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
  });
  const result = await res.json().catch(() => ({}));
  requireCurrentWorkspace(expected);
  if (!res.ok) requestFailure(res.status, result.error, expected);
  return result as T;
}
export function useData<T>(path: string, revision = 0, poll = 0) {
  const [snapshot, setSnapshot] = useState<{ path: string; data: T } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    let latest = 0;
    setError("");
    const load = async () => {
      const sequence = ++latest;
      try {
        const data = await request<T>(path, "GET", undefined, {
          signal: ctl.signal,
        });
        if (!ctl.signal.aborted && sequence === latest) {
          setSnapshot({ path, data });
          setError("");
        }
      } catch (e) {
        if (!ctl.signal.aborted && sequence === latest) {
          if (
            e instanceof ConsoleRequestError &&
            [401, 403, 404].includes(e.status)
          )
            setSnapshot(null);
          setError(errorText(e));
        }
      }
    };
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = poll ? setInterval(refresh, poll) : null;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      ctl.abort();
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path, revision, reload, poll]);
  return {
    data: snapshot?.path === path ? snapshot.data : null,
    error,
    refresh: () => setReload((v) => v + 1),
  };
}
export function useSearch() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 170);
    return () => clearTimeout(t);
  }, [search]);
  return { search, setSearch, query };
}
export function SearchBox({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (s: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <label className="hr-search">
      <Search size={16} />
      <input
        aria-label={label}
        type="search"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return children ? (
    <div className="hr-notice" role="alert">
      {children}
    </div>
  ) : null;
}
export function Badge({ value, label }: { value: string; label?: string }) {
  return (
    <span
      className={
        "hr-badge hr-badge-" + value.toLowerCase().replace(/[^a-z0-9_-]/g, "")
      }
    >
      <i />
      {label || displayStatus(value)}
    </span>
  );
}
export function Modal({
  title,
  eyebrow,
  children,
  close,
  wide = false,
}: {
  title: string;
  eyebrow?: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog
      className={"hr-modal" + (wide ? " hr-modal-wide" : "")}
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="hr-modal-head">
        <div>
          {eyebrow && <span className="hr-kicker">{eyebrow}</span>}
          <h2 id={id}>{title}</h2>
        </div>
        <button
          type="button"
          className="hr-icon"
          aria-label="Close dialog"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="hr-modal-body">{children}</div>
    </dialog>
  );
}
export function Empty({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="hr-empty">
      <span className="hr-empty-icon">{icon}</span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}
export function Copy({
  value,
  label = "Copy",
  title,
}: {
  value: string;
  label?: string;
  title?: string;
}) {
  const [done, setDone] = useState(false),
    [manual, setManual] = useState(false);
  useEffect(() => {
    setDone(false);
    setManual(false);
  }, [value]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
    } catch {
      setManual(true);
    }
  }
  return (
    <>
      <button
        type="button"
        className="hr-copy"
        title={title || label}
        onClick={copy}
      >
        {done ? <Check size={14} /> : <CopyGlyph size={14} />}
        {done ? "Copied" : label}
      </button>
      {manual && (
        <input
          aria-label="Select and copy value"
          className="hr-manual-copy"
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          autoFocus
        />
      )}
    </>
  );
}

export function useCursors(query: string) {
  const [state, setState] = useState<{ query: string; after: string[] }>({
    query,
    after: [],
  });
  const after = state.query === query ? state.after : [];
  return {
    cursor: after.at(-1) || "",
    page: after.length + 1,
    next: (id: string) => setState({ query, after: [...after, id] }),
    prev: () => setState({ query, after: after.slice(0, -1) }),
  };
}
export function Pagination({
  cursor,
  nextCursor,
}: {
  cursor: ReturnType<typeof useCursors>;
  nextCursor?: string | null;
}) {
  if (cursor.page === 1 && !nextCursor) return null;
  return (
    <nav className="hr-pagination" aria-label="Result pages">
      <span>Page {cursor.page}</span>
      <button
        className="button small"
        disabled={cursor.page === 1}
        onClick={cursor.prev}
      >
        Previous
      </button>
      <button
        className="button small"
        disabled={!nextCursor}
        onClick={() => {
          if (nextCursor) cursor.next(nextCursor);
        }}
      >
        Next
      </button>
    </nav>
  );
}
