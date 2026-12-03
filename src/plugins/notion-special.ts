import type { Element } from "hast";
import { fromHtml } from "hast-util-from-html";
import katex from "katex";
import { toString as mdastToString } from "mdast-util-to-string";
import type { ContainerDirective } from "mdast-util-directive";
import { h } from "@/utils/remark";

const text = (value: string) => ({ type: "text" as const, value });
const siteAsset = /^\/notion-media\/[a-f0-9]{64}\.[a-z0-9]{2,5}$/;

function readTarget(source: string) {
	if (siteAsset.test(source)) return { href: source, remote: null };
	try {
		const remote = new URL(source);
		if (remote.protocol !== "https:" || remote.username || remote.password) return null;
		return { href: remote.href, remote };
	} catch { return null; }
}

function approvedPlayer(url: URL | null) {
	if (!url || url.port) return null;
	if (["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "youtu.be"].includes(url.hostname)) {
		const id = url.hostname === "youtu.be" ? url.pathname.slice(1)
			: url.pathname.match(/^\/(?:embed|shorts)\/([-\w]+)\/?$/)?.[1] ?? url.searchParams.get("v");
		if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return "https://www.youtube-nocookie.com/embed/" + id;
	}
	if (["www.bilibili.com", "bilibili.com", "player.bilibili.com"].includes(url.hostname)) {
		const id = url.pathname.match(/^\/video\/(BV[A-Za-z0-9]+)\/?$/)?.[1] ?? url.searchParams.get("bvid");
		if (id && /^BV[A-Za-z0-9]{10}$/.test(id)) return "https://player.bilibili.com/player.html?autoplay=0&bvid=" + id;
	}
	return null;
}

export function renderSpecialDirective(node: ContainerDirective) {
	if (!["notion-figure","notion-columns","notion-column","notion-diagram","notion-media"].includes(node.name)) return;
	const first = node.children[0];
	const hasTitle = first?.type === "paragraph" && first.data && "directiveLabel" in first.data;
	const title = hasTitle ? mdastToString(first.children) : "";
	const children = hasTitle ? node.children.slice(1) : node.children;
	const attributes = node.attributes ?? {};

	if (node.name === "notion-figure") {
		return h("figure", { class: "notion-figure" }, [
			...children, ...(title ? [h("figcaption", {}, [text(title)])] : []),
		]);
	}
	if (node.name === "notion-columns" || node.name === "notion-column") {
		return h("div", { class: node.name }, children);
	}
	if (node.name === "notion-diagram") {
		let source = "";
		try { source = decodeURIComponent(attributes.source ?? ""); } catch { /* malformed */ }
		if (!source || source.length > 12000) return h("p", {}, [text("图表暂不可用")]);
		return h("figure", { class: "notion-special notion-diagram", "data-diagram-source": source }, [
			h("figcaption", {}, [text(title || "Mermaid 图表")]),
			h("div", { "data-diagram-output": "" }),
			h("button", { class: "cactus-link", type: "button", "data-diagram-load": "" }, [text("显示图表")]),
			h("details", {}, [h("summary", {}, [text("图表源码")]), h("pre", {}, [h("code", {}, [text(source)])])]),
		]);
	}

	const target = readTarget(attributes.src ?? "");
	if (!target) return h("p", {}, [text("媒体链接不可用")]);
	const kind = attributes.kind;
	const local = target.remote === null;
	const heading = title || (target.remote?.hostname ?? "附件");
	const player = kind === "video" || kind === "embed" ? approvedPlayer(target.remote) : null;
	const pdf = kind === "pdf" && local && target.href.endsWith(".pdf");
	const native = (kind === "video" || kind === "audio") && local;
	const isFile = kind === "file" || kind === "pdf";
	const link = h("a", {
		class: "cactus-link", href: target.href,
		...(local && isFile ? { download: title && /\.[a-z0-9]{2,5}$/i.test(title) ? title : true } : {}),
	}, [text(isFile ? "下载附件" : native || player ? "打开原链接" : heading)]);
	const body = [h("figcaption", { class: "notion-media-meta" }, [
		text(isFile ? (kind === "pdf" ? "PDF" : "附件") : kind === "audio" ? "音频" : kind === "video" || player ? "视频" : "外部链接"),
	])];
	if (isFile || native || player) body.push(h("p", { class: "notion-media-title" }, [text(heading)]));
	if (native) {
		body.push(h(kind, { src: target.href, controls: true, preload: "none", ariaLabel: heading }, []));
	}
	if (player || pdf) {
		body.push(h("div", { class: "notion-media-output" }, []), h("button", {
			type: "button", class: "cactus-link", "data-notion-frame": player ?? target.href,
			"data-frame-label": heading, "data-frame-kind": pdf ? "pdf" : "video",
		}, [text(pdf ? "预览 PDF" : "加载播放器")]));
	}
	body.push(link);
	if (target.remote && !player) body.push(h("small", { class: "notion-media-domain" }, [text(target.remote.hostname)]));
	return h("figure", { class: "notion-special notion-media" }, body);
}

function mathNode(code: Element, displayMode: boolean) {
	const expression = code.children.map((child) => child.type === "text" ? child.value : "").join("").trim();
	if (!expression || expression.length > 4000) return;
	const rendered = fromHtml(katex.renderToString(expression, {
		displayMode, throwOnError: false, trust: false, strict: "ignore", maxExpand: 300, maxSize: 15,
	}), { fragment: true });
	const element = rendered.children.find((child): child is Element => child.type === "element");
	if (!element) return;
	if (!displayMode) return element;
	return { type: "element", tagName: "div", properties: { className: ["notion-math"] }, children: [element] } as Element;
}

export function notionMathPlugin() {
	return {
		name: "site-notion-math",
		element: { filter: ["code", "pre"], visit(node: Element) {
			if (node.tagName === "code" && Array.isArray(node.properties.className) && node.properties.className.includes("math-inline")) {
				return mathNode(node, false);
			}
			const child = node.children[0];
			if (node.tagName === "pre" && child?.type === "element" && child.tagName === "code" &&
				Array.isArray(child.properties.className) && child.properties.className.includes("math-display")) {
				return mathNode(child, true);
			}
			return undefined;
		} },
	};
}
