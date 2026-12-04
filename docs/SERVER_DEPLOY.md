# Linux 服务器一键部署

在线入口是根目录 `install-online.sh`，部署入口是 `scripts/deploy.sh`。Actions 构建并验收生产镜像，由服务器按固定摘要从 GHCR 拉取。安装器取得与镜像同一提交的 Compose 配置，保护既有目录与本地配置，再完成 PostgreSQL 初始化、迁移、首管理员初始化和应用启动。

## 在线一键安装与更新

在已满足下述前置条件的 Linux 服务器执行。当前安装器默认固定部署 0.7.2。

```bash
bash <(curl -fsSL https://cdn.jsdelivr.net/gh/ForceMind/DeptFlow@3162098/install-online.sh)
```

脚本显示安装目录与目标提交。使用默认值或指定完整提交 SHA 时，GitHub 获取失败会依次尝试 GHFast、`gh-proxy.com` 和 `githubproxy.cc`。这些镜像用于获取 Compose 和部署脚本。应用镜像从官方 `ghcr.io/forcemind/deptflow` 按 SHA-256 摘要拉取，镜像的 OCI 源码提交须与本地 checkout 一致。

未指定目录时，识别当前目录所属的同源仓库，否则使用 `$HOME/deptflow`。首次安装从环境读取 `APP_ORIGIN`、`ADMIN_EMAIL`、`ADMIN_NAME`、`ORGANIZATION_NAME`；缺失值在 `/dev/tty` 引导填写，管理员口令仍由部署中的受控 CLI 不回显读取。无终端时必须显式提供这四个环境变量和受控口令环境，不接受命令参数传递口令。

已有同源、干净 `dev` checkout 时，重复同一命令会获取源码并仅作快进更新到选定提交，再重跑部署。`.local/server/deploy.env` 和 PostgreSQL 命名卷沿用，账号及密码保留。存在未提交/未跟踪文件、异源仓库、非 `dev` 分支、无法快进的本地提交或非仓库用户目录时停止，不自动 stash、reset、clean、删除或覆盖用户目录。安装器自身的临时目录在退出时清理；不使用 sudo、不安装依赖、不改反向代理、DNS 或其他外部服务。

可指定安装位置（父目录须已存在）并选择其他已发布的源码提交及其对应摘要：

```bash
bash <(curl -fsSL https://cdn.jsdelivr.net/gh/ForceMind/DeptFlow@3162098/install-online.sh) --directory "$HOME/deptflow" --revision 完整40位提交SHA --image ghcr.io/forcemind/deptflow@sha256:已发布镜像摘要
```

