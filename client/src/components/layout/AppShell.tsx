import { createElement } from 'react'
import { Density } from "../Density.js";
import { useAuth } from "../../hooks/useAuth.js";
import { useState } from "react";
import { useLocation } from "wouter";
import { GroupIcon } from "../ui/GroupIcon.js";
import Sidebar from "./Sidebar.js";

export default function AppShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [location] = useLocation();
  const labels: Record<string,string>={"/":"帖子管理","/calendar":"发布日历","/data-entry":"数据录入","/data-overview":"数据情况","/reviews":"复盘报告","/recommendations":"选题库","/topics":"选题库","/dashboard":"矩阵总览","/admin/accounts":"账号管理","/admin/users":"用户管理","/admin/types":"类型管理"};
  return (
    <div className="ty-compass bg-paper flex min-h-screen">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="flex-1 min-w-0">
        <header className="ty-desk-bar"><span><GroupIcon name="PanelsTopLeft" />集团工作台<GroupIcon name="ChevronRight" size={13} />{createElement('tyai-module', null, 'Compass')}<GroupIcon name="ChevronRight" size={13} /><b>{labels[location] || "工作台"}</b></span>{user && <Density key={user.id} account={user.id} canAdjust={user.role === "leader"} />}<span><GroupIcon name="CalendarDays" size={15} />{new Date().toLocaleDateString("zh-CN",{year:"numeric", month:"long",day:"numeric",weekday:"long"})}</span></header>
        {/* Mobile header */}
        <header className="h-12 bg-[#0F172A] flex items-center px-4 lg:hidden">
          <button
            onClick={() => setSidebarOpen(true)}
            className="p-1.5 -ml-1 text-[#94A3B8] hover:text-white"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <h1 className="ml-3 text-sm font-serif font-bold text-white">矩阵罗盘</h1>
        </header>

        <main className={location === "/" ? "flex-1" : "flex-1 compass-workspace"}>
          <div className="ty-content max-w-content mx-auto px-5 lg:px-10 py-6 lg:py-8">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
