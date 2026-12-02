import { expect, test, type Page } from "@playwright/test";

async function openDemo(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Delivery overview" }),
  ).toBeVisible({
    timeout: 30000,
  });
}

async function navigate(page: Page, label: string) {
  await page.getByRole("link", { name: label, exact: true }).click();
  await expect(
    page.getByRole("heading", { name: label, exact: true }),
  ).toBeVisible();
}

async function configure(page: Page, name: string, type: string) {
  await navigate(page, "Endpoints");
  await page
    .getByRole("button", { name: "Register endpoint", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "Register endpoint" });
  await editor.getByLabel("Endpoint name").fill(name);
  await editor.getByLabel("Subscriptions").fill(type);
  await editor.getByRole("combobox").selectOption("failure");
  await editor.getByRole("button", { name: "Register endpoint" }).click();
  const receiver = page.getByRole("dialog", { name });
  await receiver.getByRole("button", { name: "Verify endpoint" }).click();
  await expect(receiver.getByText("Verified", { exact: true })).toBeVisible();
  await receiver.getByRole("button", { name: "Close dialog" }).click();
}

async function setReceiverMode(page: Page, name: string, mode: string) {
  await navigate(page, "Endpoints");
  await page.getByRole("button", { name: new RegExp(name) }).click();
  const receiver = page.getByRole("dialog", { name });
  await receiver.getByLabel("Receiver response").selectOption(mode);
  await expect(receiver.getByRole("status")).toContainText(
    "Receiver response updated",
  );
  await expect(receiver.getByLabel("Receiver response")).toHaveValue(mode);
  await receiver.getByRole("button", { name: "Close dialog" }).click();
}

