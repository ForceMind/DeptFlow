# DeptFlow 远程维护

## 工作台同域维护密钥

在服务器的 DeptFlow 部署目录运行以下命令，在原工作台 HTTPS 地址下启用 `/api/maintenance/*`。现有 Cloudflare Tunnel 继续使用应用保存的回环端口。两把密钥均未启用时，同域维护接口返回 `404`。

```bash
# 只读诊断密钥
bash scripts/maintenance-key.sh generate diagnostics

# 部署密钥，沿用 0.7.2 的命令
bash scripts/maintenance-key.sh
```

命令只显示一次密钥。诊断密钥以 `dfd_` 开头，部署密钥以 `dfm_` 开头。客户端把密钥存入受控凭据存储，通过 `Authorization: Bearer <密钥>` 调用接口。服务器的只读挂载仅保存对应验证公钥。已有 `0.7.2` 部署密钥可继续使用。

运行 `bash scripts/maintenance-key.sh rotate diagnostics` 或 `bash scripts/maintenance-key.sh revoke diagnostics` 可单独轮换或撤销诊断密钥。部署密钥继续使用 `bash scripts/maintenance-key.sh rotate` 或 `bash scripts/maintenance-key.sh revoke`。更改对后续请求生效，部署密钥的更改同样作用于尚未通过宿主验签的同域升级。容器无需重启。

| 接口 | 所需密钥 | 用途 |
| --- | --- | --- |
| `GET /api/maintenance/status` | 诊断或部署 | 当前构建版本与实际数据库连通性。已运行宿主执行器时附带固定运行镜像及升级任务 |
| `GET /api/maintenance/logs` | 诊断或部署 | 有限的维护任务摘要 |
| `GET /api/maintenance/releases` | 诊断或部署 | 已批准签名的固定版本 |
| `POST /api/maintenance/upgrades` | 部署 | 用 `Idempotency-Key`、`releaseId` 和 `expectedCurrentReleaseId` 请求升级 |
| `GET /api/maintenance/upgrades/{jobId}` | 诊断或部署 | 回读任务进度 |

诊断密钥申请升级返回 `403`。执行器确认签名有效的同域升级请求已排队超过十分钟时，按原任务标识保存 `failed`、`preflight` 和 `REQUEST_UNAVAILABLE`，再清理信箱。使用原部署密钥和幂等键提交相同参数时返回已有终态，参数变化时返回 `409`。

在应用日志中按响应的 `X-Request-Id` 查找 `maintenance_request` 记录。每条记录包含时间、固定路由、方法、HTTP 状态和已验证的身份指纹。鉴权前拒绝的请求身份为空。每个应用进程在一分钟的计数窗口内最多分别记录 30 条 4xx 和 30 条 5xx，成功请求继续记入审计。审计字段排除凭据、签名、原始 URL、幂等键及请求体。

版本和数据库诊断在工作台内直接执行。固定版本升级仍通过宿主执行器和签名发布清单验收。使用同域方式时，下面的 Cloudflare 独立管理主机和 Access 策略无需配置，也无需运行 `start-ops.sh`。沿用签名发布清单、宿主执行器与 `public`、`progress`、`backups` 目录，将同域信箱 `.local/ops/app-inbox` 设为部署管理员所有、组 `1000`、模式 `2770`。宿主执行器从同域信箱校验任务签名和当前公钥，Access 信箱保持独立。诊断就绪而升级执行器尚未就绪时，升级返回 `503`。

正式 0.7.3 的部署管理员可用下面的固定脚本启用宿主执行器，并在本机签署仅允许发布版 0.7.4 的清单。它保留原有工作台端口和部署密钥，命令执行完成后仍运行 0.7.3，随后通过上述接口提交升级。

```bash
bash <(curl -fsSL https://cdn.jsdelivr.net/gh/ForceMind/DeptFlow@0bd5906/scripts/enable-upgrade-074.sh)
```

