# Muse 网页操作交接

目标是把已完成的项目作品集部署到 `io.ihua.run`，打通后台登录、数据库和仓库同步，首次只展示空作品集。项目内容留给用户逐版审核后发布。

**Muse 只需要浏览器。** 本地代码、提交和上传已由代码侧处理；不需要访问用户电脑、下载仓库、运行终端、编辑本地文件或执行 Agent CLI。进度和阻塞项直接记在交接对话，换会话先读该记录；缺登录或验证码时列出具体页面和缺少什么，并继续独立步骤。

## 1. 已确定的选择

- Neon Free PostgreSQL + Render Free Web Service + GitHub Pages；接受休眠，付费预算为零。
- GitHub 账号 login 是 **JourneyHua**；公开显示名是 Journey_Hua。
- 公共域名保留 **io.ihua.run**；后台使用 Render 实际分配的 HTTPS origin。
- 初次部署不批准任何项目，Reader App 先仅选择公开、非 fork 仓库；私库和额外资料路径由用户以后逐项授权。

## 2. 在线资料与操作范围

- [代码分支](https://github.com/JourneyHua/journeyhua.github.io/tree/portfolio-refactor)
- [完整部署说明和环境变量表](https://github.com/JourneyHua/journeyhua.github.io/blob/portfolio-refactor/docs/deployment.md)
- [内容与隐私边界](https://github.com/JourneyHua/journeyhua.github.io/blob/portfolio-refactor/docs/content-policy.md)
- [Render Blueprint](https://github.com/JourneyHua/journeyhua.github.io/blob/portfolio-refactor/render.yaml)
- [首次发布工作流](https://github.com/JourneyHua/journeyhua.github.io/blob/portfolio-refactor/.github/workflows/publish.yml)
- [分支对比与 PR 入口](https://github.com/JourneyHua/journeyhua.github.io/compare/master...portfolio-refactor)

允许在上述账号的 GitHub、Neon、Render 网页内配置本项目所需资源、凭据和部署；只调整本站相关设置，保留正确 DNS。源码、测试、CI、锁文件由代码侧维护，发现代码问题应提供页面、报错和文件位置。四种 secret 独立生成，仅放平台私密字段；不复制到聊天、截图、PR 或仓库文件。

## 3. 当前状态与先行检查

2026-12-02 已完成实现提交 `a1038894117aa6643e28f49f0e4a76500c9c9402`，本分支还包含本交接文档。代码已覆盖前台、后台、受限 Agent CLI、数据库迁移和 Actions；没有创建云服务或配置真实凭据。

本地验证：工作区检查通过，50 个测试通过，1 个可选数据库测试在默认检查中跳过；临时真实 PostgreSQL 的迁移、重启持久化测试另行通过；工作流测试 8 个通过。浏览器已验证审核、授权、发布及移动端布局。云端 CI 状态以 PR Checks 为准。

上传前核实 Pages 仍是 **Deploy from a branch → master → /(root)**。实现移除了旧根首页，因此代码先传到独立分支，保留现有站点。**合并前先把 Pages Source 切换到 GitHub Actions**；不要先合并再让旧的根目录构建抢先发布。

开工先打开分支及 PR，确认提交和 CI；在交接对话记录实际 Pages、账号与资源状态。

## 4. 按顺序在网页完成

1. **准备合并。** PR Checks 通过后，打开仓库 Settings → Pages，将 Source 改为 GitHub Actions，保留 Custom domain；检查 Environments → github-pages 允许 master。再将草稿 PR 标记为可合并并合并到 master，确认 master 的 CI 通过。不要删除工作分支，保留这些交接链接。
2. **数据库与后端。** 在 Neon 创建 Free PostgreSQL；在 Render 通过仓库根 Blueprint 创建单个 Free Node Web Service。按环境变量表配置 TLS 数据库连接、实际后台 origin、OAuth 和两个 App。首次资源创建需要先取得后端地址时，可先创建服务再补齐配置并重新部署；配置未齐时的构建或登录失败不能算上线。
3. **登录与两个 GitHub App。** OAuth Homepage 为 https://io.ihua.run，callback 精确为“实际后台 origin/auth/github/callback”。Reader 仅 Metadata read、Contents read，安装到选定的公开非 fork 仓库；Publisher 仅 Metadata read、Actions write，只安装到 JourneyHua/journeyhua.github.io。它们的 App ID、Installation ID、私钥分别配置，不能混用。私钥若以下载文件提供，由用户在本机直接填入 Render 私密字段；Muse 不读取该文件，也不要求在聊天上传。
4. **平台变量。** Render 的 PUBLIC_API_URL 为实际后端 HTTPS origin，PUBLIC_SITE_URL 为 https://io.ihua.run，ADMIN_GITHUB_LOGIN 为 JourneyHua。SESSION_SECRET、AGENT_TOKEN、DEPLOY_TOKEN、SCHEDULER_TOKEN 四个值独立且至少 32 字符，使用平台生成值。其余键名逐项对照部署说明；生产不启用 MEMORY_STORE。确认启动日志中迁移成功，/health 正常，且后台静态页可打开。
5. **工作流凭据。** 仓库 Settings → Secrets and variables → Actions 仅设置 BACKEND_URL、DEPLOY_TOKEN、SCHEDULER_TOKEN，和 Render 对应值一致。这里不存数据库连接、App 私钥、Session secret 或 Agent token。
6. **首次空站发布。** 在 master 的 Actions 手动运行 Publish portfolio，首次 release_id 留空。确认 Pages 部署成功、io.ihua.run 可访问，检查正确 DNS 和 HTTPS。不要填示例 release ID 或 token，不重复用空 release_id 覆盖未来已发布的项目。
7. **后台与同步。** 从实际后端 origin 的 /admin/ 登录，确认 GitHub login 为 JourneyHua；运行一次后台同步或 Sync repositories 工作流。核对非 fork 仓库形成待处理任务，而公开站仍为零项目。后续本地 Agent 环境配置及 CLI 运行交回代码侧，Muse 不需要执行。

## 5. 检查与故障处理

- 通过 GitHub Actions 网页查看 CI、Publish portfolio、Sync repositories 的实际结果和运行链接，不能以“已点击”代替成功。
- 从公开网页核验首页、管理入口、390px 左右移动端布局及旧地址 /post/about/、/archives/、/tags/、/atom.xml 返回 404。没有网络面板权限时说明 HTTP 状态未独立核验。
- 未登录时打开后台应要求登录；登录后应能读取项目和任务。不要给 Agent 授予管理员权限来做验证。
- /health 正常不代表登录、同步或发布正常；Render 冷启动可等待约一分钟，检查平台状态后重试，避免反复创建资源。
- 同一步连续失败三次，记录脱敏错误，切换独立步骤；不启用付费方案，不删数据，不扩权或修改源码来绕过失败。最多 20 轮，仍受阻则交付具体阻塞项。

## 6. 完成条件与交回内容

1. 给出 PR、master CI、Pages run、线上首页、实际后台 origin 的链接；数据库迁移、OAuth 登录、同步任务均经网页实测。
2. 公开项目数保持 0，fork 未进入任务，凭据只存在平台私密配置；明确分别列出“已完成”“受阻”“需要代码侧执行”，没有阻塞就写“无”。未取得账号或平台权限时如实报告，不声称已上线。
