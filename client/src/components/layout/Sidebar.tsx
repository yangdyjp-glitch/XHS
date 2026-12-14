import { useLocation, Link } from "wouter";
function warmRoute(path:string) {
  const routes:Record<string,()=>Promise<unknown>>={
    "/":()=>import("../../pages/PostsPage.js"), "/calendar":()=>import("../../pages/CalendarPage.js"),
    "/data-entry":()=>import("../../pages/DataEntryPage.js"), "/data-overview":()=>import("../../pages/DataOverviewPage.js"),
    "/reviews":()=>import("../../pages/ReviewPage.js"), "/recommendations":()=>import("../../pages/RecommendationPage.js"),
    "/dashboard":()=>import("../../pages/DashboardPage.js"), "/admin/accounts":()=>import("../../pages/AccountsPage.js"),
    "/admin/users":()=>import("../../pages/UsersPage.js"), "/admin/types":()=>import("../../pages/TypesPage.js")
  };
  void routes[path]?.().catch(()=>{});
}
import { useAuth } from "../../hooks/useAuth.js";
import { trpc } from "../../lib/trpc.js";
import { cn } from "../../lib/utils.js";
import { GroupIcon } from "../ui/GroupIcon.js";
import { compassPath, inPortal } from "../../lib/module-path.js";
import { USER_ROLE } from "@shared/enums.js";

const NAV_COMMON = [
  { path: "/", label: "帖子管理", sub: "POSTS" },
  { path: "/calendar", label: "发布日历", sub: "CALENDAR" },
  { path: "/data-entry", label: "数据录入", sub: "DATA ENTRY" },
];

const NAV_LEADER = [
  { path: "/data-overview", label: "数据情况", sub: "DATA" },
];

const NAV_TAIL_LEADER = [
  { path: "/reviews", label: "复盘报告", sub: "REVIEW" },
  { path: "/topics", label: "选题库", sub: "KNOWLEDGE" },
  { path: "/dashboard", label: "矩阵总览", sub: "OVERVIEW" },
];

const NAV_TAIL_TEACHER = [
  { path: "/reviews", label: "复盘报告", sub: "REVIEW" },
  { path: "/topics", label: "选题库", sub: "KNOWLEDGE" },
];

const NAV_OBSERVER = [
  { path: "/calendar", label: "发布日历", sub: "CALENDAR" },
  { path: "/data-overview", label: "数据情况", sub: "DATA" },
  { path: "/dashboard", label: "矩阵总览", sub: "OVERVIEW" },
];

const ADMIN_ITEMS = [
  { path: "/admin/accounts", label: "账号管理", sub: "ACCOUNTS" },
  { path: "/admin/users", label: "用户管理", sub: "USERS" },
  { path: "/admin/types", label: "类型管理", sub: "TYPES" },
];

const icons: Record<string,string> = {"POSTS":"Files", "CALENDAR":"CalendarDays", "DATA ENTRY":"SquarePen", "DATA":"ChartColumn", "REVIEW":"NotebookText", "KNOWLEDGE":"LibraryBig", "OVERVIEW":"LayoutDashboard", "ACCOUNTS":"ContactRound", "USERS":"UsersRound", "TYPES":"Tags"};

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

