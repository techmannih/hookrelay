import { Queue, Worker } from "bullmq";
import {
  dispatchOutbox,
  dueDeliveryIds,
  processDelivery,
  processDue,
} from "../apps/worker/relay.ts";

// Job IDs are stable across Redis restarts and across concurrent dispatchers.
// BullMQ reserves ":" inside custom IDs; API-generated delivery IDs use UUIDs.
export const deliveryJobId = (id) => "delivery-" + id;

export function openQueueRuntime({
  db,
  env,
  redisUrl,
  queueName = "hookrelay-deliveries-v1",
  pollMs = 500,
}) {
  let queue, worker;
  if (redisUrl) {
    queue = new Queue(queueName, {
      connection: { url: redisUrl, maxRetriesPerRequest: 1 },
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    worker = new Worker(
      queueName,
      (job) => processDelivery(db, env, job.data.deliveryId),
      {
        connection: { url: redisUrl, maxRetriesPerRequest: null },
        concurrency: 4,
        lockDuration: 15000,
        stalledInterval: 15000,
        maxStalledCount: 1,
      },
    );
    // Keep URLs, credentials, request bodies and driver error messages out of logs.
    queue.on("error", () => console.error("hookrelay.queue_connection_error"));
    worker.on("error", () =>
      console.error("hookrelay.worker_connection_error"),
    );
    worker.on("failed", () => console.error("hookrelay.queue_job_failed"));
  }

  async function dispatch() {
    if (!queue) return processDue(db, env, { limit: 32 });
    await dispatchOutbox(db, 32);
    const ids = await dueDeliveryIds(db, 32);
    for (const deliveryId of ids) {
      const jobId = deliveryJobId(deliveryId);
      const existing = await queue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        // An earlier process may have kept completed/failed BullMQ jobs. Retired
        // IDs must not prevent a SQL retry, lease recovery, or manual replay.
        if (state === "completed" || state === "failed")
          await existing.remove();
        else if (state !== "unknown") continue;
      }
      await queue.add("deliver", { deliveryId }, { jobId });
    }
  }

  let running,
    closed = false;
  function sweep() {
    if (closed) return Promise.resolve();
    if (!running)
      running = dispatch().finally(() => {
        running = undefined;
      });
    return running;
  }
  function poll() {
    sweep().catch(() => console.error("hookrelay.queue_dispatch_interrupted"));
  }
  const timer = setInterval(poll, pollMs);
  poll();
  return {
    sweep,
    async close() {
      closed = true;
      clearInterval(timer);
      await Promise.allSettled([running]);
      try {
        await worker?.close();
      } finally {
        await queue?.close();
      }
    },
  };
}
