export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}
export const missing = () =>
  fail(404, "not_found", "This item could not be found.");
export const denied = () =>
  fail(403, "forbidden", "Your role does not have access to this action.");
export function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}
export type Data = Record<string, unknown>;
export async function input(request: Request): Promise<Data> {
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  )
    return fail(415, "json_required", "Send an application/json request.");
  const reader = request.body?.getReader();
  if (!reader) return fail(400, "invalid_json", "A JSON object is required.");
  const decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 32768) {
      await reader.cancel();
      return fail(413, "too_large", "The request is too long.");
    }
    text += decoder.decode(value, { stream: true });
  }
  let body: unknown;
  try {
    body = JSON.parse(text + decoder.decode());
  } catch {
    return fail(400, "invalid_json", "A JSON object is required.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return fail(400, "invalid_json", "A JSON object is required.");
  return body as Data;
}
export function field(data: Data, key: string, max = 160): string {
  const raw = data[key];
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > max)
    return fail(
      400,
      "invalid_field",
      `Enter a valid ${key} (up to ${max} characters).`,
    );
  return value;
}
export function choice<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  if (!allowed.includes(value as T))
    return fail(400, "invalid_field", `Choose a valid ${label}.`);
  return value as T;
}
export const id = () => crypto.randomUUID();
export const iso = () => new Date().toISOString();
export const after = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();