export default function Sidebar({ open, onClose }: SidebarProps) {
  const [location, navigate] = useLocation();
  const { user, logout, isLeader, isTeacher, isObserver, selectedAccountId, setSelectedAccountId } = useAuth();
  const displayName = user?.name || user?.email || "当前账号";
  const role = user?.role === "editor" ? "编辑" : USER_ROLE[user?.role as keyof typeof USER_ROLE];
  const accountMeta = [role, user?.email !== displayName ? user?.email : null].filter(Boolean).join(" · ");

  // Query selected account name for teachers
  const accountsQuery = trpc.account.listByOwner.useQuery(undefined, {
    enabled: isTeacher,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const selectedAccount = accountsQuery.data?.find((a) => a.id === selectedAccountId);
  const hasMultipleAccounts = (accountsQuery.data?.length || 0) > 1;

  const isActive = (path: string) =>
    path === "/" ? location === "/" : location.startsWith(path);

  const navTail = isTeacher ? NAV_TAIL_TEACHER : NAV_TAIL_LEADER;
  const navItems = isObserver
    ? NAV_OBSERVER
    : [...NAV_COMMON, ...(isLeader ? NAV_LEADER : []), ...navTail];

  const sidebarContent = (
    <>
      <div className="ty-group-brand"><img src={compassPath("/ui/brand.svg")} alt="途洋集团" /></div>
      <div className="ty-compass-badge"><div><strong>Compass</strong><span>小红书矩阵运营</span></div><img src={compassPath("/ui/module.webp")} alt="" /></div>
      {/* Selected account indicator for teachers */}
      {isTeacher && selectedAccount && (
        <div className="mx-4 mb-2">
          <div
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 rounded bg-[var(--rail-surface)]",
              hasMultipleAccounts && "cursor-pointer hover:bg-[var(--rail-hover)] transition-colors"
            )}
            onClick={hasMultipleAccounts ? () => { setSelectedAccountId(null); navigate("/"); } : undefined}
          >
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: selectedAccount.mainColor || "#CBD5E1" }}
            />
            <span className="text-[13px] text-[color:var(--rail-text)] font-medium truncate flex-1">
              {selectedAccount.accountName}
            </span>
            {hasMultipleAccounts && (
              <svg className="w-3 h-3 text-[color:var(--rail-icon)] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l4-4 4 4m0 6l-4 4-4-4" />
              </svg>
            )}
          </div>
        </div>
      )}

      <p className="ty-nav-label">业务导航</p>

      {/* Nav */}
      <nav className="px-4 py-6 space-y-2">
        {navItems.map((item) => (
          <Link
            key={item.path}
            href={item.path}
            onMouseEnter={()=>warmRoute(item.path)} onFocus={()=>warmRoute(item.path)}
            aria-current={isActive(item.path) ? "page" : undefined}
            onClick={onClose}
            className={cn(
              "flex items-center justify-between px-4 py-3 rounded text-[15px] transition-colors",
              isActive(item.path)
                ? "bg-[#1E3A5F] text-white font-medium"
                : "hover:bg-[#1E293B] hover:text-[#CBD5E1]"
            )}
          >
            <GroupIcon name={icons[item.sub]} /><span>{item.label}</span>
            <span
              className="ty-nav-en font-mono text-[11px] tracking-widest opacity-40"
              style={{ letterSpacing: "0.12em" }}
            >
              {item.sub}
            </span>
          </Link>
        ))}

        {isLeader && (
          <>
            <div className="pt-6 pb-2 px-4">
              <p
                className="text-[11px] font-mono tracking-widest text-[#475569]"
                style={{ letterSpacing: "0.18em" }}
              >
                管理
              </p>
            </div>
            {ADMIN_ITEMS.map((item) => (
              <Link
                key={item.path}
                href={item.path}
            onMouseEnter={()=>warmRoute(item.path)} onFocus={()=>warmRoute(item.path)}
            aria-current={isActive(item.path) ? "page" : undefined}
                onClick={onClose}
                className={cn(
                  "flex items-center justify-between px-4 py-3 rounded text-[15px] transition-colors",
                  isActive(item.path)
                    ? "bg-[#1E3A5F] text-white font-medium"
                    : "hover:bg-[#1E293B] hover:text-[#CBD5E1]"
                )}
              >
                <GroupIcon name={icons[item.sub]} /><span>{item.label}</span>
                <span
                  className="ty-nav-en font-mono text-[11px] tracking-widest opacity-40"
                  style={{ letterSpacing: "0.12em" }}
                >
                  {item.sub}
                </span>
              </Link>
            ))}
          </>
        )}
      </nav>

      <section className="ty-account" aria-label="当前账号">
        <div className="ty-account__identity">
          <span className="ty-account__avatar" aria-hidden="true">{Array.from(displayName)[0]}</span>
          <span className="ty-account__copy">
            <strong className="ty-account__name" title={displayName}>{displayName}</strong>
            <span className="ty-account__meta" title={accountMeta}>{accountMeta}</span>
          </span>
        </div>
        <div className="ty-account__tools" role="group" aria-label="账号操作">
          {inPortal && <>
            <a className="ty-account__action" href="/?view=workspace" aria-label="返回 TYAI 工作台" title="返回 TYAI 工作台">
              <span className="ty-account__icon" data-icon="home" aria-hidden="true" />工作台
            </a>
            <a className="ty-account__action" href="/account" aria-label="个人账号" title="个人账号">
              <span className="ty-account__icon" data-icon="user" aria-hidden="true" />账号
            </a>
          </>}
          <button type="button" className="ty-account__action" data-action="logout" onClick={logout} aria-label="退出登录" title="退出登录">
            <span className="ty-account__icon" data-icon="logout" aria-hidden="true" />退出
          </button>
        </div>
      </section>
    </>
  );

  return (
    <>
      {/* Mobile overlay */}
      {open && (
        <div
          className="fixed inset-0 bg-ink/40 z-40 lg:hidden"
          onClick={onClose}
        />
      )}

      {/* Mobile sidebar — fixed overlay */}
      <aside
        className={cn(
          "ty-compass-rail fixed top-0 left-0 z-50 h-screen w-64 flex flex-col transition-transform lg:hidden",
          "bg-[#0F172A] text-[#94A3B8]",
          open ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {sidebarContent}
      </aside>

      {/* Desktop sidebar — sticky, stays visible while scrolling */}
      <aside
        className="ty-compass-rail hidden lg:flex flex-col w-[280px] shrink-0 bg-[#0F172A] text-[#94A3B8] sticky top-0 h-screen overflow-y-auto"
      >
        {sidebarContent}
      </aside>
    </>
  );
}