固定版本必须属于该仓库 `dev` 历史。目标早于本地 HEAD 时停止。下载地址中的 `3162098` 固定安装器本身，部署源码和镜像摘要由脚本分别锁定。升级到 `0.7.2` 后，在部署目录执行 `bash scripts/maintenance-key.sh` 可启用[同域维护入口](REMOTE_MAINTENANCE.md#工作台同域维护密钥)。

需先审阅或校验安装器时，可先下载而不执行，再核对可信来源给出的 SHA256：

```bash
curl -fsSL https://raw.githubusercontent.com/ForceMind/DeptFlow/3162098fdd95dbea370defe929815564368826de/install-online.sh -o install-online.sh
sha256sum install-online.sh
# 审阅脚本并核对摘要后：
bash install-online.sh
```

在线安装另需 Git 和 curl；维护命令依赖 Linux 常见 coreutils。安装器检查 Docker daemon 可用性与 Compose 插件，但不替维护人安装或提升账号权限。升级前的备份与维护窗口要求仍然适用。

## 按需启用周报 AI 提取

组织管理员打开侧栏的 **AI 配置**，可填写公网 HTTPS Base URL、模型 ID 及 API Key，如 `https://gateway.example.com/v1`。服务须支持 Chat Completions JSON 输出。原地址下留空可保留已配置的 Key，更换地址时填新 Key。清除须单独确认。密钥只保存在服务端，数据库使用加密密文，页面只显示是否已配置。随后在具体原文的“AI 提取与任务关联”面板核对端点、模型与发送范围并授权，才可手动提取。每次配置修订均需重新授权。现有服务器环境变量 `DEPTFLOW_OPENAI_API_KEY` 和 `DEPTFLOW_OPENAI_MODEL` 适用于未设置自定义配置的组织，仍连接 OpenAI 官方端点。

## 前置条件与边界

- Linux、Bash、`flock`、`timeout`、Docker Engine 和 Docker Compose v2，Compose 支持 `up --wait`。执行用户须能调用 Docker；脚本不安装系统软件或创建云资源。
- 已有真实域名和 HTTPS 入口，可通过同机 Cloudflare Tunnel 连接回环上游。生产入口填写 `https://真实域名`。
- 服务器能拉取公开的 `ghcr.io/forcemind/deptflow` 生产镜像和 `postgres:17-bookworm`。首发平台为 Linux amd64。应用镜像内已包含 Node.js 和生产依赖。
- 初次管理员的邮箱、姓名和组织名由部署人提供。管理员口令至少 12 字符，UTF-8 不超过 72 字节；交互终端不回显，不能放在命令参数里。
- 接收真实部门资料前，须另行配置数据库加密备份、轮转、异地保存与恢复演练。此脚本不创建定时任务、不上传数据、不配置外部 AI，也不代替 [备份恢复要求](DEPLOYMENT.md#m1-最小备份与恢复)。

## 首次启动与重跑

执行上面的安装命令。HTTPS 地址、邮箱、姓名和组织名称输入有误时，只需重新输入该项。首管理员 CLI 隐藏口令输入，长度不符时原地重试，按 Ctrl+C 可取消。口令至少 12 个字符、UTF-8 最多 72 字节。首次安装由 Docker 自动分配空闲回环端口，健康检查后输出上游地址。如果 `cloudflared` 在同一台服务器的宿主机运行，将 Tunnel 的服务地址指向打印出的 `http://127.0.0.1:端口`。显式指定 `APP_PORT` 可固定首次端口（1024–65535）。重跑和升级复用已经保存的端口；若该端口被占用，Docker 会拒绝绑定。安装器会核验 Docker 项目、容器、卷和网络归属。

首次创建 `.local/server/deploy.env`（目录 0700、文件 0600），包含随机数据库凭据、固定 Origin、端口、Compose 项目及初始管理员元数据。部署生成的 `DEPTFLOW_AI_ENCRYPTION_KEY` 加解密组织当前密钥，随配置跨版本保留。恢复数据库时需配套恢复该加密密钥。此目录被 Git 和 Docker 构建上下文排除。文件中的姓名字段只是 Base64 编码，不是加密；文件须按密钥保管并另行备份。Docker 管理员可读取容器环境变量。

以后用同一条在线命令重跑安装。已有完全相同的镜像摘要时，安装器复用本地镜像：

```bash
bash <(curl -fsSL https://cdn.jsdelivr.net/gh/ForceMind/DeptFlow@dev/install-online.sh)
```

从镜像入口安装后，重跑沿用已保存的镜像摘要、配置和 PostgreSQL 命名卷。配置邮箱在指定组织仍是管理员时，跳过 bootstrap。若存在同邮箱的其他账号或同名组织，脚本停止，要求维护人核对状态。初始管理员被更名、撤销管理员身份或删除后，须先以受控账号流程核实处理。

重跑时传入与已保存配置不同的 Origin、端口、实例名、镜像名或管理员信息会失败，避免误连其他实例。部署值以保存文件为准，宿主机同名数据库环境变量不会覆盖它。正式改域名、改端口、轮换数据库密码须按受控变更处理；单改配置文件不会修改卷内 PostgreSQL 角色口令。**不要删除配置后对既有卷重新生成随机凭据。**

## 服务路径与数据库权限

1. 拉取固定应用镜像，核对其源码提交。应用、配置初始化、迁移和首管理员使用同一摘要。
2. `db` 启动并通过 PostgreSQL 就绪检查。空卷由官方镜像执行 `deploy/init-db.sh`，创建数据库与两个独立登录角色；已有卷不会再次执行初始化。
3. 独立 `migrate` 一次性容器以 `deptflow_migrate` 执行 `scripts/migrate.mjs` 和 `db/runtime-grants.sql`。已有迁移校验值必须匹配，新迁移按版本应用；失败阻止后续启动。
4. 独立 `bootstrap` 容器以受控迁移连接查询首管理员，并只在完全不存在时调用现有 `account bootstrap` CLI。数据库 advisory lock 串行化相同部署入口。
5. `app` 只获得 `deptflow_app` 运行连接；应用容器没有 PostgreSQL 管理密码或迁移连接。HTTP 首页和运行角色数据库查询共同构成健康检查；健康后脚本返回。

PostgreSQL 管理角色 `deptflow_admin` 仅用于官方容器初始化和受控维护；`deptflow_migrate` 是数据库与迁移对象所有者，不是超级用户；`deptflow_app` 不拥有数据库，不能建表、改 schema 或任意修改密码哈希，具体业务列级授权由版本内 SQL 维护。

数据库不映射任何宿主机端口，数据保存在 Compose 项目对应的 `postgres_data` 命名卷。数据库与维护容器使用隔离的内部后端网络。应用另接前端桥接网络，用于发布宿主机回环端口。应用以非 root 用户运行，移除 Linux capabilities，限制 CPU/内存，采用 init 进程处理信号。应用只映射 `127.0.0.1:APP_PORT`，反向代理必须在同一宿主机可访问该回环地址。

旧版升级沿用原网络定义，保留网络 ID 和数据库卷，不给现有网络追加标签。首次安装生成带归属标签的卷和网络。移走安装目录或只剩旧版无归属证明的孤立资源时，安装器会停止，请先核对现有部署目录与生产卷。

## HTTPS 反向代理

已有 nginx HTTPS server 可使用以下 location。此处端口为示例，请替换为安装器打印或部署配置保存的上游端口。TLS、域名与证书沿用服务器已有配置。

```nginx
location / {
    proxy_pass http://127.0.0.1:33000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-DeptFlow-Client-IP $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
}
```

代理须覆盖客户端提供的转发头；带自定义 HTTPS 端口时，Host/Forwarded-Host 必须保留与 APP_ORIGIN 一致的端口（例如改用 `$http_host`，并由该 server 严格限制允许的 Host）。前端发送的 Origin 应保留，不能由代理改写成可信 Origin。HTTP 入口在代理层跳转到 HTTPS。生产部署保存 `TRUST_HTTPS_PROXY=true`；应用仅在固定 HTTPS APP_ORIGIN、Origin、Host、X-Forwarded-Host 一致，且 X-Forwarded-Proto 恰为 https 时接受 TLS 终止，并保留 Secure Cookie。不能通过启用 loopback HTTP 来绕过生产 HTTPS。CI 回环模式保存 `TRUST_HTTPS_PROXY=false`。

容器健康检查不代表域名、证书、HTTPS 代理或外部登录验证通过。启动后经真实 HTTPS 入口检查：正确口令登录成功、Cookie 含 Secure/HttpOnly/SameSite=Strict、正常退出后旧会话失效、不可信 Origin 被拒绝。本文不声称完成服务器外部验收。

### 登录限流来源

0.7.3 起，成功登录只释放该请求占用的额度。默认 `DEPTFLOW_LOGIN_IP_HEADER=none`，应用按账号共享 10 分钟窗口，失败和仍在校验的尝试合计最多 10 次。可信代理模式下，每个账号与来源地址组合仍限 10 次，同一来源跨所有邮箱合计限 50 次。窗口满后返回 429，另一可信来源使用独立额度。

- Cloudflare Tunnel 直连本机回环上游时，可选择 `cf-connecting-ip`。启用前确保应用只经受管 Tunnel 公开访问，且链路上只有可信组件能设置 `CF-Connecting-IP`。
- Nginx 直接接受访客连接时，可选择 `x-deptflow-client-ip`，使用上面的 `proxy_set_header` 覆盖任何同名来头。Nginx 前还有一层代理时，先确认 `$remote_addr` 来自已经验证的可信转发链。应用只接受选定头中的单个 IP 地址。

在运行 0.7.3 或更高版本的部署入口前显式设置 `DEPTFLOW_LOGIN_IP_HEADER`。例如，已部署为上述直连 Tunnel 时运行 `DEPTFLOW_LOGIN_IP_HEADER=cf-connecting-ip bash scripts/deploy.sh`。选择会写入 `.local/server/deploy.env` 并沿用。开启后，缺少有效来源头的登录请求会返回 503，部署后须经真实域名验证登录。需要恢复为按账号限流时，用 `DEPTFLOW_LOGIN_IP_HEADER=none` 重跑对应版本的部署入口。

## 维护与失败恢复

```bash
# 同一配置查看状态；切勿把完整 compose config 输出到公开日志。
docker compose --env-file .local/server/deploy.env ps
docker compose --env-file .local/server/deploy.env logs --tail=100 app
# 停止容器但保留数据；不要加 --volumes。
docker compose --env-file .local/server/deploy.env down
```

升级前按 `DEPLOYMENT.md` 备份并核对恢复点；checkout 目标提交后重跑部署命令。脚本不自动拉取代码、不提交、不推送、不发布。迁移或授权失败时停止，不自动删除卷或退回旧 schema；已运行旧应用可能仍在服务，须依据本次迁移兼容性和维护窗口判断流量处置。应用回退仅适用于数据库仍兼容的版本。

首次 PostgreSQL 初始化被中断可能留下不完整卷；先检查数据库状态和日志，不能假定重跑会重新执行 initdb。生产卷须通过备份恢复或受控修复处理。只在明确是可丢弃的空库验收实例时，才可由维护人手动清理；脚本永不自动删卷。

忘记管理员口令时，使用已有受控 CLI 的 `reset-password`，通过交互终端或安全环境变量输入新口令。该操作撤销已有会话并清除该账号的限流记录。可信来源跨邮箱的计数按原窗口到期。正常重跑部署不会进行口令重置。

## GitHub Actions 自含冒烟入口

在线安装器的独立契约检查入口：

```bash
bash scripts/verify-installer.sh
```

此脚本仅在临时目录建立本地 Git fixture，并用测试进程内的 PATH wrapper 将固定仓库 fetch 映射到 fixture、将 Docker 前置检查替换为无副作用 stub。它不访问网络、不实际部署，也不放宽生产安装器来源。覆盖 process substitution、默认固定提交、显式版本、镜像切换、同源快进更新、自动识别目录、配置保留和不安全目标拒绝。生产入口没有 `--source-dir` 或隐藏 CI 来源开关；该检查不能替代以下真实 Docker 双模式部署验收。

CI 使用一次性数据、独立 Compose 项目和回环端口，显式 `--ci-loopback` 才允许 HTTP。该开关同时约束 Origin 必须是回环地址并匹配端口；生产运行省略它，HTTPS 约束不能因 CI 自动放宽。CI 环境已安装 Node.js 22、Docker 和 Compose 时：

```bash
# ACCOUNT_PASSWORD 由工作流 env 提供一次性测试值，不写入参数或日志。
export APP_ORIGIN=http://127.0.0.1:3000
export ADMIN_EMAIL=ci-admin@example.com
export ADMIN_NAME='CI 管理员'
export ORGANIZATION_NAME='CI 示例组织'
export DEPLOY_PROJECT=deptflow-ci
export DEPLOY_IMAGE=deptflow-ci:local
bash scripts/deploy.sh --ci-loopback
node scripts/deploy-smoke.mjs
docker compose --env-file .local/server/deploy.env exec -T app node scripts/deploy-verify.mjs
# 记录受限配置摘要，以验证重跑未重新生成任何配置。
sha256sum .local/server/deploy.env > .local/server/config.sha256
# 即使传入不同口令，已有管理员也不会被重置。
ACCOUNT_PASSWORD=not-the-existing-password bash scripts/deploy.sh --ci-loopback
sha256sum --check .local/server/config.sha256
node scripts/deploy-smoke.mjs
# 由一次性 CI job 的 always 清理步骤执行；只清理该 CI 项目。
docker compose --env-file .local/server/deploy.env down --volumes
```

冒烟从宿主机访问 Compose 实际映射的回环端口，覆盖未登录拒绝、错误 Origin 拒绝、错误口令拒绝、正确口令与管理员组织回读、会话回读、退出与旧会话拒绝。重跑后仍以原始一次性口令通过，配合配置摘要，验证幂等初始化和凭据保留。迁移、授权、数据库与应用健康检查必须由正常部署命令完成，不能由 CI 预先手动补表或补授权。

`deploy-verify.mjs` 在实际应用容器中核对运行账号、无迁移/管理凭据、不拥有 public 对象、不能建表/更新密码/改迁移历史，并实际发出建表及密码更新请求确认数据库拒绝（事务回滚）。CI 还应检查 PostgreSQL 未暴露端口、应用宿主机绑定只有 127.0.0.1；业务隔离与状态转换沿用同提交集成测试。失败日志只输出必要容器状态与裁剪应用日志，不上传 deploy.env、不输出 Docker inspect 的完整 Env、不保存数据库卷或真实资料。CI 回环冒烟不覆盖生产 TLS 证书、真实域名或浏览器交互。

独立 CI job（全新 checkout 和配置目录）可使用生产模式验证反代协议：

```bash
APP_ORIGIN=https://deptflow.example.com ADMIN_EMAIL=proxy-admin@example.com ADMIN_NAME='CI 管理员' ORGANIZATION_NAME='CI 反代示例' DEPLOY_PROJECT=deptflow-proxy-ci DEPLOY_IMAGE=deptflow-proxy-ci:local bash scripts/deploy.sh
node scripts/deploy-smoke.mjs --https-proxy
```

同样通过工作流 env 提供一次性 `ACCOUNT_PASSWORD`。该冒烟请求回环上游，模拟受控代理覆盖 Host、X-Forwarded-Host、X-Forwarded-Proto，验证登录成功、Secure Cookie、伪造协议或主机被拒绝，并执行同样的会话回读和撤销。这是代理头契约验证，不会宣称实际 TLS、域名或证书已验证。
