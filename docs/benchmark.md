# HookRelay delivery benchmark

Four concurrent producers sent 112 measured events to one verified endpoint through the local HTTP API. Acceptance took **7.55 ms at p50** and **13.75 ms at p95**. A burst of 32 events encountered HTTP 503 on the first attempt. All 32 recovered through the normal worker retry path.

| Measurement | Observations | p50 | p95 |
| --- | ---: | ---: | ---: |
| Acceptance, from the client's POST to the parsed 202 response | 112 | 7.55 ms | 13.75 ms |
| Queue delay, from the event creation timestamp to the first worker claim | 112 | 164 ms | 356 ms |
| Healthy delivery attempt, from claim to completion | 80 | 3 ms | 14 ms |
| Healthy end to end, from event creation to recorded delivery | 80 | 244 ms | 362 ms |
| Retry recovery, from the first 503 completion to the successful attempt's completion | 32 | 591 ms | 655 ms |

The worker handled deliveries sequentially in batches of up to 16, with a 10 ms pause between passes. During the burst, that queue wait accounted for most of the elapsed time before a healthy receiver recorded an event.

## Reproduce

From the HookRelay project root with dependencies installed, run:

```sh
npm run benchmark
```

The script creates a temporary file-backed SQLite database in WAL mode and a localhost server on an available port. It generates a fresh master key and workspace, creates a scoped ingestion key and verifies one built-in receiver. Both the producer's API call and the worker's signed receiver request travel over loopback HTTP. The receiver verifies the timestamp and HMAC and inserts a unique receipt. The SQL outbox and the delivery worker from the application are used throughout. The script closes the server and removes its temporary database at the end.

The run uses four warm-up events, then 80 healthy events and 32 events sent during a receiver outage. Each event's JSON payload is exactly 1,024 UTF-8 bytes before the event envelope. The receiver switches back to healthy after all 32 first failures have been persisted. Scheduled retries, jitter and retry waits run against the real clock. The script checks delivery counts, response codes and final receipt counts before printing results. Percentiles use the nearest-rank method. API acceptance uses the high-resolution client timer. Persisted worker timestamps have millisecond precision.

## Recorded environment

| Component | Value |
| --- | --- |
| Machine | Apple A18 Pro, 6 logical CPUs, 8 GiB memory |
| Runtime | Darwin 25.6.0 arm64, Node v26.7.0 |
| Storage | SQLite 3.53.4, local temporary file |
| Recorded rows, including warm-up | 116 events, 116 deliveries, 148 attempts, 116 unique receipts |

These figures characterize a single Node process serving local HTTP with the SQL-backed worker. Hosted D1 latency, cross-region network time, Redis/BullMQ scheduling and an external receiver each require their own measurements.
