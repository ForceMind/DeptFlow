# DeptFlow · 部门工作台

面向部门负责人的私有化管理工作台。项目、里程碑、任务和周计划共用一套工作记录，成员周报可以连接实际交付，管理者据此跟进阻塞、形成决策并整理汇报。

## 当前可查看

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

当前等待交互确认。确认后按线稿开发可运行原型，随工程交付启动与测试命令。
