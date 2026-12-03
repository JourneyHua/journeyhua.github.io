# Notion 发布规则

站点源码位于 `master`，正式站是 <https://io.ihua.run/>。`PREVIEW.md` 是 Cactus 初期预览的历史记录，不能作为现在的部署说明。

## 项目和文章

- 项目 `已发布`：列在公开项目页；勾选 `精选` 后也显示在首页。只为这个状态生成仓库链接。
- 项目 `公开展示`：允许任何访客看到项目名、摘要与技术栈，但不输出仓库链接。另勾 `精选` 才出现在首页；不要填入不宜公开的信息。
- 项目 `草稿`、`隐藏`：不会生成网站内容，也不会写入公开的项目快照。若希望保留原来的声库和 macKit 首页卡片，须先在 Notion 的项目状态中新增并明确选用 `公开展示`；不要改为 `已发布`。请勿将从网页下线理解为从 Git 历史中擦除旧内容。
- 文章只有明确选为 `类型=文章` 且 `状态=已发布` 才生成。静态站不会按 Notion 的密码做访问控制；已发布文章若设置密码，会阻止构建发布。
- 给文章和项目各自使用唯一、稳定的英文 slug。改 slug 会改变网址；同步生成的文章会通过 `content/posts/.generated.json` 清除旧路径。

## 同步与本地验证

现有 GitHub Pages 工作流使用 `NOTION_API_KEY`、`NOTION_PAGE_ID` 和 `NOTION_DATABASE_ID` 拉取数据。三项必须同时设置。全部留空时，本地构建使用已提交的项目与文章快照。

脚本默认从内容页找到唯一的「文章」子数据库。要允许改名，可在执行同步的环境配置 `NOTION_ARTICLES_DATABASE_ID`；使用数据库 ID（现有 API 版本），不是 data source ID。正式 GitHub Actions 可配置同名的可选仓库 Secret；工作流会将其传给 Build from Notion 步骤。不要把 Notion 密钥提交到 GitHub。

```sh
node --test scripts/fetch-notion.test.mjs
npm ci
npm run build
```

查看构建日志中的「发布清单」，确认项目和文章 slug 匹配预期，再检查首页、项目页和文章正文。

## 文章图片

在 Notion 直接上传 PNG、JPEG、GIF、WebP 或 AVIF 后，正式同步会将图片下载到 `/notion-media/`，文章只引用站内地址，不保存 Notion 临时链接。图片名按内容固定；原图更改时链接也会更新。图片下载失败、类型不符或超过单张 12 MiB 时，本次发布停止。外链图仍是外链。只同步已发布文章；文章撤下后，本次构建不再打包它独有的旧图片。无密钥构建只保留本机已有的图片快照。
