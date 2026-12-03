# DeptFlow 下一批接口契约草案

状态：交互及接口已确认，实施进度见[阶段记录](IMPLEMENTATION_PLAN.md)。[可点击交互线稿](design/08-next-batch-wireframes.html)

| 入口 | 调用者 | 用途 |
| --- | --- | --- |
| 普通站点 `/api/orgs/{orgId}/…` | 已登录的组织成员，经服务端核对角色与归属 | 管理 AI 连接、分配模型、审理加入申请 |
| 普通站点 `/api/join/…` | 持组织申请链接的申请者，或已有登录账号 | 提交申请、凭回执查看本人申请 |
| 管理主机名 `/v1/…` | Cloudflare Access 服务身份，经实例级授权 | 运行诊断、查询已批准发布、申请固定版本升级 |

API 以 JSON 交互，敏感或动态结果使用 `Cache-Control: no-store`。错误保留现有 `error` 文案字段，并以 `code`、`requestId` 辅助处理。业务写入沿用既有同源校验；角色、组织、版本和关联对象均由服务端校验。

```json
{
  "error": "配置已更新，请读取最新版本后重试。",
  "code": "REVISION_CONFLICT",
  "requestId": "example-request-id"
}
```

## AI 多连接与模型分配

以下路径省略前缀 `/api/orgs/{orgId}/ai`。连接管理、模型查询和测试、功能分配均限组织管理员。周报提取继续使用现有周报接口及业务授权。

| 方法与路径 | 请求 | 响应与反馈 |
| --- | --- | --- |
| `GET /profiles` | 无 | `200`，返回连接列表、公开字段及版本 |
| `POST /profiles` | `name, baseUrl, modelIds, apiKey` | `201`，保存具名连接，可在功能分配中选择 |
| `PATCH /profiles/{profileId}` | `revision` 和所修改的 `name, baseUrl, modelIds, apiKey`。提交 `clearKey: true` 可清除密钥 | `200`；旧版本 `409 REVISION_CONFLICT`。删除当前功能所用模型时须先切换分配 |
| `POST /profiles/{profileId}/archive` | `revision` | `200`；仍被分配时 `409 PROFILE_IN_USE`。历史调用记录保留 |
| `POST /model-list` | 下方的连接引用 | `200 { modelIds }`；不支持列表时 `422 MODELS_UNSUPPORTED`，界面保留手填 |
| `POST /model-test` | 连接引用与 `modelId` | `200 { ok: true, modelId, latencyMs }`；错误含可重试原因 |
| `GET /assignments` | 无 | `200`，返回支持的功能、当前分配、授权状态及修订号 |
| `PUT /assignments/{feature}` | `revision, profileId, modelId`，或以 `profileId: null, modelId: null` 显式停用功能路由 | `200`；变更后按现有周报流程重新授权 |

连接返回示例：

```json
{
  "id": "example-profile-a",
  "name": "默认网关",
  "baseUrl": "https://gateway.example.com/v1",
  "modelIds": ["example-text-mini", "example-text"],
  "keyConfigured": true,
  "revision": 3,
  "source": "custom"
}
```

