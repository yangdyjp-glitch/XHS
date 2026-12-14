import "./workspace.css";
import { useState, useEffect, lazy, Suspense, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Switch, useLocation } from "wouter";
import { trpc, createTRPCClient } from "./lib/trpc.js";
import { inPortal } from "./lib/module-path.js";
import { useAuth } from "./hooks/useAuth.js";
import AppShell from "./components/layout/AppShell.js";
import ImpersonationBanner from "./components/ImpersonationBanner.js";
import ErrorBoundary from "./components/ErrorBoundary.js";
import LoginPage from "./pages/LoginPage.js";
import ChangePasswordPage from "./pages/ChangePasswordPage.js";
import AccountSelectPage from "./pages/AccountSelectPage.js";

// Lazy load all authenticated pages — only download when navigated to
const PostsPage = lazy(() => import("./pages/PostsPage.js"));
const DataEntryPage = lazy(() => import("./pages/DataEntryPage.js"));
const DataOverviewPage = lazy(() => import("./pages/DataOverviewPage.js"));
const ReviewPage = lazy(() => import("./pages/ReviewPage.js"));
const RecommendationPage = lazy(() => import("./pages/RecommendationPage.js"));
const DashboardPage = lazy(() => import("./pages/DashboardPage.js"));
const AccountsPage = lazy(() => import("./pages/AccountsPage.js"));
const UsersPage = lazy(() => import("./pages/UsersPage.js"));
const TypesPage = lazy(() => import("./pages/TypesPage.js"));
const CalendarPage = lazy(() => import("./pages/CalendarPage.js"));

// Navigation chunks load on intent from the links actually visible to this role.

function AppRoutes() {
  const { user, isLoading, isTeacher, isObserver, selectedAccountId, setSelectedAccountId } = useAuth();
  const [location, navigate] = useLocation();
  const activeOwnerAccountsQuery = trpc.account.listByOwner.useQuery(undefined, {
    enabled: Boolean(user) && Boolean(isTeacher),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

  const selectedAccountIsActive = !selectedAccountId
    || !activeOwnerAccountsQuery.isSuccess
    || activeOwnerAccountsQuery.data?.some((account) => account.id === selectedAccountId) === true;

  useEffect(() => {
    if (isTeacher && selectedAccountId && activeOwnerAccountsQuery.isSuccess && !selectedAccountIsActive) {
      setSelectedAccountId(null);
    }
  }, [activeOwnerAccountsQuery.isSuccess, isTeacher, selectedAccountId, selectedAccountIsActive, setSelectedAccountId]);

  useEffect(() => {
    if (!isObserver || user?.mustChangePassword) return;
    const allowedRoutes = ["/calendar", "/data-overview", "/dashboard"];
    if (!allowedRoutes.some((path) => location === path || location.startsWith(`${path}/`))) {
      navigate("/calendar", { replace: true });
    }
  }, [isObserver, location, navigate, user?.mustChangePassword]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div role="status" className="desk-loading">加载中...</div>
      </div>
    );
  }

  if (inPortal && (!user || user.mustChangePassword)) {
    return (
      <main className="compass-auth min-h-screen bg-paper grid place-items-center px-4">
        <section className="card-surface p-8 max-w-md">
          <h1 className="editorial-heading text-3xl mb-4">矩阵罗盘</h1>
          <p className="text-ink-soft mb-5">{user ? "请先在 TYAI 更新登录密码。" : "请在 TYAI 登录，并确认你的账号已获准使用矩阵罗盘。"}</p>
          <a href={user ? "/account" : "/?view=workspace"} className="text-accent underline">{user ? "打开个人账号" : "返回 TYAI 工作台"}</a>
        </section>
      </main>
    );
  }
  if (!user) {
    return <LoginPage />;
  }

  let content: ReactNode;
  if (user.mustChangePassword) {
    content = <ChangePasswordPage />;
  } else if (isTeacher && selectedAccountId && activeOwnerAccountsQuery.isPending) {
    content = <div className="min-h-screen flex items-center justify-center bg-gray-50 text-gray-400"><div role="status" className="desk-loading">正在确认账号状态...</div></div>;
  } else if (isTeacher && (!selectedAccountId || !selectedAccountIsActive)) {
    // Teachers must select an account before entering the app
    content = <AccountSelectPage />;
  } else {
    content = (
      <AppShell>
        <ErrorBoundary key={location}>
        <Suspense fallback={<div role="status" className="desk-loading">加载中...</div>}>
          <Switch>
            {!isObserver && <Route path="/" component={PostsPage} />}
            <Route path="/calendar" component={CalendarPage} />
            {!isObserver && <Route path="/data-entry" component={DataEntryPage} />}
            <Route path="/data-overview" component={DataOverviewPage} />
            {!isObserver && <Route path="/reviews" component={ReviewPage} />}
            {!isObserver && <Route path="/recommendations" component={RecommendationPage} />}
            {!isObserver && <Route path="/topics" component={RecommendationPage} />}
            {(user.role === "leader" || isObserver) && <Route path="/dashboard" component={DashboardPage} />}
            {user.role === "leader" && <Route path="/admin/accounts" component={AccountsPage} />}
            {user.role === "leader" && <Route path="/admin/users" component={UsersPage} />}
            {user.role === "leader" && <Route path="/admin/types" component={TypesPage} />}
            <Route>
              <div className="text-center py-20 text-gray-400">页面不存在</div>
            </Route>
          </Switch>
        </Suspense>
        </ErrorBoundary>
      </AppShell>
    );
  }

  // 代理登录横幅在所有已登录界面（含账号选择页）上方悬浮显示
  return (
    <>
      <ImpersonationBanner />
      {content}
    </>
  );
}


export default function App() {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 30 * 60 * 1000, // 30 分钟内视为新鲜，不重新请求
        gcTime: 60 * 60 * 1000,    // 缓存保留 1 小时，避免离开页面 5 分钟后被回收导致重新加载
      },
    },
  }));
  const [trpcClient] = useState(() => createTRPCClient());

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <AppRoutes />
      </QueryClientProvider>
    </trpc.Provider>
  );
}
