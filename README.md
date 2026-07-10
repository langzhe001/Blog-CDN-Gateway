# Blog-CDN-Gateway

![Blog-CDN-Gateway](./Blog-CDN.png)

Blog-CDN-Gateway 是一个轻量级 CDN 智能访问网关。访问任意路径时，页面会在浏览器端并发检测多条 CDN 线路，命中首个返回 HTTP 200 的线路后自动跳转，并保留原始 path 与 query 参数。

支持一套部署同时托管多个站点（多域名 / 多路径前缀），每个站点拥有独立的 CDN 线路、标题、Logo 与页脚配置。

## 功能特性

- 多 CDN 线路并发测速
- 命中首个可用线路后自动跳转
- 保留访问路径和查询参数
- 支持 `/ads.txt` 和 `/favicon.ico`
- 支持 Cloudflare Workers / Pages 与 EdgeOne Pages
- 支持通过环境变量覆盖默认配置
- 内置浅色、深色自适应测速页面
- **多站点支持**：一套部署托管多个站点（Host 域名路由 / 路径前缀路由 / 默认站点兜底）
- **多客户端适配**：服务端 UA 检测移动端 / PC 端，首屏直出正确布局，无 FOUC
- **安全加固**：XSS 转义、CSP、nosniff、Referrer-Policy、X-Frame-Options 等安全响应头

## 环境变量

### 单站点配置

未配置 `SITES` 时为单站点模式，行为与原版完全一致。

| 变量名 | 示例 | 说明 |
| --- | --- | --- |
| `URLS` | `https://blog.example.com#主线路,https://cdn.example.com#备用线路` | CDN 测速地址。格式为 `访问地址#显示名称`，多条线路可用逗号、换行或制表符分隔。 |
| `URL` | `https://blog.example.com#主线路` | `URLS` 的兼容别名。若同时配置，优先使用 `URLS`。 |
| `ADS` | `google.com, pub-xxxx, DIRECT, f08c47fec0942fa0` | `/ads.txt` 返回内容。 |
| `ICO` | `https://raw.cmliussss.com/favicon.ico` | 网站图标，同时用于响应 `/favicon.ico`。 |
| `PNG` | `https://raw.cmliussss.com/IMG_0038.png` | 页面中显示的头像或 Logo。 |
| `IMG` | `https://raw.cmliussss.com/keqing1080p.jpg` | 页面背景图。可配置多张，随机展示；留空则使用内置默认背景。 |
| `NAME` | `CMLiussss Blog` | 站点名称，显示在浏览器标题和页面顶部。 |
| `TITLE` | `BlogCDN 智能路由` | 页面主标题。 |
| `BEIAN` | `<a href="https://icp.gov.moe/">萌ICP备...</a>` | 页脚内容，可放备案号、统计代码或项目链接（受信 HTML，不转义）。 |
| `JUMP_DELAY` | `999` | 命中可用线路后等待多久再跳转，单位为毫秒。负数会被钳到 0，非数回落默认值。 |

### 多站点配置

配置 `SITES` 后即启用多站点模式。此时可同时使用 Host 域名路由、路径前缀路由，未命中时回落到默认站点。

| 变量名 | 示例 | 说明 |
| --- | --- | --- |
| `SITES` | 见下方 JSON 示例 | 多站点配置表。键为站点 id，值为该站点的配置对象。JSON 字符串。 |
| `SITES_HOST_MAP` | `{"a.example.com":"siteA","*.example.com":"siteB"}` | Host → 站点 id 映射。支持精确匹配与 `*.example.com` 通配。 |
| `SITES_PATH_MAP` | `{"/site-a":"siteA","/site-b":"siteB"}` | 路径前缀 → 站点 id 映射。最长前缀优先命中。 |
| `SITES_DEFAULT` | `siteA` | 默认站点 id。未配置或指向不存在的 key 时，自动取 `SITES` 第一个键，保证根路径永远可用。 |

#### 路由优先级

1. **路径前缀**：最长匹配优先，命中后剥离前缀再拼到 CDN 跳转 URL。
2. **Host 精确**：`a.example.com` 精确匹配。
3. **Host 通配**：`*.example.com` 匹配任意子域。
4. **默认站点**：`SITES_DEFAULT` 或 `SITES` 首键。

#### 站点级字段回落

