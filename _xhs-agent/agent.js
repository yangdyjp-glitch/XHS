const http = require("http");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 19527;
const UPGRADE_PORT = 19528;
const AGENT_VERSION = "2.5.1";
const AGENT_SERVICE = "compass-collector";
const OPENCLI_DAEMON_STATUS_URL = "http://127.0.0.1:19825/status";
function allowedOrigins(portalAddress) {
  const origins = new Set([
    "https://ty-xhs.up.railway.app",
    "https://tyai.up.railway.app",
    "https://tyai-production.up.railway.app",
    "http://localhost:3000",
    "http://localhost:5173",
  ]);
  if (!portalAddress) return origins;
  let url;
  try {
    url = new URL(portalAddress);
  } catch {
    return origins;
  }
  if (url.username || url.password || url.search || url.hash) return origins;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "https:" || (local && url.protocol === "http:")) origins.add(url.origin);
  return origins;
}
const ALLOWED_ORIGINS = allowedOrigins(process.env.COMPASS_TYAI_ORIGIN);

const OPENCLI =
  os.platform() === "win32"
    ? path.join(process.env.APPDATA || "", "npm", "opencli.cmd")
    : "opencli";
const OPENCLI_JS = path.join(
  process.env.APPDATA || "",
  "npm",
  "node_modules",
  "@jackwener",
  "opencli",
  "dist",
  "src",
  "main.js",
);

function textFrom(value) {
  if (!value) return "";
  if (Buffer.isBuffer(value)) return value.toString("utf-8");
  return String(value);
}

function firstLine(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
}

function pickJsonError(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") return null;
    const source = parsed.error && typeof parsed.error === "object" ? parsed.error : parsed;
    return {
      code: source.code || parsed.code,
      message: source.message || parsed.message,
      help: source.help || parsed.help,
    };
  } catch {
    return null;
  }
}

function matchField(text, field) {
  const jsonMatch = text.match(new RegExp(`"${field}"\\s*:\\s*"([^"]+)"`));
  if (jsonMatch) return jsonMatch[1].trim();
  const yamlMatch = text.match(new RegExp(`\\b${field}:\\s*([^\\r\\n]+)`));
  return yamlMatch ? yamlMatch[1].trim() : "";
}

function normalizeOpencliError(err) {
  const chunks = [
    textFrom(err.stdout),
    textFrom(err.stderr),
    textFrom(err.message),
  ].filter(Boolean);
  const raw = chunks.join("\n");
  const jsonError = chunks.map(pickJsonError).find(Boolean);
  const code =
    jsonError?.code ||
    matchField(raw, "code") ||
    (raw.includes("EMPTY_RESULT") ? "EMPTY_RESULT" : "");
  const message = jsonError?.message || matchField(raw, "message") || firstLine(raw);
  const help = jsonError?.help || matchField(raw, "help") || "";

  if (code === "EMPTY_RESULT" || raw.includes("returned no data") || err.status === 66) {
    return {
      ok: false,
      code: "EMPTY_RESULT",
      error: "小红书创作者后台没有返回这篇笔记的数据。",
      help: "请确认笔记ID正确，并确认当前 Chrome 登录的创作者账号有权限查看这篇笔记。若刚登录或切换过账号，请刷新创作者后台后重试。",
      detail: message || help,
      exitCode: err.status || 66,
    };
  }

  return {
    ok: false,
    code: code || "OPENCLI_ERROR",
    error: message || "小红书数据抓取失败。",
    help: help || "请确认本地助手、OpenCLI、Chrome 登录状态正常后重试。",
    exitCode: err.status,
  };
}

