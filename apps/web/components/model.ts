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
export async function call<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  if (!res.ok)
    throw new Error(
      data.error?.message || data.message || "Unable to complete the request.",
    );
  return data as T;
}
