import { useSavedRow } from "../components/useSavedRow.js";
import WorkspaceHeader from "../components/layout/WorkspaceHeader.js";
import { useState, useEffect } from "react";
import { trpc } from "../lib/trpc.js";
import { SNAPSHOT_DAYS } from "@shared/enums.js";

const METRIC_FIELDS = [
  { key: "impression", label: "曝光" },
  { key: "view", label: "阅读" },
  { key: "likeCount", label: "点赞" },
  { key: "collect", label: "收藏" },
  { key: "commentCount", label: "评论" },
  { key: "shareCount", label: "分享" },
  { key: "coverClickRate", label: "首图点击率 (%)", decimal: true },
] as const;

function daysSincePublish(publishedAt: string | Date): number {
  const pub = new Date(publishedAt);
  const now = new Date();
  return Math.floor((now.getTime() - pub.getTime()) / (1000 * 60 * 60 * 24));
}

function getAvailableSnapshots(publishedAt: string | Date): number[] {
  const days = daysSincePublish(publishedAt);
  return SNAPSHOT_DAYS.filter((d) => days >= d);
}

export default function DataEntryPage() {
  const feedback = useSavedRow();
  const notesQuery = trpc.note.listForDataEntry.useQuery(undefined, { staleTime: 0, refetchOnWindowFocus: true });
  const [selectedNote, setSelectedNote] = useState<number | null>(null);
  const [selectedDay, setSelectedDay] = useState<number>(1);
  const [form, setForm] = useState({
    impression: "", view: "", likeCount: "", collect: "", commentCount: "", shareCount: "", coverClickRate: "", notes: "",
  });
  const [updated, setUpdated] = useState(false);
  const feedbackKey = (id: number, day: number) => id + "/" + day;
  const saved = selectedNote ? feedback.highlight(feedbackKey(selectedNote, selectedDay)) : "";
  const [collapsed, setCollapsed] = useState(false);

  const metricsQuery = trpc.metric.listByNote.useQuery(
    { noteId: selectedNote! },
    { enabled: !!selectedNote, refetchOnWindowFocus: false }
  );
  const upsertMutation = trpc.metric.upsert.useMutation({
    onSuccess: async (data, input) => {
      setUpdated(data.updated);
      await Promise.all([metricsQuery.refetch(), notesQuery.refetch()]);
      feedback.confirm(feedbackKey(input.noteId, input.daysSincePublish));
    },
  });

  const note = notesQuery.data?.find((n) => n.id === selectedNote);
  const availableDays = note?.publishedAt ? getAvailableSnapshots(note.publishedAt) : [];
  const existingSnapshot = metricsQuery.data?.find((m) => m.daysSincePublish === selectedDay);

  // 始终让表单反映「当前笔记 + 当前天数」已存的快照。
  // 不再用 justSaved 跳过刷新——那个标志会在切换笔记后泄漏，导致新笔记的已有数据
  // 不被载入、表单显示为空，员工再保存就把原数据覆盖成 0，造成保存后数据丢失。
  // 保留 if(snap) 守卫：没有快照时不强制清空，避免冲掉正在输入但尚未保存的内容。
  useEffect(() => {
    if (!metricsQuery.data) return;
    const snap = metricsQuery.data.find((m) => m.daysSincePublish === selectedDay);
    if (snap) {
      setForm({
        impression: String(snap.impression), view: String(snap.view),
        likeCount: String(snap.likeCount), collect: String(snap.collect),
        commentCount: String(snap.commentCount), shareCount: String(snap.shareCount ?? ""),
        coverClickRate: String(snap.coverClickRate ?? ""),
        notes: snap.notes ?? "",
      });
    }
  }, [metricsQuery.data, selectedDay]);

  useEffect(() => {
    if (!selectedNote || !notesQuery.isSuccess) return;
    if (notesQuery.data.some((item) => item.id === selectedNote)) return;
    setSelectedNote(null);
    setSelectedDay(1);
    setForm({ impression: "", view: "", likeCount: "", collect: "", commentCount: "", shareCount: "", coverClickRate: "", notes: "" });
    setCollapsed(false);
  }, [notesQuery.data, notesQuery.isSuccess, selectedNote]);

  const handleSelectNote = (noteId: number) => {
    if (noteId === selectedNote) return;
    const target = notesQuery.data?.find((item) => item.id === noteId);
    const firstMissingDueDay = target?.publishedAt
      ? getAvailableSnapshots(target.publishedAt).find((day) => !target.recordedDays.includes(day))
      : undefined;
    setSelectedNote(noteId);
    setSelectedDay(firstMissingDueDay ?? 1);
    setForm({ impression: "", view: "", likeCount: "", collect: "", commentCount: "", shareCount: "", coverClickRate: "", notes: "" });
    setCollapsed(false);
  };

  const handleSelectDay = (day: number) => {
    setSelectedDay(day);
    const snap = metricsQuery.data?.find((m) => m.daysSincePublish === day);
    if (snap) {
      setForm({
        impression: String(snap.impression), view: String(snap.view),
        likeCount: String(snap.likeCount), collect: String(snap.collect),
        commentCount: String(snap.commentCount), shareCount: String(snap.shareCount ?? ""),
        coverClickRate: String(snap.coverClickRate ?? ""),
        notes: snap.notes ?? "",
      });
    } else {
      setForm({ impression: "", view: "", likeCount: "", collect: "", commentCount: "", shareCount: "", coverClickRate: "", notes: "" });
    }
  };

  const handleSave = () => {
    if (!selectedNote) return;
    upsertMutation.mutate({
      noteId: selectedNote, daysSincePublish: selectedDay,
      impression: parseInt(form.impression) || 0, view: parseInt(form.view) || 0,
      likeCount: parseInt(form.likeCount) || 0, collect: parseInt(form.collect) || 0,
      commentCount: parseInt(form.commentCount) || 0, shareCount: parseInt(form.shareCount) || 0,
      coverClickRate: form.coverClickRate ? Number.parseFloat(form.coverClickRate) : null,
      notes: form.notes || undefined,
    });
  };

  return (
    <div>
      <WorkspaceHeader title="数据录入" count={notesQuery.data?.filter(note => note.publishedAt).length} unit="篇" scope="仅显示已到填写时间、但尚未完成数据录入的帖子。" />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Note list */}
        <div className="md:col-span-1">
          <h2 className="compass-subhead">选择帖子</h2>
          <div className="space-y-2 entry-notes overflow-y-auto">
            {notesQuery.isLoading && <p role="status" className="desk-loading">加载中...</p>}
            {notesQuery.data?.length === 0 && (
              <p className="text-sm text-muted font-serif italic">暂无可录入数据的帖子</p>
            )}
            {notesQuery.data?.map((n) => {
              if (!n.publishedAt) return null;
              const avail = getAvailableSnapshots(n.publishedAt);
              return (
                <div
                  key={n.id}
                  role="button" tabIndex={0} aria-pressed={selectedNote === n.id}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handleSelectNote(n.id); }
                  }}
                  onClick={() => handleSelectNote(n.id)}
                  className={`card-surface p-3 cursor-pointer transition-colors ${
                    selectedNote === n.id ? "border-accent bg-[#EFF6FF]" : "hover:bg-[#F0F4FA]"
                  }`}
                >
                  <div className="text-sm font-medium text-ink line-clamp-2">{n.finalTitle}</div>
                  <div className="mono-data text-muted mt-1">
                    {n.accountName} · {new Date(n.publishedAt).toLocaleDateString("zh-CN", { timeZone: "UTC" })}
                  </div>
                  <div className="flex gap-1 mt-1.5">
                    {SNAPSHOT_DAYS.map((d) => {
                      const recorded = n.recordedDays.includes(d);
                      return (
                        <span
                          key={d}
                          className={`font-mono text-[10px] px-1.5 py-0.5 ${
                            recorded ? "status-ok" : avail.includes(d) ? "bg-[#FEF3C7] text-[#92400E]" : "bg-paper-alt text-muted"
                          }`}
                          style={{ borderRadius: 3 }}
                        >
                          T+{d}{recorded ? " ✓" : ""}
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Data entry form */}
        <div className="md:col-span-2">
          {!selectedNote ? (
            <div className="text-muted flex items-center justify-center min-h-[400px] font-serif italic md:-translate-x-1/4">请选择一个笔记</div>
          ) : collapsed ? (
            <div className="text-center py-20">
              <button onClick={() => setCollapsed(false)} className="text-sm text-accent hover:text-accent-deep">
                展开数据录入
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                {SNAPSHOT_DAYS.map((d) => {
                  const available = availableDays.includes(d);
                  const hasData = metricsQuery.data?.some((m) => m.daysSincePublish === d);
                  return (
                    <button
                      key={d}
                      onClick={() => available && handleSelectDay(d)}
                      disabled={!available}
                      className={`px-4 py-2 font-mono text-sm transition-colors ${
                        selectedDay === d
                          ? "bg-ink text-card font-medium"
                          : available
                          ? hasData
                            ? "card-surface text-[#166534] font-medium"
                            : "card-surface text-ink-soft hover:bg-[#F0F4FA]"
                          : "bg-paper-alt text-muted cursor-not-allowed opacity-50"
                      }`}
                    >
                      T+{d} {hasData && selectedDay !== d ? " *" : ""}
                    </button>
                  );
                })}
                {existingSnapshot && (
                  <span className="mono-data text-muted ml-2">已有数据，提交将覆盖</span>
                )}
                <button onClick={() => setCollapsed(true)} className="ml-auto mono-data text-muted hover:text-ink">
                  收起
                </button>
              </div>

              <div className={`card-surface p-5 ${upsertMutation.isSuccess ? saved : ""}`}>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  {METRIC_FIELDS.map((f) => (
                    <div key={f.key}>
                      <label className="eyebrow block mb-1.5">{f.label}</label>
                      <input
                        type="text"
                        inputMode={("decimal" in f && f.decimal) ? "decimal" : "numeric"}
                        value={form[f.key as keyof typeof form]}
                        onChange={(e) => {
                          const val = ("decimal" in f && f.decimal)
                            ? e.target.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1")
                            : e.target.value.replace(/[^\d]/g, "");
                          setForm({ ...form, [f.key]: val });
                        }}
                        placeholder="0"
                        className="w-full border border-hairline bg-paper px-3 py-2.5 text-sm font-mono text-ink focus:outline-none focus:border-accent transition-colors"
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-4">
                  <label className="eyebrow block mb-1.5">备注</label>
                  <input
                    value={form.notes}
                    onChange={(e) => setForm({ ...form, notes: e.target.value })}
                    className="w-full border border-hairline bg-paper px-3 py-2.5 text-sm text-ink focus:outline-none focus:border-accent transition-colors"
                    placeholder="可选备注..."
                  />
                </div>
                <div className="mt-5 flex items-center gap-3">
                  <button
                    onClick={handleSave}
                    disabled={upsertMutation.isPending || !availableDays.includes(selectedDay)}
                    className="bg-ink text-card px-6 py-2 text-sm font-medium rounded-full hover:bg-ink-soft disabled:opacity-50"
                  >
                    {upsertMutation.isPending ? "保存中..." : "保存数据"}
                  </button>
                  {upsertMutation.isSuccess && saved && <span role="status" className="text-sm text-[#166534] font-medium">✓ {updated ? "已更新" : "已保存"}</span>}
                  {upsertMutation.isError && (
                    <span role="alert" className="text-sm text-[#991B1B]">{upsertMutation.error?.message || "保存失败"}</span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
