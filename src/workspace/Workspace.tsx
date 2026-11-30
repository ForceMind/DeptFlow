"use client";

import { useEffect, useRef, useState } from "react";
import { createPlanning } from "../planning/model";
import { deliveriesThisWeek } from "./week";
import { PlanningView, TasksView } from "../planning/views";
import { createReports, submittedMembers } from "../reports/model";
import { ReportsView } from "../reports/views";
import { MembersView, RisksView, CopilotView } from "../context/views";
import { Dashboard, ProjectsView, ProjectView } from "./Overview";
import {
  pages,
  projects,
  members,
  href,
  readRoute,
  type Page,
} from "./catalog";
import Icon from "./Icon";

const navigation = [
  ["dashboard", "驾驶舱"],
  ["projects", "项目"],
  ["tasks", "任务看板"],
  ["planning", "周计划"],
  ["reports", "周报中心"],
  ["member", "成员"],
  ["risks", "风险与问题"],
  ["copilot", "AI 管理助手"],
] as const;

export default function Workspace() {
  const [route, setRoute] = useState(() => readRoute(""));
  const [planning, setPlanning] = useState(createPlanning);
  const [reports, setReports] = useState(createReports);
  const [issueHistory, setIssueHistory] = useState<
    { closed: boolean; evidence: string }[]
  >([]);
  const [filters, setFilters] = useState({ query: "", owner: "", health: "" });
  const [dark, setDark] = useState(false);
  const [menu, setMenu] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const issueClosed = issueHistory.at(-1)?.closed ?? false;

  useEffect(() => {
    function sync() {
      setRoute(readRoute(window.location.hash));
      setMenu(false);
      setQuery("");
      window.scrollTo(0, 0);
    }
    function shortcuts(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === "Escape") {
        setMenu(false);
        setQuery("");
        searchRef.current?.blur();
      }
    }
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("keydown", shortcuts);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("keydown", shortcuts);
    };
  }, []);
  useEffect(() => {
    document.title = pages[route.page] + " · DeptFlow";
  }, [route.page]);
  function navigate(page: string, focus?: string) {
    window.location.hash = href(page, focus);
    setMenu(false);
    setQuery("");
  }
  const context = {
    tasks: planning.tasks,
    focus: route.focus || undefined,
    navigate,
    issueClosed,
    issueHistory,
    onIssueClosed: (closed: boolean, evidence: string) =>
      setIssueHistory((prev) => [...prev, { closed, evidence }]),
  };
  const planProps = {
    state: planning,
    onChange: setPlanning,
    focus: route.focus || undefined,
    navigate,
  };
  const term = query.trim().toLowerCase();
  const matches = term
    ? [
        ...Object.entries(pages).map(([page, label]) => ({
          label,
          type: "页面",
          page,
          focus: "",
        })),
        ...projects.map((p) => ({
          label: p.name,
          type: "项目",
          page: "project",
          focus: p.id,
        })),
        ...members.map((m) => ({
          label: m,
          type: "成员",
          page: "member",
          focus: m,
        })),
        ...planning.tasks.map((t) => ({
          label: t.title,
          type: "任务",
          page: "tasks",
          focus: t.id,
        })),
      ]
        .filter((r) => r.label.toLowerCase().includes(term))
        .slice(0, 9)
    : [];
  const content: Record<Page, React.ReactNode> = {
    dashboard: (
      <Dashboard
        state={planning}
        submitted={submittedMembers(reports).length}
        issueClosed={issueClosed}
      />
    ),
    projects: (
      <ProjectsView
        filters={filters}
        setFilters={setFilters}
        issueClosed={issueClosed}
      />
    ),
    project: (
      <ProjectView
        state={planning}
        id={route.focus}
        issueClosed={issueClosed}
      />
    ),
    tasks: <TasksView {...planProps} />,
    planning: <PlanningView {...planProps} />,
    reports: (
      <ReportsView
        state={reports}
        onChange={setReports}
        focus={route.focus || undefined}
        navigate={navigate}
        tasks={planning.tasks}
        deliveries={deliveriesThisWeek(planning.deliveries)}
      />
    ),
    member: <MembersView {...context} />,
    risks: <RisksView {...context} />,
    copilot: <CopilotView {...context} />,
  };
  return (
    <div className="workspace" data-theme={dark ? "dark" : "light"}>
      <a
        className="skip-link"
        href="#main-view"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main-view")?.focus();
        }}
      >
        跳到主要内容
      </a>
      {menu && (
        <button
          className="scrim"
          aria-label="关闭导航"
          onClick={() => setMenu(false)}
        />
      )}
      <aside id="navigation" className={"sidebar" + (menu ? " open" : "")}>
        <a
          className="brand"
          href="#dashboard"
          onClick={() => setMenu(false)}
          aria-label="DeptFlow 驾驶舱"
        >
          <svg aria-hidden="true" viewBox="0 0 32 32">
            <path fill="#A9CDFF" d="M3 4h15l10 9-10 10H3l10-10z" />
            <path fill="#B5A3F4" d="M4 25h11l-5 5H0z" />
          </svg>
          DeptFlow
        </a>
        <div className="org">
          <span>研</span>
          <strong>研发一部</strong>
          <small>工作空间</small>
        </div>
        <div className="nav-title">工作空间</div>
        <nav aria-label="全局导航">
          {navigation.map(([id, label]) => (
            <a
              key={id}
              onClick={() => setMenu(false)}
              href={href(id)}
              aria-current={
                route.page === id ||
                (route.page === "project" && id === "projects")
                  ? "page"
                  : undefined
              }
            >
              <Icon name={id} />
              {label}
            </a>
          ))}
        </nav>
        <div className="nav-title favorites">常用项目</div>
        <div className="quick-projects">
          {projects.map((p) => (
            <a
              key={p.id}
              href={href("project", p.id)}
              onClick={() => setMenu(false)}
            >
              <i className={p.color} />
              {p.name}
            </a>
          ))}
        </div>
        <div className="identity">
          <span className="avatar">许</span>
          <span>
            <strong>许知远</strong>
            <small>部门负责人 · 演示视角</small>
          </span>
        </div>
      </aside>
      <div className="surface">
        <header className="topbar">
          <button
            className="icon-btn menu-btn"
            aria-label="打开导航"
            aria-controls="navigation"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Icon name="menu" />
          </button>
          <div className="crumb">
            <Icon name="layers" size={17} />
            <span>研发一部</span>
            <span>/</span>
            <strong>{pages[route.page]}</strong>
          </div>
          <div className="toolbar">
            <div className="global-search">
              <Icon name="search" size={16} />
              <input
                ref={searchRef}
                aria-label="搜索工作空间"
                placeholder="搜索工作空间"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && matches[0])
                    navigate(matches[0].page, matches[0].focus);
                }}
              />
              <kbd>Ctrl K</kbd>
              {term && (
                <div className="matches" aria-label="搜索结果">
                  {matches.length ? (
                    matches.map((m) => (
                      <button
                        key={m.page + m.focus}
                        onClick={() => navigate(m.page, m.focus)}
                      >
                        <span>{m.label}</span>
                        <small>{m.type}</small>
                      </button>
                    ))
                  ) : (
                    <p>没有找到匹配记录</p>
                  )}
                </div>
              )}
            </div>
            <button
              aria-label={dark ? "切换浅色主题" : "切换深色主题"}
              className="icon-btn theme-btn"
              onClick={() => setDark((v) => !v)}
            >
              <Icon name={dark ? "light" : "dark"} />
            </button>
            <span className="sample">
              <i />
              示例数据
            </span>
          </div>
        </header>
        <main id="main-view" tabIndex={-1} className="main-content">
          {content[route.page]}
        </main>
        <footer className="demo-foot">
          <Icon name="experiment" size={14} /> 本地示例 ·
          仅当前标签页有效，刷新后重置 <span>DeptFlow 0.1.0</span>
        </footer>
      </div>
    </div>
  );
}
