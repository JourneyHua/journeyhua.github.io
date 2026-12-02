# 作品集后端

Fastify 5 + TypeScript + Zod + PostgreSQL，所有跨端 DTO 使用 [共享契约](../packages/shared/src/index.ts)，内容边界遵守 [内容政策](../docs/content-policy.md)。默认入口同时承载前端构建目录，管理员从后端域名的 /admin/ 登录，浏览器 API 使用 window.location.origin。

## 启动和持久化

需要 Node.js 22.12+、pnpm 10.32.1；依赖由仓库根 workspace 安装。复制 [.env.example](.env.example) 到 backend/.env，填入相互独立的随机 secret 和 GitHub credentials。

```bash
pnpm --filter @portfolio/backend migrate
pnpm --filter @portfolio/backend dev
```

authorization、cookie、OAuth code、body、原始 GitHub 响应和来源文本不进入日志。会话使用随机 256-bit HttpOnly Cookie，数据库仅保存会话标识的 HMAC/SHA-256 hash，生产 SESSION_SECRET 必填。OAuth nonce 10 分钟、state 一次性使用、PKCE S256；登录后会话 8 小时。OAuth 只接受配置约束中的固定管理员 login，不接受显示名。

server 和 migrate 在非 production 启动时可选加载 backend/.env，路径根据模块位置解析，不依赖 shell cwd；已经存在的 process.env 优先。启动进程 NODE_ENV=production 时完全跳过该文件，使用平台环境变量。只忽略文件不存在，其它读取错误会终止。


生产必须设置 DATABASE_URL 且 MEMORY_STORE 不能为 true。显式 MEMORY_STORE=true 只用于本地开发和测试，重启丢失数据。缺少 OAuth、reader/publisher App 或相应角色 token 的调用返回 503 configuration_not_ready，不启用开发登录。

PostgreSQL 迁移使用 migration ledger 和 advisory lock，可重复执行。所有版本、批准、私有逐版同意、任务、会话、OAuth nonce、审计、发布候选及已成功快照均存入 singleton JSONB；修改使用 SELECT FOR UPDATE 序列化事务，异常回滚。生产没有内存 fallback。数据库只保存来源 path/blob SHA/size/hash，不保存原文、AI transcript 或日志。

## HTTP 契约

除公开健康/快照外所有 API 返回 Cache-Control: no-store。错误为 {error,message}，schema 错误额外含安全的字段 issues。400 为格式错误，401 未认证，403 能力/Origin/CSRF/fork 拒绝，409 旧版本/旧来源/发布互斥或路由冲突，422 为私有同意或来源/投影安全边界，503 为配置未就绪。

所有管理员写入都要求 Cookie session、X-CSRF-Token（从 session API 取得）和精确匹配 PUBLIC_API_URL 的 Origin。任何 Bearer header 在管理员路由均拒绝，即使同时带有效 Cookie。普通管理员读取仍需 session。

| 方法和路径 | 输入 / 返回 |
| --- | --- |
| GET /health | 检查存储可读，返回 {status:'ok'} |
| GET /api/public/snapshot | 仅最后成功的 PublicSnapshot；允许公共 CORS 读取 |
| GET /api/admin/session | AdminSession；未登录 401 |
| GET /auth/github/login | GitHub OAuth redirect，限定 20 次/分钟 |
| GET /auth/github/callback | 一次性 state + nonce + PKCE，成功转 /admin/ |
| POST /auth/logout | 失效当前数据库会话、清除 Cookie |
| GET /api/admin/projects | {projects:AdminProject[]} |
| GET /api/admin/tasks | {tasks:AgentTask[]} |
| POST /api/admin/sync | {discovered:number,tasks:number}；先 reconcile，完成后按需安排撤回 |
| PATCH /api/admin/projects/:repositoryId/settings | {analysisEnabled?,extraAllowedPaths?} -> {repository} |
| POST /api/admin/projects/:repositoryId/drafts | DraftSubmission -> {version:DraftVersion} |
| POST /api/admin/projects/:repositoryId/approve | {versionId,privateConsent:boolean} -> {project} |
| POST /api/admin/projects/:repositoryId/state | state 取 hidden / archived / pending_review，返回 {project,release?,message} |
| POST /api/admin/releases | {selections:[{repositoryId,versionId}]} -> {release} |
| GET /api/admin/releases | {releases:Release[]}；查询对应 GitHub workflow run 后 reconcile |
| POST /api/admin/releases/:id/rollback | 仅人类管理员，创建新 release，返回 {release} |
| GET /api/admin/audit | {entries:AuditEntry[]} |

管理员编辑与 Agent 提交均创建不可变版本，不能覆盖旧记录。人工更新必须携带最新 basedOnVersion；初稿可省略。Agent 的新 sourceHash 任务可以不携带旧来源版本的 basedOnVersion，同一来源上的旧版本提交仍冲突。sourceHash 由最新仓库元数据和允许来源的 blob SHA 计算，忽略无关的 updated_at；提交、批准和发布前都会重新检查来源。新版本清除当前批准/私有同意。

