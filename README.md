# JourneyHua 个人站

正式站：[io.ihua.run](https://io.ihua.run/)。使用 Astro Cactus 构建并发布到 GitHub Pages；内容在 Notion 的「个人站内容」页维护。

```sh
npm ci
node --test scripts/fetch-notion.test.mjs
npm run build
npm run preview
```

本地未设置 Notion 密钥时使用仓库内的内容快照。正式部署只拉取一次 Notion，缺少正式同步配置会中止部署。文章、项目和图片的发布规则见 [NOTION-PUBLISHING.md](NOTION-PUBLISHING.md)。早期主题选型见 [PREVIEW.md](PREVIEW.md)，不作为当前部署说明。

## 编辑网站导航和项目封面

在 Notion「个人站内容」的「网站导航」下拖动列表项排序；在「项目」库的「封面」列直接上传图片。改动在网站下次构建发布后生效，详细操作见 [Notion 发布规则](NOTION-PUBLISHING.md#导航和项目封面)。
