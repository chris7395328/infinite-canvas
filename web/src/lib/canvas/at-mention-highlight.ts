import type { ThemeMode } from "@/stores/use-theme-store";

// Match @ + known Chinese/English media tags with indices first so adjacent Chinese text
// (e.g. "让@图片1的帆船") does not bleed into the highlight, then fall back to any @token.
export const AT_MENTION_PATTERN = /@(?:(?:图片|视频|音频|文字|参考图|参考视频|参考音频|图|image|video|audio|text|img|vid|aud)[_-]?\d+|[^\s@，。、；：！？,.;:!?()（）[\]【】"'“”‘’<>《》]*)/gi;

export type AtMentionSegment = {
    text: string;
    highlight: boolean;
};

export function atHighlightStyle(themeName: ThemeMode) {
    return themeName === "dark"
        ? { color: "#38bdf8", background: "rgba(56, 189, 248, 0.2)", borderColor: "rgba(56, 189, 248, 0.45)" }
        : { color: "#1677ff", background: "rgba(22, 119, 255, 0.12)", borderColor: "rgba(22, 119, 255, 0.35)" };
}

export function splitAtMentions(value: string): AtMentionSegment[] {
    if (!value) return [];
    if (!value.includes("@")) return [{ text: value, highlight: false }];
    const segments: AtMentionSegment[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(AT_MENTION_PATTERN)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) segments.push({ text: value.slice(lastIndex, match.index), highlight: false });
        segments.push({ text: match[0], highlight: true });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) segments.push({ text: value.slice(lastIndex), highlight: false });
    return segments;
}

export function createAtHighlightSpan(text: string, themeName: ThemeMode) {
    const span = document.createElement("span");
    span.dataset.atHighlight = "true";
    span.className = "rounded px-0.5 font-semibold";
    const colors = atHighlightStyle(themeName);
    span.style.color = colors.color;
    span.style.backgroundColor = colors.background;
    span.textContent = text;
    return span;
}

export function appendAtHighlightedNodes(parent: Node, value: string, themeName: ThemeMode) {
    for (const segment of splitAtMentions(value)) {
        parent.appendChild(segment.highlight ? createAtHighlightSpan(segment.text, themeName) : document.createTextNode(segment.text));
    }
}

export function cleanupEmptyAtHighlight(selection: Selection, range: Range) {
    const host = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const highlight = host?.closest("[data-at-highlight='true']");
    if (!highlight || highlight.textContent) return;
    range.setStartAfter(highlight);
    range.collapse(true);
    highlight.remove();
    selection.removeAllRanges();
    selection.addRange(range);
}

function isHighlightSpan(node: Node): node is HTMLSpanElement {
    return node instanceof HTMLSpanElement && node.dataset.atHighlight === "true";
}

function isInlineHighlightable(node: Node) {
    return node.nodeType === Node.TEXT_NODE || isHighlightSpan(node);
}

function runOffsetForPoint(parent: Node, run: Node[], startIndex: number, container: Node, offset: number): number | null {
    if (container === parent) {
        if (offset < startIndex || offset > startIndex + run.length) return null;
        let total = 0;
        for (let i = 0; i < offset - startIndex; i++) total += (run[i].textContent || "").length;
        return total;
    }
    let total = 0;
    for (const node of run) {
        if (container === node) {
            if (node.nodeType === Node.TEXT_NODE) return total + offset;
            let inner = 0;
            for (let i = 0; i < Math.min(offset, node.childNodes.length); i++) inner += (node.childNodes[i].textContent || "").length;
            return total + inner;
        }
        if (node.contains(container)) {
            let inner = 0;
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let current = walker.nextNode();
            while (current) {
                if (current === container) return total + inner + offset;
                inner += (current.textContent || "").length;
                current = walker.nextNode();
            }
            return total + inner;
        }
        total += (node.textContent || "").length;
    }
    return null;
}

function resolvePointInNodes(nodes: Node[], targetOffset: number): { node: Node; offset: number } | null {
    if (!nodes.length) return null;
    let remaining = Math.max(0, targetOffset);
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const textNode = node.nodeType === Node.TEXT_NODE ? node : node.firstChild;
        const length = (textNode?.textContent || "").length;
        if (textNode && (remaining < length || (remaining === length && (i === nodes.length - 1 || !isHighlightSpan(node))))) {
            return { node: textNode, offset: Math.min(remaining, length) };
        }
        remaining -= length;
    }
    const last = nodes[nodes.length - 1];
    const lastText = last.nodeType === Node.TEXT_NODE ? last : last.firstChild;
    return lastText ? { node: lastText, offset: (lastText.textContent || "").length } : null;
}

function syncContainer(container: HTMLElement, themeName: ThemeMode, selection: Selection | null) {
    const children = Array.from(container.childNodes);
    let i = 0;
    while (i < children.length) {
        const node = children[i];
        if (!isInlineHighlightable(node)) {
            if (node instanceof HTMLElement && node.contentEditable !== "false" && !node.dataset.refLabel && !node.dataset.referenceNodeId) {
                syncContainer(node, themeName, selection);
            }
            i += 1;
            continue;
        }
        const runStart = i;
        const run: Node[] = [];
        while (i < children.length && isInlineHighlightable(children[i])) {
            run.push(children[i]);
            i += 1;
        }
        const combined = run.map((item) => item.textContent || "").join("");
        const segments = splitAtMentions(combined);
        const colors = atHighlightStyle(themeName);
        const alreadyMatches =
            run.length === segments.length &&
            segments.every((seg, index) => {
                const current = run[index];
                if (seg.highlight) return isHighlightSpan(current) && current.textContent === seg.text && current.style.color !== "";
                return current.nodeType === Node.TEXT_NODE && current.textContent === seg.text;
            });
        if (alreadyMatches) {
            for (const item of run) {
                if (isHighlightSpan(item)) {
                    item.style.color = colors.color;
                    item.style.backgroundColor = colors.background;
                }
            }
            continue;
        }

        const activeRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const startPos = activeRange ? runOffsetForPoint(container, run, runStart, activeRange.startContainer, activeRange.startOffset) : null;
        const endPos = activeRange ? runOffsetForPoint(container, run, runStart, activeRange.endContainer, activeRange.endOffset) : null;

        const replacement = segments.map((seg) => (seg.highlight ? createAtHighlightSpan(seg.text, themeName) : document.createTextNode(seg.text)));
        const anchor = run[run.length - 1].nextSibling;
        for (const oldNode of run) container.removeChild(oldNode);
        for (const newNode of replacement) container.insertBefore(newNode, anchor);

        if (selection && activeRange && (startPos !== null || endPos !== null)) {
            const nextRange = activeRange.cloneRange();
            const startPoint = startPos !== null ? resolvePointInNodes(replacement, startPos) : null;
            const endPoint = endPos !== null ? resolvePointInNodes(replacement, endPos) : null;
            if (startPoint) nextRange.setStart(startPoint.node, startPoint.offset);
            if (endPoint) nextRange.setEnd(endPoint.node, endPoint.offset);
            selection.removeAllRanges();
            selection.addRange(nextRange);
        }
    }
}

/** Incrementally highlight all @ mentions inside a contentEditable editor without disturbing blocks, chips, or caret. */
export function syncAtHighlights(editor: HTMLElement, themeName: ThemeMode) {
    const selection = document.activeElement === editor ? window.getSelection() : null;
    syncContainer(editor, themeName, selection);
}
