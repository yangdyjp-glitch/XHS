import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../_fetch_xhs_data.js", import.meta.url));

function installTestApi() {
  globalThis.fetch = async (url, options) => {
    console.log(`REQUEST ${options.method || "GET"} ${url}`);
    const path = new URL(url).pathname;
    if (path === "/api/login") {
      return Response.json({ ok: true }, { headers: { "Set-Cookie": "test_session=fixture; Path=/" } });
    }
    if (path === "/api/auth/login") return Response.json({ token: "fixture", user: { name: "Fixture", role: "teacher" } });
    if (path.endsWith("/api/metric/pending")) return Response.json([]);
    if (path === "/api/logout") return Response.json({ ok: true });
    throw new Error(`Unexpected test request ${path}`);
  };
}

function runBatch(...args) {
  const preload = "data:text/javascript," + encodeURIComponent(`(${installTestApi.toString()})()`);
  const result = spawnSync(process.execPath, ["--import", preload, script, "--user", "fixture", ...args], {
    encoding: "utf8", env: { ...process.env, COMPASS_PASSWORD: "fixture" },
  });
  if (result.error) throw result.error;
  const requests = result.stdout.split(/\r?\n/).filter(line => line.startsWith("REQUEST ")).map(line => line.slice(8));
  return { status: result.status, requests };
}

test("signs in to TYAI, reads Compass and signs out when --api is omitted", () => {
  assert.deepEqual(runBatch(), { status: 0, requests: [
    "POST https://tyai.up.railway.app/api/login",
    "GET https://tyai.up.railway.app/compass/api/metric/pending",
    "POST https://tyai.up.railway.app/api/logout",
  ] });
});

test("honors an explicit standalone Compass endpoint", () => {
  assert.deepEqual(runBatch("--api", "http://localhost:3000"), { status: 0, requests: [
    "POST http://localhost:3000/api/auth/login",
    "GET http://localhost:3000/api/metric/pending",
  ] });
});

test("a missing --api value stops before making any request", () => {
  assert.deepEqual(runBatch("--api"), { status: 1, requests: [] });
});
