const DEFAULT_CONFIG = {
	// CDN 测速地址，格式为 "访问地址#显示名称"。
	URLS: [
		'https://blog.cmliussss.com#Ali CDN',
		'https://fastly.blog.cmliussss.com#Fastly CDN',
		'https://vercel.blog.cmliussss.com#Vercel CDN',
		'https://netlify.blog.cmliussss.com#Netlify CDN'
	],
	// /ads.txt 返回内容。
	ADS: 'google.com, pub-9350003957494520, DIRECT, f08c47fec0942fa0',
	// 网站图标，同时用于响应 /favicon.ico。
	ICO: 'https://raw.cmliussss.com/favicon.ico',
	// 页面中间显示的头像或 Logo。
	PNG: 'https://raw.cmliussss.com/IMG_0038.png',
	// 背景图片，填写多张时会随机展示一张；留空则使用内置默认背景。
	IMG: [
		//'https://raw.cmliussss.com/keqing1080p.jpg'
	],
	// 命中首个返回 200 的线路后，等待多少毫秒再跳转。
	JUMP_DELAY: 999,
	// 页脚内容，可以写备案号、统计代码或项目链接。
	BEIAN: `由 <a href="https://github.com/cmliu/Blog-CDN-Gateway" target="_blank" rel="noopener noreferrer">Blog-CDN-Gateway</a> 强力驱动`,
	// 页面主标题。
	TITLE: 'BlogCDN 智能路由',
	// 浏览器标题栏中显示的站点名称。
	NAME: 'CMLiussss Blog'
};

export async function onRequest(context) {
	return handleRequest(context.request, context.env || {});
}

export default {
	async fetch(request, env = {}) {
		return handleRequest(request, env || {});
	}
};

