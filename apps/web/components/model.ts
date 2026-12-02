export type View =
  "overview" | "events" | "endpoints" | "failed" | "keys" | "quickstart";
export type UserSession = {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string; demo: boolean };
};
export type EndpointSummary = {
  id: string;
  name: string;
  mode: string;
  verified: boolean;
  active: boolean;
  url: string;
  subscriptions: string[];
};
export type DeliverySummary = {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointName: string;
  status: string;
  attemptCount: number;
  lastStatusCode: number | null;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
};
export type Bucket = {
  hour: string;
  delivered: number;
  failed: number;
  retrying: number;
  queued: number;
};
export type OverviewData = {
  hours: number;
  totals: {
    events: number;
    deliveries: number;
    delivered: number;
    failed: number;
    retrying: number;
    queued: number;
    successRate: number | null;
  };
  series: Bucket[];
  deliveries: DeliverySummary[];
  endpoints: EndpointSummary[];
};
let renderedWorkspace: string | null = null;
export function bindWorkspace(id: string | null) {
  renderedWorkspace = id;
}
export function expectedWorkspace(path: string) {
  return ["session", "login", "signup", "demo"].includes(path)
    ? null
    : renderedWorkspace;
}
export class ConsoleRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function requireCurrentWorkspace(expected: string | null) {
  if (expected && expected !== renderedWorkspace)
    throw new ConsoleRequestError(
      409,
      "The workspace changed during this request.",
    );
}
export function requestFailure(
  status: number,
  error: { code?: string; message?: string } | undefined,
  expected: string | null,
): never {
  if (
    expected &&
    expected === renderedWorkspace &&
    (status === 401 || error?.code === "workspace_changed")
  ) {
    window.dispatchEvent(
      new CustomEvent("hookrelay-session-change", { detail: status }),
    );
  }
  throw new ConsoleRequestError(
    status,
    error?.message || "The request could not be completed. Try again.",
  );
}
export async function call<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const expected = expectedWorkspace(path);
  const res = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(expected ? { "X-HookRelay-Workspace": expected } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  requireCurrentWorkspace(expected);
  if (!res.ok) requestFailure(res.status, data.error, expected);
  return data as T;
}
