const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { getBrowserProfiles, resolveNoteId } = require("./agent.js");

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
