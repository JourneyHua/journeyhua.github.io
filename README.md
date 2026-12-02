# Journey 的个人站（Astro 极简版，本地预览骨架）

极简干净风的静态站：默认不发 JS。部署目标是 GitHub Pages，域名 `io.ihua.run`。

## 页面

- `/` 首页：一句话介绍 + 精选项目卡片（公开、非公开混着放）
- `/projects/` 公开项目页：WinKit、7zipContext、shengku-dist（数据在 `src/data/public-projects.ts`）
- 非公开项目（声库 music-library、片造物、小格游、macKit）：数据在 `src/data/private-projects.ts`，卡片只放介绍和技术栈，不给代码链接

## 关键文件，别删

- `public/CNAME`：内容必须是 `io.ihua.run`。Astro 构建会把 `public/` 原样拷进 `dist/`，部署后 GitHub Pages 靠它认自定义域名。
- `.github/workflows/deploy.yml`：构建后会校验 `dist/CNAME` 存在且内容为 `io.ihua.run`，不满足直接失败、不部署。

## 本地命令

```sh
npm install   # 安装依赖
npm run dev   # 本地开发，http://localhost:4321
npm run build # 构建到 dist/
npm run preview # 本地预览构建产物
```

## 还没做的事

- 评论、搜索等互动功能还没接（以后要加可走 Giscus / Pagefind 这类纯前端方案）。
- 项目卡片目前是手写数据；以后想自动同步 GitHub 仓库列表，可以在构建时调 GitHub API。
