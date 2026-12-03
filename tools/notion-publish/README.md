# Notion 网站发布触发器（待接入，不修改正式站）

这套可选服务仅触发现有的 GitHub Pages 工作流，不提供网站页面、不改域名、不读取 Notion 正文。GitHub Actions 仍负责检查发布状态、构建并上传。外部接收器独立部署到 Cloudflare Workers，默认仅记录测试结果，不会触发正式构建。

## 本地验证

在站点仓库执行 `node --test tools/notion-publish/worker.test.mjs`。共用队列会合并 Notion 的连续编辑（默认等待约 90 秒，持续编辑最多等约 4 分钟，不计 Notion 自身的事件投递或 Actions 排队）。手动发布可以提前执行，但连续发布之间至少间隔 45 秒。两条入口默认不会产生生产发布。

## 接一次后的编辑流程

- 自动：只接受已验签、属于「个人站内容」或项目库/文章库的变更；更新后排队发布。别把未完成稿件标为已发布。导航没有独立草稿状态，整理到一半也可能发布，建议短时间内改完或暂时停用自动订阅。
- 手动：在 Notion「个人站内容」点「发布网站」。按钮仅负责发信号，不传送页面内容。Notion 的「发送 Webhook」按钮需要付费方案。没有这项功能时，保留 GitHub 原来的 Run workflow 入口。

## 接入（管理员）

1. 登录自己的 Cloudflare。进入本目录，使用 Wrangler 部署 `wrangler.jsonc`，保留默认 `PUBLISH_ENABLED=false`，并使用账户已有的 Workers 免费套餐。无需迁移 DNS、绑定自定义域名或购买服务。
2. 通过 Worker Secrets 分别设置足够随机、互不相同的 `NOTION_HOOK_PATH`、`OPERATOR_TOKEN`、`BUTTON_TOKEN`（32–128 位 URL 安全字符）。将 `NOTION_SCOPE_IDS` 设置为站点根页、两个数据库和两个数据源的 ID，用逗号分隔，不提交到源码。
3. 在原本已授权读取网站内容的 Notion 集成上添加订阅，地址为 Worker 的 `/notion/<NOTION_HOOK_PATH>`。订阅页面创建、正文/属性修改、删除/恢复、移动和数据库内容变更。用 `Authorization: Bearer <OPERATOR_TOKEN>` 私下请求 `GET /setup` 取得一次性验证令牌（有效 15 分钟），用于在 Notion 确认订阅，并保存为 Worker Secret `NOTION_VERIFICATION_TOKEN`；设好后 `/setup` 关闭。不要在聊天、日志、链接预览或仓库里放密钥。可以另外将订阅 ID 设为 `NOTION_SUBSCRIPTION_ID`。
4. 如果 Notion 支持发送 Webhook，在原页面添加「发布网站」按钮，动作 POST 到 Worker 的 `/publish`，加请求头 `Authorization: Bearer <BUTTON_TOKEN>`。按钮不使用 GitHub 凭据。分别改一个无害字段、点击按钮，看授权的 `GET /status` 是否出现 `lastResult: preview`；此时不会上线。
5. 真正准备开始自动发布时，由 GitHub 仓库管理员配置只授权该仓库、仅 Actions 写权限的短期细粒度令牌，存为 `GITHUB_DISPATCH_TOKEN`。使用 `wrangler deploy --var PUBLISH_ENABLED:true` 启用触发，再分别进行实测并查看 GitHub Actions。代码固定只能发起本仓库的 `deploy.yml`、`master` 调度。令牌是仓库 Actions 权限而不是单个 workflow 权限，务必专用并定期更新。
6. 想停用：重新部署默认预览模式（`PUBLISH_ENABLED=false`），或停用 Notion 订阅/按钮。GitHub 原有发布方式始终保留。

参考：[Notion 集成 Webhook](https://developers.notion.com/reference/webhooks)、[Notion 按钮 Webhook](https://www.notion.com/help/webhook-actions)、[GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)。