async function submit(
  page: Page,
  type: string,
  key: string,
  duplicate = false,
) {
  await navigate(page, "Events");
  await page.getByRole("button", { name: "Send event", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Send an event" });
  await form.getByLabel("Event type").fill(type);
  await form.getByLabel("JSON payload").fill('{"orderId":"e2e-274"}');
  await form.getByLabel("Idempotency key").fill(key);
  await form.getByRole("button", { name: "Send event" }).click();
  const result = page.getByRole("dialog", {
    name: duplicate ? "Existing event returned" : "Event accepted",
  });
  await expect(result).toBeVisible();
  const id = await result.locator("code").textContent();
  if (!id) throw Error("A submitted event needs an ID");
  await result.getByRole("button", { name: "View event" }).click();
  return id;
}

test("a transient receiver failure recovers, and replay preserves a terminal failure", async ({
  page,
}) => {
  test.setTimeout(120000);
  const name = "Inventory receiver",
    type = "inventory.adjusted";
  await openDemo(page);
  await configure(page, name, type);
  const eventId = await submit(page, type, "retry-274");
  const details = page.getByRole("dialog", { name: "Event details" });
  await expect(details.getByText("503", { exact: true }).first()).toBeVisible({
    timeout: 25000,
  });
  await details.getByRole("button", { name: "Close dialog" }).click();
  await setReceiverMode(page, name, "success");
  await navigate(page, "Events");
  const search = page.getByRole("searchbox", { name: "Search events" });
  await search.fill(eventId);
  const eventRow = (id: string) =>
    page.getByRole("row").filter({
      has: page.getByRole("button", {
        name: "Open " + type + " event " + id,
        exact: true,
      }),
    });
  const row = eventRow(eventId);
  await expect(row).toHaveCount(1);
  await expect(row.getByText("Delivered", { exact: true })).toBeVisible({
    timeout: 40000,
  });
  await row.getByRole("button").click();
  await expect(details.getByText("503", { exact: true }).first()).toBeVisible();
  await expect(details.getByText("200", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "Close dialog" }).click();
  expect(await submit(page, type, "retry-274", true)).toBe(eventId);
  await details.getByRole("button", { name: "Close dialog" }).click();

  await setReceiverMode(page, name, "bad_request");
  const terminalId = await submit(page, type, "terminal-274");
  await expect(details.getByText("400", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await details.getByRole("button", { name: "Close dialog" }).click();
  await setReceiverMode(page, name, "success");
  await navigate(page, "Failed deliveries");
  await page
    .getByRole("searchbox", { name: "Search failed deliveries" })
    .fill(terminalId);
  const failure = page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: new RegExp(type) }) });
  await failure.getByRole("button", { name: "Replay", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Replay queued");
  await navigate(page, "Events");
  await search.fill(terminalId);
  await expect(
    eventRow(terminalId).getByText("Delivered", { exact: true }),
  ).toBeVisible({
    timeout: 18000,
  });
  await eventRow(terminalId).getByRole("button").click();
  await expect(details.getByText("400", { exact: true })).toBeVisible();
  await expect(details.getByText("200", { exact: true })).toBeVisible();
});

test("a mobile workspace can create and revoke a scoped key", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await navigate(page, "API keys");
  await page.getByRole("button", { name: "Create API key" }).click();
  const modal = page.getByRole("dialog", { name: "Create API key" });
  await modal.getByLabel("Key name").fill("Mobile demo");
  await modal.getByRole("combobox").selectOption("events:read");
  await modal.getByLabel("Expires after (days)").fill("30");
  await modal.getByRole("button", { name: "Create key", exact: true }).click();
  const result = page.getByRole("dialog", { name: "API key created" });
  await expect(result.locator("code")).toHaveText(/^hr_live_[0-9a-f]{64}$/);
  const full = await result.locator("code").textContent();
  await result.getByRole("button", { name: "Done" }).click();
  if (full) await expect(page.getByText(full, { exact: true })).toHaveCount(0);
  const row = page.getByRole("row", { name: /Mobile demo/ });
  await expect(row).toContainText("Read events");
  await row.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog", { name: "Revoke API key?" })
    .getByRole("button", { name: "Revoke key" })
    .click();
  await expect(row).toContainText("Revoked");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("a draft in an old tab cannot submit into a newly active workspace", async ({
  page,
}) => {
  await openDemo(page);
  await navigate(page, "Events");
  const eventList = await (await page.request.get("/api/events")).json();
  // Hold the original list stable to exercise a mutation issued before the next poll.
  await page.route("**/api/events?**", (route) =>
    route.fulfill({ json: eventList }),
  );
  await page.getByRole("button", { name: "Send event", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Send an event" });
  await form.getByLabel("Event type").fill("order.created");
  await form.getByLabel("JSON payload").fill('{"reference":"old-draft"}');
  const switched = await page.request.post("/api/signup", {
    data: {
      name: "Reviewer",
      workspaceName: "Fresh console",
      email: crypto.randomUUID() + "@example.test",
      password: "sample-lantern-84",
    },
  });
  expect(switched.status()).toBe(200);
  const blocked = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/events",
  );
  await form.getByRole("button", { name: "Send event" }).click();
  expect((await blocked).status()).toBe(409);
  await expect(form).toHaveCount(0);
  await expect(page.getByText("Fresh console", { exact: true })).toBeVisible();
  expect(
    (await (await page.request.get("/api/events")).json()).events,
  ).toHaveLength(0);
});

test("attempt history distinguishes in-flight, timed-out and finished HTTP work", async ({
  page,
}) => {
  await openDemo(page);
  await navigate(page, "Events");
  // Deterministic snapshots keep the short in-flight interval visible to the browser.
  await page.route("**/api/events/*", async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    const now = new Date().toISOString();
    const base = {
      deliveryId: "fixture",
      createdAt: now,
      replayNumber: 0,
      error: null,
    };
    detail.attempts = [
      {
        ...base,
        id: "attempt-a",
        number: 1,
        statusCode: null,
        durationMs: 2000,
        finishedAt: now,
      },
      {
        ...base,
        id: "attempt-b",
        number: 2,
        statusCode: 204,
        durationMs: 3,
        finishedAt: now,
      },
      {
        ...base,
        id: "attempt-c",
        number: 3,
        statusCode: null,
        durationMs: null,
        finishedAt: null,
      },
    ];
    await route.fulfill({ response, json: detail });
  });
  await page
    .getByRole("button", { name: /^Open .+ event / })
    .first()
    .click();
  const history = page
    .getByRole("dialog", { name: "Event details" })
    .getByRole("list");
  await expect(
    history.getByRole("listitem").filter({ hasText: "Attempt 1" }),
  ).toContainText("No response");
  await expect(
    history.getByRole("listitem").filter({ hasText: "Attempt 2" }),
  ).toContainText("204");
  const pending = history
    .getByRole("listitem")
    .filter({ hasText: "Attempt 3" });
  await expect(pending).toContainText("In progress");
  await expect(pending).not.toContainText("0 ms");
});
