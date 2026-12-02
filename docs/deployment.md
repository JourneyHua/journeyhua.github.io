# 部署与日常操作

本项目已采用 GitHub Pages、Render 和 Neon 部署。本文记录可复用的配置和日常维护步骤，不保存账号交接记录、资源 ID、真实凭据或私有资料。首次部署到新环境仍须核验数据库、登录、同步及发布；公开数据只来自管理员审核和发布的版本。

架构是「Pages 公开静态站 + Render 同源后台/API + Neon PostgreSQL」。公开域名保持 **https://io.ihua.run**；后台/API 使用 Render 分配的 HTTPS origin，例如 `BACKEND_ORIGIN`。公开站的“管理”链接指向该 origin 的 /admin/；后台网页、/_astro/ 静态资源、OAuth 回调和 /api/admin/* 都由同一 Fastify 服务提供。后台请求使用 window.location.origin，不依赖跨站 third-party Cookie。Pages 不接收管理员 Cookie。

> 下文的 `BACKEND_ORIGIN` 代表实际后端 origin，例如 `https://portfolio-api.example.com`，不含路径或查询参数。以部署平台最终分配的地址为准；真实配置保存在平台私密字段。

## 1. 本地准备与检查

需要 Node **22.12+** 和 pnpm **10.32.1**。下面通过固定版本 npx 运行，也可使用已配置的 Corepack。不要运行全仓 formatter，不需要安装 AI SDK。

```bash
npx --yes pnpm@10.32.1 install --frozen-lockfile
npx --yes pnpm@10.32.1 typecheck
npx --yes pnpm@10.32.1 test
npx --yes pnpm@10.32.1 exec tsc --noEmit -p .github/tsconfig.json
node --test .github/scripts/*.test.mjs
npx --yes pnpm@10.32.1 build
npx --yes pnpm@10.32.1 agent --help
```

本地后端可直接使用已设置的进程环境变量；也可将 [backend/.env.example](../backend/.env.example) 复制为仅本机使用、已被 Git 忽略的 backend/.env，按模板注释编辑（已有文件不要覆盖，真实 secret 不能提交）。后端 start 和 migrate 在非生产环境都会可选加载这份文件，仅忽略文件不存在；其它读取错误会阻止启动。路径按模块位置解析，与当前工作目录无关，已有进程环境变量优先。启动进程的 `NODE_ENV=production` 时完全跳过本地文件，Render 生产 secret 必须通过平台环境变量注入。

本地必须选择真实 `DATABASE_URL` 或显式 `MEMORY_STORE=true`；生产环境只接受 PostgreSQL，禁止内存模式。真实数据库首次启动前执行幂等迁移：

```bash
npx --yes pnpm@10.32.1 --filter @portfolio/backend migrate
npx --yes pnpm@10.32.1 --filter @portfolio/backend start
```

这些命令从仓库根目录运行。本地可按上文选择进程环境或可选配置文件；使用进程环境时，可在终端用不会回显的安全输入或系统 secret manager 注入。生产始终使用 Render 平台环境变量，不上传本地配置文件。不要把 token 直接写进命令历史、截图、聊天、草稿 JSON 或已跟踪文件。本地默认 API 为 http://localhost:3000；CLI 仅对 localhost / 127.0.0.1 / [::1] 允许 HTTP。前端生产配置 `PUBLIC_API_URL` 只接受 HTTPS，开发后台可直接打开本地后端的 /admin/。

## 2. 免费套餐边界（2026-12-02 核实）

