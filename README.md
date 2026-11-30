# DeptFlow · 部门工作台

面向部门负责人的私有化管理工作台。项目、里程碑、任务和周计划共用一套工作记录，成员周报可以连接实际交付，管理者据此跟进阻塞、形成决策并整理汇报。

## M2 真实工作台 · 0.4.0

### 服务器部署

在 Linux 服务器上准备 Docker Compose 及指向回环上游的 HTTPS 反向代理。在目标提交的仓库目录执行下面一条命令。首管理员口令由终端隐藏输入。

```bash
APP_ORIGIN=https://deptflow.example.com ADMIN_EMAIL=admin@example.com ADMIN_NAME='部门管理员' ORGANIZATION_NAME='研发部' bash scripts/deploy.sh
```

部署、反代和升级步骤见[服务器部署说明](docs/SERVER_DEPLOY.md)。本仓库在 GitHub Actions 中运行构建、数据库集成、浏览器、恢复及容器部署验收。

### 工作台入口

打开[本地工作台](http://127.0.0.1:3000)，登录后选择组织，依次新建工作空间、项目和任务。可以修改项目阶段和任务状态。删除从最内层开始；保留子项的父对象会提示先处理子项。遇到版本冲突，表单会保留本次输入，供核对最新版本。

- 在 **成员管理** 创建新账号，并为指定空间授予只读或编辑权限。管理员可修改、撤销授权或移出普通成员。已有全局账号加入其他组织由账号维护 CLI 处理。
- 在项目行选择 **里程碑**，维护到期日期和状态。空间列表中的 **周计划** 可引用现有任务，填写本周工作日期和预期交付；日期按 Asia/Shanghai 的周一至周日。
- 从 **驾驶舱** 查看可见空间的项目数、任务和本周计划完成数，以及未完成里程碑的逾期、本周到期数。可直接进入项目或周计划核对。周计划显示所引用任务的当前状态。
- 在 **周计划** 引用任务并保存草稿。组织管理员选择发布，查看已冻结的各个版本。任务详情支持说明及凭据文本、提交、退回、补交和验收。任务状态独立维护。
- 在空间的 **周报** 提交本人原文和修订。管理员可审核原文，并将当前最新且已审核通过的版本作为固定来源保存人工周汇总。历史汇总和原文随版本保留。

新环境需要 Node.js 22.12+ 和 PostgreSQL 17。创建专用数据库，为终端配置迁移及账号初始化所需的数据库连接，然后运行以下命令。创建管理员时会提示输入口令，输入内容隐藏。

```sh
npm ci
npm run db:migrate
npm run account -- bootstrap --email admin@example.test --name 管理员 --organization 研发部
```

迁移优先读取 `MIGRATION_DATABASE_URL`，账号命令读取 `DATABASE_URL`。启动 Web 服务时使用应用自己的数据库连接，配置见 [.env.example](.env.example) 和[开发与部署](docs/DEPLOYMENT.md)。Next.js 可读取根目录的 `.env.local`，独立 CLI 读取终端环境变量。运行 `npm run dev` 后访问上述入口。添加成员、授予空间角色和重置密码的命令见 `node scripts/account.mjs --help`。

## 体验已验收的 M0 原型

使用 Node.js 22.12+ 和 npm，在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

打开[示例工作台](http://127.0.0.1:3000/demo)。左侧导航可访问九个核心页面，顶部可搜索项目、任务、成员或切换深色主题。示例周期固定为 2026 年第 48 周（Asia/Shanghai）。操作保存在当前标签页的内存中，切换页面保留，刷新恢复初始案例。

### 两条体验路径

1. [周计划到验收](http://127.0.0.1:3000/demo#planning)。在已有任务中引用林禾的“大厅入口原型评审”，填写拟交付成果与验收标准，发布 v1 并打开历史快照。进入“查看交付验收”，填交付说明和凭据，可以填写理由退回并补交。勾选核对凭据后验收，再到驾驶舱和周计划查看实际结果。原周快照保留发布时的状态。
2. [成员周报到审核汇总](http://127.0.0.1:3000/demo#reports)。录入江澈本周原文或载入已有原文修订，逐段核对候选任务，确认或明确暂缓。选择部门工作周报、负责人个人周报或内部管理分析，生成并编辑草稿。完成核对后人工审核，可下载对应已审核版本的 Markdown。暂缓事项保留风险提示，负责人贡献需要单独填写依据。

原型使用虚构成员和本地规则整理示例报告。示例工作台与首页的真实账号和 PostgreSQL 业务记录分开保存。

### 开发检查

```sh
npm run typecheck
npm test
npm run build
npm start -- --hostname 127.0.0.1
```

GitHub Actions 在开发分支运行类型检查、业务测试、生产构建和 PostgreSQL 集成验收，在 Chromium 中验证真实工作台及 M0 流程。构建后，给独立测试实例配置具备建库及建角色权限的 `M1_TEST_ADMIN_URL` 并运行 `npm run test:m1`，脚本会创建并清理自己的临时库。端到端测试使用 `npm run test:e2e`，需要生产构建和 Playwright Chromium。本机浏览器验证按任务授权执行。

## 已确认的设计

开发分支为 `dev`。打开[九个核心页面的交互线稿（PDF）](docs/design/interaction-wireframes.pdf)开始评审。第 1–9 页是核心页面，第 10–12 页展开周计划发布、交付验收和周报审核，第 13 页展示移动端关键操作。书签、侧栏和主要入口支持页内跳转。图中的成员、项目、时间及交付记录均为示例。

下列视觉稿采用本轮蓝紫配色。PNG 可直接查看，SVG 用于编辑。

| 页面 | 打开效果图 | 评审重点 |
| --- | --- | --- |
| 管理驾驶舱 | [浅色稿](docs/design/01-dashboard.png) | 从本周异常进入需要协调或决策的事项 |
| 项目详情 | [深色稿](docs/design/02-project.png) | 同屏查看项目阶段、健康状态、验收目标和阻塞来源 |
| 成员周报审核 | [浅色稿](docs/design/03-report-review.png) | 对照原文、匹配依据和待核实项，确认已有任务关联 |

## 项目入口

- [产品与信息架构](docs/PRODUCT.md) · [设计体系](docs/DESIGN_SYSTEM.md)
- [架构](docs/ARCHITECTURE.md) · [数据模型](docs/DATA_MODEL.md) · [架构决策](docs/decisions/)
- [路线图](ROADMAP.md) · [当前实施进度与接手](docs/IMPLEMENTATION_PLAN.md) · [变更记录](CHANGELOG.md)
- [贡献指南](CONTRIBUTING.md) · [工程约定](AGENTS.md) · [安全边界](SECURITY.md) · [部署进度](docs/DEPLOYMENT.md)

蓝紫配色与九页交互已确认。启动入口与例程见本页上方，验收记录见实施计划。
