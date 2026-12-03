# 密码保护文章

主站仍然是 GitHub Pages。带密码的文章不抓取正文，原地址只保留一个入口；入口打开独立 Cloudflare Worker。只有正确密码才让服务端从 Notion 读取正文，响应不缓存。没有登录 Cookie，刷新或重新打开时可能要再次输入密码。公开博客列表、RSS、搜索、标签和 sitemap 不收录密码文章。

## 准备接入

1. 在 Notion 创建专用的**内部只读连接**，不要启用更新/插入内容或读取用户信息。只把「文章」数据库共享给它。保留现有「个人站构建」连接不变。
2. 在 Worker 的 Variables and Secrets 中设置 `NOTION_READER_TOKEN`（Secret）以及 `NOTION_ARTICLES_SOURCE_ID`（文章**数据源** ID，不是数据库 ID）。不要把凭据发到聊天或写入源码。
3. 在 Notion 使用一篇没有公开过的测试文章，填唯一的小写英文 slug、类型「文章」、状态「已发布」、至少 12 字符且不重复使用的密码。先在测试 Worker 验证匿名和错误密码看不到标题或正文，正确密码可读，再合并站点代码并构建，核对旧地址只提供入口、搜索和 RSS 不含测试文章。
4. 支持常见正文、标题、引用、列表、代码和直接上传的小图（PNG/JPEG/WebP，单张 1 MiB，整页最多 6 张、4 MiB）。图片只在验证后内嵌，不输出 Notion 临时下载链接。外链图片、附件、视频和复杂区块不显示。不要用此功能分发高敏感材料；已在旧版站点、Git 历史或第三方缓存公开的副本不会被追回。

本地测试：`node --test tools/private-posts/worker.test.mjs scripts/fetch-notion.test.mjs`。