每个站点配置对象内未设置的字段会**逐字段独立回落**：站点级 > 全局 env > `DEFAULT_CONFIG`。支持的字段与单站点环境变量同名（`URLS` / `URL` / `ADS` / `ICO` / `PNG` / `IMG` / `NAME` / `TITLE` / `BEIAN` / `JUMP_DELAY`）。

#### SITES 配置示例

```json
{
  "siteA": {
    "URLS": "https://blog.a.com#主线路,https://cdn.a.com#备用",
    "TITLE": "A 博客智能路由",
    "NAME": "Site A",
    "ICO": "https://a.com/favicon.ico",
    "PNG": "https://a.com/logo.png",
    "ADS": "google.com, pub-xxx, DIRECT, f08c47fec0942fa0",
    "BEIAN": "<a href='https://a.com'>A 备案</a>",
    "JUMP_DELAY": 800
  },
  "siteB": {
    "URLS": "https://blog.b.com#主线路",
    "TITLE": "B 博客智能路由",
    "NAME": "Site B"
  }
}
```

部署时把上述 JSON 作为 `SITES` 环境变量的值（压缩成单行字符串即可）。

## 线路配置示例

```text
https://blog.cmliussss.com#Ali CDN,
https://fastly.blog.cmliussss.com#Fastly CDN,
https://vercel.blog.cmliussss.com#Vercel CDN,
https://netlify.blog.cmliussss.com#Netlify CDN
```

跳转目标会自动拼接当前访问路径与查询参数。例如访问：

```text
https://gateway.example.com/posts/hello?from=cdn
```

若命中线路为 `https://fastly.blog.cmliussss.com#Fastly CDN`，最终会跳转到：

```text
https://fastly.blog.cmliussss.com/posts/hello?from=cdn
```

> 多站点路径前缀路由下，前缀会被剥离后再拼接。例如访问 `/site-a/posts/hello` 命中 siteA 的 `https://cdn.a.com`，跳转目标为 `https://cdn.a.com/posts/hello`，不会把 `/site-a` 带到目标 URL。

## 本地调试

```bash
npm install
npm run dev
```

项目入口文件为 `functions/[[path]].js`。本地调试默认使用 `wrangler pages dev .`。

## 部署

### 方式一：GitHub Actions 自动部署（推荐）

仓库内置 `.github/workflows/deploy.yml`，推送 `main` 分支即自动部署到 Cloudflare Pages，也支持手动触发与预览部署。

#### 前置准备

1. 在 Cloudflare 创建一个 Pages 项目，记录项目名（例如 `blog-cdn-gateway`）。
2. 在 Cloudflare 控制台 → My Profile → API Tokens → Create Token，选择 **Edit Cloudflare Workers** 模板（或自定义勾选 `Cloudflare Pages: Edit` 权限），生成 Token。
3. 记录你的 **Account ID**（Cloudflare 控制台右侧栏）。

#### 配置 GitHub Secrets

在 GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret，添加以下三个：

