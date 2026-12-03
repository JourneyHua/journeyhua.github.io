# Cactus 预览（本地，未上线）

主题：chrismwilliams/astro-theme-cactus v8.3.0，Astro 7.3.2 + Tailwind v4。内容已换成 Journey 的真实内容（来自 Notion 的 7 个项目 + 两段介绍）。

## 本地构建 / 预览

```sh
cd cactus-preview
npm install
npm run build        # 先跑 prebuild（fetch-notion），再 astro build，再 pagefind 索引
npm run preview      # 或：cd dist && python3 -m http.server 8902
```

构建通过（7 个 HTML 页：首页、关于、项目、posts/notes/tags 空列表页、404）。空 post/note 集合会有警告，属预期（没有文章）。

## 内容映射

- 首页：hero 是 Notion 两段介绍（h1 = 首页介绍，段落 = 公开项目页介绍）+ 社交链接（GitHub JourneyHua、mailto:journeyhua@qq.com）；精选项目 4 个（WinKit、声库、7zipContext、macKit），公开的带 GitHub 链接，私有的无链接、标题旁带「私有」tag pill。
- /projects：只放 3 个公开项目（WinKit、7zipContext、shengku-dist），带 GitHub 链接、技术栈标签、建库日期（取自 GitHub API 的真实 created_at）。
- /about：一句 JourneyHua 简介 + 联系方式。
- 博客、Notes：没有内容。导航里已去掉 Blog、Notes 入口（/posts、/notes 空列表路由还在；RSS 是空的）。

## 改过的文件

- `src/site.config.ts`：url 改 https://io.ihua.run、站名/作者 JourneyHua、介绍换 Notion 首页介绍、lang zh-CN、ogLocale zh_CN、导航改成中文 首页/关于/项目。
- `src/content.config.ts`：新增 `project` 集合（title/description/stack/url?/public/featured/order/publishDate）。
- `src/components/ProjectPreview.astro`（新增）：项目行组件（日期 + 标题链接/私有 tag + 技术栈 + 介绍），仿照主题自带的 PostPreview。
- `src/pages/index.astro`：hero 换 Notion 文案；Posts 一节改成“精选项目”（只取 featured，按 order 排序）；删 Pinned Posts 和 Notes 两节。
- `src/pages/projects.astro`（新增）：只列 public 的 3 个项目。
- `src/pages/about.astro`：占位传记改成一句简介 + 联系方式。
- `src/components/SocialList.astro`：GitHub 链接改 JourneyHua + 新增邮箱，文案“Find me on”改“找到我”。
- `src/components/layout/Footer.astro`：去掉 `🚀 {title} 🌵` 主题标语，剩 `© JourneyHua 年份`。
- `src/components/ThemeToggle.astro`：sr-only 文案改“切换深色模式”；`src/components/layout/Header.astro`：移动端菜单 sr-only 文案改“打开菜单”。
- `scripts/fetch-notion.mjs`（新增）：仿照 navfolio/keel 版，有密钥拉 Notion API、没密钥用已提交的 `src/data/notion-content.json` 兜底；生成 `content/projects/*.md`（精选 ∪ 公开，共 5 篇）+ `src/data/site-content.json` + `public/CNAME`（io.ihua.run）。`package.json` 加 `"prebuild": "node scripts/fetch-notion.mjs"`。
- `scripts/ensure-assets.mjs`（新增）：构建时补齐 GitHub 连接器传不了的二进制文件（两份 Roboto Mono 字体 + 默认 OG 图 public/social-card.png），缺失时从主题上游仓库下载，存在则跳过；`package.json` 的 prebuild 先跑它再跑 fetch-notion。
- 演示内容已删：`content/posts/` 全部、`content/notes/welcome.md`、`content/tags/test.md`；`.git` 已去掉。
- 构建产物 `dist/`、`.astro/`、`node_modules/` 不推分支；二进制文件（字体、social-card.png、截图）不推分支，构建时下载补齐；`pnpm-lock.yaml` / `pnpm-workspace.yaml` 不推（Vercel 用 npm，deploy.yml 写 `npm install`）。

## 仍是占位 / 待确认的

- 主题色是默认的 `--color-accent`（亮模式红调 oklch(55.27% 0.195 19.06)，暗模式绿调），没换；favicon/logo（仙人掌 SVG + webmanifest）是主题默认的。
- 私有项目的 publishDate 是占位 2026-11-10（首页卡片上显示的日期，Notion 里没有这个日期）。
- 搜索是 Pagefind 弹窗，界面文案是英文（pagefind 自带，不好改）。
- /posts、/notes、/tags 空列表路由还在（导航里已隐藏）；RSS 是空的（没有文章）。
- 构建警告：post/note 集合为空的警告，属预期。

## 截图

- `preview-shots/home-desktop.png`（1280x900）
- `preview-shots/home-mobile.png`（390x844）
- `preview-shots/projects-desktop.png`（1280x900）

截图工具：chrome-headless-shell 158（/tmp/shot 下的临时下载，不在仓库里；/tmp 会被系统清理，下次需要重新下载）。

## 如果要换上线上站，还差这些

1. Journey 确认：主题色、favicon/logo 是否换。
2. 通过 GitHub 网页把适配后的 `.github/workflows/deploy.yml` 传到 cactus-preview 分支（API 写 workflows 目录会 403）。
3. 合 master（PR 或直接合；合之前确认线上站备份）。合后 Notion webhook（Cloudflare Worker notion-site-sync）触发的仍是 deploy.yml，流程不变；改 Notion 后约 3 分钟站上自动更新。
4. 决定博客：要不要写文章。没有文章时博客页是空的，建议要么先写一篇，要么正式上线时把 /posts、/notes 路由处理掉。
