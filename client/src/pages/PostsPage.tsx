import { usePreview, Facts, Note, PeekButton } from "../components/Preview.js";
import { useSavedRow } from "../components/useSavedRow.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "../lib/trpc.js";
import { compassPath, fetchCompass } from "../lib/module-path.js";
import { findCollectionAgent, minAgentVersion } from "../lib/collection-agent.js";
import { useAuth } from "../hooks/useAuth.js";
import "./posts-page.css";
import NoteLink from "../components/ui/NoteLink.js";
import { SNAPSHOT_DAYS } from "@shared/enums.js";
import { syncIssue } from "@shared/syncIssue.js";
import { syncPlan, computeXhsSnapshot, getDueSnapshotDays, coveredSnapshotDays, syncMetadata, type XhsDetailRow } from "@shared/xhsSync.js";
import agentUpdateUrl from "../../../_xhs-agent/agent.js?url";

type AgentStatus = "checking" | "online" | "offline" | "outdated";
type SyncProgress = { id: number; title: string; status: "running" | "partial" | "done" | "error"; message: string };
type BrowserProfile = { contextId: string; extensionVersion?: string | null };

function extractUrls(value: string): string[] {
  const matches = value.match(/https?:\/\/[^\s]+/gi) ?? [];
  return Array.from(new Set(matches.map((url) => url.replace(/[)\]）】，。、“”"']+$/, ""))));
}

async function uploadCover(cover?: { mimeType?: string; base64?: string } | null): Promise<string | undefined> {
  if (!cover?.base64) return undefined;
  const binary = atob(cover.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const response = await fetchCompass("/api/upload", {
    method: "POST",
    headers: { "Content-Type": cover.mimeType || "image/jpeg" },
    credentials: "include",
    body: new Blob([bytes], { type: cover.mimeType || "image/jpeg" }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.url) throw new Error(payload.error || "首图上传失败");
  return payload.url;
}

export default function PostsPage() {
  const feedback = useSavedRow();
  const { isTeacher, isLeader, isObserver, selectedAccountId } = useAuth();
  const utils = trpc.useUtils();
  const [leaderAccountId, setLeaderAccountId] = useState<number | null>(null);
  const selected = isTeacher ? selectedAccountId : leaderAccountId;
  const postsQuery = trpc.note.managedOverview.useQuery({accountId:selected??undefined},{
    enabled: !isTeacher||!!selected, staleTime: 0, refetchOnWindowFocus:true,
  });
  const accountId = postsQuery.data?.accountId;
  const [receipt,setReceipt]=useState<string[]>([]);
  const [filter,setFilter]=useState("全部");
  const [query, setQuery] = useState("");
  const [registerOpen, setRegisterOpen] = useState(true);
  const linksInput = useRef<HTMLTextAreaElement>(null);
  const [now,setNow]=useState(()=>new Date());
  const [links, setLinks] = useState("");
  const [agentStatus, setAgentStatus] = useState<AgentStatus>("checking");
  const [agentUrl, setAgentUrl] = useState<string | null>(null);
  const [agentUpdateAvailable, setAgentUpdateAvailable] = useState(false);
  const [xhsAccount, setXhsAccount] = useState<string>("");
  const profileRequest = useRef(0);
  const [checkingAccount, setCheckingAccount] = useState(false);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [selectedProfile, setSelectedProfile] = useState("");
  const [profileError, setProfileError] = useState("");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<SyncProgress[]>([]);
  const [syncing, setSyncing] = useState(false);

  useEffect(()=>{
    const tick=()=>setNow(new Date());
    const timer=setInterval(tick,60000);
    window.addEventListener('focus',tick);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',tick);};
  },[]);
  const registerMutation = trpc.note.registerLinks.useMutation();
  const resolveMutation = trpc.note.resolveLink.useMutation();
  const applySyncMutation = trpc.note.applySync.useMutation();
  const markErrorMutation = trpc.note.markSyncError.useMutation();
  const deleteMutation = trpc.note.delete.useMutation({ onSuccess: () => postsQuery.refetch() });

  const checkWhoami = async (url: string, profile: string) => {
    const request = ++profileRequest.current;
    setXhsAccount("");
    setCheckingAccount(true);
    try {
      const response = await fetch(url + "/whoami?profile=" + encodeURIComponent(profile), {
        cache: "no-store", signal: AbortSignal.timeout(35000),
      });
      const result = await response.json();
      if (request !== profileRequest.current) return;
      const raw = result.data;
      if (raw?.logged_in === false || raw?.loggedIn === false) {
        setXhsAccount("未登录");
      } else if (response.ok && result.ok) {
        const name = raw?.nickname || raw?.username || raw?.name || raw?.userName
          || (Array.isArray(raw) ? raw.find((row: any) => ["昵称","Name"].includes(row.metric || row.field))?.value : "");
        setXhsAccount(String(name || "已登录").trim());
      }
    } catch {
      // A timed-out identity check is inconclusive. Ask before reading a batch.
    } finally {
      if (request === profileRequest.current) setCheckingAccount(false);
    }
  };

  const checkAgent = async () => {
    profileRequest.current++;
    setCheckingAccount(false);
    setAgentStatus("checking");
    setAgentUrl(null);
    setAgentUpdateAvailable(false);
    setXhsAccount("");
    setBrowserProfiles([]);
    setSelectedProfile("");
    setProfileError("");
    try {
      const connection = await findCollectionAgent(minAgentVersion, true);
      setAgentStatus(connection.status);
      setAgentUrl(connection.url);
      if (connection.status !== "online") return;
      setAgentUpdateAvailable(!!connection.updateAvailable);
      try {
        const response = await fetch(`${connection.url}/profiles`, { signal: AbortSignal.timeout(6_000) });
        const result = await response.json();
        if (!response.ok || !result.ok) {
          throw new Error(result.error || `OpenCLI 检测失败（HTTP ${response.status}）`);
        }
        const profiles = result.ok && Array.isArray(result.profiles) ? result.profiles as BrowserProfile[] : [];
        setBrowserProfiles(profiles);
        if (profiles.length === 0) {
          setProfileError("OpenCLI daemon 已启动，但没有已连接的浏览器资料。请确认扩展显示 Connected to daemon。");
        }
        const savedProfile = localStorage.getItem("xhs-browser-profile") || "";
        const profile = profiles.some((item) => item.contextId === savedProfile)
          ? savedProfile
          : profiles.length === 1
          ? profiles[0].contextId
          : "";
        setSelectedProfile(profile);
        if (profile) await checkWhoami(connection.url, profile);
      } catch (error: any) {
        setBrowserProfiles([]);
        setProfileError(error?.message || "无法读取 OpenCLI 浏览器连接状态。");
      }
    } catch {
      setAgentStatus("offline");
    }
  };

  useEffect(() => { void checkAgent(); }, []);

  const handleProfileChange = (profile: string) => {
    setSelectedProfile(profile);
    localStorage.setItem("xhs-browser-profile", profile);
    if (agentUrl) void checkWhoami(agentUrl, profile);
  };

  const updateProgress = (id: number, patch: Partial<SyncProgress>) => {
    setProgress((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item));
  };

  const runSync = async (mode: "due" | "failed" | "recovery" = "due") => {
    if (!accountId || syncing) return;
    setMessage("");
    if (agentStatus !== "online" || !agentUrl) {
      setMessage(agentStatus === "outdated"
        ? "本地抓取代理版本过旧，请更新 _xhs-agent 后重启助手。"
        : "本地助手未运行，启动后点击“同步到期数据”继续。");
      return;
    }
    if (browserProfiles.length > 1 && !selectedProfile) {
      setMessage("检测到多个 Chrome 资料，请先在右侧选择本次同步使用的资料。");
      return;
    }
    if (browserProfiles.length === 0) {
      setMessage("未检测到 OpenCLI 浏览器扩展，请确认 Chrome 已打开且扩展已启用。");
      return;
    }

    if (checkingAccount || xhsAccount === "未登录") {
      setMessage(checkingAccount ? "正在核对 Chrome 登录账号，请稍后再试。" : "请在所选 Chrome 资料中登录对应创作账号，再点击重新检测。");
      return;
    }
    if (mode === "recovery" && !accountMatches) {
      setMessage("请切换到所选运营账号的 Chrome 资料，点击“重新检测”后再补同步。");
      return;
    }
    if ((!xhsAccount || xhsAccount === "已登录") &&
      !window.confirm("未能读取创作者昵称。请确认 Chrome 已登录“" + accountName + "”对应的账号后继续。")) return;
    if (accountName && xhsAccount && xhsAccount !== "已登录" && !accountMatches &&
        !window.confirm("Chrome 当前登录“" + xhsAccount + "”，所选运营账号为“" + accountName + "”。请确认是同一账号后继续同步。")) return;

    setSyncing(true);
    let queue: Awaited<ReturnType<typeof utils.note.syncQueue.fetch>> = [];
    try {
      queue = await utils.note.syncQueue.fetch({ accountId, retryOnly: mode === "recovery" });
      if (mode === "failed") queue = queue.filter(item => item.syncStatus === "failed" || item.syncStatus === "partial" ||
        progress.some(row => row.id === item.id && row.status === "error"));
    } catch (error: any) {
      setMessage(error.message || "读取同步队列失败");
      setSyncing(false);
      return;
    }

    setProgress(queue.map((item) => ({
      id: item.id,
      title: item.finalTitle || item.externalNoteId || `帖子 ${item.id}`,
      status: "running",
      message: "等待抓取",
    })));

    let failed = 0, partial = 0, empty = 0, attempted = 0;
    let stopped = "";
    for (const item of queue) {
      attempted++;
      try {
        if (!item.externalNoteId) updateProgress(item.id, { message: "正在解析笔记链接…" });
        const noteId = item.externalNoteId || (await resolveMutation.mutateAsync({ id: item.id })).externalNoteId;
        if (!/^[0-9a-f]{24}$/i.test(noteId)) throw new Error("未解析出笔记 ID");
        updateProgress(item.id, { status: "running", message: "正在读取小红书后台…" });
        const response = await fetch(`${agentUrl}/fetch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            noteId,
            noteUrl: item.xhsNoteUrl,
            fallbackTitle: item.finalTitle,
            profile: selectedProfile || undefined,
            expectedCreator: xhsAccount && xhsAccount !== "已登录" ? xhsAccount : accountName,
            includeCover: item.needsMetadata && !item.coverImage,
          }),
          signal: AbortSignal.timeout(330_000),
        });
        const result = await response.json();
        if (!response.ok || !result.ok || !Array.isArray(result.data)) {
          throw new Error([result.code, result.error || "小红书后台未返回有效数据"].filter(Boolean).join(" "));
        }

        if (result.source === "rednote-id") throw new Error("未识别到标题或发布时间");
        // Older helpers inferred publication dates from IDs, which are not verified dates.
        const returnedId = (result.data as XhsDetailRow[]).find(row => row.metric === "note_id")?.value;
        if (returnedId && String(returnedId).trim().toLowerCase() !== noteId.toLowerCase()) {
          throw new Error("AUTH_REQUIRED 读取的笔记与所选记录不符");
        }
        const detail = (result.data as XhsDetailRow[]).filter(row =>
          !(result.source === "rednote-public" && row.metric === "published_at") &&
          !(result.source === "creator-list" && item.publishedAt && row.metric === "published_at" &&
             /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(String(row.value))));
        const metadata = syncMetadata(detail, item);
        empty = 0;
        const dueDays = getDueSnapshotDays(metadata.publishedAt, item.existingDays);
        const metricsAvailable = result.metricsAvailable !== false && metadata.usable;
        const snapshotDays = metricsAvailable ? coveredSnapshotDays(detail, metadata.publishedAt, dueDays) : [];
        const historicalTrendUnavailable = metricsAvailable && snapshotDays.length < dueDays.length;
        const snapshots = snapshotDays.map((day) => computeXhsSnapshot(detail, metadata.publishedAt!, day));
        updateProgress(item.id, { message: "正在保存首图和到期快照…" });

        let coverImage: string | undefined;
        let warning = historicalTrendUnavailable || (!metricsAvailable && dueDays.length > 0)
          ? "已核对笔记资料，未取得完整的到期指标，请核对创作账号或补录" : "";
        if (result.cover?.base64) {
          try { coverImage = await uploadCover(result.cover); }
          catch { warning += (warning ? "。" : "") + "首图上传失败"; }
        }
        if (!item.coverImage && !coverImage && !warning.includes("首图")) {
          warning += (warning ? "。" : "") + "未取得首图";
        }
        const receipt = await applySyncMutation.mutateAsync({
          creatorNoteId: result.source === "creator" || result.source === "creator-list" ? noteId : undefined,
          id: item.id,
          title: metadata.title,
          publishedAt: metadata.publishedAt,
          coverImage,
          snapshots,
          warning: warning || undefined,
        });
        warning = receipt.warning || warning;
        if (warning) partial++;
        updateProgress(item.id, {
          title: metadata.title,
          status: warning ? "partial" : "done",
          message: warning || (snapshots.length > 0
            ? `已同步资料并更新 ${snapshots.map((snapshot) => `T+${snapshot.daysSincePublish}`).join("、")}`
            : "已同步资料，当前没有到期快照"),
        });
      } catch (error: any) {
        failed++;
        const issue = syncIssue(error.message);
        updateProgress(item.id, { status: "error", message: issue.message });
        try {
          await markErrorMutation.mutateAsync({ id: item.id, message: issue.reason });
        } catch {
          stopped = "未能保存失败原因，请检查网络和账号权限。";
          break;
        }
        empty = issue.key === "empty" ? empty + 1 : 0;
        if (empty >= 3 || ["network", "auth", "limit", "restricted"].includes(issue.key)) {
          stopped = issue.action;
          break;
        }
      }
    }

    if (stopped) setProgress(current => current.slice(0, attempted));
    await postsQuery.refetch();
    setSyncing(false);
    setMessage(queue.length ? `同步成功 ${attempted - failed - partial} 篇，失败 ${failed} 篇，待补录或核对 ${partial} 篇。` +
      (stopped ? `同步已暂停，未处理 ${queue.length - attempted} 篇。${stopped}` : "") : "没有符合条件的待同步帖子。");
  };

  const handleRegister = async () => {
    if (!accountId || registerMutation.isPending || syncing) return;
    const urls = extractUrls(links);
    setReceipt([]);setProgress([]);
    if(urls.length>50){setMessage("每批最多 50 条链接，请分批登记。");return;}
    if (urls.length === 0) {
      setMessage("请至少粘贴一个小红书笔记链接，每行一个或直接连续粘贴。 ");
      return;
    }
    setMessage("");
    try {
      const result = await registerMutation.mutateAsync({ accountId, urls });
      const invalid = result.results.filter((item) => item.status === "invalid").length;
      const existing = result.results.filter((item) => item.status === "existing").length;
      const rejected=result.results.filter(item=>item.status==="invalid");
      const ignored=urls.length-result.results.length;
      setLinks(rejected.map(item=>item.raw).join("\n"));
      setReceipt([`新增 ${result.createdCount} 篇，已存在 ${existing} 篇，无效 ${invalid} 条，批内重复 ${ignored} 条。`,
        ...result.results.filter(item=>item.status!=="created").map(item=>item.raw+" · "+item.message)]);
      if(result.createdCount>0){
        feedback.confirm(accountId);
        await postsQuery.refetch();
        await runSync();
      }
    } catch (error: any) {
      setMessage(error.message || "链接保存失败");
    }
  };

  const rows=useMemo(()=>(postsQuery.data?.posts??[]).map(post=>{
    const plan=syncPlan(post,post.metrics.map(m=>m.daysSincePublish),now);
    const flags:Record<string,boolean>={
      "全部":true,"补同步":!!post.retryPending,"全部待办":plan.pending || !!post.retryPending,"资料待补":plan.needsMetadata,
      "到期缺数":!!plan.missingDays.length,"同步异常":post.syncStatus==="failed" || post.syncStatus==="partial",
      "人工补录":plan.missingDays.length>0&&!!post.syncError&&post.syncStatus!=="failed"
    };
    const issue = post.syncStatus === "failed" ? syncIssue(post.syncError, post.externalNoteId) : null;
    return {...post,...plan,flags,issue,syncError:issue?.message ?? post.syncError};
  }),[postsQuery.data,now]);
  const stats={total:rows.length,pending:rows.filter(r=>r.pending || r.retryPending).length,completed:rows.filter(r=>r.metrics.length>=SNAPSHOT_DAYS.length).length};
  const term = query.trim().toLowerCase();
  const visible = rows.filter(row => row.flags[filter] &&
    (!term || [row.finalTitle, row.xhsNoteUrl].some(value => value?.toLowerCase().includes(term))));
  const busy = resolveMutation.isPending || registerMutation.isPending || syncing;
  const canSync = agentStatus === "online" && !!selectedProfile && !!agentUrl && !checkingAccount && xhsAccount !== "未登录";
  const accountName = postsQuery.data?.active.find(a => a.id === accountId)?.accountName;
  const accountMatches = !!accountName && xhsAccount.normalize("NFKC") === accountName.trim().normalize("NFKC");
  const outstanding = rows.filter(row => row.retryPending).length;
  const retries = postsQuery.data?.retries ?? [];
  const retryTotal = retries.reduce((sum,r)=>sum+r.total,0);
  const retryDone = retries.reduce((sum,r)=>sum+r.completed,0);
  const switchAccount = (id:number) => {
    setLeaderAccountId(id);
    setFilter("全部"); setQuery(""); setLinks(""); setReceipt([]); setProgress([]); setMessage("");
  };
  const hasFailures = rows.some(r => r.flags["同步异常"]) || progress.some(p => p.status === "error");
  const [view, setView] = useState<"list" | "cards">("list");
  type Post = (typeof visible)[number];
  const repairLink = (post: Post) => !post.externalNoteId && post.issue?.key === "link" &&
    <button type="button" disabled={busy} className="posts-link" onClick={async () => {
      const fullUrl = window.prompt("请粘贴这篇笔记的完整链接。确认后将绑定到原记录，保留快照。", "");
      if (!fullUrl?.trim()) return;
      try {
        await resolveMutation.mutateAsync({ id: post.id, fullUrl: fullUrl.trim() });
        await postsQuery.refetch();
        setMessage("已绑定笔记 ID，请点击“仅重试失败项”。");
      } catch (err: any) { setMessage(err.message || "请核对原笔记完整链接"); }
    }}>补充完整链接</button>;
  const status = (post: Post) => post.syncStatus === "partial" ? "部分同步" : post.flags["同步异常"] ? "同步异常" :
    post.flags["人工补录"] ? "人工补录" : post.flags["资料待补"] ? "资料待补" :
    post.flags["到期缺数"] ? "到期缺数" : post.syncStatus === "synced" ? "已同步" : "等待自动同步";
  const published = (post: Post) => post.publishedAt ? new Date(post.publishedAt).toLocaleString("zh-CN") : "等待同步真实发布时间";
  const number = (n: number | null | undefined) => n == null ? "—" : n.toLocaleString("zh-CN");
  const preview = usePreview({
    rows:visible, id:post => post.id, heading:"帖子详情",
    describe: post => {
      const metric = post.latestMetric;
      return {
        title: post.finalTitle || "标题待同步", avatar:"帖", subtitle:accountName, badge:status(post),
        tabs:[
          {label:"数据概览",body:<>
            <Facts values={[
              ["曝光",number(metric?.impression)],["阅读",number(metric?.view)],
              ["收藏",number(metric?.collect)],["点赞",number(metric?.likeCount)],
              ["评论",number(metric?.commentCount)],["分享",number(metric?.shareCount)],
              ["首图点击率",metric?.coverClickRate == null ? "—" : metric.coverClickRate.toFixed(2)+"%"],
              ["最新快照",metric?.daysSincePublish == null ? "尚无数据" : "T+"+metric.daysSincePublish],
            ]} />
            <Note label="发布时间">{published(post)}</Note>
            {post.syncError && <Note label="同步提示">{post.syncError}</Note>}
          </>},
          {label:"同步记录",body:<>
            <div className="peek-log">{SNAPSHOT_DAYS.map(day =>
              <section key={day}><small>T+{day} 天</small><p>{post.metrics.some(m => m.daysSincePublish === day) ?
                "快照已登记" : post.missingDays.includes(day) ? "到期缺数" : post.publishedAt ? "未到采集日" : "待确认发布时间"}</p></section>)}</div>
            <Note label="最近同步">{post.lastSyncedAt ? new Date(post.lastSyncedAt).toLocaleString("zh-CN") : "暂无同步时间"}</Note>
          </>},
        ],
        action:<NoteLink raw={post.xhsNoteUrl}>查看帖子</NoteLink>,
      };
    },
  });

  return (
    <div className="posts-page">
      <header className="posts-heading">
        <div className="posts-identity">
          <h1 className="editorial-heading">帖子管理</h1>
          <strong>{postsQuery.data ? stats.total + " 篇" : "—"}</strong>
          {isTeacher ? <span>{accountName}</span> : (
            <select data-filter-menu="管理账号" aria-label="管理账号" value={accountId ?? ""} disabled={busy || !accountId}
              onChange={event => switchAccount(Number(event.target.value))}>
              {!accountId && <option value="">{postsQuery.isLoading ? "正在加载…" : "暂无可用账号"}</option>}
              {postsQuery.data?.active.map(a => <option key={a.id} value={a.id}>{a.accountName}</option>)}
            </select>
          )}
        </div>
        <div className="posts-actions">
          <button className="posts-button" disabled={!accountId || busy || agentStatus !== "online"}
            onClick={() => void runSync()}>{syncing ? "同步中…" : "同步到期数据"}</button>
          <button className="posts-button primary" aria-controls="register-posts" disabled={busy}
            onClick={() => {
              setRegisterOpen(true);
              requestAnimationFrame(() => linksInput.current?.focus());
            }}>＋ 批量登记</button>
        </div>
      </header>

      {!isObserver && (outstanding > 0 || (isLeader && retryTotal > 0)) && (
        <section className="card-surface post-registration" aria-label="补同步任务">
          <div className="posts-heading">
            <div className="posts-identity">
              <h2>补同步</h2>
              {isLeader && <strong>已完成 {retryDone} / {retryTotal} 篇</strong>}
              <span className="posts-hint">{accountName} · {outstanding ? "待处理 "+outstanding+" 篇" : "暂无待处理任务"}</span>
            </div>
            <div className="posts-actions">
              {isLeader && <button className="posts-link" disabled={busy || postsQuery.isFetching}
                onClick={()=>void postsQuery.refetch()}>刷新进度</button>}
              {outstanding > 0 && <>
                <button className="posts-link" onClick={()=>{setQuery("");setFilter("补同步");}}>查看待补帖子</button>
                <button className="posts-button primary" disabled={busy || !canSync || !accountMatches}
                  onClick={()=>void runSync("recovery")}>{syncing ? "同步中…" : "一键补同步 "+outstanding+" 篇"}</button>
              </>}
            </div>
          </div>
          {outstanding > 0 && <p className="posts-hint">
            {canSync && accountMatches ? "仅处理本账号本次待补的帖子，保留原有数据快照。"
              : "请启动本地助手，在所选 Chrome 资料登录“"+accountName+"”的创作者后台，再点下方“重新检测”。"}
          </p>}
          {isLeader && retries.length > 0 && <details className="posts-help">
            <summary>查看 {retries.length} 个账号的补同步进度</summary>
            <div className="posts-actions mt-2">
              {retries.map(r=><button key={r.accountId} className="posts-button" disabled={busy || accountId===r.accountId}
                onClick={()=>switchAccount(r.accountId)}>
                {postsQuery.data?.active.find(a=>a.id===r.accountId)?.accountName} · {r.completed}/{r.total}
              </button>)}
            </div>
          </details>}
        </section>
      )}

      <div className="posts-workspace">
        <section id="register-posts" className="card-surface post-registration">
          <div className="posts-heading">
            <h2>批量登记帖子</h2>
            <button className="posts-link" aria-expanded={registerOpen} aria-controls="registration-form"
              onClick={() => setRegisterOpen(open => !open)}>{registerOpen ? "收起" : "展开登记"}</button>
          </div>
          <div id="registration-form" hidden={!registerOpen}>
            <p className="posts-hint">粘贴小红书短链接、完整链接或 RedNote 笔记链接，每批最多 50 条。同步时更新首图、真实发布时间和到期快照。</p>
            <textarea
              value={links}
              disabled={busy}
              onChange={(event) => setLinks(event.target.value)}
              ref={linksInput}
              aria-label="粘贴小红书帖子链接"
              rows={Math.min(6, Math.max(2, links.split("\n").length))}
              placeholder={"https://www.xiaohongshu.com/explore/...\nhttps://www.rednote.com/explore/..."}
              className="posts-input"
            />
          </div>
          <div className="posts-actions registration-result" role="status">
            {registerOpen && <button onClick={handleRegister} disabled={!accountId || busy} className="posts-button primary">
              {registerMutation.isPending ? "保存中…" : canSync ? "保存并自动同步" : "保存链接"}
            </button>}
            {receipt.length > 0 && <span className={accountId ? feedback.highlight(accountId) : ""}>{receipt[0]}</span>}
            {message && <span>{message}</span>}
          </div>
          {receipt.length > 1 && <div className="registration-issues">
            {receipt.slice(1).map((text, i) => <p key={i}>{text}</p>)}
          </div>}
        </section>

        <section className="card-surface posts-environment">
          <div className="posts-heading">
            <h2>同步环境</h2>
            <button onClick={checkAgent} disabled={busy || agentStatus === "checking"} className="posts-link">重新检测</button>
          </div>
          <div className="flex items-center gap-2 text-sm" role="status">
            <span className={`w-2.5 h-2.5 rounded-full ${agentStatus === "online" ? "bg-[#22C55E]" : agentStatus === "offline" ? "bg-[#EF4444]" : "bg-[#F59E0B]"}`} />
            <span>{agentStatus === "online" ? "本地代理已连接" : agentStatus === "offline" ? "未连接本地代理" : agentStatus === "outdated" ? "本地代理需要更新" : "正在检测本地代理"}</span>
            {!canSync && <span className="posts-hint">可先保存链接</span>}
          </div>
          {agentStatus === "outdated" && <p className="text-xs text-[#92400E]">请更新并重启本地助手（要求版本 {minAgentVersion} 以上）。</p>}
          {(agentStatus === "offline" || agentStatus === "outdated" || agentUpdateAvailable) && (
            <details className="posts-help">
              <summary>{agentUpdateAvailable ? "可更新助手，支持创作账号核验和短链接首图" : "查看连接步骤"}</summary>
              <p>启动本地采集助手，用 Chrome 登录对应账号的创作者后台。确认扩展已连接后，点击“重新检测”，再同步到期数据。</p>
              <p>需要更新时，请<a href={agentUpdateUrl} download="agent.js" className="underline">下载新版 agent.js</a>，替换助手目录中的同名文件并重启助手。</p>
            </details>
          )}
          {agentStatus === "online" && browserProfiles.length === 0 && (
            <p className="text-xs text-[#991B1B]">{profileError || "未检测到 OpenCLI 浏览器扩展，请确认扩展已启用。"}</p>
          )}
          {browserProfiles.length > 1 && (
            <select value={selectedProfile} aria-label="选择 Chrome 资料" disabled={busy}
              onChange={event => handleProfileChange(event.target.value)}>
              <option value="" disabled>选择 Chrome 资料</option>
              {browserProfiles.map((profile, index) => (
                <option key={profile.contextId} value={profile.contextId}>Chrome 资料 {index + 1} · {profile.contextId}</option>
              ))}
            </select>
          )}
          {checkingAccount && <p className="posts-hint">正在核对 Chrome 登录账号…</p>}
          {xhsAccount === "未登录" && <p className="text-xs text-[#991B1B]">请登录所选运营账号后重新检测。</p>}
          {xhsAccount && <p className="text-sm text-muted">小红书账号：<span className="text-ink font-medium">{xhsAccount}</span></p>}
          <div className="posts-stats grid grid-cols-3 gap-2 border-t border-hairline text-center">
            <div><div className="kpi-value text-xl">{stats.total}</div><div className="mono-data text-muted">帖子</div></div>
            <div><div className="kpi-value text-xl text-[#D97706]">{stats.pending}</div><div className="mono-data text-muted">待办帖子</div></div>
            <div><div className="kpi-value text-xl text-[#166534]">{stats.completed}</div><div className="mono-data text-muted">全快照</div></div>
          </div>
        </section>
      </div>

      {progress.length > 0 && (
        <div className="card-surface posts-progress">
          <div className="posts-heading"><h2>本轮同步</h2><span>{progress.filter(item => item.status !== "running").length} / {progress.length}</span></div>
          {progress.map((item) => (
            <div key={item.id} className="flex items-start gap-3 border-b border-hairline pb-2 last:border-0">
              <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${item.status === "done" ? "bg-[#22C55E]" : item.status === "error" ? "bg-[#EF4444]" : item.status === "partial" ? "bg-[#D97706]" : "bg-[#F59E0B] animate-pulse"}`} />
              <div className="min-w-0"><div className="text-sm text-ink break-words">{item.title}</div><div className="mono-data text-muted">{item.message}</div></div>
            </div>
          ))}
        </div>
      )}

      <section aria-label="已登记帖子">
        <div className="card-surface posts-toolbar">
          <input type="search" aria-label="搜索帖子标题或链接" value={query}
            placeholder="搜索帖子标题或链接" onChange={event => setQuery(event.target.value)} />
          <div className="posts-filter">
            {["全部","全部待办","资料待补","到期缺数","同步异常","人工补录", ...(outstanding || filter === "补同步" ? ["补同步"] : [])].map(label =>
              <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>
                {label} <b>{rows.filter(row => row.flags[label]).length}</b>
              </button>)}
          </div>
          {hasFailures && <button disabled={busy || !accountId} className="posts-link" onClick={() => void runSync("failed")}>仅重试失败项</button>}
        </div>
        <div className="posts-heading posts-order">
          <h2>{term || filter !== "全部" ? "筛选结果" : "已登记帖子"} {visible.length} 篇</h2>
          <div className="post-options">
            <span>按真实发布时间排序</span>
            <span role="group" aria-label="帖子布局">
              <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>列表</button>
              <button type="button" aria-pressed={view === "cards"} onClick={() => setView("cards")}>卡片</button>
            </span>
            {preview.toggle}
          </div>
        </div>
        {postsQuery.error?<p role="alert">{postsQuery.error.message} <button onClick={()=>{setLeaderAccountId(null);void postsQuery.refetch();}}>重新读取</button></p>:null}
        {postsQuery.isLoading ? (
          <p role="status" className="desk-loading">加载中…</p>
        ) : visible.length === 0 ? (
          <p className="text-sm text-muted text-center py-12 font-serif italic">{rows.length?"没有符合条件的帖子":"当前账号还没有登记帖子"}</p>
        ) : (
          <div {...preview.frame}>
          {view === "list" ? <div className="card-surface peek-scroll">
            <table aria-label="已登记帖子列表">
              <thead><tr>
                <th>帖子标题</th><th>发布时间</th><th className="amount">曝光</th><th className="amount">阅读</th>
                <th className="amount">收藏</th><th>同步状态</th><th>数据快照</th><th className="amount">首图点击率</th><th>操作</th>
              </tr></thead>
              <tbody>{visible.map(post => <tr key={post.id} data-peek-key={post.id} className={preview.selected(post.id)}>
                <td><div className="post-line">
                  <PeekButton label={post.finalTitle || "帖子"} />
                  <img loading="lazy" decoding="async" alt="" className={post.coverImage ? "object-cover" : "object-contain"}
                    src={post.coverImage || compassPath("/cover-placeholder.png")} />
                  <strong>{post.finalTitle || "标题待同步"}</strong>
                </div></td>
                <td>{published(post)}</td>
                <td className="amount">{number(post.latestMetric?.impression)}</td>
                <td className="amount">{number(post.latestMetric?.view)}</td>
                <td className="amount">{number(post.latestMetric?.collect)}</td>
                <td><span className={post.syncStatus === "failed" ? "text-[#991B1B]" : "text-accent"}>{status(post)}</span>
                  {post.syncError && <p title={post.syncError} className="post-error">{post.issue?.key === "link" && post.externalNoteId ? "笔记 ID 已补齐，待重试" : post.issue?.reason || post.syncError}</p>}
                  {repairLink(post)}
                  {!!post.missingDays.length && <span className="post-missing text-accent">待补 {post.missingDays.map(day=>"T+"+day).join("、")}</span>}
                </td>
                <td><div className="flex gap-1">{SNAPSHOT_DAYS.map(day => <span key={day} className={"text-xs px-1.5 py-0.5 rounded-sm "+
                  (post.metrics.some(m => m.daysSincePublish === day) ? "status-ok" : "bg-paper-alt text-muted")}>T+{day}</span>)}</div></td>
                <td className="amount">{post.latestMetric?.coverClickRate == null ? "—" : post.latestMetric.coverClickRate.toFixed(2)+"%"}</td>
                <td><div className="flex gap-3">
                  <NoteLink raw={post.xhsNoteUrl} className="text-xs text-accent hover:underline">查看帖子</NoteLink>
                  <button type="button" className="text-xs text-muted hover:text-[#991B1B]" onClick={() =>
                    window.confirm("确定删除该帖子及其全部数据快照吗？") && deleteMutation.mutate({ id: post.id })}>删除</button>
                </div></td>
              </tr>)}</tbody>
            </table>
          </div> : <div className="post-grid grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {visible.map((post) => {
              const recorded = new Set(post.metrics.map((metric) => metric.daysSincePublish));
              return (
                <div key={post.id} tabIndex={0} data-peek-key={post.id} className={"card-surface post-summary flex gap-3 "+preview.selected(post.id)}>
                  <img loading="lazy" decoding="async" src={post.coverImage || compassPath("/cover-placeholder.png")} alt="" className={`w-20 h-24 bg-paper-alt shrink-0 ${post.coverImage ? "object-cover" : "object-contain"}`} />
                  <div className="min-w-0 flex-1">
                    <h3 title={post.finalTitle || undefined} className="text-sm font-medium text-ink line-clamp-2">{post.finalTitle}</h3>
                    <p className="mono-data text-muted mt-1">{post.publishedAt ? new Date(post.publishedAt).toLocaleString("zh-CN") : "等待同步真实发布时间"}</p>
                    <div className="flex gap-1 mt-2">
                      {SNAPSHOT_DAYS.map((day) => (
                        <span key={day} className={`font-mono text-[10px] px-1.5 py-0.5 rounded-sm ${recorded.has(day) ? "status-ok" : "bg-paper-alt text-muted"}`}>T+{day}</span>
                      ))}
                    </div>
                    {!!post.missingDays.length&&<p className="text-xs text-accent">待补 {post.missingDays.map(day=>"T+"+day).join("、")}</p>}
                    {post.latestMetric?.coverClickRate != null && (
                      <p className="text-xs text-muted mt-2">首图点击率 <span className="font-mono text-accent">{post.latestMetric.coverClickRate.toFixed(2)}%</span></p>
                    )}
                    {post.syncError && (
                      <p title={post.syncError} className={`text-xs mt-1 line-clamp-2 ${post.syncStatus === "synced" ? "text-[#92400E]" : "text-[#991B1B]"}`}>
                        {post.syncError}
                      </p>
                    )}
                    {repairLink(post)}
                    {post.syncStatus !== "synced" && !post.syncError && <p className="text-xs text-[#991B1B] mt-1">等待自动同步</p>}
                    <div className="flex items-center gap-3 mt-2">
                      <NoteLink raw={post.xhsNoteUrl} className="text-xs text-accent hover:underline">查看帖子</NoteLink>
                      <button
                        onClick={() => window.confirm("确定删除该帖子及其全部数据快照吗？") && deleteMutation.mutate({ id: post.id })}
                        className="text-xs text-muted hover:text-[#991B1B]"
                      >删除</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>}
          {preview.panel}
          </div>
        )}
      </section>
    </div>
  );
}
