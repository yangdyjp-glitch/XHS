import assert from "node:assert/strict";
import test from "node:test";
import { findCollectionAgent, minAgentVersion } from "../client/src/lib/collection-agent.ts";

const primary = "http://127.0.0.1:19527";
const upgrade = "http://127.0.0.1:19528";
const current = { status: "ok", service: "compass-collector", version: "2.5.1" };

test("keeps a compatible helper on the original port", async (t) => {
  const probe = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "ok", version: "2.5" }));
  assert.deepEqual(await findCollectionAgent(minAgentVersion), { status: "online", url: primary });
  assert.deepEqual(probe.mock.calls.map((call) => call.arguments[0]), [primary + "/health"]);
});

test("uses the upgrade port when the primary is outdated or unreadable from TYAI", async (t) => {
  let primaryReadable = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === upgrade + "/health") return Response.json(current);
    if (!primaryReadable) throw new TypeError("Origin unavailable");
    return Response.json({ status: "ok", version: "2.2" });
  });
  assert.deepEqual(await findCollectionAgent(minAgentVersion), { status: "online", url: upgrade });
  primaryReadable = false;
  assert.deepEqual(await findCollectionAgent(minAgentVersion), { status: "online", url: upgrade });
});

test("ignores unrelated upgrade listeners and distinguishes outdated from offline", async (t) => {
  let onPrimary = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === upgrade + "/health") return Response.json({ status: "ok", version: "9.0" });
    if (!onPrimary) throw new TypeError("No listener");
    return Response.json({ status: "ok", version: "2.2" });
  });
  assert.deepEqual(await findCollectionAgent(minAgentVersion), { status: "outdated", url: null });
  onPrimary = false;
  assert.deepEqual(await findCollectionAgent(minAgentVersion), { status: "offline", url: null });
});
