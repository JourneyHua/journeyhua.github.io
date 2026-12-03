# JourneyHua 个人站

正式站：[io.ihua.run](https://io.ihua.run/)。使用 Astro Cactus 构建并发布到 GitHub Pages；内容在 Notion 的「个人站内容」页维护。

```sh
npm ci
node --test scripts/fetch-notion.test.mjs
npm run build
npm run preview
```

本地未设置 Notion 密钥时使用仓库内的内容快照。正式部署只拉取一次 Notion，缺少正式同步配置会中止部署。文章、项目和图片的发布规则见 [NOTION-PUBLISHING.md](NOTION-PUBLISHING.md)。早期主题选型见 [PREVIEW.md](PREVIEW.md)，不作为当前部署说明。

## 调整网站导航

在 GitHub 上编辑 [src/data/navigation.json](src/data/navigation.json)，把想靠前的菜单项整块移到前面。数组从上到下对应桌面导航、手机菜单和页脚的顺序。只调整顺序时不用改 `path`；改动提交到 `master` 后会自动部署。
