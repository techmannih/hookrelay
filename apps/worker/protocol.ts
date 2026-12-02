import { stmt, type DB } from "../../packages/db/db.ts";

export interface RelayEnv {
  RELAY_MASTER_KEY: string;
  RELAY_LOCAL_RECEIVER_ORIGIN?: string;
}

export class RelayError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Endpoint {
  id: string;
  workspace_id: string;
  destination: string;
  signing_ciphertext: string;
  receiver_mode: string;
}

const utf8 = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const aad = (wid: string, eid: string) =>
  utf8.encode("HookRelay/1/" + wid + "/" + eid);
async function master(env: RelayEnv) {
  try {
    const raw = unb64(env.RELAY_MASTER_KEY);
    if (raw.byteLength !== 32) throw new Error();
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  } catch {
    throw new RelayError(
      503,
      "key_unavailable",
      "The receiver signing service is unavailable.",
    );
  }
}

export async function prepareEndpointSecret(
  env: RelayEnv,
  wid: string,
  eid: string,
) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad(wid, eid) },
    await master(env),
    secret,
  );
  return b64(nonce) + "." + b64(new Uint8Array(encrypted));
}

async function signingKey(env: RelayEnv, endpoint: Endpoint) {
  const [nonce, box] = endpoint.signing_ciphertext.split(".");
  const raw = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: unb64(nonce),
      additionalData: aad(endpoint.workspace_id, endpoint.id),
    },
    await master(env),
    unb64(box),
  );
  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function signedBytes(
  timestamp: string,
  eventId: string,
  body: Uint8Array<ArrayBuffer>,
) {
  const prefix = utf8.encode(timestamp + "." + eventId + ".");
  const framed = new Uint8Array(prefix.byteLength + body.byteLength);
  framed.set(prefix);
  framed.set(body, prefix.byteLength);
  return framed;
}

export async function signedRequest(
  env: RelayEnv,
  endpoint: Endpoint,
  eventId: string,
  body: string,
  url: string,
) {
  const bytes = utf8.encode(body),
    timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(env, endpoint),
    signedBytes(timestamp, eventId, bytes),
  );
  return new Request(url, {
    method: "POST",
    body: bytes,
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      "X-Relay-Id": eventId,
      "X-Relay-Timestamp": timestamp,
      "X-Relay-Signature": b64(new Uint8Array(signature)),
    },
  });
}

export async function handleReceiver(
  request: Request,
  db: DB,
  env: RelayEnv,
  endpointId: string,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const timestamp = request.headers.get("X-Relay-Timestamp") || "";
  const eventId = request.headers.get("X-Relay-Id") || "";
  const signature = request.headers.get("X-Relay-Signature") || "";
  if (
    !/^\d{10,12}$/.test(timestamp) ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(eventId) ||
    !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return new Response(null, { status: 401 });
  const endpoint = await stmt(
    db,
    "SELECT * FROM endpoints WHERE id=?",
    endpointId,
  ).first<Endpoint>();
  if (!endpoint) return new Response(null, { status: 404 });
  // Enforce the limit during streaming, even when Content-Length is absent.
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 98304) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (
    !(await crypto.subtle.verify(
      "HMAC",
      await signingKey(env, endpoint),
      unb64(signature),
      signedBytes(timestamp, eventId, bytes),
    ))
  )
    return new Response(null, { status: 401 });
  let envelope: Record<string, unknown>;
  try {
    envelope = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!envelope || envelope.id !== eventId)
    return new Response(null, { status: 400 });
  if (
    envelope.type === "relay.verify" &&
    typeof envelope.challenge === "string"
  )
    return Response.json({ challenge: envelope.challenge });
  const mode = endpoint.receiver_mode;
  if (mode === "failure") return new Response(null, { status: 503 });
  if (mode === "timeout") return new Response(null, { status: 408 });
  if (mode === "rate-limit")
    return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
  if (mode === "bad-request") return new Response(null, { status: 400 });
  if (mode === "redirect")
    return new Response(null, {
      status: 302,
      headers: { Location: "/receiver-redirect-disabled" },
    });
  const insert = await stmt(
    db,
    `INSERT INTO receiver_receipts(endpoint_id,event_id,created_at) VALUES (?,?,?)
    ON CONFLICT(endpoint_id,event_id) DO NOTHING`,
    endpointId,
    eventId,
    new Date().toISOString(),
  ).run();
  return Response.json({
    received: true,
    duplicate: insert.meta.changes === 0,
  });
}

export async function sendToReceiver(
  db: DB,
  env: RelayEnv,
  endpoint: Endpoint,
  id: string,
  body: string,
) {
  if (endpoint.destination !== "demo")
    throw new RelayError(
      422,
      "destination_blocked",
      "Choose the built-in demo receiver.",
    );
  const path = "/internal/receivers/" + encodeURIComponent(endpoint.id);
  const origin = env.RELAY_LOCAL_RECEIVER_ORIGIN;
  // The deployment supplies the fixed local receiver address. No endpoint record
  // or event payload can supply any part of the origin.
  if (origin && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin))
    throw new RelayError(
      422,
      "destination_blocked",
      "The local receiver address is invalid.",
    );
  const request = await signedRequest(
    env,
    endpoint,
    id,
    body,
    (origin || "https://receiver.internal") + path,
  );
  return origin
    ? fetch(request, { redirect: "manual", signal: AbortSignal.timeout(2000) })
    : handleReceiver(request, db, env, endpoint.id);
}
