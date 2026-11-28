const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { allowedOrigins, getBrowserProfiles, resolveNoteId } = require("./agent.js");

test("adds the configured TYAI origin and keeps local preview on loopback", () => {
  const portal = "https://test-tyai.example";
  const origins = allowedOrigins(portal + "/compass/");
  assert.ok(origins.has(portal));
  assert.ok(origins.has("https://ty-xhs.up.railway.app"));
  assert.ok(allowedOrigins().has("https://tyai-production.up.railway.app"));
  assert.equal(origins.has("https://another.example"), false);
  assert.ok(allowedOrigins("http://127.0.0.1:5012").has("http://127.0.0.1:5012"));
  assert.equal(allowedOrigins("http://example.test").has("http://example.test"), false);
  assert.equal(allowedOrigins("invalid").has("invalid"), false);
});

async function withStatusServer(status, run) {
  let receivedHeader = "";
  const server = http.createServer((req, res) => {
    receivedHeader = req.headers["x-opencli"] || "";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}/status`, () => receivedHeader);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("reads connected profiles using the OpenCLI security header", async () => {
  await withStatusServer({
    ok: true,
    profiles: [
      { contextId: "fkmdg6xf", extensionConnected: true, extensionVersion: "1.0.22" },
      { contextId: "stale", extensionConnected: false, extensionVersion: "1.0.20" },
    ],
  }, async (statusUrl, getHeader) => {
    const profiles = await getBrowserProfiles(statusUrl);
    assert.equal(getHeader(), "1");
    assert.deepEqual(profiles, [{ contextId: "fkmdg6xf", extensionVersion: "1.0.22" }]);
  });
});

test("supports daemons that expose one profile at the top level", async () => {
  await withStatusServer({
    ok: true,
    extensionConnected: true,
    contextId: "work",
    extensionVersion: "1.0.18",
  }, async (statusUrl) => {
    const profiles = await getBrowserProfiles(statusUrl);
    assert.deepEqual(profiles, [{ contextId: "work", extensionVersion: "1.0.18" }]);
  });
});

test("resolves missing note IDs from Xiaohongshu and RedNote URLs", () => {
  const noteId = "6a2962e9000000000e021801";
  assert.equal(resolveNoteId(null, `https://www.xiaohongshu.com/explore/${noteId}`), noteId);
  assert.equal(resolveNoteId(undefined, `https://www.rednote.com/explore/${noteId}?xsec_token=abc`), noteId);
  assert.equal(resolveNoteId(noteId.toUpperCase(), ""), noteId);
  assert.equal(resolveNoteId(null, "https://www.xiaohongshu.com/explore/not-an-id"), null);
});