// HTML 文本转义：用于 siteId / siteName / title 等用户可控字段，防止通过 SITES 配置注入 HTML/JS。
// BEIAN 字段本身是受信 HTML（备案号链接），不转义。
function escapeHtml(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

// 规范化 Host：去除端口、转小写。Cloudflare Workers 的 host header 可能含 :443 / :80。
function normalizeHost(host) {
	if (!host) return '';
	const lower = String(host).toLowerCase();
	const idx = lower.lastIndexOf(':');
	// 仅当冒号后是数字端口时才剥离，避免 IPv6 误伤（IPv6 在 host header 里会被 [] 包裹）
	if (idx > 0 && /^\d+$/.test(lower.slice(idx + 1))) {
		return lower.slice(0, idx);
	}
	return lower;
}

// favicon fetch 兜底：3s 超时 + 非 200 时返回 204 No Content，避免上游故障透传给客户端。
async function fetchFavicon(iconUrl) {
	try {
		const controller = new AbortController();
		const timeoutId = setTimeout(() => controller.abort(), 3000);
		const res = await fetch(iconUrl, {
			signal: controller.signal,
			redirect: 'follow'
		});
		clearTimeout(timeoutId);
		if (res.ok) {
			return new Response(res.body, {
				status: res.status,
				headers: {
					'content-type': res.headers.get('content-type') || 'image/x-icon',
					'cache-control': 'public, max-age=86400'
				}
			});
		}
	} catch (e) {
		// 超时或网络错误，落到下方空响应
	}
	return new Response(null, { status: 204, headers: { 'cache-control': 'public, max-age=300' } });
}

// 构建安全响应头：nosniff、Referrer-Policy、基础 CSP、可选 Cache-Control。
// CSP 允许内联样式与脚本（页面是服务端渲染的单文件），允许同源 favicon 与配置的图片/字体源。
function buildHeaders(extra = {}) {
	const headers = {
		'content-type': 'text/html;charset=UTF-8',
		'x-content-type-options': 'nosniff',
		'referrer-policy': 'strict-origin-when-cross-origin',
		'x-frame-options': 'SAMEORIGIN',
		// 允许内联样式/脚本（页面是 SSR 单文件）、允许同源资源与 https 图片/字体源
		'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; img-src https: data:; connect-src https:; base-uri 'self'; frame-ancestors 'self'",
		...extra
	};
	return headers;
}

async function handleRequest(request, env = {}) {
	const url = new URL(request.url);
	const path = url.pathname;
	const params = url.search;

	// 多站点路由：解析 SITES / SITES_HOST_MAP / SITES_PATH_MAP / SITES_DEFAULT。
	// 未配置 SITES 时 sitesConfig.sites 为空对象，resolveSite 返回 null，流程退化为单站点模式（完全向后兼容）。
	// 解析结果按 env 对象引用缓存，避免同一请求/同一部署实例重复 JSON.parse。
	const sitesConfig = loadSitesConfig(env);
	const route = resolveSite(request, sitesConfig);

	if (route) {
		const siteConfig = resolveSiteConfig(route.siteId, env, sitesConfig);
		// 命中路径前缀路由时，需要剥离前缀后再拼到 CDN 跳转 URL，避免 /site-a/posts/hello 被原样转发导致 404。
		const localPath = route.prefix ? stripPrefix(path, route.prefix) : path;
		const lowerPath = localPath.toLowerCase();

		if (lowerPath === '/ads.txt') {
			return new Response(siteConfig.ADS, {
				headers: {
					'content-type': 'text/plain;charset=UTF-8',
					'cache-control': 'public, max-age=3600',
					'x-content-type-options': 'nosniff'
				}
			});
		}

		if (lowerPath === '/favicon.ico') {
			return fetchFavicon(siteConfig.ICO);
		}

		const urls = toList(siteConfig.URLS);
		const images = toList(siteConfig.IMG);
		const img = images.length > 0
			? images[Math.floor(Math.random() * images.length)]
			: '';

		const html = generateHtml(
			urls,
			img,
			siteConfig.ICO,
			siteConfig.PNG,
			siteConfig.BEIAN,
			siteConfig.TITLE,
			siteConfig.NAME,
			siteConfig.JUMP_DELAY,
			localPath,
			params,
			route.siteId,
			request
		);

		return new Response(html, {
			headers: buildHeaders({ 'cache-control': 'no-store' })
		});
	}

	// 单站点模式（原逻辑，向后兼容）。
	const config = resolveConfig(env);

	if (path.toLowerCase() === '/ads.txt') {
		return new Response(config.ADS, {
			headers: {
				'content-type': 'text/plain;charset=UTF-8',
				'cache-control': 'public, max-age=3600',
				'x-content-type-options': 'nosniff'
			}
		});
	}

	if (path.toLowerCase() === '/favicon.ico') {
		return fetchFavicon(config.ICO);
	}

	const urls = toList(config.URLS);
	const images = toList(config.IMG);
	const img = images.length > 0
		? images[Math.floor(Math.random() * images.length)]
		: '';

	const html = generateHtml(
		urls,
		img,
		config.ICO,
		config.PNG,
		config.BEIAN,
		config.TITLE,
		config.NAME,
		config.JUMP_DELAY,
		path,
		params,
		'',
		request
	);

	return new Response(html, {
		headers: buildHeaders({ 'cache-control': 'no-store' })
	});
}

// 解析多站点配置：SITES（站点表）、SITES_HOST_MAP（Host→站点，支持 *.example.com 通配）、
// SITES_PATH_MAP（路径前缀→站点）、SITES_DEFAULT（兜底站点，缺省取 SITES 第一个键）。
// 任一 JSON 解析失败均静默回落为空，最终由 resolveSite 退化为单站点模式。
// 解析结果按 env 对象引用缓存（WeakMap），避免同一部署实例的每个请求都重复 JSON.parse 4 个变量。
const SITES_CONFIG_CACHE = new WeakMap();

function loadSitesConfig(env = {}) {
	if (!env || typeof env !== 'object') {
		return { sites: {}, hostMap: {}, pathMap: {}, defaultSite: '' };
	}
	const cached = SITES_CONFIG_CACHE.get(env);
	if (cached) return cached;

	const result = {
		sites: parseJsonObject(env, 'SITES'),
		hostMap: parseJsonObject(env, 'SITES_HOST_MAP'),
		pathMap: parseJsonObject(env, 'SITES_PATH_MAP'),
		defaultSite: String(getConfigValue(env, 'SITES_DEFAULT', '') || '').trim()
	};
	SITES_CONFIG_CACHE.set(env, result);
	return result;
}

function parseJsonObject(env, key) {
	const raw = getConfigValue(env, key, null);
	if (!raw) return {};
	try {
		const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed;
		}
	} catch (e) {
		// 静默忽略非法 JSON，由调用方回落到单站点模式。
	}
	return {};
}

// 按优先级匹配站点 id：路径前缀（最长匹配）> Host 精确 > Host 通配 > 默认站点。
// 未配置 SITES 时返回 null，触发单站点兼容分支。
function resolveSite(request, sitesConfig) {
	const { sites, hostMap, pathMap, defaultSite } = sitesConfig;
	if (Object.keys(sites).length === 0) return null;

	const url = new URL(request.url);
	const path = url.pathname;

	// 1. 路径前缀（最长匹配优先）
	const matchedPrefix = Object.keys(pathMap)
		.filter(prefix => path === prefix || path.startsWith(prefix + '/'))
		.sort((a, b) => b.length - a.length)[0];
	if (matchedPrefix) {
		const siteId = pathMap[matchedPrefix];
		if (siteIsValid(siteId, sites, defaultSite)) {
			return { siteId, prefix: matchedPrefix };
		}
	}

	// 2. Host（精确 → 通配），用 normalizeHost 去端口
	const host = normalizeHost(request.headers.get('host') || url.host || '');
	if (host) {
		if (hostMap[host] && siteIsValid(hostMap[host], sites, defaultSite)) {
			return { siteId: hostMap[host], prefix: '' };
		}
		const parts = host.split('.');
		for (let i = 1; i < parts.length; i++) {
			const wildcard = '*.' + parts.slice(i).join('.');
			if (hostMap[wildcard] && siteIsValid(hostMap[wildcard], sites, defaultSite)) {
				return { siteId: hostMap[wildcard], prefix: '' };
			}
		}
	}

	// 3. 默认站点（强制开启：未配置 SITES_DEFAULT 时取 SITES 第一个键）。
	// 若 SITES_DEFAULT 指向不存在的 key，回退到 SITES 首键，避免配置错误导致整站不可用。
	const explicitDefault = defaultSite && sites[defaultSite] ? defaultSite : '';
	const fallbackSiteId = explicitDefault || Object.keys(sites)[0] || '';
	if (fallbackSiteId && sites[fallbackSiteId]) {
		return { siteId: fallbackSiteId, prefix: '' };
	}

	// 4. 连默认站点都没有，退化为单站点模式
	return null;
}