默认使用当前 DeptFlow 部署目录或 `$HOME/deptflow`。脚本将发布签名私钥保存在宿主私有目录，并检查既有信任、任务和回环部署归属。宿主 Node 的归属、权限或版本未通过检查时，脚本使用 0.7.3 固定镜像中的 Node 并将其保存在 DeptFlow 私有目录。[Actions 验收 NVM 回退、重复初始化及远程升级](https://github.com/ForceMind/DeptFlow/actions/runs/47314339989/job/144977395448)。

## 同域独立回环入口 · 0.7.4

维护监听器与业务应用、PostgreSQL 分开运行。安装和启动部署后，在部署目录以部署管理员执行 `bash scripts/start-maintenance.sh 8171`。选用空闲的回环端口。命令需要宿主已备好 Node.js 22.12 以上、systemd 和 Docker Compose，使用部署配置内的固定镜像启动监听器，并用实例专属 timer 调用宿主执行器。回环监听器的容器只读取公钥和状态并写入签名信箱。

在现有工作台 hostname 中，用路径正则 `^/api/maintenance/` 转发到 `http://127.0.0.1:8171`，规则排在该域名默认上游之前。监听器校验工作台 Host 与 `X-Forwarded-Proto: https`。如转发提供 `X-Forwarded-Host`，其值也须匹配。使用已有密钥查询 `GET /api/maintenance/status`，执行器确认现有应用和数据库容器后会报告 `operationsReady: true`。应用与数据库停机时，该入口仍由 Tunnel 提供访问。[Tunnel 路径匹配](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/) · [Cloudflare 请求头](https://developers.cloudflare.com/fundamentals/reference/http-headers/)

| 接口 | 作用 |
| --- | --- |
| `POST /api/maintenance/jobs` | 使用部署密钥及 `Idempotency-Key`，发送 `{"action":"start"}`、`stop`、`restart` 或 `backup` |
| `GET /api/maintenance/jobs/{jobId}` | 使用诊断或部署密钥回查任务；相同幂等键和操作回读原任务结果 |

生命周期操作仅作用于已存在且通过归属检查的应用与数据库容器。启动先确认数据库健康，再启动应用并确认其健康。停止会停掉两者。单独备份保存在宿主维护目录，包含数据库、配置、源码版本与校验和。用同域入口提交升级仍沿用现有签名清单和固定发布接口。

### 备份校验与恢复预演

使用诊断或部署密钥调用 `GET /api/maintenance/backups`，读取宿主识别的备份 ID。每页最多 50 条，用响应的 `nextCursor` 作为下一页的 `after`，最多提供最近 512 份。创建备份成功后，其任务详情也返回 `backupId`。

使用部署密钥向 `POST /api/maintenance/jobs` 发送 `{"action":"verify-backup","backupId":"备份 ID"}`，核对实例归属、三个固定文件的 SHA-256 和 PostgreSQL 归档目录。将操作换成 `rehearse-restore` 会执行真实恢复，并检查迁移表、管理员以及工作空间和周报表。二者均绑定备份 ID 验签，使用新幂等键可再次执行。发现备份不存在、归属不符或校验失败时，任务以 `BACKUP_INVALID` 结束。

预演在隔离、无网络的 PostgreSQL 容器中进行，使用现有数据库的本机镜像和最多 768 MiB 的临时数据盘。结果验证数据与模式可恢复。生产角色、授权和迁移版本切换需要独立验证。预演可用于处置恢复标记期间，任务只返回经过筛选的状态码，生产库和恢复标记保留。

## 独立 Cloudflare Access 入口

生产启用依赖已发布且包含本功能的 DeptFlow 固定镜像、既有 DeptFlow 部署、同机 Cloudflare Tunnel，以及有 Docker 本地权限的专用宿主执行器。维护服务独立启用，工作台和数据库继续使用自己的部署配置。宿主执行器使用 Node.js 22.12 以上版本及现有部署脚本的 Linux 工具，应用镜像由 Actions 构建。生产接入需要经营者配置真实域名、签名信任根和 Access 服务身份。

一键升级工作台后，独立管理服务需按本手册启动。启用后，调用已配置管理主机名的 `/v1/status` 查看实例健康和运行版本，访问 `/v1/logs` 查看脱敏摘要。业务工作台里的「测试连接」用于测试单个 AI 模型。

## 本机隔离与 Tunnel

在部署 checkout 的 `.local/ops/` 下准备以下目录。宿主执行器由部署管理员运行。维护容器使用 UID/GID `1000:1000`，只需要读取策略和状态、写入请求信箱。`policy`、`public`、`public/jobs` 和 `progress` 由部署管理员持有，组设为 `1000`，目录模式设为 `2750`，策略文件使用 `0640`。`inbox` 采用同组的 `2770`，`backups` 仅部署管理员可读写（`0700`）。备份目录和 Docker socket 位于维护容器挂载范围之外。

将下列结构写入 `policy/config.json`，替换示例团队名、Audience、Client ID 和实例名。选用一个空闲的宿主回环端口，与工作台的回环端口分别配置。实例权限以当前文件映射为准。禁用时可移除该 Client ID，同时在 Cloudflare Access 撤销服务令牌。服务令牌密码由调用方的密钥存储提供。

```json
{
  "instanceId": "deptflow-example",
  "port": 8171,
  "teamDomain": "example-team.cloudflareaccess.com",
  "audience": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "services": {
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.access": ["diagnostics:read"],
    "cccccccccccccccccccccccccccccccc.access": ["diagnostics:read", "deploy:write"]
  }
}
```

管理主机名在现有 Tunnel 增加一条独立规则，目标为 `http://127.0.0.1:8171`。为同一主机名配置独立的 Access 应用和 Service Auth 策略。监听器固定绑定 IPv4 回环，业务应用和管理服务均通过 Tunnel 的出站连接访问。以下为本地管理的 Tunnel 规则示例，追加在现有 catch-all 之前。[Cloudflare Tunnel 规则](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/) · [Access 服务令牌](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)

```yaml
- hostname: ops.example.com
  service: http://127.0.0.1:8171
```

## 签名发布清单与启动

签名者在可信发布流程核对 Actions 验收、目标平台、完整源码 SHA 和 GHCR 摘要。只批准包含远程维护恢复点实现的版本，填写 `deployProtocol: 1`。每个版本使用独立的 `id`。没有获批升级时，可签名一个 `releases: []` 的清单，先开放诊断能力。以下清单展示格式和示例占位值。

```json
{
  "schema": 1,
  "repository": "https://github.com/ForceMind/DeptFlow.git",
  "releases": [{
    "id": "example-0.7.0",
    "version": "0.7.0",
    "sourceSha": "0123456789abcdef0123456789abcdef01234567",
    "imageDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "platform": "linux/amd64",
    "deployProtocol": 1
  }]
}
```

用 Ed25519 对 `releases.json` 的原始字节签名，保存公钥为 `release-key.pem`，签名以 Base64 文本保存为 `releases.sig`，三者放在 `policy` 目录。公钥由部署管理员安装，签名私钥留在签名环境。以下命令在签名环境运行。[OpenSSL Ed25519 签名](https://docs.openssl.org/3.1/man1/openssl-pkeyutl/)

```bash
openssl pkey -in release-signing-key.pem -pubout -out release-key.pem
openssl pkeyutl -sign -rawin -inkey release-signing-key.pem -in releases.json | openssl base64 -A > releases.sig
```

使用固定摘要启动独立维护容器。`start-ops.sh` 根据部署 checkout 选择专用 Compose 项目名。把下面的变量替换为已发布且经 Actions 验收的维护镜像。宿主执行器以约十秒间隔运行，推荐用独立的 systemd timer，服务启用 `KillMode=control-group`。如上次任务仍在运行，`flock` 跳过本次周期。执行器和监听器可以独立停止。

```bash
DEPLOY_OPS_IMAGE='ghcr.io/forcemind/deptflow@sha256:<digest>' bash scripts/start-ops.sh
flock -n .local/ops/worker.lock node scripts/ops-worker.mjs
```

## 诊断、升级与恢复

- `GET /v1/status` 读取实际工作台容器及 PostgreSQL 容器的健康。正式固定镜像通过实际镜像 ID 读取 OCI 提交标记和固定摘要，运行版本从容器内的构建包读取。发布清单中的版本优先按 `id` 识别。旧固定版本若尚未列入清单，可使用运行源码 SHA 作为基线标识。状态过期时健康显示 `unknown`。
- `POST /v1/upgrades` 使用 `GET /v1/releases` 返回的 `releaseId` 和状态中的 `expectedCurrentReleaseId`。提交时提供 `Idempotency-Key`。执行器重新核对请求身份、签名清单和实际运行基线，安装器在现有部署锁内再次核对固定摘要、提交、端口和归属。仅允许既有 checkout 的同源快进升级。
- 在修改部署状态或迁移前，执行器保存 `.local/ops/backups/<jobId>/database.dump`、原 `deploy.env`、原源码提交和校验和。备份含恢复数据库角色和原 AI 密钥所需的配置，按生产机密保存并为工作台数据准备磁盘空间。只有 `pg_restore --list` 和写盘完成后，执行器才进入迁移。
- 故障发生在迁移阶段或之后会标记 `needs_recovery`，并阻止后续远程升级。管理员应在原部署锁保护下对照最后阶段、实际镜像、数据库迁移及备份，然后按既有恢复流程人工处理。恢复完成并核对实际版本后，由部署管理员处理 `public/recovery.json`。诊断可继续读取状态及脱敏摘要。
- 用两个受控 Access 服务身份验证可读状态、诊断身份写入返回 `403`、撤销权限后请求被拒。真实 Tunnel 与 CDN 到源站的访问路径需要在目标主机完成验收。
