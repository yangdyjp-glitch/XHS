import WorkspaceHeader from "../components/layout/WorkspaceHeader.js";
import { useMemo, useState } from "react";
import { trpc } from "../lib/trpc.js";
import { useAuth } from "../hooks/useAuth.js";
import { GroupIcon } from "../components/ui/GroupIcon.js";
import NoteLink from "../components/ui/NoteLink.js";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function dateKey(value: string | Date) {
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export default function CalendarPage() {
  const { isTeacher, selectedAccountId } = useAuth();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const postsQuery = trpc.note.listManaged.useQuery(
    { accountId: isTeacher ? (selectedAccountId || undefined) : undefined },
    { staleTime: 0, refetchOnWindowFocus: true },
  );

  const byDate = useMemo(() => {
    const result: Record<string, NonNullable<typeof postsQuery.data>> = {};
    for (const post of postsQuery.data ?? []) {
      if (!post.publishedAt) continue;
      const key = dateKey(post.publishedAt);
      if (!result[key]) result[key] = [];
      result[key].push(post);
    }
    return result;
  }, [postsQuery.data]);

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const sundayBased = new Date(year, month, 1).getDay();
  const firstDay = sundayBased === 0 ? 6 : sundayBased - 1;
  const cells: Array<number | null> = [
    ...Array.from({ length: firstDay }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const goPrevious = () => {
    if (month === 0) { setYear((value) => value - 1); setMonth(11); }
    else setMonth((value) => value - 1);
  };
  const goNext = () => {
    if (month === 11) { setYear((value) => value + 1); setMonth(0); }
    else setMonth((value) => value + 1);
  };

  const monthKey = year + "-" + String(month + 1).padStart(2, "0");
  const visible = Object.entries(byDate).filter(([key]) => key.startsWith(monthKey + "-")).flatMap(([, notes]) => notes);
  const accounts = [...new Set(visible.map(note => note.accountName || "未命名账号"))].sort((a,b) => a.localeCompare(b,"zh-CN"));
  const allAccounts = [...new Set((postsQuery.data || []).map(note => note.accountName || "未命名账号"))].sort((a,b)=>a.localeCompare(b,"zh-CN"));
  const tone = (name: string) => ["guide","life","apply"][Math.max(0,allAccounts.indexOf(name)) % 3];
  return (
    <div className="ty-calendar">
      <WorkspaceHeader title="真实发布日历" count={postsQuery.data ? visible.length : undefined} unit="篇笔记" scope="发布时间来自小红书创作者后台">
        <div className="ty-month-nav"><button aria-label="上个月" onClick={goPrevious}><GroupIcon name="ChevronLeft" size={15}/>上个月</button>
          <button onClick={() => { setYear(now.getFullYear()); setMonth(now.getMonth()); }}>今天</button>
          <button aria-label="下个月" onClick={goNext}>下个月<GroupIcon name="ChevronRight" size={15}/></button></div>
      </WorkspaceHeader>
      <section className="ty-month-panel" aria-label="月度发布日历">
        <div className="ty-month-head"><h2>{year} 年 {month + 1} 月</h2>{postsQuery.isLoading && <span>读取中…</span>}
          {accounts.length>0 && <div className="ty-legend" aria-label="账号图例">{accounts.slice(0,4).map(name=><span key={name} className={tone(name)}><i/>{name}</span>)}{accounts.length>4&&<span title={accounts.slice(4).join("、")}>另 {accounts.length-4} 个账号</span>}</div>}
        </div>
        <div className="ty-week grid grid-cols-7">
          {WEEKDAYS.map((weekday) => <div key={weekday} className="px-2 py-2">星期{weekday}</div>)}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((day, index) => {
            const key = day ? `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}` : "";
            const posts = day ? (byDate[key] ?? []) : [];
            const isToday = day && year === now.getFullYear() && month === now.getMonth() && day === now.getDate();
            return (
              <div key={`${key}-${index}`} className={`ty-day-cell ${day ? "" : "outside"}`}>
                {day && (
                  <div className="p-1.5">
                    <div className={"ty-day-num"+(isToday ? " today":"")}>{day}</div>
                    <div className="space-y-1">
                      {posts.map((post) => (
                        <NoteLink key={post.id} raw={post.xhsNoteUrl} className={"ty-cal-note "+tone(post.accountName || "未命名账号")}>
                          <b title={post.finalTitle}>{post.finalTitle}<GroupIcon name="ArrowUpRight" size={12} /></b>
                          <small><i/>{post.accountName}</small>
                        </NoteLink>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <footer className="ty-cal-foot"><GroupIcon name="Clock3" size={14}/>按真实发布时间显示 · 上海时区</footer>
      </section>
    </div>
  );
}
