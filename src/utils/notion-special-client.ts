for (const button of document.querySelectorAll<HTMLButtonElement>("[data-notion-frame]")) {
	button.addEventListener("click", () => {
		const output = button.parentElement?.querySelector(".notion-media-output");
		if (!output || !button.dataset.notionFrame) return;
		const frame = document.createElement("iframe");
		const isPdf = button.dataset.frameKind === "pdf";
		frame.title = button.dataset.frameLabel || "媒体预览";
		frame.referrerPolicy = "no-referrer";
		if (!isPdf) {
			frame.sandbox.add("allow-scripts", "allow-same-origin", "allow-presentation");
			frame.allow = "fullscreen; picture-in-picture";
		}
		frame.src = button.dataset.notionFrame;
		frame.className = isPdf ? "notion-pdf" : "notion-player";
		output.replaceChildren(frame);
		button.hidden = true;
	}, { once: true });
}

let nextDiagramId = 0;
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-diagram-load]")) {
	button.addEventListener("click", async () => {
		const figure = button.closest<HTMLElement>("[data-diagram-source]");
		const output = figure?.querySelector("[data-diagram-output]");
		const source = figure?.dataset.diagramSource;
		if (!output || !source) return;
		button.disabled = true;
		button.textContent = "正在绘制…";
		try {
			if (/^\s*---|%%\s*\{/.test(source)) throw new Error("Inline configuration is not supported");
			const { default: mermaid } = await import("mermaid");
			mermaid.initialize({
				startOnLoad: false, securityLevel: "sandbox", suppressErrorRendering: true,
				maxTextSize: 12000, maxEdges: 200, theme: "neutral",
			});
			const { svg } = await mermaid.render("notion-diagram-" + ++nextDiagramId, source);
			const documentFragment = new DOMParser().parseFromString(svg, "text/html");
			const generated = documentFragment.querySelector("iframe");
			const src = generated?.getAttribute("src") ?? "";
			if (!/^data:text\/html(?:;charset=[\w-]+)?;base64,/i.test(src)) throw new Error("Unexpected diagram");
			const frame = document.createElement("iframe");
			frame.setAttribute("sandbox", "");
			frame.title = "Mermaid 图表";
			frame.src = src;
			const height = Number.parseFloat(generated?.style.height ?? "");
			frame.style.height = Math.min(1200, Math.max(130, Number.isFinite(height) ? height : 360)) + "px";
			frame.className = "notion-diagram-frame";
			output.replaceChildren(frame);
			button.hidden = true;
		} catch {
			button.textContent = "图表无法显示，请查看源码";
		}
	}, { once: true });
}