function corsHeaders(origin) {
  return {
    ...(ALLOWED_ORIGINS.has(origin) && { "Access-Control-Allow-Origin": origin }),
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Private-Network": "true",
    "Content-Type": "application/json",
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      try { resolve(JSON.parse(data)); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function runOpencli(args, timeout = 60000, profile) {
  const useNodeEntry = os.platform() === "win32" && fs.existsSync(OPENCLI_JS);
  const profileName = String(profile || "").trim();
  return execFileSync(useNodeEntry ? process.execPath : OPENCLI, useNodeEntry ? [OPENCLI_JS, ...args] : args, {
    encoding: "utf-8",
    timeout,
    stdio: ["pipe", "pipe", "pipe"],
    shell: os.platform() === "win32" && !useNodeEntry,
    env: profileName ? { ...process.env, OPENCLI_PROFILE: profileName } : process.env,
  });
}

function resolveNoteId(noteId, noteUrl) {
  const direct = String(noteId || "").trim().toLowerCase();
  if (/^[a-f0-9]{24}$/.test(direct)) return direct;
  const match = String(noteUrl || "").match(
    /\/(?:explore|note|search_result|discovery\/item)\/([a-f0-9]{24})(?:[/?#]|$)|\/user\/profile\/[^/?#]+\/([a-f0-9]{24})(?:[/?#]|$)|[?&]noteId=([a-f0-9]{24})(?:[&#]|$)/i,
  );
  return String(match?.[1] || match?.[2] || match?.[3] || "").toLowerCase() || null;
}

function getNoteHost(noteUrl) {
  try {
    return new URL(noteUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isRednoteUrl(noteUrl) {
  const host = getNoteHost(noteUrl);
  return host === "rednote.com" || host.endsWith(".rednote.com");
}

function publishedAtFromNoteId(noteId) {
  const value = String(noteId || "");
  if (!/^[a-f0-9]{24}$/i.test(value)) return null;
  const timestamp = Number.parseInt(value.slice(0, 8), 16);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestamp) || timestamp < 1_000_000_000 || timestamp > nowSeconds + 600) return null;
  return new Date(timestamp * 1000).toISOString();
}

function parseRows(raw) {
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.data)) return parsed.data;
  return [];
}

function publicRednoteRowsToDetail(rows, noteId, fallbackTitle) {
  const getValue = (...names) => rows.find((row) => names.includes(String(row?.field ?? row?.metric ?? "")))?.value;
  const existingTitle = String(fallbackTitle || "").trim();
  const usableFallbackTitle = existingTitle && existingTitle !== "待同步" ? existingTitle : "";
  const title = String(getValue("title", "标题") || usableFallbackTitle || `RedNote 帖子 ${String(noteId).slice(-8)}`).trim();
  const publishedAt = publishedAtFromNoteId(noteId);
  if (!publishedAt) throw new Error("Unable to derive publish time from RedNote note ID");
  return [
    { section: "元数据", metric: "title", value: title },
    { section: "元数据", metric: "published_at", value: publishedAt },
    { section: "公开数据", metric: "点赞数", value: getValue("likes", "点赞") || 0 },
    { section: "公开数据", metric: "收藏数", value: getValue("collects", "收藏") || 0 },
    { section: "公开数据", metric: "评论数", value: getValue("comments", "评论") || 0 },
  ];
}

function shortError(error) {
  return String(error?.message || error || "unknown error").replace(/\s+/g, " ").slice(0, 280);
}

async function getBrowserProfiles(statusUrl = OPENCLI_DAEMON_STATUS_URL) {
  const loadStatus = () => fetch(statusUrl, {
    headers: { "X-OpenCLI": "1" },
    signal: AbortSignal.timeout(5000),
  });
  let response;
  try {
    response = await loadStatus();
  } catch {
    // The OpenCLI daemon starts lazily on the first browser-backed command.
    // Trigger it once, then read the connected Chrome profiles from /status.
    try { runOpencli(["xiaohongshu", "creator-profile", "-f", "json"], 15000); } catch { /* profile discovery still works after command failure */ }
    response = await loadStatus();
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`OpenCLI daemon status returned ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const status = await response.json();
  const profiles = Array.isArray(status?.profiles) ? status.profiles : [];
  const normalizedProfiles = profiles
    .filter((profile) => profile?.extensionConnected !== false && typeof profile?.contextId === "string" && profile.contextId.trim())
    .map((profile) => ({
      contextId: profile.contextId.trim(),
      extensionVersion: profile.extensionVersion || null,
    }));

  // Older OpenCLI daemons expose the only connected profile at the top level.
  if (
    normalizedProfiles.length === 0
    && status?.extensionConnected === true
    && typeof status?.contextId === "string"
    && status.contextId.trim()
  ) {
    normalizedProfiles.push({
      contextId: status.contextId.trim(),
      extensionVersion: status.extensionVersion || null,
    });
  }
  return normalizedProfiles;
}

function findFirstImage(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (/\.(?:jpe?g|png|webp|gif)$/i.test(entry.name)) files.push(fullPath);
    }
  };
  visit(dir);
  files.sort((a, b) => a.localeCompare(b));
  return files[0] || null;
}

function readCover(noteUrl, noteId, profile) {
  if (!noteUrl) return null;
  let adapter;
  const host = getNoteHost(noteUrl);
  if (host === "xiaohongshu.com" || host.endsWith(".xiaohongshu.com")) adapter = "xiaohongshu";
  else if (host === "rednote.com" || host.endsWith(".rednote.com")) adapter = "rednote";
  else return null;
  const outputDir = path.join(os.tmpdir(), `xhs-cover-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(outputDir, { recursive: true });
    runOpencli([adapter, "download", noteUrl, "--output", outputDir, "-f", "json"], 120000, profile);
    const imagePath = findFirstImage(outputDir);
    if (!imagePath) return null;
    const buffer = fs.readFileSync(imagePath);
    if (buffer.length > 5 * 1024 * 1024) return null;
    const extension = path.extname(imagePath).toLowerCase();
    const mimeType = extension === ".png"
      ? "image/png"
      : extension === ".webp"
      ? "image/webp"
      : extension === ".gif"
      ? "image/gif"
      : "image/jpeg";
    return { noteId, mimeType, base64: buffer.toString("base64") };
  } catch {
    return null;
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
}

const server = http.createServer(async (req, res) => {
  const headers = corsHeaders(req.headers.origin || "");
  if (req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin)) {
    res.writeHead(403, headers);
    res.end(JSON.stringify({ error: "当前网站没有连接本地采集助手的权限。" }));
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, headers);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, headers);
    res.end(JSON.stringify({ status: "ok", service: AGENT_SERVICE, version: AGENT_VERSION }));
    return;
  }

  if (req.method === "GET" && req.url === "/profiles") {
    try {
      const profiles = await getBrowserProfiles();
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: true, profiles }));
    } catch (err) {
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: false, profiles: [], error: shortError(err) }));
    }
    return;
  }

  if (req.method === "GET" && req.url?.startsWith("/whoami")) {
    try {
      const requestUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const profile = requestUrl.searchParams.get("profile") || undefined;
      let raw;
      try {
        raw = runOpencli(["xiaohongshu", "whoami", "-f", "json"], 60000, profile);
      } catch {
        raw = runOpencli(["xiaohongshu", "creator-profile", "-f", "json"], 60000, profile);
      }
      const data = JSON.parse(raw);
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: true, data }));
    } catch (err) {
      res.writeHead(200, headers);
      res.end(JSON.stringify(normalizeOpencliError(err)));
    }
    return;
  }

  if (req.method === "POST" && req.url === "/fetch") {
    try {
      const body = await readBody(req);
      const noteId = resolveNoteId(body.noteId, body.noteUrl);
      if (!noteId) {
        res.writeHead(400, headers);
        res.end(JSON.stringify({ error: "无法从帖子链接识别 24 位笔记 ID，请重新登记完整的小红书链接" }));
        return;
      }
      let data;
      let source = "creator";
      let metricsAvailable = true;
      let warning = null;
      try {
        const raw = runOpencli(
          ["xiaohongshu", "creator-note-detail", noteId, "-f", "json"],
          60000,
          body.profile,
        );
        data = parseRows(raw);
        if (data.length === 0) throw new Error("Xiaohongshu creator backend returned no detail rows");
      } catch (creatorError) {
        if (!isRednoteUrl(body.noteUrl)) throw creatorError;
        metricsAvailable = false;
        try {
          const raw = runOpencli(
            ["rednote", "note", String(body.noteUrl), "-f", "json"],
            120000,
            body.profile,
          );
          const publicRows = parseRows(raw);
          if (publicRows.length === 0) throw new Error("RedNote public page returned no rows");
          data = publicRednoteRowsToDetail(publicRows, noteId, body.fallbackTitle);
          source = "rednote-public";
          warning = "已读取 RedNote 公开资料；创作后台指标不可用，请在“数据录入”中手工填写 T+N 数据。";
        } catch (publicError) {
          data = publicRednoteRowsToDetail([], noteId, body.fallbackTitle);
          source = "rednote-id";
          warning = `RedNote 页面未返回完整资料，已按帖子 ID 识别发布时间；请手工录入 T+N 数据。后台：${shortError(creatorError)}；公开页：${shortError(publicError)}`;
        }
      }
      const cover = body.includeCover ? readCover(body.noteUrl, noteId, body.profile) : null;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: true, data, cover, source, metricsAvailable, warning }));
    } catch (err) {
      res.writeHead(200, headers);
      res.end(JSON.stringify(normalizeOpencliError(err)));
    }
    return;
  }

  res.writeHead(404, headers);
  res.end(JSON.stringify({ error: "Not found" }));
});

if (require.main === module) {
  let port = PORT;
  server.on("error", async (error) => {
    if (error.code === "EADDRINUSE" && port === PORT) {
      // An older helper can finish its work while the updated copy serves the workbench.
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/health`, {
          redirect: "error", signal: AbortSignal.timeout(1000),
        });
        const info = await response.json();
        if (response.ok && info.service === AGENT_SERVICE && info.version === AGENT_VERSION) return;
      } catch { /* An unresponsive primary listener also needs the upgrade port. */ }
      port = UPGRADE_PORT;
      server.listen(port, "127.0.0.1");
      return;
    }
    console.error(`[XHS Agent] Cannot listen on 127.0.0.1:${port}: ${error.code || error.message}`);
    process.exitCode = 1;
  });
  server.once("listening", () => console.log(`[XHS Agent] Running on http://127.0.0.1:${port}`));
  server.listen(port, "127.0.0.1");
}

module.exports = { server, allowedOrigins, getNoteHost, isRednoteUrl, publishedAtFromNoteId, publicRednoteRowsToDetail, getBrowserProfiles, resolveNoteId };
