import { FileText, Image as ImageIcon, Music2, Plus, Puzzle, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { cachedImageUrlFor, ensureImagePreview, getImageKeyRevision, isImagePreviewChecked, isImageStorageKey, previewUrlFor, resolveImageUrl, subscribeImageKey } from "@/services/image-storage";
import { ensureVideoPoster, getVideoPosterRevision, isMediaStorageKey, openMediaUrl, subscribeVideoPosters, videoPosterUrlFor } from "@/services/file-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function CanvasNodeReferenceBar({ nodeId, nodes, connectedNodes, onDisconnect, onStartSelection }: { nodeId: string; nodes: CanvasNodeData[]; connectedNodes: CanvasNodeData[]; onDisconnect?: (fromNodeId: string, toNodeId: string) => void; onStartSelection?: (nodeId: string) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const references = connectedNodes.flatMap((sourceNode) => (sourceNode.type === CanvasNodeType.Group ? getGroupResourceNodes(sourceNode.id, nodes) : [sourceNode]).map((node) => ({ node, sourceNodeId: sourceNode.id })));
    return (
        <div className="mb-2">
            <div className="mb-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }}>{t("canvas.references.title")}</div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {references.map(({ node, sourceNodeId }) => <ReferenceItem key={`${sourceNodeId}:${node.id}`} node={node} onRemove={() => onDisconnect?.(sourceNodeId, nodeId)} />)}
                <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onClick={() => onStartSelection?.(nodeId)}>
                    <Plus className="size-4" />
                </button>
            </div>
        </div>
    );
}

function ReferenceItem({ node, onRemove }: { node: CanvasNodeData; onRemove: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeVideoPosters, getVideoPosterRevision);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const storageKey = node.metadata?.storageKey;
    const isImage = resource?.kind === "image" || node.type === CanvasNodeType.Image;
    const isVideo = resource?.kind === "video" || node.type === CanvasNodeType.Video;
    const activeImageKey = isImage ? storageKey : undefined;
    const subscribeKey = useCallback((listener: () => void) => subscribeImageKey(activeImageKey, listener), [activeImageKey]);
    const getKeySnapshot = useCallback(() => getImageKeyRevision(activeImageKey), [activeImageKey]);
    const sourceRevision = useSyncExternalStore(subscribeKey, getKeySnapshot);
    const content = node.metadata?.content || resource?.url;
    const imagePreview = isImage ? previewUrlFor(storageKey) : undefined;
    const imageChecked = isImage && isImagePreviewChecked(storageKey);
    const imageCached = isImage ? cachedImageUrlFor(storageKey) : undefined;
    const videoPoster = isVideo ? videoPosterUrlFor(storageKey) : undefined;
    useEffect(() => {
        if (!storageKey) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (isImage) {
            if (!imagePreview && !imageChecked) void ensureImagePreview(storageKey);
            else if (imageChecked && !imagePreview && !imageCached) void resolveImageUrl(storageKey);
        } else if (isVideo && !videoPoster) {
            void ensureVideoPoster(storageKey);
        }
    }, [storageKey, isImage, isVideo, imagePreview, imageChecked, imageCached, videoPoster, sourceRevision]);
    const imageThumb = isImage ? (storageKey ? imagePreview || imageCached : isImageStorageKey(content) ? undefined : content) : undefined;
    const Icon = isImage ? ImageIcon : isVideo ? Video : resource?.kind === "audio" || node.type === CanvasNodeType.Audio ? Music2 : resource?.kind === "text" || node.type === CanvasNodeType.Text ? FileText : Puzzle;
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} content={<ReferencePreview node={node} content={content} />}>
            <div className="group relative grid size-12 shrink-0 place-items-center rounded-xl border" style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border }}>
                <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">
                    {isImage && imageThumb ? <img src={imageThumb} alt="" className="size-full object-cover" /> : isVideo && videoPoster ? <img src={videoPoster} alt="" className="size-full object-cover" /> : <Icon className="size-4 opacity-65" />}
                </span>
                <button type="button" className="absolute right-0 top-0 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label={t("canvas.references.disconnect")} title={t("canvas.references.disconnect")} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onRemove(); }}><X className="size-3" /></button>
            </div>
        </Popover>
    );
}

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const storageKey = node.metadata?.storageKey;
    const isImage = resource?.kind === "image" || node.type === CanvasNodeType.Image;
    const isVideo = resource?.kind === "video" || node.type === CanvasNodeType.Video;
    const isAudio = resource?.kind === "audio" || node.type === CanvasNodeType.Audio;
    const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
    const [resolvedUrl, setResolvedUrl] = useState("");
    useEffect(() => {
        setResolvedUrl("");
        if (!storageKey || (!isImage && !isVideo && !isAudio)) return;
        let alive = true;
        let release: (() => void) | null = null;
        if (isImage) {
            void resolveImageUrl(storageKey).then((url) => { if (alive) setResolvedUrl(url); });
        } else {
            void openMediaUrl(storageKey).then((opened) => {
                if (!alive) {
                    opened?.release();
                    return;
                }
                if (opened) {
                    release = opened.release;
                    setResolvedUrl(opened.url);
                }
            });
        }
        return () => {
            alive = false;
            const element = mediaRef.current;
            if (element) {
                element.pause();
                element.removeAttribute("src");
                element.load();
            }
            release?.();
        };
    }, [storageKey, isImage, isVideo, isAudio]);
    const imageSrc = isImage ? (storageKey ? resolvedUrl || previewUrlFor(storageKey) : isImageStorageKey(content) ? undefined : content) : undefined;
    const mediaSrc = isVideo || isAudio ? (storageKey ? resolvedUrl : isMediaStorageKey(content) ? undefined : content) : undefined;
    if (isImage && imageSrc) return <img src={imageSrc} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if (isVideo && mediaSrc) return <video ref={(el) => { mediaRef.current = el; }} src={mediaSrc} className="max-h-52 w-72 rounded-lg" muted controls preload="metadata" />;
    if (isAudio && mediaSrc) return <audio ref={(el) => { mediaRef.current = el; }} src={mediaSrc} className="w-72" controls preload="metadata" />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