function siteIsValid(siteId, sites, defaultSite) {
	return Boolean(sites[siteId] || siteId === defaultSite);
}

// 剥离路径前缀：/site-a/posts/hello + /site-a → /posts/hello；/site-a + /site-a → /。
function stripPrefix(path, prefix) {
	if (path === prefix) return '/';
	if (path.startsWith(prefix + '/')) {
		const rest = path.slice(prefix.length);
		return rest === '' ? '/' : rest;
	}
	return path;
}

// 站点级配置：逐字段回落 站点级 > 全局 env > DEFAULT_CONFIG。
function resolveSiteConfig(siteId, env = {}, sitesConfig) {
	const siteOverride = sitesConfig.sites[siteId] || {};
	const globalConfig = resolveConfig(env);

	return {
		URLS: getSiteValue(siteOverride, env, ['URLS', 'URL'], globalConfig.URLS),
		ADS: getSiteValue(siteOverride, env, 'ADS', globalConfig.ADS),
		ICO: getSiteValue(siteOverride, env, 'ICO', globalConfig.ICO),
		PNG: getSiteValue(siteOverride, env, 'PNG', globalConfig.PNG),
		IMG: getSiteValue(siteOverride, env, 'IMG', globalConfig.IMG),
		BEIAN: getSiteValue(siteOverride, env, 'BEIAN', globalConfig.BEIAN),
		TITLE: getSiteValue(siteOverride, env, 'TITLE', globalConfig.TITLE),
		NAME: getSiteValue(siteOverride, env, 'NAME', globalConfig.NAME),
		JUMP_DELAY: resolveJumpDelay(siteOverride, env, globalConfig.JUMP_DELAY)
	};
}

function getSiteValue(siteOverride, env, keys, fallback) {
	const names = Array.isArray(keys) ? keys : [keys];

	if (siteOverride && Object.prototype.hasOwnProperty.call(siteOverride, names[0]) && siteOverride[names[0]] != null) {
		return siteOverride[names[0]];
	}

	for (const name of names) {
		if (Object.prototype.hasOwnProperty.call(env, name) && env[name] != null) {
			return env[name];
		}
	}

	return fallback;
}

function resolveJumpDelay(siteOverride, env, fallback) {
	let raw;
	if (siteOverride && Object.prototype.hasOwnProperty.call(siteOverride, 'JUMP_DELAY') && siteOverride['JUMP_DELAY'] != null) {
		raw = siteOverride['JUMP_DELAY'];
	} else if (Object.prototype.hasOwnProperty.call(env, 'JUMP_DELAY') && env['JUMP_DELAY'] != null) {
		raw = env['JUMP_DELAY'];
	} else {
		return fallback;
	}
	const val = Number(raw);
	// 非数回落 fallback；负数或 NaN 钳到 0，避免 setTimeout 负延迟异常。
	return Number.isFinite(val) ? Math.max(0, val) : fallback;
}

function resolveConfig(env = {}) {
	const rawDelay = Number(getConfigValue(env, 'JUMP_DELAY', DEFAULT_CONFIG.JUMP_DELAY));
	// 负数或 NaN 钳到 0，与 resolveJumpDelay 保持一致。
	const jumpDelay = Number.isFinite(rawDelay) ? Math.max(0, rawDelay) : DEFAULT_CONFIG.JUMP_DELAY;

	return {
		URLS: getConfigValue(env, ['URLS', 'URL'], DEFAULT_CONFIG.URLS),
		ADS: getConfigValue(env, 'ADS', DEFAULT_CONFIG.ADS),
		ICO: getConfigValue(env, 'ICO', DEFAULT_CONFIG.ICO),
		PNG: getConfigValue(env, 'PNG', DEFAULT_CONFIG.PNG),
		IMG: getConfigValue(env, 'IMG', DEFAULT_CONFIG.IMG),
		BEIAN: getConfigValue(env, 'BEIAN', DEFAULT_CONFIG.BEIAN),
		TITLE: getConfigValue(env, 'TITLE', DEFAULT_CONFIG.TITLE),
		NAME: getConfigValue(env, 'NAME', DEFAULT_CONFIG.NAME),
		JUMP_DELAY: Number.isFinite(jumpDelay) ? jumpDelay : DEFAULT_CONFIG.JUMP_DELAY
	};
}

