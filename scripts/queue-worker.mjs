import { openRuntime } from "./runtime.mjs";
import { openQueueRuntime } from "./queue-runtime.mjs";

const runtime = await openRuntime();
let bridge;
try {
  bridge = openQueueRuntime({
    db: runtime.db,
    env: runtime.env,
    redisUrl: process.env.REDIS_URL,
    queueName: process.env.HOOKRELAY_QUEUE_NAME || "hookrelay-deliveries-v1",
  });
  console.log(
    process.env.REDIS_URL
      ? "HookRelay BullMQ worker started."
      : "HookRelay SQL worker started.",
  );
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
} finally {
  try {
    await bridge?.close();
  } finally {
    await runtime.close();
  }
}
