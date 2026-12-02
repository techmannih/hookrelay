# HookRelay HTTP API

Use `/v1` for an integration and `/api` for the dashboard. Both prefixes expose the routes below. A successful submission returns **202 Accepted** once the event, outbox record and matching subscription targets have been saved together. Read the event's delivery records to see what happened at each receiver.

## Submit and inspect an event

In the console, create an endpoint subscribed to `order.created` and verify it. Create an API key with the `events:read-write` scope. The creation response is the one opportunity to copy the complete key. Set `HOOKRELAY_URL` to the local server or deployed service origin and `HOOKRELAY_KEY` to the key in your shell environment.

```sh
curl --fail-with-body -X POST "$HOOKRELAY_URL/v1/events" \
  -H "Authorization: Bearer $HOOKRELAY_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: checkout-1042' \
  --data '{"type":"order.created","payload":{"order_id":"ord_1042","total":74.5,"currency":"USD"}}'
```

Set `EVENT_ID` to the returned `event.id`. Fetching the event returns the payload, its deliveries and an ordered attempt history, including HTTP codes, durations, errors and replay numbers.

```sh
curl --fail-with-body "$HOOKRELAY_URL/v1/events/$EVENT_ID" \
  -H "Authorization: Bearer $HOOKRELAY_KEY"

curl --fail-with-body "$HOOKRELAY_URL/v1/deliveries?status=failed" \
  -H "Authorization: Bearer $HOOKRELAY_KEY"
```

Reusing an idempotency key with the same event type and equivalent JSON payload returns its original event and `duplicate: true`. Object property order is ignored and array order is significant. Reusing a key for different content returns 409. Each workspace has its own idempotency namespace. Omit the header to create independent events. Sending an empty key returns 400.

## Access

The dashboard uses a seven-day HTTP-only, SameSite=Lax session cookie. HTTPS responses add the Secure attribute. Workspace membership and session expiry are checked on each protected dashboard request. Application keys use the `Authorization: Bearer` header. The database stores a SHA-256 digest, a display prefix, scope and expiry for each key. Revocation and expiry take effect on the next authenticated request.

The browser also sends its displayed workspace ID in `X-HookRelay-Workspace` for workspace requests and sign-out. If another tab changes the active session, the server returns 409 with `workspace_changed` before performing the requested action. The console clears the old view and loads the active workspace. The session cookie supplies the caller's identity.

| Scope | Access |
| --- | --- |
| `events:write` | Submit an event |
| `events:read` | List and inspect events, deliveries and attempts |
| `events:read-write` | Both event submission and diagnostic reads |
| Dashboard session | The permissions above plus endpoint, key, replay and workspace administration |

## Accounts, keys and endpoints

| Method and path | Request | Response |
| --- | --- | --- |
| POST `/signup` | `name, email, password, workspaceName` | Session and a new empty workspace |
| POST `/login` | `email, password` | Session |
| POST `/demo` | Empty body | Session and an isolated seeded workspace, or the current demo workspace |
| GET `/session` | — | `{user, workspace}` with `workspace.demo` |
| POST `/logout` | Empty body | `{ok: true}` |
| GET `/api-keys` | — | `{keys}` with prefix, scope, creation, last use, expiry and revocation timestamps |
| POST `/api-keys` | `name, scope?, expiresInDays?` | 201, `{key, secret}` |
| DELETE `/api-keys/{id}` | — | `{ok: true}` |
| GET `/endpoints` or `/endpoints/{id}` | — | `{endpoints}` or `{endpoint}` |
| POST `/endpoints` | `name, subscriptions, mode?, destination?` | 201, `{endpoint}`, initially unverified |
| PATCH `/endpoints/{id}` | `name?, subscriptions?, active?, mode?` | `{endpoint}` |
| POST `/endpoints/{id}/verify` | Empty body | `{id, verified, verifiedAt}` after a signed challenge |

Key lifetime defaults to 90 days and accepts 1–365 days. A workspace supports up to 20 active keys and 20 endpoints. The endpoint destination allowlist contains the built-in `demo` receiver. Target URL fields and other destination names are rejected. Each endpoint accepts 1–20 event subscriptions, including `*` for all event types. Verified, active subscriptions are captured at acceptance time. Changing a subscription affects subsequently accepted events.

Receiver modes are `success` (200), `failure` (503), `bad_request` (400), `timeout` (simulated 408), `rate_limit` (429 with Retry-After), and `redirect` (302). The HTTP transport also enforces a request timeout. Signature checks and timestamp freshness apply to real delivery attempts in all modes. A normal built-in receiver keeps a unique receipt per endpoint and stable event ID.

## Events and delivery diagnostics

| Method and path | Request | Response |
| --- | --- | --- |
| POST `/events` | `type, payload` and optional `Idempotency-Key` header | 202, `{event, duplicate}` |
| GET `/events` | Optional `q, cursor` | `{events, nextCursor}` |
| GET `/events/{id}` | — | `{event, deliveries, attempts}` |
| GET `/deliveries` | Optional `q, status, cursor` | `{deliveries, nextCursor}` |
| GET `/deliveries/{id}` | — | `{delivery, event, attempts}` |
| GET `/deliveries/{id}/attempts` | — | `{attempts}` ordered by attempt number |
| POST `/deliveries/{id}/replay` | Dashboard session, failed delivery | 202, `{id, status: "queued"}`. Existing attempts are retained. |
| GET `/overview?hours=24` | Dashboard session, 24 or 168 hours | `{hours, totals, series, deliveries, endpoints}` |

Event payloads must be JSON objects of up to 16 KiB. The HTTP JSON body limit is 32 KiB. Event types and exact subscriptions are case-sensitive, start with an ASCII letter and allow letters, digits, underscores, dots, colons and hyphens up to 80 total characters. An idempotency key can contain up to 160 characters. The workspace budget is 120 submission attempts per minute and 60 manual replays per minute.

Event and delivery lists paginate at 50 rows. Pass the returned cursor unchanged through a URL query encoder. A null cursor marks the final page. Event search matches type or event ID. Delivery search matches the event type, endpoint name, delivery ID or event ID. Delivery states are `queued`, `processing`, `retrying`, `delivered` and `failed`. An event with zero deliveries is `queued` while the dispatcher is pending. Once the dispatcher finishes, `no_matches` means there were no matching active, verified subscriptions at acceptance. Individual deliveries expose the attempt count, latest status code and next attempt time. An in-progress attempt has a null `finishedAt` and duration. A finished attempt with a null status code has no confirmed receiver response. The overview groups current outcomes by delivery creation hour in UTC. Success rate is the percentage delivered among completed deliveries, and is null when none have completed.

A 2xx response completes the delivery. Network errors, 408, 429 and 5xx schedule up to five retries after the initial attempt. Other 4xx responses and all redirects end the run as failed. The first retry starts with 500 ms base delay, doubles thereafter and includes jitter. A 429 Retry-After can extend the delay up to 30 seconds. A manual replay starts another run on the original delivery and preserves earlier attempts.

## Errors

Responses carry `X-Request-ID`. Errors have the shape `{error: {code, message}, requestId}`. Invalid input returns 400, an expired or revoked credential 401, insufficient scope 403, and an inaccessible resource 404. Idempotency conflicts and replaying an ineligible delivery return 409. Oversized input returns 413, an unsupported content type 415, a failed challenge 422 and a rate or workspace limit 429.