function getConfigValue(env, keys, fallback) {
	const names = Array.isArray(keys) ? keys : [keys];

	for (const name of names) {
		if (Object.prototype.hasOwnProperty.call(env, name) && env[name] != null) {
			return env[name];
		}
	}

	return fallback;
}

function toList(value) {
	if (Array.isArray(value)) return value.filter(Boolean);
	if (!value) return [];

	let text = String(value).replace(/[\t|"'\r\n]+/g, ',').replace(/,+/g, ',');
	if (text.charAt(0) === ',') text = text.slice(1);
	if (text.charAt(text.length - 1) === ',') text = text.slice(0, text.length - 1);

	return text ? text.split(',').filter(Boolean) : [];
}

function generateHtml(urls, img, icon, avatar, beian, title, siteName, jumpDelay, path, params, siteId, request) {
	const backgroundImage = img ? `url(${JSON.stringify(img)})` : 'var(--default-bg)';

	// XSS 防护：所有用户可控字段（siteName / title / siteId / img / icon / avatar）转义后再插值。
	// BEIAN 保留为受信 HTML（备案号链接），不转义；其值来自部署方配置而非终端用户输入。
	const safeSiteName = escapeHtml(siteName);
	const safeTitle = escapeHtml(title);
	const safeSiteId = escapeHtml(siteId);
	const safeAvatar = escapeHtml(avatar);
	const safeIcon = escapeHtml(icon);

	// 多站点模式下在站点名后追加站点 id 徽标，便于排查路由；单站点模式下 siteId 为空，显示不变。
	const eyebrowHtml = safeSiteId
		? `${safeSiteName} <span class="site-badge">${safeSiteId}</span>`
		: safeSiteName;

	// 多客户端支持：移动端/PC 端区分。服务端按 UA 检测，把 is-mobile 标记直接打到 <html>，
	// 避免依赖前端 JS + 媒体查询的二次重排；同时前端再补一层 matchMedia 兜底。
	const ua = (request && request.headers.get('user-agent')) || '';
	const isMobile = /android|iphone|ipod|windows phone|iemobile|blackberry|opera mini/i.test(ua) && !/tablet|ipad/i.test(ua);
	const htmlClass = isMobile ? 'is-mobile' : 'is-desktop';

	return `<!DOCTYPE html>
<html lang="zh-CN" class="${htmlClass}">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
	<meta name="color-scheme" content="light dark">
	<title>${safeSiteName} - ${safeTitle}</title>
	<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet">
	<style>
		:root {
			color-scheme: light dark;
			--primary-color: #10b981;
			--accent-color: #2563eb;
			--danger-color: #dc2626;
			--page-bg-color: #eef2ff;
			--default-bg:
				linear-gradient(135deg, rgba(14, 165, 233, 0.18), transparent 34%),
				linear-gradient(315deg, rgba(16, 185, 129, 0.18), transparent 38%),
				repeating-linear-gradient(90deg, rgba(37, 99, 235, 0.08) 0 1px, transparent 1px 72px),
				repeating-linear-gradient(0deg, rgba(37, 99, 235, 0.06) 0 1px, transparent 1px 72px),
				linear-gradient(135deg, #f8fafc 0%, #ecfeff 46%, #eef2ff 100%);
			--body-overlay:
				linear-gradient(135deg, rgba(255, 255, 255, 0.12), rgba(15, 23, 42, 0.18)),
				rgba(0, 0, 0, 0.08);
			--panel-bg: rgba(255, 255, 255, 0.78);
			--panel-border: rgba(255, 255, 255, 0.56);
			--text-main: #1f2937;
			--text-secondary: #4b5563;
			--text-muted: #6b7280;
			--panel-shadow: 0 24px 70px rgba(15, 23, 42, 0.18);
			--avatar-border: rgba(255, 255, 255, 0.78);
			--avatar-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
			--ring-primary: #10b981;
			--ring-accent: #2563eb;
			--item-bg: rgba(255, 255, 255, 0.64);
			--item-hover-bg: rgba(255, 255, 255, 0.92);
			--item-border: rgba(255, 255, 255, 0.36);
			--item-hover-shadow: 0 10px 24px rgba(15, 23, 42, 0.08);
			--fastest-bg: rgba(236, 253, 245, 0.92);
			--fastest-border: #34d399;
			--fastest-shadow: rgba(16, 185, 129, 0.15);
			--shine-color: rgba(255, 255, 255, 0.4);
			--url-dot-glow: rgba(37, 99, 235, 0.12);
			--summary-bg: rgba(236, 253, 245, 0.7);
			--summary-border: rgba(16, 185, 129, 0.22);
			--summary-error-bg: rgba(254, 226, 226, 0.72);
			--summary-error-border: rgba(220, 38, 38, 0.28);
			--status-glow: rgba(16, 185, 129, 0.14);
			--error-glow: rgba(220, 38, 38, 0.14);
			--checking-text: #4b5563;
			--checking-bg: rgba(0, 0, 0, 0.05);
			--footer-border: rgba(148, 163, 184, 0.22);
			--good-text: #047857;
			--good-bg: #dcfce7;
			--fair-text: #b45309;
			--fair-bg: #fef3c7;
			--poor-text: #b91c1c;
			--poor-bg: #fee2e2;
		}

		@media (prefers-color-scheme: dark) {
			:root {
				--primary-color: #34d399;
				--accent-color: #60a5fa;
				--danger-color: #f87171;
				--page-bg-color: #020617;
				--default-bg:
					linear-gradient(135deg, rgba(37, 99, 235, 0.22), transparent 36%),
					linear-gradient(315deg, rgba(16, 185, 129, 0.14), transparent 40%),
					repeating-linear-gradient(90deg, rgba(148, 163, 184, 0.08) 0 1px, transparent 1px 72px),
					repeating-linear-gradient(0deg, rgba(148, 163, 184, 0.06) 0 1px, transparent 1px 72px),
					linear-gradient(135deg, #020617 0%, #0f172a 52%, #111827 100%);
				--body-overlay:
					linear-gradient(135deg, rgba(15, 23, 42, 0.28), rgba(0, 0, 0, 0.58)),
					rgba(0, 0, 0, 0.46);
				--panel-bg: rgba(17, 24, 39, 0.78);
				--panel-border: rgba(255, 255, 255, 0.12);
				--text-main: #f3f4f6;
				--text-secondary: #9ca3af;
				--text-muted: #94a3b8;
				--panel-shadow: 0 24px 70px rgba(0, 0, 0, 0.35);
				--avatar-border: rgba(255, 255, 255, 0.18);
				--avatar-shadow: 0 12px 28px rgba(0, 0, 0, 0.42);
				--ring-primary: #34d399;
				--ring-accent: #60a5fa;
				--item-bg: rgba(31, 41, 55, 0.6);
				--item-hover-bg: rgba(31, 41, 55, 0.9);
				--item-border: rgba(255, 255, 255, 0.1);
				--item-hover-shadow: 0 10px 24px rgba(0, 0, 0, 0.24);
				--fastest-bg: rgba(6, 95, 70, 0.32);
				--fastest-border: #059669;
				--fastest-shadow: rgba(16, 185, 129, 0.1);
				--shine-color: rgba(255, 255, 255, 0.14);
				--url-dot-glow: rgba(96, 165, 250, 0.18);
				--summary-bg: rgba(5, 150, 105, 0.14);
				--summary-border: rgba(52, 211, 153, 0.24);
				--summary-error-bg: rgba(127, 29, 29, 0.34);
				--summary-error-border: rgba(248, 113, 113, 0.24);
				--status-glow: rgba(52, 211, 153, 0.16);
				--error-glow: rgba(248, 113, 113, 0.16);
				--checking-text: #cbd5e1;
				--checking-bg: rgba(255, 255, 255, 0.1);
				--footer-border: rgba(148, 163, 184, 0.18);
				--good-text: #34d399;
				--good-bg: rgba(5, 150, 105, 0.2);
				--fair-text: #fbbf24;
				--fair-bg: rgba(217, 119, 6, 0.22);
				--poor-text: #f87171;
				--poor-bg: rgba(220, 38, 38, 0.22);
			}
		}

		* {
			margin: 0;
			padding: 0;
			box-sizing: border-box;
		}

		body {
			font-family: 'Outfit', sans-serif;
			position: relative;
			min-height: 100vh;
			min-height: 100svh;
			display: flex;
			justify-content: center;
			align-items: center;
			background-color: var(--page-bg-color);
			background-image: ${backgroundImage};
			background-size: cover;
			background-position: center;
			background-attachment: fixed;
			color: var(--text-main);
			overflow-x: hidden;
			padding: 32px 16px;
		}

		body::before {
			content: '';
			position: fixed;
			top: 0;
			left: 0;
			right: 0;
			bottom: 0;
			background: var(--body-overlay);
			backdrop-filter: blur(4px);
			pointer-events: none;
			z-index: 0;
			transition: background 0.3s ease;
		}

		.container {
			position: relative;
			z-index: 1;
			background: var(--panel-bg);
			backdrop-filter: blur(22px);
			-webkit-backdrop-filter: blur(22px);
			border: 1px solid var(--panel-border);
			border-radius: 12px;
			padding: 28px;
			width: min(92vw, 760px);
			box-shadow: var(--panel-shadow);
			display: grid;
			gap: 24px;
			transform: translateY(20px);
			opacity: 0;
			animation: slideUp 0.8s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
		}

		.topbar {
			width: 100%;
			display: grid;
			grid-template-columns: auto minmax(0, 1fr) auto;
			gap: 18px;
			align-items: center;
		}

		@keyframes slideUp {
			to {
				transform: translateY(0);
				opacity: 1;
			}
		}

		.logo-wrapper {
			position: relative;
			width: 84px;
			height: 84px;
		}

		.logo {
			width: 100%;
			height: 100%;
			border-radius: 50%;
			border: 4px solid var(--avatar-border);
			object-fit: cover;
			box-shadow: var(--avatar-shadow);
			transition: transform 0.5s ease;
		}

		.logo-wrapper.is-logo-ready .logo:hover {
			transform: scale(1.05) rotate(5deg);
		}

		.status-ring {
			position: absolute;
			top: -7px;
			left: -7px;
			right: -7px;
			bottom: -7px;
			border-radius: 50%;
			border: 2px solid transparent;
			border-top-color: var(--ring-primary);
			border-right-color: var(--ring-accent);
			opacity: 0;
			transition: opacity 0.25s ease;
		}

		.logo-wrapper.is-logo-ready .status-ring {
			animation: spin 2s linear infinite;
			opacity: 1;
		}

		@keyframes spin {
			to { transform: rotate(360deg); }
		}

		.header-copy {
			min-width: 0;
		}

		.eyebrow {
			color: var(--text-muted);
			font-size: 12px;
			font-weight: 700;
			letter-spacing: 0;
			margin-bottom: 5px;
			text-transform: uppercase;
			display: flex;
			align-items: center;
			gap: 6px;
		}

		.site-badge {
			font-size: 10px;
			font-weight: 600;
			letter-spacing: 0.5px;
			padding: 2px 7px;
			border-radius: 999px;
			color: var(--accent-color);
			background: rgba(37, 99, 235, 0.08);
			border: 1px solid rgba(37, 99, 235, 0.18);
			text-transform: none;
		}

		h1 {
			font-size: 30px;
			line-height: 1.18;
			font-weight: 700;
			background: linear-gradient(135deg, var(--text-main) 0%, var(--accent-color) 100%);
			-webkit-background-clip: text;
			-webkit-text-fill-color: transparent;
			overflow-wrap: anywhere;
		}

		.subtitle {
			font-size: 15px;
			color: var(--text-secondary);
			margin-top: 8px;
			font-weight: 400;
			letter-spacing: 0;
		}

		.subtitle.is-success {
			color: var(--primary-color);
		}

		.subtitle.is-error {
			color: var(--danger-color);
		}

		.summary-badge {
			justify-self: end;
			min-width: 112px;
			border-radius: 8px;
			border: 1px solid var(--summary-border);
			background: var(--summary-bg);
			color: var(--primary-color);
			display: flex;
			align-items: center;
			justify-content: center;
			gap: 8px;
			padding: 11px 14px;
			font-size: 13px;
			font-weight: 700;
			white-space: nowrap;
		}

		.summary-badge.error {
			border-color: var(--summary-error-border);
			background: var(--summary-error-bg);
			color: var(--danger-color);
		}

		.summary-badge.error .status-dot {
			box-shadow: 0 0 0 4px var(--error-glow);
		}

		.status-dot {
			width: 8px;
			height: 8px;
			border-radius: 50%;
			background: currentColor;
			box-shadow: 0 0 0 4px var(--status-glow);
		}

		.url-list {
			width: 100%;
			list-style: none;
			display: flex;
			flex-direction: column;
			gap: 10px;
		}

		.url-item {
			background: var(--item-bg);
			padding: 14px 16px;
			border-radius: 8px;
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			gap: 16px;
			align-items: center;
			transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
			border: 1px solid var(--item-border);
			cursor: default;
			opacity: 0;
			animation: fadeIn 0.5s ease forwards;
		}

		.url-item:nth-child(1) { animation-delay: 0.2s; }
		.url-item:nth-child(2) { animation-delay: 0.3s; }
		.url-item:nth-child(3) { animation-delay: 0.4s; }
		.url-item:nth-child(4) { animation-delay: 0.5s; }
		.url-item:nth-child(5) { animation-delay: 0.6s; }
		.url-item:nth-child(6) { animation-delay: 0.7s; }

		@keyframes fadeIn {
			to { opacity: 1; }
		}

		.url-item:hover {
			background: var(--item-hover-bg);
			transform: translateY(-2px);
			box-shadow: var(--item-hover-shadow);
		}

		.url-item.fastest {
			background: var(--fastest-bg);
			border-color: var(--fastest-border);
			box-shadow: 0 8px 20px var(--fastest-shadow);
			position: relative;
			overflow: hidden;
		}

		.url-item.fastest::before {
			content: '';
			position: absolute;
			top: 0;
			left: -100%;
			width: 100%;
			height: 100%;
			background: linear-gradient(
				90deg,
				transparent 0%,
				var(--shine-color) 50%,
				transparent 100%
			);
			animation: shine 0.8s ease-in-out forwards;
		}

		.url-name {
			font-weight: 600;
			font-size: 16px;
			color: var(--text-main);
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.url-info {
			display: flex;
			position: relative;
			min-width: 0;
			padding-left: 20px;
		}

		.url-info::before {
			content: '';
			position: absolute;
			top: 8px;
			left: 0;
			width: 8px;
			height: 8px;
			border-radius: 50%;
			background: var(--accent-color);
			box-shadow: 0 0 0 4px var(--url-dot-glow);
		}

		.url-latency {
			font-size: 15px;
			font-weight: 600;
			height: 36px;
			padding: 0 16px;
			border-radius: 8px;
			background: var(--checking-bg);
			min-width: 98px;
			display: flex;
			align-items: center;
			justify-content: center;
			transition: all 0.3s ease;
			white-space: nowrap;
		}

		.latency-good { color: var(--good-text); background: var(--good-bg); }
		.latency-fair { color: var(--fair-text); background: var(--fair-bg); }
		.latency-poor { color: var(--poor-text); background: var(--poor-bg); }
		.latency-checking { color: var(--checking-text); background: var(--checking-bg); animation: pulse 1.5s infinite; }

		@keyframes pulse {
			0% { opacity: 0.6; }
			50% { opacity: 1; }
			100% { opacity: 0.6; }
		}

		@keyframes shine {
			0% {
				left: -100%;
			}
			100% {
				left: 100%;
			}
		}

		.footer {
			border-top: 1px solid var(--footer-border);
			padding-top: 18px;
			margin-top: 2px;
			font-size: 13px;
			color: var(--text-secondary);
			text-align: center;
		}

		.footer a {
			color: var(--primary-color);
			text-decoration: none;
			font-weight: 600;
			position: relative;
			transition: color 0.3s ease;
		}

		.footer a::after {
			content: '';
			position: absolute;
			bottom: -2px;
			left: 0;
			width: 0;
			height: 2px;
			background: var(--primary-color);
			transition: width 0.3s ease;
		}

		.footer a:hover::after {
			width: 100%;
		}

		@media (max-width: 640px) {
			body {
				align-items: center;
				padding: 18px 12px;
			}

			body.is-short-mobile {
				align-items: flex-start;
			}

			.container {
				width: 100%;
				padding: 22px;
				gap: 20px;
			}

			.topbar {
				grid-template-columns: auto minmax(0, 1fr);
				gap: 14px;
			}

			.logo-wrapper {
				width: 68px;
				height: 68px;
			}

			h1 {
				font-size: 26px;
			}

			.summary-badge {
				grid-column: 1 / -1;
				justify-self: stretch;
			}

			.url-item {
				grid-template-columns: minmax(0, 1fr);
				gap: 12px;
			}

			.url-latency {
			width: 100%;
		}

		}

		/* 多客户端支持：服务端按 UA 已识别为移动端时（html.is-mobile），
		   立即应用紧凑布局，避免首屏渲染 PC 版再闪动到移动版的 FOUC。
		   桌面端窗口缩窄到 ≤640px 仍由上方 @media 兜底。 */
		html.is-mobile body {
			align-items: center;
			padding: 18px 12px;
			padding: 18px max(12px, env(safe-area-inset-left)) max(18px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-right));
			padding-top: max(18px, env(safe-area-inset-top));
		}

		html.is-mobile body.is-short-mobile {
			align-items: flex-start;
		}

		html.is-mobile .container {
			width: 100%;
			padding: 22px;
			gap: 20px;
			border-radius: 14px;
		}

		html.is-mobile .topbar {
			grid-template-columns: auto minmax(0, 1fr);
			gap: 14px;
		}

		html.is-mobile .logo-wrapper {
			width: 68px;
			height: 68px;
		}

		html.is-mobile h1 {
			font-size: 26px;
		}

		html.is-mobile .summary-badge {
			grid-column: 1 / -1;
			justify-self: stretch;
		}

		html.is-mobile .url-item {
			grid-template-columns: minmax(0, 1fr);
			gap: 12px;
		}

		html.is-mobile .url-latency {
			width: 100%;
		}

		/* 移动端触摸优化：增大可点击区域、禁用长按选中 */
		html.is-mobile .url-item {
			-webkit-tap-highlight-color: transparent;
			-webkit-touch-callout: none;
		}

		html.is-mobile .url-name {
			font-size: 15px;
		}
	</style>
</head>
<body>
	<div class="container">
		<div class="topbar">
			<div class="logo-wrapper">
				<div class="status-ring"></div>
				<img class="logo" src="${safeAvatar}" alt="Logo">
			</div>
			<div class="header-copy">
				<div class="eyebrow">${eyebrowHtml}</div>
				<h1>${safeTitle}</h1>
				<div class="subtitle">正在为您寻找最佳线路...</div>
			</div>
			<div class="summary-badge">
				<span class="status-dot"></span>
				<span class="summary-label">实时测速</span>
			</div>
		</div>

		<ul class="url-list" id="urlList"></ul>

		<div class="footer">
			${beian}
		</div>
	</div>

	<script>
		const urls = ${JSON.stringify(urls)};
		const currentPath = ${JSON.stringify(path)};
		const currentParams = ${JSON.stringify(params)};
		const jumpDelay = ${JSON.stringify(Number(jumpDelay) || 0)};
		const list = document.getElementById('urlList');
		const container = document.querySelector('.container');
		const logoWrapper = document.querySelector('.logo-wrapper');
		const logo = document.querySelector('.logo');

		// 多客户端兜底：服务端 UA 检测可能误判（平板、UA spoofing），
		// 前端用 matchMedia + pointer 修正 <html> 的 is-mobile / is-desktop 类。
		(function syncClientClass() {
			const isMobile = window.matchMedia('(max-width: 640px)').matches
				|| (window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(max-width: 820px)').matches);
			const html = document.documentElement;
			html.classList.toggle('is-mobile', isMobile);
			html.classList.toggle('is-desktop', !isMobile);
		})();

		function getRouteName(name, index) {
			return name && name.trim() ? name.trim() : \`线路 \${index + 1}\`;
		}

		function updateViewportFit() {
			const isMobile = window.matchMedia('(max-width: 640px)').matches;
			const viewportHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
			const bodyStyle = getComputedStyle(document.body);
			const verticalPadding = parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.paddingBottom);
			const isTooTall = container.offsetHeight + verticalPadding > viewportHeight;

			document.body.classList.toggle('is-short-mobile', isMobile && isTooTall);
		}

		function formatLatency(ms) {
			if (ms === 9999) return '超时';
			return \`\${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)} 秒\`;
		}

		urls.forEach((url, index) => {
			const [testUrl, name] = url.split('#');
			const routeName = getRouteName(name, index);
			const li = document.createElement('li');
			li.className = 'url-item';
			li.id = \`item-\${index}\`;
			li.innerHTML = \`
				<span class="url-info">
					<span class="url-name">\${routeName}</span>
				</span>
				<span class="url-latency latency-checking" id="latency-\${index}">测速中</span>
			\`;
			list.appendChild(li);
		});

		updateViewportFit();
		window.addEventListener('resize', updateViewportFit);
		if (window.visualViewport) window.visualViewport.addEventListener('resize', updateViewportFit);

		function enableLogoEffects() {
			logoWrapper.classList.add('is-logo-ready');
			updateViewportFit();
		}

		if (logo.complete && logo.naturalWidth > 0) {
			enableLogoEffects();
		} else {
			logo.addEventListener('load', enableLogoEffects, { once: true });
		}

		function updateLatency(el, latency, ok) {
			el.classList.remove('latency-checking');

			if (!ok) {
				el.classList.add('latency-poor');
				return;
			}

			if (latency <= 1000) el.classList.add('latency-good');
			else if (latency <= 2000) el.classList.add('latency-fair');
			else el.classList.add('latency-poor');
		}

		async function checkRoute(url) {
			const start = Date.now();
			const controller = new AbortController();
			const timeoutId = setTimeout(() => controller.abort(), 3000);

			try {
				const response = await fetch(url, {
					method: 'HEAD',
					signal: controller.signal,
					cache: 'no-store',
					redirect: 'follow'
				});

				clearTimeout(timeoutId);
				const latency = Date.now() - start;

				return {
					latency,
					ok: response.status === 200,
					status: response.status
				};
			} catch (error) {
				clearTimeout(timeoutId);

				return {
					latency: 9999,
					ok: false,
					status: 0
				};
			}
		}

		async function runTests() {
			let hasWinner = false;
			let pendingCount = urls.length;

			if (urls.length === 0) {
				document.querySelector('.subtitle').textContent = '没有可用线路';
				document.querySelector('.subtitle').classList.add('is-error');
				document.querySelector('.summary-badge').classList.add('error');
				document.querySelector('.summary-label').textContent = '检测失败';
				return;
			}

			urls.forEach(async (urlStr, index) => {
				const [testUrl, name] = urlStr.split('#');
				const result = await checkRoute(testUrl);
				const item = {
					index,
					name: getRouteName(name, index),
					testUrl,
					...result
				};

				pendingCount -= 1;

				const el = document.getElementById(\`latency-\${item.index}\`);
				el.textContent = item.ok ? formatLatency(item.latency) : (item.status === 0 ? '失败' : \`HTTP \${item.status}\`);
				updateLatency(el, item.latency, item.ok);
				updateViewportFit();

				if (!hasWinner && item.ok) {
					hasWinner = true;

					const fastestEl = document.getElementById(\`item-\${item.index}\`);
					fastestEl.classList.add('fastest');

					const subtitle = document.querySelector('.subtitle');
					subtitle.textContent = \`即将跳转至: \${item.name}\`;
					subtitle.classList.add('is-success');
					document.querySelector('.summary-label').textContent = '命中线路';

					setTimeout(() => {
						window.location.href = item.testUrl + currentPath + currentParams;
					}, jumpDelay);
				}

				if (!hasWinner && pendingCount === 0) {
					document.querySelector('.subtitle').textContent = '所有线路均未返回 200';
					document.querySelector('.subtitle').classList.add('is-error');
					document.querySelector('.summary-badge').classList.add('error');
					document.querySelector('.summary-label').textContent = '检测失败';
				}
			});
		}

		window.addEventListener('load', updateViewportFit);
		runTests();
	</script>
</body>
</html>`;
}