- 模型查询和测试接收两种互斥的连接引用。`{ "profileId": "…", "revision": 3 }` 使用已保存连接。`{ "baseUrl": "…", "apiKey": "…" }` 使用本次草稿。编辑中地址未改变且留空密钥时可用已保存引用。改地址后需提供新密钥。
- 获取模型由服务端对兼容基址调用 `GET /models`。测试只发送合成文本，验证所选模型支持周报提取所需的响应结构，结果写回测试区，表单和已有生产分配保持可继续操作。[模型列表规范](https://developers.openai.com/api/reference/resources/models/methods/list)
- 密钥仅在输入中出现，服务端继续加密保存。两个主动请求均沿用现有公开 HTTPS 出站保护，对域名解析、重定向、超时和响应体限额执行服务端检查。接口错误文案经脱敏，`502 PROVIDER_UNAVAILABLE` 或 `504 PROVIDER_TIMEOUT` 可重试。
- 模型列表和测试响应附带 `profileRevision`（草稿为 `null`）。界面以本次请求对应的表单快照提交结果，关闭面板或修改地址、密钥、模型后丢弃旧响应。测试通过仍需在相应周报中明确授权业务调用。
- 首版功能键 `report-extraction` 对应真实周报提取。选择模型时校验模型属于当前组织所选连接。新列表从原有设置读取 `当前配置`（`legacy`）或 `服务器环境配置`（`environment`），原有设置仍由既有入口维护。首次显式分配之前沿用原有配置，显式停用后提取请求返回 `409`。实质调用目标或凭据修订变化时使原授权失效。历史报告保留原来的模型与来源；失败时返回当前选定连接的结果，不自动切换提供方。

## 成员申请与审批

管理员在成员管理复制组织专用申请链接。成员按链接提交。旧账号先登录，再申请加入目标组织。新账号由管理员核验邮箱身份，批准后把一次性激活链接交给已核验的人，由成员自行设置密码。已有可信邮件渠道时可以通过该渠道交付，首版允许管理员手动交付。新账号在激活时创建普通成员关系，已有账号在批准时创建。空间授权沿用原入口。

| 方法和路径 | 调用条件与请求 | 状态 |
| --- | --- | --- |
| `GET /api/orgs/{orgId}/join-links` | 组织管理员 | `200 { items }`；至多 50 条，先显示有效链接。包含创建、到期和撤销时间 |
| `POST /api/orgs/{orgId}/join-links` | 组织管理员；申请链接的到期时间 | `201 { id, url, expiresAt }`；返回链接供分享 |
| `POST /api/orgs/{orgId}/join-links/{linkId}/revoke` | 同组织管理员 | `200`；链接停止接收新申请，已有申请仍可审理 |
| `POST /api/join/link-check` | 同源站点；`joinToken` | `200 { organizationLabel }`；到期或无效 `404 JOIN_LINK_UNAVAILABLE` |
| `POST /api/join/applications` | 新申请填 `joinToken, name, email`；已登录申请填 `joinToken`，身份取会话 | `202 { status, receipt }`；显示提交回执 |
| `POST /api/join/application-status` | `receipt`；该回执仅指向一次申请 | `200 { status }`，`pending / approved / rejected`；获批待激活可显示 `activationRequired` |
| `GET /api/orgs/{orgId}/join-applications?status=pending` | 同组织管理员及受控分页 | `200`，含 `id,name,email,status,revision,submittedAt` |
| `POST /api/orgs/{orgId}/join-applications/{id}/decision` | 同组织管理员；`{ decision, revision, identityConfirmed }` | `200`；新账号获批时返回一次性 `activationUrl`。必要核验缺失 `422 IDENTITY_CHECK_REQUIRED`，已被并发审理 `409 APPLICATION_ALREADY_DECIDED` |
| `POST /api/orgs/{orgId}/join-applications/{id}/activation/reissue` | 同组织管理员；已批准且尚未激活 | `200 { activationUrl, expiresAt }`，签发后旧链接失效 |
| `POST /api/join/activate` | `activationToken, password`；一次性凭据与批准申请绑定 | `201`，完成激活；已过期或使用过 `410 ACTIVATION_UNAVAILABLE` |

申请详情显示申请方式和审批历史。批准已有账号或激活新账号时，在同一事务中核对组织、申请状态、修订与邮箱全局唯一性，再创建成员关系。如果邮箱在申请后已被另一个正常账号注册，激活停止，由当事人登录后申请。匿名申请统一接受反馈，避免展示邮箱是否存在；已有账号的登录口令及权限仅由原授权流程处理。口令采用现有散列方式。链接、回执和激活凭据均为限期随机凭据，原值禁止记录到日志；申请、激活和查询执行限流。拒绝时撤销待激活凭据。

`expiresAt` 为带时区的 ISO 时间，申请链接有效期为一分钟至 30 天。申请令牌随 `/join` 的 URL 片段交付，原值仅创建时返回。每个链接每小时可接收 60 次提交，限流返回 `429 JOIN_RATE_LIMITED`。回执为独立凭据，实际申请可查询 30 天。重复提交会收到新的通用回执，无法匹配的格式正确回执和过期回执统一显示 `pending`。列表按时间倒序，单页最多 50 条，下一页使用 `nextCursor` 作为 `cursor` 参数。

新账号激活链接有效期为 24 小时。管理员核验后得到 `/join/activate` 链接，令牌放在 URL 片段，生成时只返回一次。重签立即撤销旧凭据。注册成功前已有同邮箱账号时返回 `409 ACCOUNT_ALREADY_EXISTS`，当事人可以用原账号申请。有效凭据每十分钟可发起五次符合口令格式的激活尝试。

## 登录、移动端和版本

- 登录与会话继续使用 `/api/session`。密码表单、会话加载或错误沿用原入口，移动导航只是变更呈现。任务状态更新和周报阅读沿用既有资源接口和服务端权限。更新冲突保留输入并提示重新加载。
- 浏览器标签图标与桌面侧栏、移动抽屉沿用确认后的图标。版本号来自构建产物元数据，供侧栏及远程诊断读取；显示语义版本，远程返回完整源码提交和镜像摘要。

## 远程维护 · Cloudflare Tunnel

推荐使用同一隧道的**独立管理主机名**，例如 `https://ops.example.com`。源站仅绑定 `127.0.0.1:<ops-port>`，由同机 `cloudflared` 出站连接 Cloudflare。应用入口继续使用现有独立回环端口。首版不配置公网防火墙入站或共享业务 Cookie。

调用端使用 `CF-Access-Client-Id` 和 `CF-Access-Client-Secret` 接入专用 Access 应用的 Service Auth 策略。源站校验 `Cf-Access-Jwt-Assertion` 的可信签名、发行者、管理应用 Audience、有效期和已启用的服务身份 Client ID（验证后读取 `common_name`）。将身份映射到实例内的 `diagnostics:read` 或 `deploy:write`；升级身份可同时被授予诊断权限。凭据从受控存储注入，禁用或撤销后拒绝后续请求。管理服务通过本机受限执行器处理部署，业务应用继续没有 Docker socket 访问权。[Cloudflare 服务令牌](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) · [JWT 校验](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) · [服务身份声明](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/#service-token-authentication)

身份验证组件按固定团队域名读取 JWKS，公钥最多缓存五分钟。未知密钥可触发限频刷新。需要新公钥而签名密钥服务不可用时，过期缓存停止使用，返回 `503`。组件逐请求读取实例权限，移除本地授权即时生效。独立回环监听器、宿主执行器和签名清单的启用方法见[远程维护手册](REMOTE_MAINTENANCE.md)。Cloudflare 撤销在真实 Tunnel 接入时验证。

| 方法与路径 | 权限 | 请求和响应 |
| --- | --- | --- |
| `GET /v1/status` | `diagnostics:read` | `200`，实例、已运行版本、容器和 PostgreSQL 健康及当前升级摘要。服务退化时仍可读 |
| `GET /v1/logs?limit=50&cursor=…` | `diagnostics:read` | `200 { items, nextCursor }`，返回限长且预先脱敏的实例摘要，有权限的范围只含本实例 |
| `GET /v1/releases` | `diagnostics:read` | `200`，返回经过来源验证且允许本实例部署的发布清单 |
| `POST /v1/upgrades` | `deploy:write` | 头 `Idempotency-Key`；体 `releaseId, expectedCurrentReleaseId`。成功 `202 { jobId, state, statusUrl }` |
| `GET /v1/upgrades/{jobId}` | `diagnostics:read` | `200`，返回旧／目标版本、状态、阶段、更新时间及脱敏问题摘要 |

```json
{
  "instanceId": "example-instance",
  "activeRelease": {
    "id": "example-release-a",
    "version": "0.6.0",
    "sourceSha": "0123456789abcdef0123456789abcdef01234567",
    "imageDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "health": { "app": "healthy", "database": "healthy" },
  "activeUpgrade": null
}
```

- 同一身份使用相同幂等键重试相同请求时返回原任务。已有任务运行、基线变化、幂等键指向其他请求时返回 `409` 和对应错误码。不存在或未获准的发布统一 `404 RELEASE_UNAVAILABLE`。缺失或无效身份 `401`，权限不足 `403`。
- 维护者在可信发布流程中批准版本。实例使用服务端的信任根校验发布清单、来源提交、目标平台及 GHCR 摘要；请求只接收 `releaseId`。执行器复用部署锁和归属检查，拉取固定摘要并保留数据库卷、配置、原回环端口。
- 状态为 `queued → running → succeeded / failed / needs_recovery`。运行阶段细分为 `preflight / pull / migrate / start / health_check`。持久化任务和最后已完成阶段，连接中断和执行器重启后仍可回读。升级预查恢复点；数据库进入迁移后，无法证明安全重入时记录为 `needs_recovery`，显示当前运行版本、迁移状态及需人工确认的恢复动作。
- 审计记录调用身份、动作、版本、任务、时间和结果。日志条目返回固定字段 `time, level, source, code, summary`；原始请求体、业务内容、凭据、Cookie、访问头和数据库连接串不会进入响应或调用审计。系统、容器及其他站点的操作留在接口范围外。

## 实施前验收清单

- 同组织管理员可以从模型列表选择或手填、测试、保存和分配。其他角色及跨组织请求被拒；授权变更、旧配置迁移及历史回读有测试覆盖。
- 新申请审批前无任何业务访问。已存在账号不会被抢占，交互可完成复核、批准、拒绝、回读；并发审批只生效一次。手机完成导航、任务更新、周报阅读和审批，焦点及当前上下文可回到原处。
- 管理入口在未授权、错误 Audience、过期令牌和只读令牌写入时拒绝。并发升级、重复提交、拉取失败、健康检查失败和迁移恢复边界均进入 Actions 用例。验证 app 和管理端只绑定到回环端口。
