import { defineConfig } from "@playwright/test";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:3469";
export default defineConfig({
  testDir: "./tests/e2e",
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: "npm start",
        url: baseURL,
        env: { PORT: "3469", HOOKRELAY_DB: ".data/e2e.sqlite" },
        reuseExistingServer: false,
      },
});