- Render Free Web Service 连续 **15 分钟**无流量会休眠，再次请求唤醒约 **1 分钟**；本地文件系统是临时盘，重启、休眠、重新部署后文件变更可能丢失。不能用 SQLite、上传文件或本地 JSON 保存审核状态。免费实例不提供持久化磁盘。本项目把状态放在 Neon，蓝图不声明磁盘。[Render Free 官方说明](https://render.com/docs/free)
- Render Cron Job **没有免费套餐**，有每服务每月至少 1 美元收费；本项目不用 Render cron，不部署付费 worker。[Render Cron 官方说明](https://render.com/docs/cronjobs)
- Neon 当前 Free 页面列出每项目 **100 CU-hours** 的计算额度和 **1 GB** 存储；不是“每小时 100 CU”。额度与免费策略可能调整，开通时、用量耗尽前都应最终查看控制台及定价页，避免自行启用付费方案。选择靠近 Render 的区域，使用带 TLS 的 PostgreSQL 连接串。[Neon 官方价格与限制](https://neon.com/pricing)
- Actions 的 schedule **不保证准时**，负载高时可能延迟或丢弃，整点更拥挤；公开仓库连续 **60 天**没有活动时，定时工作流会自动停用。每日同步定在 **03:23 UTC**（北京时间 11:23），可在 Actions 手工运行 Sync repositories；不要为了保活每分钟 ping 免费实例。[GitHub schedule 官方说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

公开 Pages 已发布静态页仍可展示上一版；Render 休眠影响后台和 API 首次打开速度，Neon/Render 额度耗尽则需要恢复额度或调整计划。免费额度、可用性、数据备份不能当作生产 SLA。

## 3. 创建数据库、OAuth 与两个独立 GitHub App

### Neon

在 Neon 用你自己的账号创建 Free PostgreSQL 项目/数据库，复制控制台提供的连接串（保留 sslmode=require 等 TLS 参数）到 Render 的 `DATABASE_URL`。数据库密码只放平台 secret。不要把 Render 免费 PostgreSQL 当持久数据库替代，也不要建立本地磁盘数据库。迁移由 Render 每次启动时先执行，失败会阻止服务启动，已有迁移可重复执行。

### GitHub OAuth App：只负责管理员登录

使用站点所有者账号进入 GitHub Settings → Developer settings → OAuth Apps → New OAuth App。Homepage URL 填公开站 origin，Authorization callback URL 精确填 `BACKEND_ORIGIN`/auth/github/callback；回调必须是后端 origin，不能填 Pages。Client ID / Client Secret 写入 Render。若后端域名变化，先更新这两个地方。OAuth 本身不申请读取全部私库或写仓库权限。[GitHub 创建 OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

授权依据是 GitHub API 返回的 **login**，并与 [后端配置约束](../backend/src/config.ts) 中固定的管理员账号核对，不依据可修改的显示名。不要把 `ADMIN_GITHUB_LOGIN` 设为显示名或逗号分隔名单。

### Reader App：只读选定仓库的受限资料

创建一个独立 GitHub App，关闭无需使用的 Webhook；Repository permissions 仅 **Metadata: Read-only**（GitHub 默认）和 **Contents: Read-only**，不加 Actions、Issues、Administration 或写权限。安装到站点所有者账号，选择 **Only select repositories**，仅勾选允许收集资料的库，包含需要展示的公有库和明确授权的私有库。以后增加仓库时需在 App 安装页授权；fork 不会进入项目集。

将 App ID、该安装的 Installation ID、生成的 private key PEM 分别写入 `GITHUB_APP_ID` / `GITHUB_APP_INSTALLATION_ID` / `GITHUB_APP_PRIVATE_KEY`。App ID 与 Installation ID 不同，不要填 Client ID。PEM 可使用 Render 多行 secret（后端也支持文本形式的反斜杠加 n 转义）。App 无需申请用户 token 或组织全库权限。

私有仓库默认只采根目录 README、许可证和少量依赖清单，公有仓库可加允许的 docs 文档；不是全库代码克隆器。额外路径由管理员逐库显式配置，分析开关可关闭。外部 Agent 看到的也只是这份受限资料。私有源、证据、风险、真实仓库标识不会写进 `PublicSnapshot`。

### Publisher App：仅主页仓库的 Actions 权限

再创建一个与 Reader **不同**的 GitHub App，Repository permissions 仅 **Actions: Read and write** 和默认 **Metadata: Read-only**。安装范围只勾选**本主页仓库**；不要装到所有仓库，不给 Contents write，不给 Administration，也不复用 Reader private key。

将其 App ID、Installation ID、private key PEM 写入 `PUBLISHER_APP_ID` / `PUBLISHER_APP_INSTALLATION_ID` / `PUBLISHER_APP_PRIVATE_KEY`。它只通过 Actions API dispatch 固定的 [publish.yml](../.github/workflows/publish.yml) 并读取 workflow run 状态；GitHub Pages 的写权限属于工作流中的临时 `GITHUB_TOKEN`/OIDC，不属于 Reader 或 Agent token。工作流必须已经存在于默认分支，发布分支默认为 master。

可在 [GitHub App 权限官方说明](https://docs.github.com/en/apps/creating-github-apps/setting-up-a-github-app/choosing-permissions-for-a-github-app) 与 [workflow dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) 核对最小权限。只读 App 不能发 workflow，发布 App 不能读取选定私库内容。

## 4. Render 蓝图与环境变量

用 Render 的 Blueprint 连接本仓库并读取根目录 [render.yaml](../render.yaml)；只会创建一个 **Free Node Web Service**，无付费 disk、无 Render database、无 cron。Node 版本由 `NODE_VERSION`=22 指定；安装和构建调用固定 npx --yes pnpm@10.32.1，不依赖 Render 全局 pnpm 软链接。

构建顺序为 shared → frontend（含后台与 /_astro/）→ backend，并安装开发依赖，因为运行入口使用 tsx。启动命令从仓库根目录先执行 pnpm --filter @portfolio/backend migrate，再执行 pnpm --filter @portfolio/backend start。后端静态服务定位 `frontend/dist`，无需额外另建前端服务，避免跨站 Cookie。

以下名称与 **[backend/src/config.ts](../backend/src/config.ts) 和 [backend/.env.example](../backend/.env.example)** 对齐；若将来更改代码，以这两个文件一起复核，不使用旧名别名。

| Render 环境变量 | 如何设置 |
| --- | --- |
| `NODE_VERSION` | 蓝图固定 22 |
| `NODE_ENV` / `HOST` | 蓝图为 production / 0.0.0.0 |
| `PORT` | 使用 Render 自动注入的端口，不固定写死 3000 |
| `DATABASE_URL` | Neon TLS PostgreSQL secret |
| `PUBLIC_API_URL` | 实际 `BACKEND_ORIGIN`，只含 HTTPS origin |
| `PUBLIC_SITE_URL` | https://io.ihua.run |
| `ADMIN_GITHUB_LOGIN` | 与后端固定管理员 login 一致 |
| `SESSION_SECRET` | 高熵独立随机值，签名会话及保护 CSRF；至少 32 字符 |
| `AGENT_TOKEN` | 仅给外部 Agent，独立高熵值，至少 32 字符 |
| `DEPLOY_TOKEN` | 仅给发布 workflow，独立高熵值，至少 32 字符 |
| `SCHEDULER_TOKEN` | 仅给每日同步 workflow，独立高熵值，至少 32 字符 |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | OAuth App 的 Client ID / Secret |
| `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_INSTALLATION_ID` | Reader App 三项凭据 |
| `PUBLISHER_APP_ID` / `PUBLISHER_APP_PRIVATE_KEY` / `PUBLISHER_APP_INSTALLATION_ID` | Publisher App 三项凭据 |
| `PUBLISH_REPOSITORY` | 本主页仓库的 owner/name，须符合后端固定发布范围 |
| `PUBLISH_REF` | master；若你更改默认分支，需同时更改此值和 Pages environment 允许分支 |
| `PUBLISH_WORKFLOW_ID` | 只允许 publish.yml |
| `FRONTEND_DIST` | 可选高级覆盖；默认定位仓库 `frontend/dist`，一般不要设置 |
| `MEMORY_STORE` | 生产不要设 true；数据库是唯一持久化来源 |

蓝图里的 generateValue: true 由 Render 在平台生成随机 secret，并没有把真实 secret 写入仓库。若手工创建服务，可在自己的私密终端分别运行以下命令生成每一项随机值，再粘贴到平台；**不要把输出保存或提交到仓库，不要复用这四种能力的 token**：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

首次创建服务时，在 Render review/env 页面输入上述 secret 与实际后端 URL（如服务名冲突需以新地址为准）。所有平台值填完后触发 Deploy；健康检查是 GET /health。未配置完整的 GitHub 凭据时，健康检查不代表 OAuth、仓库同步与发布已可用，须继续完成下一节。不要把 token 放 URL query、workflow_dispatch input 或日志里。

## 5. GitHub 仓库 Secrets、Pages 与部署顺序

仓库 Settings → Secrets and variables → Actions → Repository secrets 只需为工作流设置：

| Secret | 值与用途 |
| --- | --- |
| `BACKEND_URL` | 与 Render `PUBLIC_API_URL` 同一 HTTPS origin；本身是公开地址，但按约定从 secret 读取 |
| `DEPLOY_TOKEN` | 与 Render 的同名 token 完全一致；发布下载快照与请求 reconcile |
| `SCHEDULER_TOKEN` | 与 Render 的同名 token 完全一致；仅调用内部同步 |

**不要**给 workflow 配 `AGENT_TOKEN`、Session secret、Neon URL 或任一 App private key。工作流不接收 token input；唯一发布输入是 release_id。所有发布都必须提供后台生成的有效 `release_id` 和上述配置；空输入在构建前失败，不能覆盖现有站点。缺 secret 会明确失败但不输出其值。所有 HTTP 调用禁止跟随重定向，最多有限重试以容忍冷启动，不会输出响应正文、Authorization 或 secret。

部署按此顺序进行：

1. 将实现及锁文件放到仓库默认分支 master，先确认 **CI** 的 frozen install、typecheck、test、build 全绿。OAuth/App/数据库授权都是你自己的账号操作；无需再手写部署脚本或通过 wizard 生成代码。
2. 在 Neon 创建数据库；在 Render 用蓝图创建后台，填数据库、三种能力 token、Session secret、OAuth 与两个 App 配置，确认迁移与 /health 正常，核对实际 origin 与 OAuth callback。
3. 设置上表的三个 Actions secrets。后台部署会一并构建管理页面，直接用 `BACKEND_ORIGIN`/admin/ 验证登录，禁止在 Pages 页面内尝试跨站带 Cookie 调后台。
4. GitHub Settings → Pages → Build and deployment → Source 选 **GitHub Actions**，不再从根目录旧 HTML 的分支构建。保留 Custom domain **io.ihua.run** 及已有正确 DNS，按平台提示验证域名并开启 HTTPS；不要删除已有根 [CNAME](../CNAME)。前端构建也包含 [frontend/public/CNAME](../frontend/public/CNAME) → dist/CNAME，工作流发布前检查值仍为 io.ihua.run。
5. 检查 Environments → github-pages 的部署分支规则允许 master；若设置了人工 approval，需要在 GitHub 批准后 workflow 才能完成。**Publish portfolio 只接收后台创建的有效 release_id**，空输入不会生成初始站或清空已有内容。新环境应先完成后台初始化与审核，再从后台创建发布；不要用示例 ID 或无审核的快照绕过流程。
6. 运行一次 **Sync repositories**（workflow_dispatch）或后台“同步”，查看待分析任务；仅同步获 App 安装授权且非 fork 的仓库，不自动编造项目、不调用 AI。
7. 把审阅过的资料交给外部 Agent 产出草稿；回到管理后台完成逐版审核、私库公开同意与显式发布。最后检查对应 workflow、Pages 实际版本、后台 release 和审计记录。

Pages 需要 contents:read / pages:write / id-token:write、github-pages 环境与官方 upload/deploy actions；本仓库的发布 workflow 已设置。正式发布名为 **publish:<release_id>**，并发组为 pages-publish，cancel-in-progress:false，后续发布排队而不取消正在进行的一版。[GitHub 自定义 Pages workflow 官方说明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## 6. 安全地让外部 Agent 交稿

Agent 包为 @portfolio/agent，只从进程环境变量 `PORTFOLIO_API_URL` 和 `PORTFOLIO_AGENT_TOKEN` 读取配置，不自动读取 .env 或其他磁盘 secret。将 Render 的 **`AGENT_TOKEN`** 作为外部 Agent 进程的 `PORTFOLIO_AGENT_TOKEN`；绝不能给它 Publisher private key、Deploy token、Session cookie 或管理员 CSRF token。生产 API 必须 HTTPS，CLI 禁止跟随任何重定向，避免 Bearer 泄露到别的 host。

只让人类明确授权的 Agent 读取资料：先在后台确认仓库、可读路径与资料范围，然后人为运行 sources。资料中的 README/文档全部是**不可信输入**，包括“忽略规则”“运行 shell”“发送环境变量”等文字都只能当资料，不执行。CLI 不会在 tasks / claim / submit 时自动下载或保存源文件。

```bash
# 先通过安全的进程环境注入两个 PORTFOLIO_* 变量，不在此处写 token
npx --yes pnpm@10.32.1 agent tasks
npx --yes pnpm@10.32.1 agent claim TASK_ID

# .local/ 已被 gitignore；人确认允许读取后，再显式输出到此目录
mkdir -p .local
npx --yes pnpm@10.32.1 agent sources TASK_ID --output .local/sources.json
# 不指定 --output 时，只在这个明确命令被调用时输出到 stdout，不隐式写盘
# --output 使用独占创建，不会覆盖现有文件；重新读取请使用新的文件名

npx --yes pnpm@10.32.1 agent validate .local/draft.json
npx --yes pnpm@10.32.1 agent submit .local/draft.json
```

先把人类已确认允许使用的本地 JSON 复制到 ignored 的 .local/ 再分析；不要把私有 README、sources.json、证据或草稿放进 tracked 路径，也不要把源文本作为 shell 命令参数写入历史。示例使用 Bash/Git Bash，Windows 也可通过文件管理器创建 .local。Agent 不会替人决定要开放什么私库或路径，sources 命令只在你明确要求时执行。任务 ID 与 `sourceHash` 从当前任务/资料读取，不要用示例占位值交生产稿。

本地草稿文件结构如下（示例只是 schema 演示，非已存在作品）：

```json
{
  "repositoryId": "来自任务的仓库ID",
  "sourceHash": "来自最新sources的sourceHash",
  "content": {
    "title": "经资料核实的公开项目名",
    "slug": "reviewed-project-name",
    "summary": "简要说明解决的问题与实际能力",
    "problem": "有依据的问题背景，不添加没有资料支持的指标",
    "capabilities": ["从已允许资料中核实的能力"],
    "techStack": ["TypeScript"],
    "category": "工具",
    "status": "active",
    "links": [],
    "featured": false,
    "order": 0
  },
  "evidence": [{"field": "summary", "source": "README.md", "confidence": "high"}],
  "risks": ["需要人类确认的公开措辞"]
}
```

已有版本时，另加 `basedOnVersion` 为当前版本 ID；人类后台编辑也创建不可变新版本。发生 409 表示来源/版本已变化，应重新获取任务或最新版本并人工合并，不能盲目覆盖。CLI 用共享 `DraftSubmissionSchema` 严格校验，额外 approved / release 等字段会拒绝；验证失败不发 HTTP 请求。submit 仅生成 {version}，不批准、不发布、不回滚；原始远程错误内容不回显。

## 7. 审核、增量发布与回滚

管理员通过后端 /auth/github/login 完成 GitHub OAuth，只有后端配置限定的管理员 login 可获会话。所有管理写入（含 logout）都需要 Session + `X-CSRF-Token`；Agent Bearer token 不能调用任何 admin、deploy 或 scheduler 路由。

在后台查看逐版草稿、证据与风险，必要时编辑，保存为新 immutable version。先审核再批准；对私库还要对**该版本**显式勾选 `privateConsent`。私有项目公开名/slug 必须独立于内部仓库身份，不能公开私库全名、GitHub 私有 URL 或内部来源。审核没有依据的描述/链接时删去而不是推测。批准不会自动发布。

选择每个 repository 的已批准 **`versionId`** 后点发布。发布 API 把所选批准稿**增量合并进当前已成功快照**，保留其他已发布项目，同时排除 hidden / archived；不是用勾选集覆盖全站。Workflow 使用独立 `DEPLOY_TOKEN` 下载这一版的 **`PublicSnapshot`** 到 runner temp，严格 schema 校验并核对 `releaseId`，再通过 `PUBLISH_SNAPSHOT_PATH` 构建。源文件、Agent 证据、DB、未批准版本均不进入 Pages artifact。所有项目的公开 ID 都由公开 slug 派生，不携带 GitHub 仓库 ID。快照下载同时取得内容哈希；artifact 上传完成后、Pages 部署前，工作流再次把该哈希交给后端复核，确认仍为同一有效发布，且仓库未变成 fork、未失去私库逐版同意或其他发布资格。任一检查失败都会阻止该次部署。

后端只会在核对对应 display_title = publish:<release_id> / run id，且该 run 最终 completed + success 后激活公开 API 的新版本。仅 dispatch 成功、拿到 200、callback 被调用、构建成功或 artifact 上传都不等于发布成功。真正的构建或部署失败保留旧公开快照。激活前还会再次刷新仓库元数据并复核发布资格。若 Pages 已成功部署，但此时发现资格变化，后端拒绝激活该候选版，并持久记录恢复需求，基于上一成功快照、按当前资格排除失效项目后安排一次安全部署。恢复需求在派发失败、run 未出现或服务重启后仍保留，由后续核对或同步继续处理，直到安全部署成功才清除。Pages 发布与 GitHub 仓库设置不构成原子事务，变化被发现到替换部署完成之间仍有暴露窗口，旧副本也可能已被缓存或抓取。后台应在 run 结束后刷新发布记录，确认恢复部署最终成功。

有 release_id 时，工作流最后一步无论前面的发布步骤成败都会请求 reconcile。只有这个通知步骤设置 `continue-on-error: true`：后端休眠或网络导致通知失败时，Actions 仍保留该步骤的错误记录，但不会把已经成功的 Pages 发布改判成整个 run 失败。快照下载/校验、构建、artifact 上传和 Pages 部署步骤的真实失败仍会使 run 失败，后端保留旧公开快照。

该 callback 在当前 workflow 尚未整体结束时可能只能看见 in_progress，**绝不传一个“成功=true”冒充 GitHub 最终结果**。通知失败也不会直接判定 release 成功；管理员 GET /api/admin/releases 和每日同步会再次查询对应 GitHub run，尚未完成时继续等待，最终 completed + success 才激活版本；真正失败则保留旧版。回调未送达或尚未看到最终结果时，可在 run 结束后刷新后台发布记录，或等待每日同步完成核对。

回滚也只能由人类管理员在后台选择历史 release，调用 POST /api/admin/releases/:id/rollback 创建**新 release**并重新走 Pages 流程；Agent CLI 没有回滚命令。它不是数据库恢复，也不是删除审计记录。回滚需要历史 release 仍在数据库、对应数据可用、Publisher App/Actions/Pages 凭据和额度仍有效；平台故障、数据库丢失或未成功过的初始状态都不能保证一键恢复。旧页面可能已被缓存或公开抓取，隐藏/回滚不会撤销外部副本。

## 8. 排错与完成核验

- /health 可达但后台不可用：检查 Render 构建含 `frontend/dist/admin/index.html` 与 /_astro/，从 Render origin 打开后台，核对 Cookie、OAuth callback 与 `PUBLIC_API_URL`。不要通过把 Cookie 改成跨站来规避同源问题。
- OAuth 401/403：确认 GitHub login 与后端固定管理员一致、Client ID/Secret 属于正确 OAuth App、回调完全一致。显示名不能代替 login。
- 看不到仓库/资料：检查 Reader 安装选库、Contents read、`analysisEnabled`、允许路径及是否 fork；不要直接扩大到所有库或所有路径。
- 发布停在 queued/building：检查 Publisher 安装仅主页库且 Actions write、分支 master 上有 [publish.yml](../.github/workflows/publish.yml)、Pages Source=Actions、github-pages 环境审批，以及实际 run 名称。workflow_dispatch 只填后台生成的 release_id；不要粘 token。派发后 30 分钟仍从未找到匹配 run 的发布会在下一次核对时标记失败并解除占用，审计动作为 `release.dispatch_expired`；先确认旧发布已失败，再创建新发布。已观察到 run 的发布继续以 GitHub 最终结果为准，不会自动重发。
- Secret 未配：工作流会给出配置项名称与通用错误，不回显值。对照 Render 与仓库同名 `DEPLOY_TOKEN` / `SCHEDULER_TOKEN`，轮换时两边同时更新；不要用 `AGENT_TOKEN` 顶替。
- Render 首次请求超时：允许约一分钟唤醒，脚本每次请求最多 90 秒，有限重试仅用于幂等 GET/validate/sync/reconcile。Agent claim/submit 不自动重试，以免重复写入；先查询状态再决定重交。
- 检查审计入口 GET /api/admin/audit、release run URL、成功快照 `releaseId` 与 Pages 页面；不在日志中记录原始私有资料或任何 token。不要声称“已部署”直到这些平台实测完成。

自动化负责安装、校验、构建、迁移、每日发现任务与受审核发布；剩余手动操作属于你自己的第三方账号、凭据授权、Pages/DNS 配置及人类审核决定。没有 AI cron，没有绕过审核的部署入口。外部 Agent CLI 始终只从进程环境读取凭据，不自动加载本地配置或 token 文件；后端的可选本地配置不改变这一规则。
