# Journey_Hua 的项目集

这是一个以静态发布为前台、独立审核 API 为后台的中文项目作品集。项目不会因仓库被发现而自动公开：你在后台审核 Agent 草稿、编辑并明确批准后，发布流程才会生成公开页面。初始公开快照为空，不含预填充项目。

## 工作区

- `frontend/` — Astro 静态首页、项目详情、旧地址 404 和管理界面。
- `backend/` — Fastify API、GitHub 登录与仓库同步、审核状态、PostgreSQL 持久化、发布协调。
- `packages/shared/` — API、草稿与公开快照共享契约。
- `packages/agent/` — 在你自己的环境中手动运行的 CLI；只读取授权资料并提交草稿，不能批准或发布。
- `.github/workflows/` — 检查、定时同步与 Pages 发布工作流。

当前站点域名保持 `https://io.ihua.run`。首次部署需要你配置 GitHub OAuth、仓库读取 App、单独的主页发布 App、Render/Neon 和 Actions secrets；仓库不包含这些服务的凭据，也不会在本地直接创建云端资源。详细配置见 [部署指南](docs/deployment.md) 与 [内容和隐私规则](docs/content-policy.md)。

## 本地开发

需要 Node.js 22.12+ 和 pnpm 10.32.1。

```sh
pnpm install
pnpm check
```

前端开发服务器：

```sh
pnpm dev
```

如需本地 API，可在 `backend/.env` 配置 `MEMORY_STORE=true`、长度至少 32 的独立 `SESSION_SECRET`、`AGENT_TOKEN`、`DEPLOY_TOKEN` 与 `SCHEDULER_TOKEN`，再启动：

```sh
pnpm dev:backend
```

本地内存存储只用于开发和自动化测试；生产环境必须使用 PostgreSQL。没有 GitHub OAuth、GitHub Apps 与发布凭据时，相关操作会显示配置未就绪，不会假装成功。不要把 `.env` 或令牌提交到 Git。

## Agent 草稿

将已审阅的结构化草稿写入 JSON 文件，再从本地执行：

```sh
# 先通过安全的进程环境或凭据管理器设置 PORTFOLIO_API_URL 与 PORTFOLIO_AGENT_TOKEN
pnpm agent tasks
pnpm agent claim <task-id>
pnpm agent sources <task-id> --output .local/sources.json
pnpm agent validate .local/draft.json
pnpm agent submit .local/draft.json
```

网络命令均须设置 `PORTFOLIO_API_URL` 与 `PORTFOLIO_AGENT_TOKEN`；CLI 不会自动从 `.env` 或磁盘读取凭据。你现有环境中的 Agent 根据明确领取任务后取得的受限资料生成 JSON 草稿，CLI 只负责校验和提交，不运行任何模型。Agent 结果始终需要人工审核；CLI 不提供批准或发布命令。

## 安全原则

Fork 仓库会在读取 README 或其他内容前被排除。私有项目默认只进入草稿；每个私有草稿版本必须单独获得明确公开同意，公开名称与链接不能暴露内部仓库身份。详情见 [内容和隐私规则](docs/content-policy.md)。
