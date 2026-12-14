const http = require("http");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 19527;
const UPGRADE_PORT = 19528;
const AGENT_VERSION = "2.6.0";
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

  if (/SECURITY_BLOCK|CAPTCHA|RATE_LIMIT|AUTH_REQUIRED|LOGIN_REQUIRED/i.test(code) ||
      /SECURITY_BLOCK|CAPTCHA|安全验证|访问受限/i.test(raw)) {
    return { ok: false, code: /SECURITY_BLOCK|CAPTCHA|安全验证|访问受限/i.test(raw) ? "SECURITY_BLOCK" : code,
      error: "请检查平台访问状态与创作账号。", exitCode: err.status };
  }
  if (code === "EMPTY_RESULT" || raw.includes("returned no data") || (!code && err.status === 66)) {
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

// An ID-only response may occur on the creator detail screen even for unavailable notes.
function hasDetail(rows, id) {
  const reported = rows.find(row => row.metric === "note_id")?.value;
  if (reported && String(reported).trim().toLowerCase() !== id)
    throw new Error("AUTH_REQUIRED 返回的笔记与所选记录不符，请重新检测账号");
  return rows.some(row =>
    (["title", "published_at", "标题", "发布时间"].includes(row.metric) && String(row.value ?? "").trim()) ||
    (/^(曝光数?|观看数?|阅读数?)$/.test(row.metric) && /\d/.test(String(row.value ?? ""))) ||
    (/^按[天日]\//.test(row.metric) && String(row.extra ?? "").includes("=")));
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

function creatorName(input) {
  const data = input?.data ?? input;
  const value = Array.isArray(data)
    ? data.find(row => /^(name|昵称|账号名称|nickname)$/i.test(row.metric || row.field))?.value
    : data?.nickname || data?.username || data?.userName || data?.name;
  return typeof value === "string" ? value.trim() : "";
}

function readCreator(profile) {
  const raw = runOpencli(["xiaohongshu", "creator-profile", "-f", "json"], 30000, profile);
  const name = creatorName(JSON.parse(raw));
  if (!name) throw new Error("AUTH_REQUIRED 请登录小红书创作者后台");
  return { logged_in: true, username: name, source: "creator" };
}

function parseRows(raw) {
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.data)) return parsed.data;
  return [];
}

// A list match can repair metadata only. Cumulative totals cannot fill historic T+N slots.
function creatorListDetail(rows, id) {
  const match = rows.find(row => String(row.id || "").toLowerCase() === id);
  if (!match) return [];
  const data = [];
  if (match.title && String(match.title).trim() !== "待同步")
    data.push({ metric: "title", value: String(match.title).trim() });
  if (match.date && /^\d{4}[-年/]/.test(String(match.date)))
    data.push({ metric: "published_at", value: String(match.date).trim() });
  return data;
}

function isBlocked(error) {
  const {code, error: message} = normalizeOpencliError(error);
  return /SECURITY_BLOCK|CAPTCHA|RATE_LIMIT|AUTH_REQUIRED|LOGIN_REQUIRED|验证|限流|访问频繁|登录失效|禁止访问|\b(?:401|403|429)\b/i.test(code + " " + message);
}

// Use the original share destination only for the duration of this request.
async function coverUrlFor(raw, noteId, request = fetch) {
  try {
    let url = new URL(raw);
    if (/^(www\.)?xhslink\.com$/i.test(url.hostname)) {
      if (!/^\/(o|a)\/[a-z0-9_-]{3,96}\/?$/i.test(url.pathname)) return null;
      const res = await request("https://xhslink.com" + url.pathname, {
        redirect:"manual", credentials:"omit", signal:AbortSignal.timeout(12000),
      });
      await res.body?.cancel();
      if (![301,302,303,307,308].includes(res.status)) return null;
      url = new URL(res.headers.get("location"));
    }
    if (!/^(?:https?):$/.test(url.protocol) || url.username || url.password || url.port ||
        !/^(?:www\.)?(?:xiaohongshu|rednote)\.com$/i.test(url.hostname) ||
        resolveNoteId(null,url.href) !== noteId) return null;
    url.protocol = "https:";
    return url.href;
  } catch { return null; }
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
  } catch (error) {
    if (isBlocked(error)) throw error;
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
      const data = readCreator(profile);
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: true, data }));
    } catch (err) {
      res.writeHead(200, headers);
      const issue = normalizeOpencliError(err);
      res.end(JSON.stringify({ ...issue, data: { logged_in: false } }));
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
      if (body.expectedCreator) {
        try {
          const creator = readCreator(body.profile);
          if (creator.username !== String(body.expectedCreator).trim())
            throw new Error("创作账号已切换");
        } catch {
          res.writeHead(200,headers);
          res.end(JSON.stringify({ok:false,code:"AUTH_REQUIRED",error:"创作账号已变更或无法核实，请重新检测。"}));
          return;
        }
      }
      let data, source = "creator", metricsAvailable = true;
      try {
        const raw = runOpencli(
          ["xiaohongshu", "creator-note-detail", noteId, "-f", "json"],
          60000,
          body.profile,
        );
        data = parseRows(raw);
        if (!hasDetail(data, noteId)) throw new Error("EMPTY_RESULT");
      } catch (creatorError) {
        if (isBlocked(creatorError) || normalizeOpencliError(creatorError).code !== "EMPTY_RESULT") throw creatorError;
        try {
          const list = runOpencli(["xiaohongshu","creator-notes","--limit","50","-f","json"], 35000, body.profile);
          data = creatorListDetail(parseRows(list),noteId);
        } catch (listError) {
          if (isBlocked(listError)) throw listError;
          data = [];
        }
        source = "creator-list";
        if (!data.length && isRednoteUrl(body.noteUrl)) {
          const url = await coverUrlFor(body.noteUrl,noteId);
          if (!url) throw creatorError;
          const raw = runOpencli(["rednote","note",url,"-f","json"],60000,body.profile);
          const rows = parseRows(raw);
          const title = rows.find(r => ["title","标题"].includes(r.metric || r.field))?.value;
          if (title) data = [{metric:"title",value:title}];
          source = "rednote-public";
        }
        if (!data.length) throw creatorError;
        metricsAvailable = false;
      }
      const coverUrl = body.includeCover ? await coverUrlFor(body.noteUrl,noteId) : null;
      const cover = coverUrl ? readCover(coverUrl,noteId,body.profile) : null;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ok: true, data, cover, source, metricsAvailable }));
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

module.exports = { server, allowedOrigins, getNoteHost, isRednoteUrl, creatorName, hasDetail, normalizeOpencliError, creatorListDetail, coverUrlFor, getBrowserProfiles, resolveNoteId };