fork 在同步枚举后、任何 tree/blob 请求前过滤，读取、提交、批准、发布和回滚边界再次拒绝。未选中安装范围、被移除权限或变成 fork 的仓库在后续同步撤回任务并安排新静态发布。Agent 默认只读 README/LICENSE/清单；public 可读 docs 文本，private 的 docs 必须精确路径额外授权。额外授权不接受源码、Issue/PR、目录、glob、URL、编码遍历或反斜线。来源最多 32 文档，每份 64 KiB，总计 256 KiB；blob 通过固定 api.github.com + SHA 获取，不使用外部 raw URL，不跟随重定向。所有仓库文本都视为不可信数据。

## 三种相互隔离的机器能力

AGENT_TOKEN、SCHEDULER_TOKEN、DEPLOY_TOKEN 至少 32 字符且不得相同，均通过 hash + timingSafeEqual 比较，分别只允许下列路由。

| 能力 | 允许路由 |
| --- | --- |
| Agent Bearer | GET /api/agent/tasks -> {tasks,repositories}；POST /api/agent/tasks/:id/claim -> {task}；GET /api/agent/tasks/:id/sources -> AgentSources；POST /api/agent/drafts（DraftSubmission）-> {version} |
| Scheduler Bearer | POST /api/internal/sync -> {discovered,tasks}，同样先 reconcile |
| Deploy Bearer | GET /api/deploy/releases/:id -> PublicSnapshot；POST /api/deploy/releases/:id/validate（{snapshotHash}）验证部署资格；POST /api/deploy/releases/:id/reconcile -> {release} |

Agent 没有批准、发布、回滚、管理设置或 deploy 权限。来源读取和提交前必须 claim 当前任务。所有来源瞬时返回，不存 raw body。API 默认限流 240 次/分钟（每 IP）。

## GitHub Apps 与发布完成确认

reader App 仅 Metadata:read + Contents:read，安装时显式选择可读仓库。publisher 必须独立 App，仅安装主页仓库、仅 Metadata:read + Actions:write。后端申请 publisher 短期 installation token 时再次通过 repositories:['journeyhua.github.io'] 限定单仓库。App JWT 最多约 10 分钟，installation token 提前 60 秒刷新。PUBLISH_REPOSITORY 固定 JourneyHua/journeyhua.github.io；workflow 固定 publish.yml。

后端只把 inputs:{release_id} 发送给 workflow_dispatch；不发送任何 token。workflow 使用 GitHub Actions secrets BACKEND_URL 和 DEPLOY_TOKEN 拉取批准后的公开投影，run-name 必须为 publish:<release_id>。发布输入不含 evidence、risks、内部 repositoryId、私有仓库名称/URL，私有内容必须使用独立公开名称和 slug。

新 release 从当前成功快照增量合并选中的当前批准稿，保留未选中项目，删除 hidden/archived 和不再符合资格的项目。slug 和历史 aliases 保留归属，冲突返回 409。私有发布必须取得该不可变版本的同意；编辑后需重新批准及同意。

同一时间只有一个 active release。派发前先落库，避免请求重试重复派发；网络异常导致派发结果未知时保留 building，等待 GitHub reconciliation，不盲目重复触发。从 dispatchedAt 起 30 分钟仍从未查到匹配 run 时，在下一次 reconcile 将其标为 failed、记录 release.dispatch_expired 并解除 active 占用；已观察到 runId 的任务不按此规则过期。查询 release、计划 sync 或 workflow callback 都可以 reconcile，但 callback 的 body 无权宣布成功。必须查到对应 display_title、run id（若已记录）、workflow path、branch、event、创建时间，并且 GitHub run 已 completed + success，才激活公开 API；失败保留上一版。workflow 在自身执行中回调时可能仍 in_progress，随后管理员查询或计划 sync 才能确认最终状态。下载响应的 X-Release-Snapshot-Hash 是冻结快照的 SHA-256；部署前 validate 必须提交同一哈希，并重新核对活动状态和元数据资格。公开 API 激活前也会重复资格核对。历史成功、失败或非活动 release 不能重新下载或通过部署验证；需由人类创建新 release。

hidden/archived 会自动创建撤回 release，返回提示明确说明 GitHub Pages 工作流成功后才移除静态内容，等待时旧内容仍存在。回滚只针对成功历史 release，由人类 session 创建新 release 并重新部署；不修改旧版本、旧发布或审计，仍检查当前 fork/hidden/私有逐版同意边界。

## 测试和集成

createApp({config,store,github?,publisher?,oauth?,testAuth?}) 是集成入口；生产禁止 testAuth。默认连接真实 GitHub；测试只替换外部网络/身份能力，在 HTTP 边界验证业务行为。

运行：pnpm --filter @portfolio/backend test；pnpm --filter @portfolio/backend typecheck。backend build=tsc --noEmit，start=tsx src/server.ts；生产平台需保留 devDependencies。先构建 frontend 后启动 backend，它用 @fastify/static 承载 frontend/dist（包括 /admin/ 和 /_astro/）。FRONTEND_DIST 可设置绝对目录覆盖默认路径。

可选 TEST_DATABASE_URL 使用专用 PostgreSQL 数据库验证 migration 重复运行和重启持久化；测试仅创建并删除自己的随机 schema。未提供该变量时此项会明确 SKIP；其它 OAuth/CSRF/能力、fork、private consent、immutable conflict、发布成功/失败、增量/alias、回滚及同源 static 测试均独立运行。