| Secret 名 | 必填 | 说明 |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | 是 | 上一步生成的 API Token。 |
| `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare Account ID。 |
| `CLOUDFLARE_PAGES_PROJECT` | 否 | Pages 项目名。不配置时默认 `blog-cdn-gateway`。 |

#### 触发方式

- **自动部署**：推送到 `main` 分支即触发生产部署。
- **手动部署**：仓库 Actions → Deploy to Cloudflare Pages → Run workflow → 可选 `production=true` 部署到生产、`production=false` 部署到 preview 分支。
- **并发控制**：同一分支的新一次部署会自动取消上一次未完成的部署，避免冲突。

#### 多站点环境变量

`SITES` / `SITES_HOST_MAP` / `SITES_PATH_MAP` / `SITES_DEFAULT` 等**业务环境变量**请在 Cloudflare Pages 控制台 → 项目 → Settings → Environment variables 中配置（生产 / 预览环境分别配置），不要放到 GitHub Secrets 里（GitHub Actions 不需要知道这些业务配置）。

#### 构建过程

workflow 会执行 `node --check functions/[[path]].js` 做语法检查，通过后才部署。本项目是零构建产物（直接部署 `functions/` 与根目录静态资源），因此无需 `npm run build`。

### 方式二：构建 pages.zip 手动网页部署（无需 Cloudflare Token）

如果不方便配置 GitHub Secrets / Cloudflare API Token，可以用这个方式：CI 帮你打包好 `pages.zip`，下载后在 Cloudflare 网页上传部署。

仓库内置 `.github/workflows/build-zip.yml`，触发后会：

1. 语法检查 `functions/[[path]].js`
2. 用 `rsync` 把部署所需文件（排除 `.github` / `.git` / `node_modules`）复制到 `dist/`
3. 打包成 `pages.zip`，并计算 SHA-256
4. 上传为 GitHub Actions Artifact，保留 30 天

#### 触发方式

- **自动**：推送到 `main`（改了 `functions/` / `wrangler.toml` / `package.json` 等才会触发，避免无关改动反复构建）
- **手动**：Actions → Build Pages Zip → Run workflow → 可填一个 tag（如 `v2.0.1`），会附加到 artifact 名字上便于区分版本

#### 手动部署步骤

1. 在 GitHub Actions 运行页右侧 **Artifacts** 区下载 `pages-zip-xxxx`，解压得到 `pages.zip`。
2. 登录 https://dash.cloudflare.com → Workers & Pages → Create application → Pages → **Upload assets**。
3. Project name 填 `blog-cdn-gateway`（首次创建项目；后续部署选已有项目即可）。
4. 上传 `pages.zip`（或拖拽整个解压目录到上传区）→ **Deploy**。
5. 部署成功后，在项目 Settings → Functions → 检查 Functions 路由是否生效（应能识别 `functions/[[path]].js`）。

#### 环境变量说明

> "此项目的环境变量通过 wrangler.toml 管理。仅机密（加密变量）可以通过仪表板管理。"

- **非机密环境变量**（如 `NAME` / `TITLE` / `URLS` / `JUMP_DELAY` 等）建议写入仓库的 [wrangler.toml](./wrangler.toml) `[vars]` 段，随仓库版本管理。
- **机密**（如 CDN 地址中含敏感 token 的线路）请在 Cloudflare Pages 控制台 → Settings → Environment variables → **Encrypt** 配置，不要写进 wrangler.toml。
- 多站点配置 `SITES` 是 JSON 字符串，建议按环境拆分：非机密站点信息写 wrangler.toml，含敏感信息的站点用控制台 secret。

### 方式三：本地命令行部署

```bash
npm run deploy
```

需要在本地配置 `CLOUDFLARE_API_TOKEN` 环境变量，或在执行 `npx wrangler login` 后部署。

### 方式四：EdgeOne Pages

使用仓库内的 `edgeone.json`，函数目录为 `functions`，入口同样是 `functions/[[path]].js`。

## 默认配置

未设置环境变量时，项目会使用 `functions/[[path]].js` 中的 `DEFAULT_CONFIG`。当前默认包含：

- 多条 CDN 测速地址
- 默认 `/ads.txt` 内容
- 默认网站图标与头像
- 内置背景样式
- 默认跳转延迟 `999ms`

## 安全特性

- **XSS 防护**：`siteId` / `NAME` / `TITLE` / `ICO` / `PNG` 等用户可控字段全部 HTML 转义后再插值；`BEIAN` 作为受信 HTML 保留（备案号链接）。
- **安全响应头**：HTML 响应附带 `X-Content-Type-Options: nosniff`、`Referrer-Policy`、`X-Frame-Options: SAMEORIGIN`、`Content-Security-Policy`、`Cache-Control: no-store`。
- **favicon 兜底**：`/favicon.ico` 请求上游 3s 超时，失败返回 204 No Content，避免上游故障透传 5xx。
- **配置健壮性**：`JUMP_DELAY` 负数钳到 0、NaN 回落默认；Host 头自动去端口；`SITES_DEFAULT` 指向不存在 key 时回退到 `SITES` 首键；`SITES` 非法 JSON 时退化为单站点模式。

## 多客户端适配

- **服务端 UA 检测**：根据 `User-Agent` 在 `<html>` 上直出 `is-mobile` / `is-desktop` 类，首屏即为正确布局，无 FOUC 闪烁。
- **移动端 CSS**：紧凑布局、单列线路列表、`env(safe-area-inset-*)` 安全区适配、`-webkit-tap-highlight-color` 触摸优化。
- **前端兜底**：`matchMedia('(pointer: coarse)')` + 视口宽度修正服务端 UA 误判（平板、UA spoofing）。
- **viewport**：`viewport-fit=cover` 全屏适配刘海屏 / 全面屏。
- 平板（iPad 等）归类为桌面端，使用 PC 布局。

## 致谢

感谢 CMLiussss 与开源社区的创意和实现。
