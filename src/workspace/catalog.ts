export const projects = [
  {
    id: "center",
    name: "游戏中心",
    owner: "江澈",
    stage: "联调",
    milestone: "登录联调验收",
    due: "11.27",
    criteria: "登录、断线重连与异常回退均有测试记录。",
    color: "sky",
  },
  {
    id: "social",
    name: "社交游戏平台",
    owner: "林禾",
    stage: "评审",
    milestone: "发布范围确认",
    due: "11.30",
    criteria: "产品和研发确认大厅入口发布范围，记录验收边界。",
    color: "violet",
  },
  {
    id: "infra",
    name: "游戏服务器基础设施",
    owner: "宋遥",
    stage: "测试",
    milestone: "限流策略灰度",
    due: "12.02",
    criteria: "压测通过，灰度配置与回退步骤完成复核。",
    color: "peach",
  },
] as const;

export type Project = (typeof projects)[number];
export const members = ["许知远", "江澈", "林禾", "宋遥"];
export const pages = {
  dashboard: "管理驾驶舱",
  projects: "项目列表",
  project: "项目详情",
  tasks: "任务看板",
  planning: "周计划管理",
  reports: "周报中心",
  member: "成员详情",
  risks: "风险与问题",
  copilot: "AI 管理助手",
} as const;
export type Page = keyof typeof pages;
export interface Route {
  page: Page;
  focus: string;
}

export function readRoute(hash: string): Route {
  const [name, rawFocus = ""] = hash.replace(/^#\/?/, "").split("/");
  if (!Object.hasOwn(pages, name)) return { page: "dashboard", focus: "" };
  let focus = "";
  try {
    focus = decodeURIComponent(rawFocus);
  } catch {
    /* An invalid selection opens the page without a focus. */
  }
  return { page: name as Page, focus };
}

export function href(page: string, focus?: string) {
  return "#" + page + (focus ? "/" + encodeURIComponent(focus) : "");
}

export function healthOf(id: string, issueClosed: boolean) {
  if (id === "center") return issueClosed ? "需复核" : "已阻塞";
  return id === "social" ? "需关注" : "正常";
}
