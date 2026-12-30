import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChangeEvent as ReactChangeEvent, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Group, Video } from "lucide-react";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { requestEdit, requestGeneration, requestImageQuestion } from "@/services/api/image";
import { pastedFiles, readClipboardImages } from "@/services/clipboard";
import { decodeAudioFile } from "@/lib/audio-editing";
import { storeCanvasAudio } from "@/services/audio-editing";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { acknowledgeSavedBackgroundTasks, backgroundTasks, discardBackgroundTasks, supersedeNodeBackgroundTasks, type BackgroundContext } from "@/services/api/background-tasks";
import { applyBackgroundResult, recoverBackgroundResult } from "@/services/background-task-recovery";
import { cancelFailedGenerationCosts, cancelGenerationCosts, createGenerationCostSnapshot, recordReceivedGeneration } from "@/services/generation-cost";
import { geminiAudioCapabilities, resolveGeminiReferenceVoice } from "@/lib/gemini-audio";
import { resolveModelChannel } from "@/stores/use-config-store";
import { CanvasAudioInputsContext, audioReferencesFromInputs } from "@/components/canvas/canvas-audio-inputs";
import { createVideoGenerationTask, isVideoTaskFailed, storeGeneratedVideo, waitForVideoGenerationTask } from "@/services/api/video";
import { defaultConfig, isVolcengineSeedance25, resolveModelRequestConfig, resolveModelScript, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { cachedImageUrlFor, ensureImagePreview, getImageBlob, getImageKeyRevision, isImageStorageKey, notifyImageSources, previewUrlFor, releaseAllImageUrls, resolveImageUrl, subscribeImageKey, uploadImage } from "@/services/image-storage";
import { ensureVideoPoster, getMediaBlob, isMediaStorageKey, openMediaUrl, releaseAllMediaUrls, resolveMediaUrl, subscribeVideoPosters, uploadMediaFile, videoPosterUrlFor, type UploadedFile } from "@/services/file-storage";
import { activeCanvasVideoStorageKeys, deactivateCanvasVideo, releaseAllCanvasVideos, releaseIdleCanvasVideos } from "@/lib/canvas/video-playback-pool";
import { nanoid } from "nanoid";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useAssetStore } from "@/stores/use-asset-store";
import { useConnectionStore } from "@/stores/use-connection-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl, splitDataUrl, upscaleDataUrl } from "@/lib/canvas/canvas-image-data";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { canvasEdgePan } from "@/lib/canvas/canvas-edge-pan";
import { captureVideoFrame, type VideoFramePosition } from "@/lib/canvas/canvas-video-frame";
import { App, Button, Modal } from "antd";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "@/constant/canvas";
import { ActiveConnectionPath, ActiveSelectionConnectionPath, ConnectionPath } from "@/components/canvas/canvas-connections";
import { CanvasConfigComposer } from "@/components/canvas/canvas-config-composer";
import { CanvasConfigNodePanel } from "@/components/canvas/canvas-config-node-panel";
import { CanvasNodeContextMenu } from "@/components/canvas/canvas-context-menu";
import { CanvasNodeAngleDialog, type CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import { CanvasAudioCropDialog } from "@/components/canvas/canvas-audio-crop-dialog";
import { CanvasNodeMaskEditDialog, type CanvasImageMaskEditPayload } from "@/components/canvas/canvas-node-mask-edit-dialog";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import { buildNodeGenerationContext, buildNodeGenerationInputs, buildNodeResponseMessages, hydrateNodeGenerationContext, type NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
import { CanvasSelectionToolbar, SELECTION_PAD } from "@/components/canvas/canvas-selection-toolbar";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import { Minimap } from "@/components/canvas/canvas-mini-map";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { CanvasNodePromptPanel, type CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { CanvasSidePanel } from "@/components/canvas/canvas-side-panel";
import { CanvasGenerationHistoryModal } from "@/components/canvas/canvas-generation-history-modal";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { useAgentStore } from "@/stores/use-agent-store";
import { flushPendingCanvasStore, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAgentBridge } from "@/pages/canvas/hooks/use-agent-bridge";
import { usePluginHost } from "@/pages/canvas/hooks/use-plugin-host";
import { buildNodeMentionReferences, getGroupResourceNodes, isCanvasReferenceNode, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { applyNodeConfigPatch, audioMetadata, buildAudioGenerationMetadata, buildImageGenerationMetadata, copyNodeMetadata, createCanvasNode, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { geminiImageCapabilities, normalizeGeminiImageSettings } from "@/lib/gemini-image";
import { isSeedanceDraftScript, isSeedanceSeriesScript } from "@/lib/script-video-profile";
import { estimateSeedanceFinal } from "@/services/api/seedance-series";
import { isGptImage26Model, supportsGptMarkup } from "@/lib/gpt-image";
import { preserveNodeResources } from "@/services/generation-resources";
import { regenerateInPlace, resetGenerationResult } from "@/lib/canvas/canvas-regeneration";
import { applyGroupSelection, applyUngroupSelection, canGroupSelectedNodes, canUngroupSelectedNodes, collectGroupMemberNodes, findContainingGroupId, findGroupDropTarget, focusViewportForNode, getConnectionTargetAnchor, getGroupWrapRect, nodeBounds, normalizeConnection, snapNodesIntoGroup } from "@/lib/canvas/canvas-node-geometry";
import {
    audioExtension,
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    findRetrySourceNode,
    generationReferenceUrls,
    getGenerationCount,
    getVideoGenerationCount,
    getInputSummary,
    hasResumableVideoTask,
    hydrateAssistantImages,
    hydrateCanvasImages,
    markNodesWithDeletedStorageKeys,
    imageExtension,
    isAudioFile,
    isGenerationCanceled,
    resetInterruptedGeneration,
    resolveMetadataReferences,
    sourceNodeReferenceImages,
} from "@/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, isBuiltinNodeType as isBuiltinType, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasPluginManagerModal } from "@/components/canvas/canvas-plugin-manager-modal";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import {
    CanvasNodeType,
    type CanvasAssistantImage,
    type CanvasAssistantSession,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeImage,
    type CanvasNodeText,
    type CanvasNodeVideo,
    type CanvasNodeMetadata,
    type CanvasNodeTypeId,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

const CANVAS_NODE_CLIPBOARD = "application/x-infinite-canvas-nodes";

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

type CanvasHistoryEntry = Pick<CanvasClipboard, "nodes" | "connections"> & {
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
// Stable empty reference array prevents `... || []` from invalidating CanvasNode's React.memo on every render.
const EMPTY_REFERENCES: CanvasResourceReference[] = [];
const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;
const NODE_STATUS_IDLE = "idle" as const;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

function applyGeneratedVideo(item: CanvasNodeData, video: UploadedFile, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    const videoSize = fitNodeSize(video.width || item.width, video.height || item.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
    return {
        ...item,
        width: videoSize.width,
        height: videoSize.height,
        position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 },
        metadata: { ...item.metadata, ...videoMetadata(video), ...extra },
    };
}

function applyGeneratedVideoSlot(item: CanvasNodeData, slotId: string, patch: Partial<CanvasNodeVideo>, video?: UploadedFile, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    const existing = item.metadata?.videos || [];
    const nextVideos = existing.map((slot) => (slot.id === slotId ? { ...slot, ...patch } : slot));
    const finishedSlot = nextVideos.find((slot) => slot.id === slotId);
    const stillLoading = nextVideos.some((slot) => slot.status === NODE_STATUS_LOADING);
    const hasSuccess = nextVideos.some((slot) => slot.status === NODE_STATUS_SUCCESS && slot.content);
    const makePrimary = Boolean(finishedSlot?.content) && (!item.metadata?.primaryVideoId || item.metadata.primaryVideoId === slotId || !item.metadata?.content);
    if (!makePrimary) {
        return {
            ...item,
            metadata: {
                ...item.metadata,
                videos: nextVideos,
                ...(stillLoading ? {} : { status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : item.metadata?.errorDetails }),
            },
        };
    }
    const width = video?.width || finishedSlot?.naturalWidth || item.width;
    const height = video?.height || finishedSlot?.naturalHeight || item.height;
    const videoSize = fitNodeSize(width, height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
    const primaryMeta = video
        ? videoMetadata(video)
        : {
              content: finishedSlot!.content,
              storageKey: finishedSlot!.storageKey,
              status: NODE_STATUS_SUCCESS,
              naturalWidth: finishedSlot!.naturalWidth,
              naturalHeight: finishedSlot!.naturalHeight,
              bytes: finishedSlot!.bytes,
              mimeType: finishedSlot!.mimeType || "video/mp4",
              durationMs: finishedSlot!.durationMs,
          };
    return {
        ...item,
        width: videoSize.width,
        height: videoSize.height,
        position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 },
        metadata: {
            ...item.metadata,
            ...primaryMeta,
            ...extra,
            ...(finishedSlot?.seedanceDraftTaskId ? { seedanceDraftTaskId: finishedSlot.seedanceDraftTaskId } : {}),
            videos: nextVideos,
            primaryVideoId: slotId,
            status: stillLoading ? NODE_STATUS_LOADING : NODE_STATUS_SUCCESS,
            errorDetails: undefined,
        },
    };
}

function videoExtension(mimeType?: string) {
    return /quicktime|mov/i.test(mimeType || "") ? "mov" : "mp4";
}

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function measureFocusFrame(container: HTMLDivElement | null, nodeId: string) {
    if (!container) return {};
    const nodeRect = container.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)?.getBoundingClientRect();
    const panelRect = container.querySelector<HTMLElement>(`[data-node-id="${nodeId}"] [data-node-panel]`)?.getBoundingClientRect();
    const toolbarRect = document.querySelector<HTMLElement>(`[data-node-toolbar="${nodeId}"]`)?.getBoundingClientRect();
    const dockRect = document.querySelector<HTMLElement>("[data-canvas-bottom-toolbar]")?.getBoundingClientRect();
    const below = nodeRect && panelRect ? panelRect.bottom - nodeRect.bottom : 0;
    const above = nodeRect && toolbarRect ? nodeRect.top - toolbarRect.top : 0;
    return { above, below, bottomInset: dockRect && below > 0 ? Math.max(0, container.getBoundingClientRect().bottom - dockRect.top) : 0 };
}

function InfiniteCanvasPage() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    // Subscribe to the registry version so plugin registration changes rerender the canvas.
    const nodeRegistryVersion = useNodeRegistryVersion((state) => state.version);
    const params = useParams<{ id: string }>();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const projectId = params.id || "";
    const localAgentConnected = useAgentStore((state) => state.connected);
    const localAgentActivity = useAgentStore((state) => state.activity);
    const localAgentEnabled = useAgentStore((state) => state.enabled);
    const fragmentBootstrap = useAgentStore((state) => state.fragmentBootstrap);
    const agentPanelOpen = useAgentStore((state) => state.panelOpen);
    const toggleAgentPanel = useAgentStore((state) => state.togglePanel);
    const openAgentPanel = useAgentStore((state) => state.openPanel);
    const containerRef = useRef<HTMLDivElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    const clipboardRef = useRef<CanvasClipboard | null>(null);
    const historyRef = useRef<{ past: CanvasHistoryEntry[]; future: CanvasHistoryEntry[] }>({ past: [], future: [] });
    const lastHistoryRef = useRef<CanvasHistoryEntry | null>(null);
    const historyCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyingHistoryRef = useRef(false);
    const historyPausedRef = useRef(false);
    const rafRef = useRef<number | null>(null);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        startX: number;
        startY: number;
        startWorld: Position;
        pointer: Position;
        // Keyed by node id so drag frames look positions up in O(1) instead of scanning the array per node.
        initialSelectedNodes: Map<string, { x: number; y: number }>;
        movedIds: Set<string>;
    }>({
        isDraggingNode: false,
        hasMoved: false,
        startX: 0,
        startY: 0,
        startWorld: { x: 0, y: 0 },
        pointer: { x: 0, y: 0 },
        initialSelectedNodes: new Map(),
        movedIds: new Set(),
    });

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCanvasStore((state) => state.createProject);
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProjectTitle = useCanvasStore((state) => state.projects.find((project) => project.id === projectId)?.title);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [chatSessions, setChatSessions] = useState<CanvasAssistantSession[]>([]);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [canvasTool, setCanvasTool] = useState<"select" | "pan">("select");
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(false);
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>("lines");
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [generationHistoryOpen, setGenerationHistoryOpen] = useState(false);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [pluginManagerOpen, setPluginManagerOpen] = useState(false);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [audioCropNodeId, setAudioCropNodeId] = useState<string | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [splitNodeId, setSplitNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [hoverPreviewNodeId, setHoverPreviewNodeId] = useState<string | null>(null);
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);

    const nodesRef = useRef(nodes);
    const connectionsRef = useRef(connections);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const viewportRef = useRef(viewport);
    const focusAnimRef = useRef<number | null>(null);
    const generateNodeRef = useRef<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => Promise<void>) | null>(null);
    const connectingParamsRef = useRef(connectingParams);
    const connectionPanRef = useRef<{ pointer: Position | null; frame: number | null }>({ pointer: null, frame: null });
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const selectionBoxRef = useRef(selectionBox);
    const selectionResizeRef = useRef<Map<string, CanvasNodeData> | null>(null);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const preparingGenerationRef = useRef(new Set<string>());
    const [preparingNodeIds, setPreparingNodeIds] = useState<Set<string>>(() => new Set());
    const videoPollIdsRef = useRef(new Set<string>());
    const pasteSeqRef = useRef(0);
    const hasPendingBgTasksRef = useRef(false);

    const createHistoryEntry = useCallback(
        (): CanvasHistoryEntry => ({
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions,
            activeChatId,
            backgroundMode,
            showImageInfo,
        }),
        [activeChatId, backgroundMode, chatSessions, showImageInfo],
    );

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, liveNodesRef: nodesRef, history: historyRef.current, lastHistory: lastHistoryRef.current });
        },
        [cleanupAssetImages],
    );

    const loadedProjectRef = useRef("");
    const costPreviousNodesRef = useRef<{ projectId: string; nodes: CanvasNodeData[] }>({ projectId: "", nodes: [] });
    const backgroundFor = useCallback((nodeId: string, config: AiConfig, itemId?: string, fallback?: CanvasNodeData): BackgroundContext => ({ projectId, nodeId, itemId, billing: { ...createGenerationCostSnapshot(config, projectId, nodeId, itemId), prompt: fallback?.metadata?.prompt || nodesRef.current.find((node) => node.id === nodeId)?.metadata?.prompt }, snapshot: () => nodesRef.current.find((node) => node.id === nodeId) || fallback, connections: () => connectionsRef.current.filter((edge) => edge.toNodeId === nodeId) }), [projectId]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId) return;
        const previous = costPreviousNodesRef.current.projectId === projectId ? costPreviousNodesRef.current.nodes : [];
        void cancelFailedGenerationCosts(projectId, nodes, previous);
        costPreviousNodesRef.current = { projectId, nodes };
    }, [projectId, projectLoaded, nodes]);

    useEffect(() => {
        let notified = false;
        const started = (event: Event) => {
            const detail = (event as CustomEvent<{ projectId: string; nodeId: string }>).detail;
            if (detail.projectId !== projectId) return;
            hasPendingBgTasksRef.current = true;
            setNodes((prev) => prev.map((node) => node.id === detail.nodeId ? { ...node, metadata: { ...node.metadata, generationRecovery: "memory" } } : node));
            if (!notified) message.info("已启用后台内存生成：刷新后可继续取回，浏览器保存成功后释放。未领取保留24小时；容器重启会丢失。", 8);
            notified = true;
        };
        window.addEventListener("canvas-background-task", started);
        return () => window.removeEventListener("canvas-background-task", started);
    }, [projectId, message]);

    useEffect(() => {
        const onStorageDeleted = (event: Event) => {
            const keys = (event as CustomEvent<{ keys?: string[] }>).detail?.keys;
            if (!keys?.length) return;
            setNodes((prev) => markNodesWithDeletedStorageKeys(prev, new Set(keys)));
        };
        window.addEventListener("canvas-storage-deleted", onStorageDeleted);
        return () => window.removeEventListener("canvas-storage-deleted", onStorageDeleted);
    }, []);

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        const previous = generationRequestsRef.current.get(targetNodeId);
        if (previous?.controller !== controller) previous?.controller.abort();
        generationRequestsRef.current.set(targetNodeId, { targetNodeId, originNodeId, runningNodeId: runningId, controller });
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        const request = generationRequestsRef.current.get(targetNodeId);
        if (request?.controller === controller) generationRequestsRef.current.delete(targetNodeId);
    }, []);

    const completeVideoNodeTask = useCallback(
        async (nodeId: string, config: Parameters<typeof buildGenerationConfig>[0], prompt: string, images: Parameters<typeof createVideoGenerationTask>[2], signal: AbortSignal, extra: CanvasNodeData["metadata"] = {}, videos: ReferenceVideo[] = [], audios: ReferenceAudio[] = [], fallbackNode?: CanvasNodeData, slotId?: string) => {
            const background = backgroundFor(nodeId, config, slotId, fallbackNode);
            if (background.billing) background.billing.prompt = prompt;
            setNodes((prev) => prev.map((item) => item.id === nodeId ? {
                ...item,
                metadata: slotId
                    ? { ...item.metadata, videos: item.metadata?.videos?.map((slot) => slot.id === slotId ? { ...slot, generationCost: background.billing } : slot) }
                    : { ...item.metadata, generationCost: background.billing },
            } : item));
            const task = await createVideoGenerationTask(config, prompt, images, { signal, videos, audios, background });
            if (task.provider !== "plugin") {
                const videoTaskProvider = task.provider === "omni" ? "omni" : task.provider === "gemini" ? "gemini" : task.provider === "moyu" ? "moyu" : "openai";
                setNodes((prev) => prev.map((item) => (item.id === nodeId ? {
                    ...item,
                    metadata: slotId
                        ? { ...item.metadata, model: config.model, videos: item.metadata?.videos?.map((slot) => slot.id === slotId ? { ...slot, videoTaskId: task.id, videoTaskProvider } : slot) }
                        : { ...item.metadata, generationCost: background.billing, videoTaskId: task.id, videoTaskProvider, model: config.model },
                } : item)));
            }
            const result = await waitForVideoGenerationTask(config, task, { signal });
            const video = await storeGeneratedVideo(result);
            if (config.proxyEnabled && !video.storageKey) {
                throw new Error("视频已生成，但文件尚未成功保存到浏览器。后台结果仍保留，可点击查询原任务重试，未重新生成。");
            }
            await recordReceivedGeneration(background.billing, video);
            const draftPatch = result.draftTaskId && config.seedance.draft ? { seedanceDraftTaskId: result.draftTaskId } : {};
            setNodes((prev) => prev.map((item) => {
                if (item.id !== nodeId) return item;
                if (slotId && item.metadata?.videos?.length) {
                    return applyGeneratedVideoSlot(item, slotId, {
                        status: NODE_STATUS_SUCCESS,
                        errorDetails: undefined,
                        content: video.url,
                        storageKey: video.storageKey,
                        naturalWidth: video.width || 0,
                        naturalHeight: video.height || 0,
                        bytes: video.bytes,
                        mimeType: video.mimeType || "video/mp4",
                        durationMs: video.durationMs,
                        ...draftPatch,
                    }, video, { prompt, model: config.model, ...extra });
                }
                return applyGeneratedVideo(item, video, { prompt, model: config.model, ...draftPatch, ...extra });
            }));
        },
        [backgroundFor],
    );

    const pollVideoNodeTask = useCallback(
        async (node: CanvasNodeData, silent = false, targetVideoId?: string) => {
            const batchSlots = (node.metadata?.videos || []).filter((video) => video.videoTaskId && !video.content && (!targetVideoId || video.id === targetVideoId));
            if (batchSlots.length) {
                if (generationRequestsRef.current.has(node.id) || videoPollIdsRef.current.has(node.id)) return;
                videoPollIdsRef.current.add(node.id);
                let controller: AbortController | undefined;
                try {
                    const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
                    if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                        if (silent) {
                            setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: t("workbench.configFirst") } } : item));
                            return;
                        }
                        openConfigDialog(true);
                        return;
                    }
                    setRunningNodeId(node.id);
                    const slotIds = new Set(batchSlots.map((slot) => slot.id));
                    setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined, videos: item.metadata?.videos?.map((slot) => slotIds.has(slot.id) ? { ...slot, status: NODE_STATUS_LOADING, errorDetails: undefined } : slot) } } : item));
                    controller = startGenerationRequest(node.id, node.id, node.id);
                    await Promise.all(batchSlots.map(async (slot) => {
                        try {
                            const result = await waitForVideoGenerationTask(generationConfig, { id: slot.videoTaskId!, provider: slot.videoTaskProvider === "omni" ? "omni" : slot.videoTaskProvider === "gemini" ? "gemini" : slot.videoTaskProvider === "moyu" ? "moyu" : "openai", model: generationConfig.model }, { signal: controller!.signal });
                            const video = await storeGeneratedVideo(result);
                            await recordReceivedGeneration(slot.generationCost, video);
                            setNodes((prev) => prev.map((item) => item.id === node.id ? applyGeneratedVideoSlot(item, slot.id, { status: NODE_STATUS_SUCCESS, errorDetails: undefined, content: video.url, storageKey: video.storageKey, naturalWidth: video.width || 0, naturalHeight: video.height || 0, bytes: video.bytes, mimeType: video.mimeType || "video/mp4", durationMs: video.durationMs }, video, { prompt: item.metadata?.prompt, model: generationConfig.model, size: generationConfig.size, seconds: generationConfig.videoSeconds, vquality: generationConfig.vquality, generateAudio: generationConfig.videoGenerateAudio, watermark: generationConfig.videoWatermark, videoMode: generationConfig.videoMode }) : item));
                        } catch (error) {
                            if (isGenerationCanceled(error)) return;
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            await cancelGenerationCosts(projectId, node.id, slot.id);
                            message.error(errorDetails);
                            setNodes((prev) => prev.map((item) => {
                                if (item.id !== node.id) return item;
                                const videos = item.metadata?.videos?.map((current) => current.id === slot.id ? { ...current, status: NODE_STATUS_ERROR, errorDetails, ...(isVideoTaskFailed(error) ? { videoTaskId: undefined } : {}) } : current);
                                const stillLoading = videos?.some((current) => current.status === NODE_STATUS_LOADING);
                                const hasSuccess = videos?.some((current) => current.status === NODE_STATUS_SUCCESS && current.content) || Boolean(item.metadata?.content);
                                return { ...item, metadata: { ...item.metadata, ...(stillLoading ? {} : { status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : errorDetails }), videos } };
                            }));
                        }
                    }));
                } finally {
                    videoPollIdsRef.current.delete(node.id);
                    if (controller) {
                        finishGenerationRequest(node.id, controller);
                        setRunningNodeId((current) => (current === node.id ? null : current));
                    }
                }
                return;
            }
            const taskId = node.metadata?.videoTaskId;
            if (!taskId || node.metadata?.content || generationRequestsRef.current.has(node.id) || videoPollIdsRef.current.has(node.id)) return;
            videoPollIdsRef.current.add(node.id);
            let controller: AbortController | undefined;
            try {
                const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
                if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                    if (silent) {
                        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: t("workbench.configFirst") } } : item)));
                        return;
                    }
                    openConfigDialog(true);
                    return;
                }
                setRunningNodeId(node.id);
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
                controller = startGenerationRequest(node.id, node.id, node.id);
                const video = await storeGeneratedVideo(await waitForVideoGenerationTask(generationConfig, { id: taskId, provider: node.metadata?.videoTaskProvider === "omni" ? "omni" : node.metadata?.videoTaskProvider === "gemini" ? "gemini" : node.metadata?.videoTaskProvider === "moyu" ? "moyu" : "openai", model: generationConfig.model }, { signal: controller.signal }));
                await recordReceivedGeneration(node.metadata?.generationCost, video);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? applyGeneratedVideo(item, video, {
                                  prompt: item.metadata?.prompt,
                                  model: generationConfig.model,
                                  size: generationConfig.size,
                                  seconds: generationConfig.videoSeconds,
                                  vquality: generationConfig.vquality,
                                  generateAudio: generationConfig.videoGenerateAudio,
                                  watermark: generationConfig.videoWatermark,
                                  videoMode: generationConfig.videoMode,
                              })
                            : item,
                    ),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                await cancelGenerationCosts(projectId, node.id);
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : errorDetails,
                                      ...(isVideoTaskFailed(error) ? { videoTaskId: undefined } : {}),
                                  },
                              }
                            : item,
                    ),
                );
            } finally {
                videoPollIdsRef.current.delete(node.id);
                if (controller) {
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                }
            }
        },
        [projectId, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const stopGenerationByRunningId = useCallback((runningId: string) => {
        const affectedNodeIds = new Set<string>();
        generationRequestsRef.current.forEach((request) => {
            if (request.runningNodeId !== runningId) return;
            request.controller.abort();
            generationRequestsRef.current.delete(request.targetNodeId);
            affectedNodeIds.add(request.targetNodeId);
            affectedNodeIds.add(request.originNodeId);
        });
        setRunningNodeId((current) => (current === runningId ? null : current));
        if (!affectedNodeIds.size) return;
        void discardBackgroundTasks(projectId, affectedNodeIds).catch(() => message.warning("后台任务释放失败，将按24小时保留期清理；未重新生成。"));
        setNodes((prev) =>
            prev.map((node) =>
                affectedNodeIds.has(node.id) && node.metadata?.status === NODE_STATUS_LOADING
                    ? {
                          ...node,
                          metadata: {
                              ...node.metadata,
                              status: node.metadata.content ? NODE_STATUS_SUCCESS : NODE_STATUS_IDLE,
                              errorDetails: undefined,
                              images: node.metadata.images?.map((image) => (image.status === NODE_STATUS_LOADING ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("common.requestCanceled") } : image)),
                              videos: node.metadata.videos?.map((video) => (video.status === NODE_STATUS_LOADING ? { ...video, status: NODE_STATUS_ERROR, errorDetails: t("common.requestCanceled") } : video)),
                              texts: node.metadata.texts?.map((text) => (text.status === NODE_STATUS_LOADING ? { ...text, status: NODE_STATUS_ERROR, errorDetails: t("common.requestCanceled") } : text)),
                          },
                      }
                    : node,
            ),
        );
    }, [t, projectId, message]);

    const confirmStopGeneration = useCallback(
        (nodeId: string) => {
            modal.confirm({
                title: t("canvas.projectPage.stopTitle"),
                content: t("canvas.projectPage.stopDescription"),
                okText: t("canvas.projectPage.stop"),
                cancelText: t("canvas.projectPage.continue"),
                okButtonProps: { danger: true },
                onOk: () => stopGenerationByRunningId(nodeId),
            });
        },
        [modal, stopGenerationByRunningId, t],
    );

    useEffect(() => {
        if (!hydrated) return;
        let cancelled = false;
        loadedProjectRef.current = "";
        setProjectLoaded(false);
        setAudioCropNodeId(null);
        const project = openProject(projectId);
        if (!project) {
            navigate("/canvas", { replace: true });
            return;
        }

        const restore = async () => {
            const tasks = await backgroundTasks(projectId);
            hasPendingBgTasksRef.current = tasks.length > 0;
            let restored = project.nodes;
            let restoredConnections = project.connections;
            for (const task of tasks) {
                if (!restored.some((node) => node.id === task.nodeId)) {
                    restored = [...restored, task.snapshot];
                    restoredConnections = [...new Map([...restoredConnections, ...(task.connections || [])].map((edge) => [edge.id, edge])).values()];
                }
                restored = restored.map((node) => {
                    if (node.id !== task.nodeId) return node;
                    if (task.saved) return applyBackgroundResult(node, task, task.saved);
                    // Admission can precede the debounced canvas write: never ACK an older successful result.
                    const metadata: NonNullable<CanvasNodeData["metadata"]> = { ...task.snapshot.metadata, ...node.metadata, status: NODE_STATUS_LOADING, generationRecovery: "memory", errorDetails: undefined };
                    if (task.itemId && task.kind.endsWith("image")) {
                        const images = metadata.images || [];
                        const slot = task.snapshot.metadata?.images?.find((image) => image.id === task.itemId);
                        metadata.images = (images.some((image) => image.id === task.itemId) ? images : [...images, ...(slot ? [slot] : [])]).map((image) => image.id === task.itemId ? { ...image, status: "loading", errorDetails: undefined } : image);
                    }
                    if (task.itemId && task.kind.endsWith("video")) {
                        const videos = metadata.videos || [];
                        const slot = task.snapshot.metadata?.videos?.find((video) => video.id === task.itemId);
                        metadata.videos = (videos.some((video) => video.id === task.itemId) ? videos : [...videos, ...(slot ? [slot] : [])]).map((video) => video.id === task.itemId ? { ...video, status: "loading", errorDetails: undefined } : video);
                    }
                    if (task.itemId && task.kind.endsWith("text")) {
                        const texts = metadata.texts || [];
                        const slot = task.snapshot.metadata?.texts?.find((text) => text.id === task.itemId);
                        metadata.texts = (texts.some((text) => text.id === task.itemId) ? texts : [...texts, ...(slot ? [slot] : [])]).map((text) => text.id === task.itemId ? { ...text, status: "loading", errorDetails: undefined } : text);
                    }
                    return { ...node, metadata };
                });
            }
            restored = restored.map((node) => {
                const pending = tasks.filter((task) => task.nodeId === node.id && !task.saved);
                if (!pending.some((task) => task.itemId)) return node;
                const admitted = new Set(pending.map((task) => task.itemId));
                const interrupted = "页面关闭前尚未提交后台任务，未自动重新生成。";
                return { ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((image) => image.status === "loading" && !admitted.has(image.id) ? { ...image, status: "error", errorDetails: interrupted } : image), videos: node.metadata?.videos?.map((video) => video.status === "loading" && !admitted.has(video.id) ? { ...video, status: "error", errorDetails: interrupted } : video), texts: node.metadata?.texts?.map((text) => text.status === "loading" && !admitted.has(text.id) ? { ...text, status: "error", errorDetails: interrupted } : text) } };
            });
            const restoredNodes = await hydrateCanvasImages(resetInterruptedGeneration(restored, new Set(tasks.filter((task) => !task.saved).map((task) => task.nodeId))));
            const restoredSessions = await hydrateAssistantImages(project.chatSessions || []);
            if (cancelled) return;
            loadedProjectRef.current = projectId;
            setNodes(restoredNodes);
            setConnections(restoredConnections);
            setChatSessions(restoredSessions);
            setActiveChatId(project.activeChatId || null);
            setBackgroundMode(project.backgroundMode);
            setShowImageInfo(project.showImageInfo || false);
            setViewport(project.viewport);
            historyRef.current = { past: [], future: [] };
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
            lastHistoryRef.current = {
                nodes: restoredNodes,
                connections: restoredConnections,
                chatSessions: restoredSessions,
                activeChatId: project.activeChatId || null,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
            };
            setHistoryState({ canUndo: false, canRedo: false });
            setProjectLoaded(true);
        };
        void restore().catch(() => { if (!cancelled) message.error("画布或后台任务凭据读取失败，未提交新的生成请求。"); });
        return () => { cancelled = true; };
    }, [hydrated, navigate, openProject, projectId, message]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId) return;
        nodesRef.current.filter(hasResumableVideoTask).forEach((node) => void pollVideoNodeTask(node, true));
        // Resume once after the current canvas is restored, not on later config identity changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectLoaded]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId) return;
        const controller = new AbortController();
        void backgroundTasks(projectId).then((tasks) => Promise.all(tasks.filter((task) => !task.saved && (!task.plugin || task.plugin.index === 0)).map(async (task) => {
            if (controller.signal.aborted) return;
            const node = nodesRef.current.find((item) => item.id === task.nodeId) || task.snapshot;
            try {
                setNodes((prev) => prev.map((item) => item.id === task.nodeId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined, images: item.metadata?.images?.map((image) => image.id === task.itemId ? { ...image, status: "loading", errorDetails: undefined } : image), videos: item.metadata?.videos?.map((video) => video.id === task.itemId ? { ...video, status: "loading", errorDetails: undefined } : video), texts: item.metadata?.texts?.map((text) => text.id === task.itemId ? { ...text, status: "loading", errorDetails: undefined } : text) } } : item));
                const saved = await recoverBackgroundResult(task, node, controller.signal);
                if (!controller.signal.aborted) setNodes((prev) => prev.map((item) => item.id === task.nodeId ? applyBackgroundResult(item, task, saved) : item));
            } catch (error) {
                if (controller.signal.aborted) return;
                const errorDetails = `${error instanceof Error ? error.message : "后台结果获取失败"}（可再次查询原任务，不会自动重新生成。）`;
                setNodes((prev) => prev.map((item) => item.id === task.nodeId ? { ...item, metadata: { ...item.metadata, generationRecovery: "memory", status: item.metadata?.content && (item.metadata?.images?.length || item.metadata?.videos?.length) ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: item.metadata?.content && (item.metadata?.images?.length || item.metadata?.videos?.length) ? undefined : errorDetails, images: item.metadata?.images?.map((image) => (!task.itemId || image.id === task.itemId) && image.status === "loading" ? { ...image, status: "error", errorDetails } : image), videos: item.metadata?.videos?.map((video) => (!task.itemId || video.id === task.itemId) && video.status === "loading" ? { ...video, status: "error", errorDetails } : video), texts: item.metadata?.texts?.map((text) => (!task.itemId || text.id === task.itemId) && text.status === "loading" ? { ...text, status: "error", errorDetails } : text) } } : item));
            }
        }))).catch(() => message.error("读取后台任务凭据失败，未重新提交生成。"));
        return () => controller.abort();
    }, [projectLoaded, projectId, message]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId || !hasPendingBgTasksRef.current) return;
        void acknowledgeSavedBackgroundTasks(projectId, nodes)
            .then((remaining) => {
                if (remaining === 0) hasPendingBgTasksRef.current = false;
            })
            .catch(() => message.warning("素材已保存，但后台内存释放失败；刷新后会再次确认，最晚24小时清理。"));
    }, [nodes, projectLoaded, projectId, message]);

    useEffect(() => {
        if (!projectLoaded || !["new", "recent", "choose"].includes(searchParams.get("mode") || "")) return;
        if (!searchParams.has("agentUrl") && !localAgentEnabled && !fragmentBootstrap) openAgentPanel();
    }, [fragmentBootstrap, localAgentEnabled, openAgentPanel, projectLoaded, searchParams]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId || applyingHistoryRef.current || historyPausedRef.current) return;
        const next = createHistoryEntry();
        const previous = lastHistoryRef.current;
        if (
            previous?.nodes === next.nodes &&
            previous.connections === next.connections &&
            previous.chatSessions === next.chatSessions &&
            previous.activeChatId === next.activeChatId &&
            previous.backgroundMode === next.backgroundMode &&
            previous.showImageInfo === next.showImageInfo
        )
            return;

        if (historyCommitTimerRef.current) clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = setTimeout(() => {
            const current = createHistoryEntry();
            const last = lastHistoryRef.current;
            if (!last) return;
            historyRef.current.past = [...historyRef.current.past.slice(-49), last];
            historyRef.current.future = [];
            setHistoryState({ canUndo: true, canRedo: false });
            lastHistoryRef.current = current;
            historyCommitTimerRef.current = null;
        }, 180);

        return () => {
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
        };
    }, [activeChatId, backgroundMode, chatSessions, connections, createHistoryEntry, nodes, projectLoaded, showImageInfo]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId || historyPausedRef.current) return;
        updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
    }, [activeChatId, backgroundMode, chatSessions, connections, nodes, projectId, projectLoaded, showImageInfo, updateProject]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (!projectLoaded || loadedProjectRef.current !== projectId) return;
        if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        viewportSaveTimerRef.current = setTimeout(() => {
            updateProject(projectId, { viewport: viewportRef.current });
            viewportSaveTimerRef.current = null;
        }, 500);
        return () => {
            if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        };
    }, [projectId, projectLoaded, updateProject, viewport]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, connections, selectedNodeIds, viewport, connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    useEffect(() => {
        if (!projectLoaded) return;
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, [projectLoaded]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const stopConnectionPan = useCallback(() => {
        if (connectionPanRef.current.frame !== null) cancelAnimationFrame(connectionPanRef.current.frame);
        connectionPanRef.current = { pointer: null, frame: null };
    }, []);

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            stopConnectionPan();
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, [stopConnectionPan]);

    const keepNodeToolbar = useCallback(
        (nodeId: string) => {
            if (nodeDraggingRef.current || nodeImageSettingsOpen || !selectedNodeIdsRef.current.has(nodeId)) return;
            setToolbarNodeId(nodeId);
        },
        [nodeImageSettingsOpen],
    );

    const hideNodeToolbar = useCallback(() => {}, []);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            const selectedSourceIds = current.nodeIds?.length ? current.nodeIds : [current.nodeId];
            const candidateConnections = selectedSourceIds.flatMap((selectedNodeId) => {
                if (selectedNodeId === targetNodeId) return [];
                const connection = current.nodeIds?.length && current.handleType === "target"
                    ? normalizeConnection(targetNodeId, selectedNodeId, nodesRef.current, "source")
                    : normalizeConnection(selectedNodeId, targetNodeId, nodesRef.current, current.handleType);
                return connection ? [connection] : [];
            });
            if (!candidateConnections.length) {
                message.warning(t("canvas.projectPage.configConnection"));
                return;
            }
            setConnections((previous) => {
                const existing = new Set(previous.map((connection) => `${connection.fromNodeId}:${connection.toNodeId}`));
                const additions = candidateConnections
                    .filter((connection) => !existing.has(`${connection.fromNodeId}:${connection.toNodeId}`))
                    .map((connection) => ({ id: nanoid(), ...connection }));
                return additions.length ? [...previous, ...additions] : previous;
            });
            setContextMenu(null);
        },
        [message, t],
    );

    const createConnectedNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio, pending: PendingConnectionCreate) => {
            const metadata = type === CanvasNodeType.Config ? { model: effectiveConfig.imageModel || effectiveConfig.model, size: effectiveConfig.size, count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count) } : undefined;
            const newNode = createCanvasNode(type, pending.position, metadata);
            const selectedSourceIds = pending.connection.nodeIds?.length ? pending.connection.nodeIds : [pending.connection.nodeId];
            const connections = selectedSourceIds.flatMap((selectedNodeId) => {
                const connection = pending.connection.nodeIds?.length && pending.connection.handleType === "target"
                    ? normalizeConnection(newNode.id, selectedNodeId, [...nodesRef.current, newNode], "source")
                    : normalizeConnection(selectedNodeId, newNode.id, [...nodesRef.current, newNode], pending.connection.handleType);
                return connection ? [connection] : [];
            });
            if (!connections.length) {
                message.warning(t("canvas.projectPage.configConnection"));
                return;
            }
            setNodes((prev) => [...prev, newNode]);
            setConnections((prev) => [...prev, ...connections.map((connection) => ({ id: nanoid(), ...connection }))]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio) setDialogNodeId(newNode.id);
            setPendingConnectionCreate(null);
            setConnecting(null);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, setConnecting, t],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.05);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestNodeId: string | null = null;
            let bestPriority = Number.POSITIVE_INFINITY;

            [...nodesRef.current]
                .reverse()
                .forEach((node) => {
                    const anchor = getConnectionTargetAnchor(node, current);
                    const dx = world.x - anchor.x;
                    const dy = world.y - anchor.y;
                    const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                    const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                    const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                    if (!hitsHandle && !hitsInside && !hitsExpanded) return;
                    isNearNode = true;
                    const selectedSourceIds = current.nodeIds?.length ? current.nodeIds : [current.nodeId];
                    if (selectedSourceIds.includes(node.id)) return;
                    const canConnect = selectedSourceIds.some((selectedNodeId) => {
                        const connection = current.nodeIds?.length && current.handleType === "target"
                            ? normalizeConnection(node.id, selectedNodeId, nodesRef.current, "source")
                            : normalizeConnection(selectedNodeId, node.id, nodesRef.current, current.handleType);
                        return Boolean(connection);
                    });
                    if (!canConnect) return;

                    const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                    if (priority < bestPriority) {
                        bestNodeId = node.id;
                        bestPriority = priority;
                    }
                });

            return { nodeId: bestNodeId, isNearNode };
        },
        [screenToCanvas],
    );

    const scheduleConnectionPan = useCallback(() => {
        if (connectionPanRef.current.frame !== null) return;
        let previousTime = performance.now();
        const frame = (time: number) => {
            connectionPanRef.current.frame = null;
            const { pointer } = connectionPanRef.current;
            const connection = connectingParamsRef.current;
            const rect = containerRef.current?.getBoundingClientRect();
            if (!pointer || !connection || pendingConnectionCreateRef.current || !rect) return;
            const delta = canvasEdgePan(pointer, rect, time - previousTime);
            previousTime = time;
            if (delta.x || delta.y) {
                const current = viewportRef.current;
                const next = { ...current, x: current.x + delta.x, y: current.y + delta.y };
                viewportRef.current = next;
                setViewport(next);
            }
            // Recompute against the moved viewport even while the pointer is stationary.
            setMouseWorld(screenToCanvas(pointer.x, pointer.y));
            const target = getConnectionDropTarget(pointer.x, pointer.y, connection).nodeId;
            connectionTargetNodeIdRef.current = target;
            setConnectionTargetNodeId(target);
            if (delta.active) connectionPanRef.current.frame = requestAnimationFrame(frame);
        };
        connectionPanRef.current.frame = requestAnimationFrame(frame);
    }, [getConnectionDropTarget, screenToCanvas]);

    const viewBounds = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const left = -viewport.x / viewport.k - padding;
        const top = -viewport.y / viewport.k - padding;
        return { left, top, right: left + width / viewport.k + padding * 2, bottom: top + height / viewport.k + padding * 2 };
        // `nodes` keeps the container rect re-read on node changes, matching the previous behaviour when the container resizes without a size update.
    }, [nodes, size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const visibleNodes = useMemo(
        () => nodes.filter((node) => node.position.x + node.width > viewBounds.left && node.position.x < viewBounds.right && node.position.y + node.height > viewBounds.top && node.position.y < viewBounds.bottom),
        [nodes, viewBounds],
    );

    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

    // Connections are culled like nodes; a cubic curve stays inside its control-point hull, so endpoint bounds widened by the curvature is a safe test.
    const visibleConnections = useMemo(
        () =>
            connections.flatMap((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                if (!from || !to) return [];
                const startX = from.position.x + from.width;
                const startY = from.position.y + from.height / 2;
                const endX = to.position.x;
                const endY = to.position.y + to.height / 2;
                const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
                const inView =
                    Math.max(startX + curvature, endX) > viewBounds.left && Math.min(startX, endX - curvature) < viewBounds.right && Math.max(startY, endY) > viewBounds.top && Math.min(startY, endY) < viewBounds.bottom;
                return inView ? [{ connection, from, to }] : [];
            }),
        [connections, nodeById, viewBounds],
    );
    // The toolbar follows a single selected node selected by click, creation, marquee, or keyboard.
    // It stays hidden for multi-selection and while isNodeDragging is true.
    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = (toolbarNodeId ? nodeById.get(toolbarNodeId) || null : null) || (singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null);
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const audioCropNode = audioCropNodeId ? nodeById.get(audioCropNodeId) || null : null;
    const maskEditNode = maskEditNodeId ? nodeById.get(maskEditNodeId) || null : null;
    const splitNode = splitNodeId ? nodeById.get(splitNodeId) || null : null;
    const upscaleNode = upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null;
    const superResolveNode = superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const contextMenuNode = contextMenu?.type === "node" ? nodeById.get(contextMenu.nodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    const previewBatchImage = previewImageId ? previewNode?.metadata?.images?.find((image) => image.id === previewImageId) : undefined;
    const previewContent = previewImageId ? previewBatchImage?.content : previewNode?.metadata?.content;
    const previewStorageKey = previewImageId ? previewBatchImage?.storageKey : previewNode?.metadata?.storageKey;
    const cropImageSrc = useResolvedImageTarget(cropNode?.metadata?.storageKey, cropNode?.metadata?.content);
    const maskEditImageSrc = useResolvedImageTarget(maskEditNode?.metadata?.storageKey, maskEditNode?.metadata?.content);
    const splitImageSrc = useResolvedImageTarget(splitNode?.metadata?.storageKey, splitNode?.metadata?.content);
    const upscaleImageSrc = useResolvedImageTarget(upscaleNode?.metadata?.storageKey, upscaleNode?.metadata?.content);
    const angleImageSrc = useResolvedImageTarget(angleNode?.metadata?.storageKey, angleNode?.metadata?.content);
    const previewImageSrc = useResolvedImageTarget(previewStorageKey, previewContent);
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const selectedNodes = useMemo(() => nodes.filter((node) => selectedNodeIds.has(node.id)), [nodes, selectedNodeIds]);
    const canGroupSelection = canGroupSelectedNodes(selectedNodeIds, nodes);
    const canUngroupSelection = canUngroupSelectedNodes(selectedNodeIds, nodes);
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const groupChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId) map.set(groupId, (map.get(groupId) || 0) + 1);
        });
        return map;
    }, [nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        const addNode = (nodeId: string) => {
            nodeIds.add(nodeId);
            if (nodeById.get(nodeId)?.type === CanvasNodeType.Group) nodes.forEach((node) => node.metadata?.groupId === nodeId && nodeIds.add(node.id));
        };
        addNode(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            addNode(connection.fromNodeId);
            addNode(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections, nodeById, nodes]);

    const configInputsById = useMemo(() => {
        const map = new Map<string, NodeGenerationInput[]>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Config) return;
            map.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections));
        });
        return map;
    }, [connections, nodes]);
    const mentionReferencesByNodeId = useMemo(() => {
        const map = new Map<string, ReturnType<typeof buildNodeMentionReferences>>();
        nodes.forEach((node) => {
            if (node.type === CanvasNodeType.Text || node.id === dialogNodeId) map.set(node.id, buildNodeMentionReferences(node, nodes, connections));
            else map.set(node.id, EMPTY_REFERENCES);
        });
        return map;
    }, [connections, dialogNodeId, nodes]);
    const connectedNodesByNodeId = useMemo(() => {
        const map = new Map<string, CanvasNodeData[]>();
        connections.forEach((connection) => {
            const source = nodeById.get(connection.fromNodeId);
            if (!source) return;
            const connected = map.get(connection.toNodeId);
            if (connected) connected.push(source);
            else map.set(connection.toNodeId, [source]);
        });
        return map;
    }, [connections, nodeById]);
    const referenceConnectedNodeIds = useMemo(() => new Set([referencePickerNodeId, ...(referencePickerNodeId ? connectedNodesByNodeId.get(referencePickerNodeId)?.flatMap((node) => node.type === CanvasNodeType.Group ? [node.id, ...getGroupResourceNodes(node.id, nodes).map((child) => child.id)] : [node.id]) || [] : [])].filter((id): id is string => Boolean(id))), [connectedNodesByNodeId, nodes, referencePickerNodeId]);
    const { applyAgentOps } = useAgentBridge({
        projectId,
        title: currentProjectTitle,
        nodes,
        connections,
        selectedNodeIds,
        viewport,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        generateNodeRef,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setViewport,
        setContextMenu,
    });

    const { pluginHost, renderPluginPanel, buildNodeToolbarItems } = usePluginHost({
        effectiveConfig,
        isAiConfigReady,
        openConfigDialog,
        theme,
        nodesRef,
        connectionsRef,
        viewportRef,
        setNodes,
        setDialogNodeId,
        applyAgentOps,
    });
    const createNode = useCallback(
        (type: CanvasNodeTypeId, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const newNode = createCanvasNode(type, targetPosition, configMetadata);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            const definition = getNodeDefinition(type);
            // Display-only plugin nodes with hidePanel do not open a panel; custom Panels require autoOpenPanel on creation.
            // Plugin nodes declaring useBuiltinPanel open the built-in generation panel on creation, like image nodes.
            // Built-in image, video, and config nodes retain their existing open-on-create behavior.
            const wantsPanel = definition?.hidePanel
                ? false
                : definition?.Panel
                  ? Boolean(definition.autoOpenPanel)
                  : definition?.useBuiltinPanel
                    ? true
                    : isBuiltinType(type) && type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group;
            if (wantsPanel) setDialogNodeId(newNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, getCanvasCenter],
    );

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            void discardBackgroundTasks(projectId, allIds).catch(() => message.warning("节点已删除，后台内存暂未释放，将按24小时保留期清理。"));
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                return next.map((node) => {
                    const groupId = node.metadata?.groupId;
                    if (groupId && allIds.has(groupId)) return { ...node, metadata: { ...node.metadata, groupId: undefined } };
                    return node;
                });
            });
            setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setAudioCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            setRunningNodeId((current) => (current && allIds.has(current) ? null : current));
            setReferencePickerNodeId((current) => (current && allIds.has(current) ? null : current));
            setExpandedBatchNodeIds((current) => new Set([...current].filter((nodeId) => !allIds.has(nodeId))));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)), chatSessions });
        },
        [chatSessions, cleanupCanvasFiles, projectId, message],
    );

    const groupSelection = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        const members = collectGroupMemberNodes(selectedIds, nodesRef.current);
        if (members.length < 2) return;
        const rect = getGroupWrapRect(members);
        const created = createCanvasNode(CanvasNodeType.Group, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        const result = applyGroupSelection(selectedIds, nodesRef.current, connectionsRef.current, { ...created, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height });
        if (!result) return;
        setNodes(result.nodes);
        setConnections(result.connections);
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setToolbarNodeId(result.selectedIds[0] || null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, []);

    const ungroupSelection = useCallback((ids?: Set<string>) => {
        const result = applyUngroupSelection(ids || selectedNodeIdsRef.current, nodesRef.current, connectionsRef.current);
        if (!result) return;
        setNodes(result.nodes);
        setConnections(result.connections);
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setToolbarNodeId(result.selectedIds.length === 1 ? result.selectedIds[0] : null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, []);

    const deleteConnection = useCallback((connectionId: string) => {
        setConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, []);

    const disconnectNodeReference = useCallback((fromNodeId: string, toNodeId: string) => {
        setConnections((prev) => prev.filter((connection) => connection.fromNodeId !== fromNodeId || connection.toNodeId !== toNodeId));
    }, []);

    const startNodeReferenceSelection = useCallback((nodeId: string) => {
        setReferencePickerNodeId(nodeId);
        setSelectedNodeIds(new Set([nodeId]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
    }, []);

    const exitNodeReferenceSelection = useCallback(() => {
        if (!referencePickerNodeId) return;
        setSelectedNodeIds(new Set([referencePickerNodeId]));
        setDialogNodeId(referencePickerNodeId);
        setReferencePickerNodeId(null);
    }, [referencePickerNodeId]);

    const selectNodeReference = useCallback((fromNodeId: string) => {
        if (!referencePickerNodeId || referenceConnectedNodeIds.has(fromNodeId)) return;
        const source = nodesRef.current.find((node) => node.id === fromNodeId);
        if (!source || !isCanvasReferenceNode(source, nodesRef.current)) return;
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId, toNodeId: referencePickerNodeId }]);
    }, [referenceConnectedNodeIds, referencePickerNodeId]);

    useEffect(() => {
        if (!referencePickerNodeId) return;
        const exit = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            exitNodeReferenceSelection();
        };
        window.addEventListener("keydown", exit, true);
        return () => window.removeEventListener("keydown", exit, true);
    }, [exitNodeReferenceSelection, referencePickerNodeId]);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const clearCanvas = useCallback(() => {
        void discardBackgroundTasks(projectId, new Set(nodesRef.current.map((node) => node.id))).catch(() => message.warning("后台内存暂未释放，将按24小时保留期清理。"));
        setNodes([]);
        setConnections([]);
        setInfoNodeId(null);
        setCropNodeId(null);
        setAudioCropNodeId(null);
        setMaskEditNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [], chatSessions: [] });
    }, [cleanupCanvasFiles, deselectCanvas, projectId, message]);

    const duplicateNode = useCallback((nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;

        const id = `${source.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const next: CanvasNodeData = {
            ...source,
            id,
            title: `${source.title} Copy`,
            position: { x: source.position.x + 36, y: source.position.y + 36 },
            metadata: copyNodeMetadata(source.metadata),
        };
        const referenceConnections = connectionsRef.current.filter((connection) => connection.toNodeId === nodeId).map((connection) => ({ ...connection, id: nanoid(), toNodeId: id }));

        setNodes((prev) => [...prev, next]);
        setConnections((prev) => [...prev, ...referenceConnections]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        if (next.type !== CanvasNodeType.Group) setDialogNodeId(id);
    }, []);

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return false;

        const copiedNodes = nodesRef.current
            .filter((node) => selectedIds.has(node.id))
            .map((node) => ({
                ...node,
                position: { ...node.position },
                metadata: copyNodeMetadata(node.metadata),
            }));

        if (!copiedNodes.length) return false;

        clipboardRef.current = {
            nodes: copiedNodes,
            connections: connectionsRef.current.filter((connection) => selectedIds.has(connection.toNodeId)).map((connection) => ({ ...connection })),
        };
        return true;
    }, []);

    const pasteCopiedNodes = useCallback(() => {
        const clipboard = clipboardRef.current;
        if (!clipboard?.nodes.length) return false;

        const center = getCanvasCenter();
        const bounds = clipboard.nodes.reduce(
            (acc, node) => ({
                left: Math.min(acc.left, node.position.x),
                top: Math.min(acc.top, node.position.y),
                right: Math.max(acc.right, node.position.x + node.width),
                bottom: Math.max(acc.bottom, node.position.y + node.height),
            }),
            { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        const dx = center.x - (bounds.left + bounds.right) / 2;
        const dy = center.y - (bounds.top + bounds.bottom) / 2;
        const idMap = new Map<string, string>();
        const nextNodes = clipboard.nodes.map((node, index) => {
            const id = `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
            return {
                ...node,
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: {
                    x: node.position.x + dx,
                    y: node.position.y + dy,
                },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            };
        });

        const pastedNodes = nextNodes.map((node) => {
            const groupId = node.metadata?.groupId;
            const markupId = node.metadata?.gptImage?.markupNodeId;
            if (!groupId && !(markupId && idMap.has(markupId))) return node;
            return { ...node, metadata: { ...node.metadata, ...(groupId ? { groupId: idMap.get(groupId) } : {}), ...(markupId && idMap.has(markupId) ? { gptImage: { ...node.metadata?.gptImage, markupNodeId: idMap.get(markupId) } } : {}) } };
        });

        const nextConnections = clipboard.connections.flatMap((connection, index) => {
            const toNodeId = idMap.get(connection.toNodeId);
            if (!toNodeId || (!idMap.has(connection.fromNodeId) && !nodesRef.current.some((node) => node.id === connection.fromNodeId))) return [];
            return [
                {
                    ...connection,
                    id: `conn-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
                    fromNodeId: idMap.get(connection.fromNodeId) ?? connection.fromNodeId,
                    toNodeId,
                },
            ];
        });

        setNodes((prev) => [...prev, ...pastedNodes]);
        setConnections((prev) => [...prev, ...nextConnections]);
        setSelectedNodeIds(new Set(pastedNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(pastedNodes[0]?.type === CanvasNodeType.Group ? null : pastedNodes[0]?.id || null);
        return true;
    }, [getCanvasCenter]);

    const resetViewport = useCallback(() => {
        setViewport({ x: size.width / 2, y: size.height / 2, k: 1 });
        setContextMenu(null);
    }, [size.height, size.width]);

    const focusNode = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return;
            setHoverPreviewNodeId(null);
            const target = focusViewportForNode(node, size, measureFocusFrame(containerRef.current, nodeId));
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setContextMenu(null);

            if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
            const start = { ...viewportRef.current };
            const duration = 450;
            const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
            let startTime: number | null = null;
            const step = (now: number) => {
                if (startTime === null) startTime = now;
                const progress = Math.min((now - startTime) / duration, 1);
                const t = easeOutCubic(progress);
                setViewport({ x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t, k: start.k + (target.k - start.k) * t });
                focusAnimRef.current = progress < 1 ? requestAnimationFrame(step) : null;
            };
            focusAnimRef.current = requestAnimationFrame(step);
        },
        [size.height, size.width],
    );

    const focusNodeRef = useRef(focusNode);
    useEffect(() => {
        focusNodeRef.current = focusNode;
    }, [focusNode]);

    const focusSelectedNode = useCallback(() => {
        const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
        if (selected.length === 1) return focusNode(selected[0].id);
        if (!selected.length) return;
        const bounds = nodeBounds(selected);
        if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
        setViewport(focusViewportForNode({ position: { x: bounds.left, y: bounds.top }, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top }, size));
    }, [focusNode, size]);

    useEffect(() => () => void (focusAnimRef.current && cancelAnimationFrame(focusAnimRef.current)), []);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = Math.min(Math.max(scale, 0.05), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    const applyHistory = useCallback((entry: CanvasHistoryEntry) => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        applyingHistoryRef.current = true;
        setNodes(entry.nodes);
        setConnections(entry.connections);
        setChatSessions(entry.chatSessions);
        setActiveChatId(entry.activeChatId);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setTimeout(() => {
            lastHistoryRef.current = entry;
            applyingHistoryRef.current = false;
            setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
        });
    }, []);

    const undoCanvas = useCallback(() => {
        const previous = historyRef.current.past.pop();
        const current = lastHistoryRef.current;
        if (!previous || !current) return;
        historyRef.current.future.push(current);
        applyHistory(previous);
    }, [applyHistory]);

    const redoCanvas = useCallback(() => {
        const next = historyRef.current.future.pop();
        const current = lastHistoryRef.current;
        if (!next || !current) return;
        historyRef.current.past.push(current);
        applyHistory(next);
    }, [applyHistory]);

    const createAndOpenProject = useCallback(() => {
        const id = createProject(t("canvas.defaultTitle", { count: useCanvasStore.getState().projects.length + 1 }));
        navigate(`/canvas/${id}`);
    }, [createProject, navigate, t]);

    const deleteCurrentProject = useCallback(() => {
        void discardBackgroundTasks(projectId, new Set(nodesRef.current.map((node) => node.id))).catch(() => message.warning("画布已删除，后台内存暂未释放，将按24小时保留期清理。"));
        deleteProjects([projectId]);
        cleanupAssetImages();
        navigate("/canvas");
    }, [cleanupAssetImages, deleteProjects, navigate, projectId, message]);

    const exportCurrentProject = useCallback(async () => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return message.error(t("canvas.projectPage.notFound"));
        const hide = message.loading(t("canvas.projectPage.exporting"), 0);
        try {
            await exportCanvasProjects([project], project.title || t("canvas.title"));
            message.success(t("canvas.projectPage.exported"));
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
        }
    }, [message, projectId, t]);

    const scheduleNodeDragFrame = useCallback(() => {
        if (rafRef.current !== null) return;
        let previousTime = performance.now();
        const frame = (time: number) => {
            rafRef.current = null;
            const drag = dragRef.current;
            const rect = containerRef.current?.getBoundingClientRect();
            if (!drag.isDraggingNode || !drag.hasMoved || !rect) return;
            // Edge velocity is in screen pixels, independent of zoom. Keep ticking when the pointer stops.
            const delta = canvasEdgePan(drag.pointer, rect, time - previousTime);
            previousTime = time;
            if (delta.x || delta.y) {
                const current = viewportRef.current;
                const next = { ...current, x: current.x + delta.x, y: current.y + delta.y };
                viewportRef.current = next;
                setViewport(next);
            }
            const world = screenToCanvas(drag.pointer.x, drag.pointer.y);
            const dx = world.x - drag.startWorld.x;
            const dy = world.y - drag.startWorld.y;
            const moveNode = (node: CanvasNodeData) => {
                const initial = drag.initialSelectedNodes.get(node.id);
                return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
            };
            const previewNodes = nodesRef.current.map(moveNode);
            setDropTargetGroupId(findGroupDropTarget(drag.movedIds, previewNodes)?.id || null);
            setNodes((prev) => prev.map(moveNode));
            if (delta.active) rafRef.current = requestAnimationFrame(frame);
        };
        rafRef.current = requestAnimationFrame(frame);
    }, [screenToCanvas]);

    const startSelectedNodeDrag = useCallback((event: { clientX: number; clientY: number }, selectedIds: Set<string>) => {
        const currentNodes = nodesRef.current;
        const dragIds = new Set(selectedIds);
        currentNodes.forEach((node) => {
            if (!selectedIds.has(node.id) || node.type !== CanvasNodeType.Group) return;
            currentNodes.forEach((child) => {
                if (child.metadata?.groupId === node.id) dragIds.add(child.id);
            });
        });
        const initialSelectedNodes = new Map(currentNodes.filter((node) => dragIds.has(node.id)).map((node): [string, { x: number; y: number }] => [node.id, { x: node.position.x, y: node.position.y }]));
        if (initialSelectedNodes.size === 0) return;
        dragRef.current = {
            isDraggingNode: true,
            hasMoved: false,
            startX: event.clientX,
            startY: event.clientY,
            startWorld: screenToCanvas(event.clientX, event.clientY),
            pointer: { x: event.clientX, y: event.clientY },
            initialSelectedNodes,
            movedIds: new Set(initialSelectedNodes.keys()),
        };
        historyPausedRef.current = true;
        nodeDraggingRef.current = true;
        setIsNodeDragging(true);
    }, [screenToCanvas]);

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            setNodeCreatePosition(null);
            setHoveredNodeId(null);
            setToolbarNodeId(null);
            setDialogNodeId(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            if (event.button !== 0) return;

            const world = screenToCanvas(event.clientX, event.clientY);
            const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
            if (!event.shiftKey && selected.length > 1) {
                const bounds = nodeBounds(selected);
                const pad = SELECTION_PAD / viewportRef.current.k;
                const isInsideSelection = world.x >= bounds.left - pad && world.x <= bounds.right + pad && world.y >= bounds.top - pad && world.y <= bounds.bottom + pad;
                if (isInsideSelection) {
                    startSelectedNodeDrag(event, new Set(selectedNodeIdsRef.current));
                    setSelectedConnectionId(null);
                    return;
                }
            }
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas, startSelectedNodeDrag],
    );

    // Selection-only logic shared by the bubbling drag entry point and outer capture handler.
    // Returns the single target ID after the click, or null for multi-selection or deselection, to sync the toolbar.
    const selectNodeByEvent = useCallback((event: Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">, nodeId: string) => {
        const nextSelected = new Set(selectedNodeIdsRef.current);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }
        setSelectedNodeIds(nextSelected);
        const soloId = nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
        setToolbarNodeId(soloId);
        return { nextSelected, soloId };
    }, []);

    // Capture-phase selection lets any inner element, including textarea or iframe, select the node and show its toolbar.
    // It only selects; body onMouseDown still starts dragging, so text selection inside editors does not drag the node.
    // Cache the capture result for the following bubbling drag handler to avoid applying shift-selection twice.
    const pendingSelectionRef = useRef<Set<string> | null>(null);
    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            const { nextSelected } = selectNodeByEvent(event, nodeId);
            pendingSelectionRef.current = nextSelected;
        },
        [selectNodeByEvent],
    );

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.stopPropagation();
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),video,audio,button") && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
            document.activeElement.blur();
        }
        // Capture already selected the node; this only starts dragging, with a fallback selection if capture did not run.
        const nextSelected = pendingSelectionRef.current ?? selectNodeByEvent(event, nodeId).nextSelected;
        pendingSelectionRef.current = null;
        startSelectedNodeDrag(event, nextSelected);
    }, [selectNodeByEvent, startSelectedNodeDrag]);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;

        const wasClick = !dragRef.current.hasMoved && dragRef.current.initialSelectedNodes.size === 1;
        const clickedNodeId = dragRef.current.initialSelectedNodes.keys().next().value;
        const world = screenToCanvas(clientX ?? dragRef.current.pointer.x, clientY ?? dragRef.current.pointer.y);
        const dx = world.x - dragRef.current.startWorld.x;
        const dy = world.y - dragRef.current.startWorld.y;
        const initialPositions = dragRef.current.initialSelectedNodes;
        const movedIds = dragRef.current.movedIds;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        setIsNodeDragging(false);
        setDropTargetGroupId(null);
        if (dragRef.current.hasMoved) {
            setNodes((prev) => {
                const moved = prev.map((node) => {
                    const initial = initialPositions.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                });
                const targetGroup = findGroupDropTarget(movedIds, moved);
                if (targetGroup) return snapNodesIntoGroup(movedIds, moved, targetGroup);
                return moved.map((node) => {
                    if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                    const groupId = findContainingGroupId(node, moved);
                    if (node.metadata?.groupId === groupId) return node;
                    return { ...node, metadata: { ...node.metadata, groupId } };
                });
            });
        }

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.initialSelectedNodes = new Map();
        dragRef.current.movedIds = new Set();
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            const clickedDefinition = clickedNode ? getNodeDefinition(clickedNode.type) : undefined;
            if (clickedDefinition?.hidePanel) {
                // Clicking a display-only plugin node selects it without opening a lower panel.
                setDialogNodeId((current) => (current === clickedNodeId ? current : null));
            } else if (clickedNode?.type !== CanvasNodeType.Group) {
                setDialogNodeId(clickedNodeId);
                if (useConfigStore.getState().config.autoFocusOnSelect && selectedNodeIdsRef.current.size === 1) {
                    requestAnimationFrame(() => {
                        if (!nodeDraggingRef.current && selectedNodeIdsRef.current.size === 1 && selectedNodeIdsRef.current.has(clickedNodeId)) focusNodeRef.current(clickedNodeId);
                    });
                }
            }
        }
    }, [screenToCanvas]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            if (connectingParamsRef.current && connectionPanRef.current.pointer && !pendingConnectionCreateRef.current) {
                if (!event.buttons) { stopConnectionPan(); return; }
                connectionPanRef.current.pointer = { x: event.clientX, y: event.clientY };
                scheduleConnectionPan();
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            }
        },
        [getConnectionDropTarget, scheduleConnectionPan, screenToCanvas, stopConnectionPan],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const drag = dragRef.current;
            if (drag.isDraggingNode) {
                if (event.buttons === 0) {
                    finishNodeDrag(event.clientX, event.clientY);
                    return;
                }
                drag.pointer = { x: event.clientX, y: event.clientY };
                if (Math.abs(event.clientX - drag.startX) > 3 || Math.abs(event.clientY - drag.startY) > 3) drag.hasMoved = true;
                scheduleNodeDragFrame();
                return;
            }
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current
                .forEach((node) => {
                    const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                    if (intersects) nextSelected.add(node.id);
                });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            setSelectedNodeIds(nextSelected);
        },
        [finishNodeDrag, scheduleNodeDragFrame, screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            stopConnectionPan();
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [connectNodes, finishNodeDrag, getConnectionDropTarget, screenToCanvas, setConnecting, stopConnectionPan],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => { stopConnectionPan(); finishNodeDrag(event.clientX, event.clientY); };
        const cancelNodeDrag = () => {
            stopConnectionPan();
            if (!pendingConnectionCreateRef.current) setConnecting(null);
            finishNodeDrag();
        };
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
            stopConnectionPan();
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove, setConnecting, stopConnectionPan]);

    const createImageFileNode = useCallback(async (file: File, position: Position) => {
        let createdNodeId = "";
        const image = await uploadImage(file, {
            backgroundPersist: true,
            onPersistError: (storageKey) => {
                const details = "图片写入本地缓存失败，请检查浏览器存储空间后重新粘贴";
                message.error(details);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === createdNodeId || node.metadata?.storageKey === storageKey
                            ? { ...node, metadata: { ...node.metadata, content: "", status: NODE_STATUS_ERROR, errorDetails: details } }
                            : node,
                    ),
                );
            },
        });
        const size = fitNodeSize(image.width, image.height);
        const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        createdNodeId = id;
        const newNode: CanvasNodeData = {
            id,
            type: CanvasNodeType.Image,
            title: file.name,
            position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
            width: size.width,
            height: size.height,
            metadata: imageMetadata(image),
        };

        setNodes((prev) => {
            const next = [...prev, newNode];
            nodesRef.current = next;
            return next;
        });
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, [message]);

    const createVideoFileNode = useCallback(async (file: File, position: Position) => {
        const video = await uploadMediaFile(file, "video");
        const size = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
        const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setNodes((prev) => {
            const next = [
                ...prev,
                {
                    id,
                    type: CanvasNodeType.Video,
                    title: file.name,
                    position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                    width: size.width,
                    height: size.height,
                    metadata: videoMetadata(video),
                },
            ];
            nodesRef.current = next;
            return next;
        });
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const createAudioFileNode = useCallback(async (file: File, position: Position, replaceId?: string) => {
        const dismiss = message.loading(t("canvas.audioEditing.converting", { name: file.name }), 0);
        let decoding = true;
        try {
            const decoded = await decodeAudioFile(file);
            if (loadedProjectRef.current !== projectId) return;
            decoding = false;
            const audio = await storeCanvasAudio(decoded);
            if (loadedProjectRef.current !== projectId) return;
            const id = replaceId || nanoid();
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
            const node: CanvasNodeData = {
                id, type: CanvasNodeType.Audio,
                title: file.name.replace(/\.[^.]+$/, "") || file.name,
                position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
                width: spec.width, height: spec.height,
                metadata: audioMetadata(audio),
            };
            setNodes((prev) => {
                const next = replaceId ? prev.map((item) => item.id !== replaceId ? item : {
                    ...node,
                    position: { x: item.position.x + (item.width - node.width) / 2, y: item.position.y + (item.height - node.height) / 2 },
                    metadata: { ...node.metadata, groupId: item.metadata?.groupId },
                }) : [...prev, node];
                nodesRef.current = next;
                return next;
            });
            if (!replaceId || nodesRef.current.some((item) => item.id === replaceId)) {
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
            }
        } catch {
            message.error(t(decoding ? "canvas.audioEditing.importDecodeFailed" : "canvas.audioEditing.importSaveFailed", { name: file.name }));
        } finally {
            dismiss();
        }
    }, [message, projectId, t]);

    const cropAudioNode = useCallback(async (node: CanvasNodeData, audio: AudioBuffer, start: number, end: number) => {
        const saved = await storeCanvasAudio(audio, start, end);
        if (loadedProjectRef.current !== projectId) return;
        const source = nodesRef.current.find((item) => item.id === node.id);
        if (!source || source.metadata?.content !== node.metadata?.content) throw new Error("Audio source changed");
        const child: CanvasNodeData = {
            id: nanoid(),
            type: CanvasNodeType.Audio,
            title: t("canvas.audioEditing.cropName", { name: source.title }),
            position: { x: source.position.x + source.width + 96, y: source.position.y },
            width: source.width,
            height: source.height,
            metadata: audioMetadata(saved),
        };
        setNodes((prev) => [...prev, child]);
        setSelectedNodeIds(new Set([child.id]));
        setSelectedConnectionId(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        setAudioCropNodeId(null);
    }, [projectId, t]);

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || t("canvas.projectPage.clipboardText"),
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter, t],
    );

    const ignoreCanvasClipboard = useCallback((event: ClipboardEvent) => {
        const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
        return event.defaultPrevented || !projectLoaded || generationHistoryOpen || Boolean(audioCropNode) || Boolean(target?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-canvas-shortcuts-ignore],.ant-modal"));
    }, [projectLoaded, generationHistoryOpen, audioCropNode]);

    const copyToSystemClipboard = useCallback((event: ClipboardEvent) => {
        if (ignoreCanvasClipboard(event) || window.getSelection()?.toString() || !event.clipboardData || !copySelectedNodes()) return;
        event.clipboardData.setData(CANVAS_NODE_CLIPBOARD, "1");
        event.clipboardData.setData("text/plain", CANVAS_NODE_CLIPBOARD);
        event.preventDefault();
    }, [copySelectedNodes, ignoreCanvasClipboard]);

    const pasteSystemClipboard = useCallback((event: ClipboardEvent) => {
        if (ignoreCanvasClipboard(event)) return;
        pasteSeqRef.current += 1;
        const files = pastedFiles(event.clipboardData);
        const audios = files.filter(isAudioFile);
        const videos = files.filter((item) => !isAudioFile(item) && (item.type.startsWith("video/") || /\.(mp4|mov|webm|m4v|mkv)$/i.test(item.name)));
        const images = files.filter((item) => !isAudioFile(item) && !videos.includes(item) && (item.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|svg|avif|heic|heif)$/i.test(item.name)));
        if (audios.length || videos.length || images.length) {
            event.preventDefault();
            const center = getCanvasCenter();
            let offset = 0;
            for (const audio of audios) {
                void createAudioFileNode(audio, { x: center.x + offset * 40, y: center.y + offset * 40 });
                offset += 1;
            }
            for (const video of videos) {
                void createVideoFileNode(video, { x: center.x + offset * 40, y: center.y + offset * 40 }).catch(() => message.error("粘贴视频保存失败"));
                offset += 1;
            }
            if (images.length) {
                void Promise.all(images.map((image, index) => createImageFileNode(image, { x: center.x + (offset + index) * 40, y: center.y + (offset + index) * 40 })))
                    .then(() => message.success(t("canvas.projectPage.clipboardImageAdded")))
                    .catch(() => message.error("粘贴图片保存失败"));
            }
            return;
        }
        const text = event.clipboardData?.getData("text/plain") || "";
        if (event.clipboardData?.getData(CANVAS_NODE_CLIPBOARD) || text === CANVAS_NODE_CLIPBOARD) {
            if (pasteCopiedNodes()) event.preventDefault();
        } else if (createTextNodeFromClipboard(text)) {
            event.preventDefault();
            message.success(t("canvas.projectPage.clipboardTextAdded"));
        }
    }, [ignoreCanvasClipboard, createAudioFileNode, createImageFileNode, createVideoFileNode, createTextNodeFromClipboard, getCanvasCenter, message, pasteCopiedNodes, t]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (generationHistoryOpen || audioCropNode) return;
            const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;
            const isEditableOrModal = Boolean(target?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-canvas-shortcuts-ignore],.ant-modal"));
            if (!isEditableOrModal && isModifierShortcut && !event.altKey && !event.shiftKey && key === "v") {
                const before = pasteSeqRef.current;
                // Keep native paste primary (do not call preventDefault); only rescue clipboard images if macOS Edge drops the paste event.
                window.setTimeout(() => {
                    if (pasteSeqRef.current !== before || !projectLoaded || !navigator.clipboard?.read) return;
                    void readClipboardImages()
                        .then((blobs) => {
                            if (!blobs.length || pasteSeqRef.current !== before) return;
                            const center = getCanvasCenter();
                            return Promise.all(
                                blobs.map((blob, index) => {
                                    const ext = (blob.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png";
                                    const file = blob instanceof File ? blob : new File([blob], `clipboard-${Date.now()}-${index + 1}.${ext}`, { type: blob.type || "image/png" });
                                    return createImageFileNode(file, { x: center.x + index * 40, y: center.y + index * 40 });
                                }),
                            ).then(() => message.success(t("canvas.projectPage.clipboardImageAdded")));
                        })
                        .catch(() => {});
                }, 120);
                return;
            }
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom],[data-canvas-shortcuts-ignore]")) return;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "g") {
                if (event.shiftKey) {
                    if (canUngroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                        event.preventDefault();
                        ungroupSelection();
                    }
                    return;
                }
                if (canGroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                    event.preventDefault();
                    groupSelection();
                }
                return;
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIdsRef.current.size) {
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setNodeCreatePosition(null);
                setSelectionBox(null);
                setConnecting(null);
                setHoveredNodeId(null);
                setToolbarNodeId(null);
                setDialogNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setPendingConnectionCreate(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("copy", copyToSystemClipboard);
        window.addEventListener("paste", pasteSystemClipboard);
        return () => { window.removeEventListener("keydown", handleKeyDown); window.removeEventListener("copy", copyToSystemClipboard); window.removeEventListener("paste", pasteSystemClipboard); };
    }, [audioCropNode, generationHistoryOpen, copyToSystemClipboard, createImageFileNode, deleteConnection, deleteNodes, getCanvasCenter, groupSelection, message, pasteSystemClipboard, projectLoaded, redoCanvas, selectedConnectionId, setConnecting, t, undoCanvas, ungroupSelection]);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId, handleType });
            connectionPanRef.current.pointer = { x: event.clientX, y: event.clientY };
            scheduleConnectionPan();
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting, scheduleConnectionPan],
    );

    const handleSelectionConnectStart = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>, handleType: "source" | "target") => {
            event.preventDefault();
            event.stopPropagation();
            const selectedNodes = collectGroupMemberNodes(selectedNodeIdsRef.current, nodesRef.current);
            const nodeIds = selectedNodes.map((node) => node.id);
            if (!nodeIds.length) return;
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId: nodeIds[0], nodeIds, handleType });
            connectionPanRef.current.pointer = { x: event.clientX, y: event.clientY };
            scheduleConnectionPan();
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting, scheduleConnectionPan],
    );

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)));
    }, []);

    const handleNodeResizeStart = useCallback(() => {
        setIsNodeResizing(true);
    }, []);
    const handleNodeResizeEnd = useCallback(() => setIsNodeResizing(false), []);

    const handleSelectionResizeStart = useCallback((selection: CanvasNodeData[]) => {
        selectionResizeRef.current = new Map(selection.map((node) => [node.id, { ...node, position: { ...node.position } }]));
        historyPausedRef.current = true;
        setIsNodeResizing(true);
    }, []);

    const handleSelectionResize = useCallback((start: { left: number; top: number; right: number; bottom: number }, next: { left: number; top: number; right: number; bottom: number }) => {
        const initialNodes = selectionResizeRef.current;
        if (!initialNodes) return;
        const startWidth = Math.max(1, start.right - start.left);
        const scale = (next.right - next.left) / startWidth;
        setNodes((previous) =>
            previous.map((node) => {
                const initial = initialNodes.get(node.id);
                if (!initial) return node;
                return {
                    ...node,
                    position: {
                        x: next.left + (initial.position.x - start.left) * scale,
                        y: next.top + (initial.position.y - start.top) * scale,
                    },
                    width: Math.max(24, initial.width * scale),
                    height: Math.max(24, initial.height * scale),
                };
            }),
        );
    }, []);

    const handleSelectionResizeEnd = useCallback(() => {
        selectionResizeRef.current = null;
        historyPausedRef.current = false;
        setIsNodeResizing(false);
    }, []);

    const arrangeSelectedNodes = useCallback((layout: "grid" | "column") => {
        const selected = nodesRef.current
            .filter((node) => selectedNodeIdsRef.current.has(node.id) && node.type !== CanvasNodeType.Group)
            .sort((left, right) => left.position.y - right.position.y || left.position.x - right.position.x);
        if (selected.length < 2) return;

        const bounds = nodeBounds(selected);
        const columns = layout === "column" ? 1 : Math.ceil(Math.sqrt(selected.length));
        const largestWidth = Math.max(...selected.map((node) => node.width));
        const largestHeight = Math.max(...selected.map((node) => node.height));
        const gap = 32;
        const positions = new Map<string, Position>();
        selected.forEach((node, index) => {
            const column = index % columns;
            const row = Math.floor(index / columns);
            positions.set(node.id, {
                x: bounds.left + column * (largestWidth + gap),
                y: bounds.top + row * (largestHeight + gap),
            });
        });
        setNodes((previous) => previous.map((node) => (positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node)));
        setToolbarNodeId(null);
    }, []);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, []);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) =>
            prev.map((node) =>
                node.id === nodeId
                    ? { ...node, metadata: { ...node.metadata, content, texts: node.metadata?.texts?.map((text) => (text.id === node.metadata?.primaryTextId ? { ...text, content } : text)) } }
                    : node,
            ),
        );
    }, []);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        setExpandedBatchNodeIds((current) => {
            const next = new Set(current);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }, []);

    const setBatchPrimary = useCallback((nodeId: string, itemId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                if (node.type === CanvasNodeType.Text) {
                    const text = node.metadata?.texts?.find((item) => item.id === itemId);
                    return text?.content ? { ...node, metadata: { ...node.metadata, content: text.content, primaryTextId: text.id } } : node;
                }
                if (node.type === CanvasNodeType.Video) {
                    const video = node.metadata?.videos?.find((item) => item.id === itemId);
                    if (!video?.content) return node;
                    deactivateCanvasVideo(nodeId);
                    deactivateCanvasVideo(`${nodeId}:${video.id}`);
                    const size = fitNodeSize(video.naturalWidth || node.width, video.naturalHeight || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    return {
                        ...node,
                        position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                        ...size,
                        metadata: {
                            ...node.metadata,
                            content: video.content,
                            storageKey: video.storageKey,
                            naturalWidth: video.naturalWidth,
                            naturalHeight: video.naturalHeight,
                            bytes: video.bytes,
                            mimeType: video.mimeType,
                            durationMs: video.durationMs,
                            seedanceDraftTaskId: video.seedanceDraftTaskId,
                            primaryVideoId: video.id,
                        },
                    };
                }
                const image = node.metadata?.images?.find((item) => item.id === itemId);
                if (!image?.content) return node;
                const edge = Math.max(node.width, node.height);
                const size = node.metadata?.freeResize ? { width: node.width, height: node.height } : fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                    ...size,
                    metadata: {
                        ...node.metadata,
                        content: image.content,
                        storageKey: image.storageKey,
                        naturalWidth: image.naturalWidth,
                        naturalHeight: image.naturalHeight,
                        bytes: image.bytes,
                        mimeType: image.mimeType,
                        primaryImageId: image.id,
                    },
                };
            }),
        );
    }, []);

    const duplicateBatchItem = useCallback((node: CanvasNodeData, itemId: string) => {
        if (node.type === CanvasNodeType.Video) {
            const video = node.metadata?.videos?.find((item) => item.id === itemId);
            if (!video?.content) return;
            const id = nanoid();
            const size = fitNodeSize(video.naturalWidth || node.width, video.naturalHeight || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
            const copy: CanvasNodeData = {
                id,
                type: CanvasNodeType.Video,
                title: node.title,
                position: { x: node.position.x + node.width * 2 + 96, y: node.position.y + node.height / 2 - size.height / 2 },
                ...size,
                metadata: {
                    content: video.content,
                    storageKey: video.storageKey,
                    naturalWidth: video.naturalWidth,
                    naturalHeight: video.naturalHeight,
                    bytes: video.bytes,
                    mimeType: video.mimeType,
                    durationMs: video.durationMs,
                    status: NODE_STATUS_SUCCESS,
                    prompt: node.metadata?.prompt,
                    model: node.metadata?.model,
                    size: node.metadata?.size,
                    seconds: node.metadata?.seconds,
                    vquality: node.metadata?.vquality,
                    generateAudio: node.metadata?.generateAudio,
                    watermark: node.metadata?.watermark,
                    videoMode: node.metadata?.videoMode,
                    seedanceDraft: node.metadata?.seedanceDraft,
                    seedanceDraftTaskId: video.seedanceDraftTaskId,
                    seedanceTaskType: node.metadata?.seedanceTaskType,
                    seedanceSeed: node.metadata?.seedanceSeed,
                    seedanceCameraFixed: node.metadata?.seedanceCameraFixed,
                    seedanceReturnLastFrame: node.metadata?.seedanceReturnLastFrame,
                    seedanceOutputFormat: node.metadata?.seedanceOutputFormat,
                    seedanceSearchEnabled: node.metadata?.seedanceSearchEnabled,
                    seedanceVideoDuration: node.metadata?.seedanceVideoDuration,
                    seedanceFormalResolution: node.metadata?.seedanceFormalResolution,
                    seedance25Controls: node.metadata?.seedance25Controls,
                    references: node.metadata?.references,
                },
            };
            setNodes((prev) => [...prev, copy]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
            return;
        }
        const image = node.metadata?.images?.find((item) => item.id === itemId);
        if (!image?.content) return;
        const id = nanoid();
        const edge = Math.max(node.width, node.height);
        const size = fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
        const copy: CanvasNodeData = {
            id,
            type: CanvasNodeType.Image,
            title: node.title,
            position: { x: node.position.x + node.width * 2 + 96, y: node.position.y + node.height / 2 - size.height / 2 },
            ...size,
            metadata: {
                content: image.content,
                storageKey: image.storageKey,
                naturalWidth: image.naturalWidth,
                naturalHeight: image.naturalHeight,
                bytes: image.bytes,
                mimeType: image.mimeType,
                status: NODE_STATUS_SUCCESS,
                prompt: node.metadata?.prompt,
                generationType: node.metadata?.generationType,
                model: node.metadata?.model,
                size: node.metadata?.size,
                quality: node.metadata?.quality,
                geminiImageSize: node.metadata?.geminiImageSize,
                geminiAspectRatio: node.metadata?.geminiAspectRatio,
                geminiThinkingLevel: node.metadata?.geminiThinkingLevel,
                background: node.metadata?.background,
                references: node.metadata?.references,
            },
        };
        setNodes((prev) => [...prev, copy]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt } } : node)));
    }, []);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node)));
    }, []);

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === "hidden") {
                void flushPendingCanvasStore();
                releaseIdleCanvasVideos();
                const keepMedia = assetStoreProtectedKeys();
                for (const key of activeCanvasVideoStorageKeys()) keepMedia.add(key);
                releaseAllMediaUrls(keepMedia);
                releaseAllImageUrls(assetStoreProtectedKeys());
            } else {
                notifyImageSources();
            }
        };
        const handlePageHide = () => {
            void flushPendingCanvasStore();
        };
        document.addEventListener("visibilitychange", handleVisibilityChange);
        window.addEventListener("pagehide", handlePageHide);
        window.addEventListener("beforeunload", handlePageHide);
        return () => {
            document.removeEventListener("visibilitychange", handleVisibilityChange);
            window.removeEventListener("pagehide", handlePageHide);
            window.removeEventListener("beforeunload", handlePageHide);
            releaseAllCanvasVideos();
            const keep = assetStoreProtectedKeys();
            releaseAllMediaUrls(keep);
            releaseAllImageUrls(keep);
        };
    }, [projectId]);

    const downloadNodeImage = useCallback(async (node: CanvasNodeData) => {
        if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
        const filename = `canvas-${node.type}-${node.id}.${node.type === CanvasNodeType.Video ? videoExtension(node.metadata.mimeType) : node.type === CanvasNodeType.Audio ? audioExtension(node.metadata.mimeType) : imageExtension(node.metadata.content, node.metadata.mimeType)}`;
        if (node.metadata.storageKey) {
            const blob = node.type === CanvasNodeType.Image ? await getImageBlob(node.metadata.storageKey) : await getMediaBlob(node.metadata.storageKey);
            if (blob) return saveAs(blob, filename);
        }
        if (!isImageStorageKey(node.metadata.content) && !isMediaStorageKey(node.metadata.content)) saveAs(node.metadata.content, filename);
    }, []);

    const downloadBatchItem = useCallback(async (node: CanvasNodeData, itemId: string) => {
        if (node.type === CanvasNodeType.Video) {
            const video = node.metadata?.videos?.find((item) => item.id === itemId);
            if (!video?.content) return;
            const filename = `canvas-video-${node.id}-${video.id}.${videoExtension(video.mimeType)}`;
            if (video.storageKey) {
                const blob = await getMediaBlob(video.storageKey);
                if (blob) return saveAs(blob, filename);
            }
            if (!isMediaStorageKey(video.content)) saveAs(video.content, filename);
            return;
        }
        const image = node.metadata?.images?.find((item) => item.id === itemId);
        if (!image?.content) return;
        const filename = `canvas-image-${node.id}-${image.id}.${imageExtension(image.content, image.mimeType)}`;
        if (image.storageKey) {
            const blob = await getImageBlob(image.storageKey);
            if (blob) return saveAs(blob, filename);
        }
        if (!isImageStorageKey(image.content)) saveAs(image.content, filename);
    }, []);

    const captureVideoNodeFrame = useCallback(
        async (nodeId: string, position: VideoFramePosition) => {
            setContextMenu(null);
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (node?.type !== CanvasNodeType.Video || !node.metadata?.content) return message.error(t("canvas.videoFrames.failed"));
            const video = Array.from(containerRef.current?.querySelectorAll<HTMLVideoElement>("video[data-canvas-video]") || []).find((item) => item.dataset.canvasVideo === nodeId);
            const currentTime = video?.currentTime || 0;
            let opened: { url: string; release: () => void } | null = null;
            try {
                const source = node.metadata.storageKey
                    ? ((opened = await openMediaUrl(node.metadata.storageKey))?.url || "")
                    : isMediaStorageKey(node.metadata.content)
                      ? ""
                      : node.metadata.content;
                if (!source) return message.error(t("canvas.videoFrames.failed"));
                const image = await uploadImage(await captureVideoFrame(source, position, currentTime));
                const size = fitNodeSize(image.width, image.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                const id = nanoid();
                const x = node.position.x + node.width + 96;
                let y = node.position.y + node.height / 2 - size.height / 2;
                while (nodesRef.current.some((item) => item.id !== node.id && item.position.x < x + size.width && item.position.x + item.width > x && item.position.y < y + size.height && item.position.y + item.height > y)) y += size.height + 24;
                const child: CanvasNodeData = {
                    id,
                    type: CanvasNodeType.Image,
                    title: t(`canvas.videoFrames.${position}Title`, { name: node.title || t("assets.kinds.video") }),
                    position: { x, y },
                    ...size,
                    metadata: imageMetadata(image),
                };
                setNodes((prev) => [...prev, child]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: id }]);
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
                setDialogNodeId(id);
                message.success(t("canvas.videoFrames.captured"));
            } catch {
                message.error(t("canvas.videoFrames.failed"));
            } finally {
                opened?.release();
            }
        },
        [message, t],
    );

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text) {
                const content = node.metadata?.content?.trim();
                if (!content) return message.error(t("canvas.projectPage.noTextToSave"));
                addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasText"), coverUrl: "", tags: [], source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                message.success(t("common.addedToAssets"));
                return;
            }
            if (node.type === CanvasNodeType.Video) {
                if (!node.metadata?.content) return message.error(t("canvas.projectPage.noVideoToSave"));
                const url = node.metadata.storageKey ? await resolveMediaUrl(node.metadata.storageKey, "") : isMediaStorageKey(node.metadata.content) ? "" : node.metadata.content;
                if (!url) return message.error(t("canvas.projectPage.noVideoToSave"));
                addAsset({
                    kind: "video",
                    title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasVideo"),
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url, storageKey: node.metadata.storageKey, width: node.width, height: node.height, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "video/mp4" },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                });
                message.success(t("common.addedToAssets"));
                return;
            }
            if (!node.metadata?.content) return message.error(t("canvas.projectPage.noImageToSave"));
            const resolvedImage = node.metadata.storageKey ? await resolveImageUrl(node.metadata.storageKey, "") : isImageStorageKey(node.metadata.content) ? "" : node.metadata.content;
            if (!resolvedImage) return message.error(t("canvas.projectPage.noImageToSave"));
            const dataUrl = node.metadata.storageKey ? "" : resolvedImage;
            addAsset({
                kind: "image",
                title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasImage"),
                coverUrl: resolvedImage,
                tags: [],
                source: "Canvas",
                data: {
                    dataUrl,
                    storageKey: node.metadata.storageKey,
                    width: node.metadata.naturalWidth || node.width,
                    height: node.metadata.naturalHeight || node.height,
                    bytes: node.metadata.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata.mimeType || "image/png",
                },
                metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
            });
            message.success(t("common.addedToAssets"));
        },
        [addAsset, message, t],
    );

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning(t("canvas.projectPage.emptyReverse"));
                return;
            }

            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const configSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Config];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(CanvasNodeType.Text, { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY }, { content: t("canvas.projectPage.reversePreset"), prompt: t("canvas.projectPage.reversePreset"), status: NODE_STATUS_SUCCESS, fontSize: 14 }),
                title: t("canvas.projectPage.reverseTitle"),
            };
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: textNode.position.x + textNode.width + gap + configSpec.width / 2, y: centerY },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: t("canvas.reverseComposer", { imageId: node.id, textId: textNode.id }),
                    },
                ),
                title: t("canvas.projectPage.reverseConfigTitle"),
            };

            setNodes((prev) => [...prev, textNode, configNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id }, { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id }]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            setContextMenu(null);
        },
        [effectiveConfig.model, effectiveConfig.textModel, message, t],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect) => {
        if (!node.metadata?.content) return;
        const source = node.metadata.storageKey ? await resolveImageUrl(node.metadata.storageKey, "") : isImageStorageKey(node.metadata.content) ? "" : node.metadata.content;
        if (!source) return;
        const cropped = await cropDataUrl(source, crop);
        const image = await uploadImage(cropped);
        const width = Math.min(node.width, Math.max(220, image.width));
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Cropped Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width,
            height: width * (image.height / image.width),
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setCropNodeId(null);
    }, []);

    const splitImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
            if (!node.metadata?.content) return;
            setSplitNodeId(null);
            const source = node.metadata.storageKey ? await resolveImageUrl(node.metadata.storageKey, "") : isImageStorageKey(node.metadata.content) ? "" : node.metadata.content;
            if (!source) return;
            const pieces = await splitDataUrl(source, params);
            const gap = 16;
            const cellWidth = node.width / params.columns;
            const cellHeight = node.height / params.rows;
            const startX = node.position.x + node.width + 96;
            const startY = node.position.y;
            const childNodes = await Promise.all(
                pieces.map(async (piece) => {
                    const image = await uploadImage(piece.dataUrl);
                    const id = nanoid();
                    return {
                        id,
                        type: CanvasNodeType.Image,
                        title: t("canvas.projectPage.splitTitle", { name: node.title || t("assets.kinds.image"), row: piece.row + 1, column: piece.column + 1 }),
                        position: { x: startX + piece.column * (cellWidth + gap), y: startY + piece.row * (cellHeight + gap) },
                        width: cellWidth,
                        height: cellHeight,
                        metadata: {
                            ...imageMetadata(image),
                            prompt: node.metadata?.prompt,
                        },
                    } satisfies CanvasNodeData;
                }),
            );
            setNodes((prev) => [...prev, ...childNodes]);
            setConnections((prev) => [...prev, ...childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
            setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            message.success(t("canvas.projectPage.splitSuccess", { count: childNodes.length }));
        },
        [message, t],
    );

    const maskEditImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1", size: node.metadata?.size || "auto" };
            if (generationConfig.gptImage?.format === "svg" && isGptImage26Model(generationConfig.model)) { message.warning("SVG只支持文生图，请将输出格式改为PNG／WebP再进行局部编辑。"); return; }
            if (payload.generate && !isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const userPrompt = payload.prompt.trim();
            const nativeMarkup = Boolean(payload.markupDataUrl && supportsGptMarkup(generationConfig.model) && !resolveModelScript(generationConfig, generationConfig.model));
            const prompt = nativeMarkup ? `${userPrompt}\n请按独立标注图层修改第一张原图，保留其他区域，最终图中移除标注。` : t("canvas.projectPage.maskPrompt", { source: imageReferenceLabel(0), mask: imageReferenceLabel(1), prompt: userPrompt });
            setMaskEditNodeId(null);
            const maskImage = await uploadImage(nativeMarkup ? payload.markupDataUrl! : payload.maskDataUrl);
            const maskNodeId = nanoid();
            if (nativeMarkup) generationConfig.gptImage = { ...generationConfig.gptImage, markupNodeId: maskNodeId };
            const childId = nanoid();
            const source = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey };
            const maskSource = { id: maskNodeId, name: "mask.png", type: maskImage.mimeType || "image/png", dataUrl: maskImage.url, storageKey: maskImage.storageKey };
            const references = [source, maskSource];
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, references);
            const childMetadata = payload.generate ? { prompt, status: NODE_STATUS_LOADING, ...generationMetadata } : nativeMarkup ? { prompt, ...generationMetadata } : { prompt };
            setNodes((prev) => [
                ...prev,
                {
                    id: maskNodeId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.projectPage.maskNodeTitle"),
                    position: { x: node.position.x, y: node.position.y + node.height + 96 },
                    width: node.width,
                    height: node.height,
                    metadata: imageMetadata(maskImage),
                },
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: userPrompt.slice(0, 32) || t("canvas.projectPage.maskResult"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: node.width,
                    height: node.height,
                    metadata: childMetadata,
                },
            ]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: node.id, toNodeId: childId },
                { id: nanoid(), fromNodeId: maskNodeId, toNodeId: childId },
            ]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            if (!payload.generate) return;
            setRunningNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const background = backgroundFor(childId, generationConfig);
                const image = await requestEdit(generationConfig, prompt, references, { signal: controller.signal, background }).then((items) => items[0]);
                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                await recordReceivedGeneration(background.billing, uploaded);
                const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.maskFailed");
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [backgroundFor, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        if (!node.metadata?.content) return;
        setUpscaleNodeId(null);
        const source = node.metadata.storageKey ? await resolveImageUrl(node.metadata.storageKey, "") : isImageStorageKey(node.metadata.content) ? "" : node.metadata.content;
        if (!source) return;
        const upscaled = await upscaleDataUrl(source, params);
        const image = await uploadImage(upscaled);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Upscaled Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
    }, []);

    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey },
            ]);
            setAngleNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const background = backgroundFor(childId, generationConfig);
                const image = await requestEdit(
                    generationConfig,
                    prompt,
                    [{ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey }],
                    { signal: controller.signal, background },
                ).then((items) => items[0]);
                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                await recordReceivedGeneration(background.billing, uploaded);
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [backgroundFor, effectiveConfig, finishGenerationRequest, openConfigDialog, startGenerationRequest, t],
    );

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    const handleImageInputChange = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const files = Array.from(event.target.files || []).filter(
                (f) => f.type.startsWith("image/") || f.type.startsWith("video/") || isAudioFile(f),
            );
            if (!files.length) {
                uploadTargetRef.current = null;
                event.target.value = "";
                return;
            }

            const target = uploadTargetRef.current;
            const basePosition =
                target?.position ||
                screenToCanvas(
                    (containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2,
                    (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2,
                );
            const STAGGER = 40; // Offset between multiple imported files.

            // When replacing a target node, use the first file as the replacement and create the rest nearby.
            if (target?.nodeId) {
                const [first, ...rest] = files;

                // Replace the target node with the first file.
                if (isAudioFile(first)) {
                    await createAudioFileNode(first, basePosition, target.nodeId);
                } else if (first.type.startsWith("video/")) {
                    const video = await uploadMediaFile(first, "video");
                    const nextSize = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    deactivateCanvasVideo(target.nodeId);
                    setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== target.nodeId)));
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Video,
                                      title: first.name,
                                      position: { x: node.position.x + node.width / 2 - nextSize.width / 2, y: node.position.y + node.height / 2 - nextSize.height / 2 },
                                      width: nextSize.width,
                                      height: nextSize.height,
                                      metadata: {
                                          ...node.metadata,
                                          ...videoMetadata(video),
                                          errorDetails: undefined,
                                          videos: undefined,
                                          primaryVideoId: undefined,
                                          videoCount: undefined,
                                          model: undefined,
                                          videoTaskId: undefined,
                                          videoTaskProvider: undefined,
                                          seedanceDraftTaskId: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                } else {
                    const image = await uploadImage(first);
                    const s = fitNodeSize(image.width, image.height);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Image,
                                      title: first.name,
                                      width: s.width,
                                      height: s.height,
                                      metadata: {
                                          ...node.metadata,
                                          ...imageMetadata(image),
                                          errorDetails: undefined,
                                          freeResize: false,
                                          images: undefined,
                                          generationType: undefined,
                                          model: undefined,
                                          size: undefined,
                                          quality: undefined,
                                          count: undefined,
                                          references: undefined,
                                          primaryImageId: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                }

                // Create the remaining files near the target node.
                for (let i = 0; i < rest.length; i++) {
                    const offsetPos = { x: basePosition.x + (i + 1) * STAGGER, y: basePosition.y + (i + 1) * STAGGER };
                    const f = rest[i];
                    if (isAudioFile(f)) {
                        void createAudioFileNode(f, offsetPos);
                    } else if (f.type.startsWith("video/")) {
                        void createVideoFileNode(f, offsetPos);
                    } else {
                        void createImageFileNode(f, offsetPos);
                    }
                }
            } else {
                // Without a replacement target, create all files near the canvas center.
                for (let i = 0; i < files.length; i++) {
                    const offsetPos = { x: basePosition.x + i * STAGGER, y: basePosition.y + i * STAGGER };
                    const f = files[i];
                    if (isAudioFile(f)) {
                        void createAudioFileNode(f, offsetPos);
                    } else if (f.type.startsWith("video/")) {
                        void createVideoFileNode(f, offsetPos);
                    } else {
                        void createImageFileNode(f, offsetPos);
                    }
                }
            }

            uploadTargetRef.current = null;
            event.target.value = "";
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, screenToCanvas, size.height, size.width],
    );

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer.files).filter(
                (item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item),
            );
            if (!files.length) return;

            const basePos = screenToCanvas(event.clientX, event.clientY);
            const STAGGER = 40;
            for (let i = 0; i < files.length; i++) {
                const pos = { x: basePos.x + i * STAGGER, y: basePos.y + i * STAGGER };
                const f = files[i];
                if (isAudioFile(f)) {
                    void createAudioFileNode(f, pos);
                } else if (f.type.startsWith("video/")) {
                    void createVideoFileNode(f, pos);
                } else {
                    void createImageFileNode(f, pos);
                }
            }
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, screenToCanvas],
    );

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProjectTitle || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProjectTitle, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
        if ((event.target as HTMLElement).closest("[data-node-id]")) return;
        event.preventDefault();
        setContextMenu(null);
    }, []);

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, overrides?: Partial<AiConfig>) => {
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!sourceNode || preparingGenerationRef.current.has(nodeId) || generationRequestsRef.current.has(nodeId) || sourceNode.metadata?.status === NODE_STATUS_LOADING) return;
            const connection = useConnectionStore.getState();
            if (connection.browserOffline || (effectiveConfig.proxyEnabled && connection.proxyUnreachable)) {
                message.warning("与服务器连接中断，暂未提交生成；请等顶部提示消失后再试。");
                return;
            }
            preparingGenerationRef.current.add(nodeId);
            setPreparingNodeIds((current) => new Set(current).add(nodeId));
            try {
            // Explicit Generate starts a new attempt in the same media node; receipt recovery remains read-only.
            const isFailedGeneration = sourceNode?.metadata?.status === NODE_STATUS_ERROR && Boolean(sourceNode.metadata.model) && [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text].some((type) => type === sourceNode.type);
            if (!isFailedGeneration && !sourceNode?.metadata?.content && (await backgroundTasks(projectId)).some((task) => task.nodeId === nodeId)) {
                message.warning("此节点已有后台任务，请使用「查询原任务」。若确实要重新付费生成，请新建节点，避免覆盖原任务。");
                return;
            }
            const sourceInputConnections = connectionsRef.current.filter((connection) => connection.toNodeId === nodeId);
            const isGeneratedNodeCopy = isFailedGeneration || Boolean(sourceNode?.metadata?.content && sourceNode?.metadata?.model);
            const generationSource = isGeneratedNodeCopy ? findRetrySourceNode(nodeId, nodesRef.current, connectionsRef.current) || sourceNode : sourceNode;
            const copySourceConnections = (targetNodeId: string) =>
                isGeneratedNodeCopy
                    ? sourceInputConnections.map((connection) => ({ id: nanoid(), fromNodeId: connection.fromNodeId, toNodeId: targetNodeId }))
                    : [{ id: nanoid(), fromNodeId: nodeId, toNodeId: targetNodeId }];
            const baseGenerationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            const generationConfig = overrides ? { ...baseGenerationConfig, ...overrides, seedance: { ...baseGenerationConfig.seedance, ...overrides.seedance } } : baseGenerationConfig;
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const reuseNode = regenerateInPlace(sourceNode, mode);
            if (reuseNode) {
                const project = useCanvasStore.getState().projects.find((entry) => entry.id === projectId);
                try {
                    if (project) await preserveNodeResources(project, sourceNode);
                    await supersedeNodeBackgroundTasks(projectId, nodeId);
                } catch (error) {
                    message.error("旧结果或任务凭据保存失败，未开始重新生成：" + (error instanceof Error ? error.message : String(error)));
                    return;
                }
            }

            // useBuiltinPanel.writeBackToSelf reuses built-in generation while writing the result back to the plugin node.
            // Image mode currently supports display-only nodes such as panoramas, with a useBuiltinPanel.promptPrefix.
            const builtinPanel = sourceNode ? getNodeDefinition(sourceNode.type)?.useBuiltinPanel : undefined;
            if (sourceNode && builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                const scene = prompt.trim();
                if (!scene) return;
                setRunningNodeId(nodeId);
                const controller = startGenerationRequest(nodeId, nodeId, nodeId);
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt: scene, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));
                try {
                    const fullPrompt = (builtinPanel.promptPrefix || "") + scene;
                    const context = await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, fullPrompt));
                    const refs = context.referenceImages;
                    const background = backgroundFor(nodeId, generationConfig);
                    const image = refs.length
                        ? await requestEdit({ ...generationConfig, count: "1" }, context.prompt, refs, { signal: controller.signal, background }).then((items) => items[0])
                        : await requestGeneration({ ...generationConfig, count: "1" }, context.prompt, { signal: controller.signal, background }).then((items) => items[0]);
                    const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                    await recordReceivedGeneration(background.billing, uploaded);
                    setNodes((prev) =>
                        prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...imageMetadata(uploaded), prompt: scene, model: generationConfig.model, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)),
                    );
                    setDialogNodeId(null);
                } catch (error) {
                    if (!isGenerationCanceled(error)) {
                        const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                        message.error(errorDetails);
                        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } } : node)));
                    }
                } finally {
                    finishGenerationRequest(nodeId, controller);
                }
                return;
            }

            setRunningNodeId(nodeId);
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            const formalScriptVideo = mode === "video" && generationConfig.seedance.draft === false && Boolean(generationConfig.seedance.draftTaskId) && (isSeedanceDraftScript(resolveModelScript(generationConfig, generationConfig.model)) || resolveModelChannel(generationConfig, generationConfig.model).apiFormat === "tencent-vod" || resolveModelChannel(generationConfig, generationConfig.model).apiFormat === "volcengine" || isVolcengineSeedance25(generationConfig));
            const generationContext = formalScriptVideo ? { prompt, referenceImages: [], referenceVideos: [], referenceAudios: [], textCount: 0, imageCount: 0, videoCount: 0, audioCount: 0 } : await hydrateNodeGenerationContext(
                buildNodeGenerationContext(generationSource?.id || nodeId, nodesRef.current, connectionsRef.current, isGeneratedNodeCopy ? generationSource?.metadata?.composerContent || generationSource?.metadata?.prompt || prompt : editingTextNode ? t("canvas.projectPage.editTextPrompt", { source: sourceTextContent, prompt }) : prompt, geminiAudioCapabilities(generationConfig.model)?.kind === "tts"),
            );
            const effectivePrompt = (isGeneratedNodeCopy ? prompt : generationContext.prompt).trim();
            if (runController.signal.aborted) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const markSourceStatus = !isFailedGeneration && sourceNode?.type !== CanvasNodeType.Image && !editingTextNode;
            if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            let pendingChildIds: string[] = [];
            if (markSourceStatus) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...(node.type === CanvasNodeType.Config ? {} : { prompt }), status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));

            try {
                if (mode === "image") {
                    const count = getGenerationCount(generationConfig.count);
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                    const isEmptyImageNode = reuseNode;
                    const sourceReference =
                        isImageNode && sourceNode?.metadata?.content && !isGeneratedNodeCopy
                            ? [{ id: sourceNode.id, name: `${sourceNode.title || sourceNode.id}.png`, type: sourceNode.metadata.mimeType || "image/png", dataUrl: sourceNode.metadata.content, storageKey: sourceNode.metadata.storageKey }]
                            : [];
                    const referenceImages = [...new Map([...sourceReference, ...generationContext.referenceImages].map((image) => [image.id, image])).values()];
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
                    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const rootId = isEmptyImageNode ? nodeId : nanoid();
                    const imageIds = Array.from({ length: count }, () => nanoid());
                    pendingChildIds = [rootId];
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: isEmptyImageNode ? sourceNode.position : {
                            x: isEmptyImageNode ? parentPosition.x : parentPosition.x + parentConfig.width + 96,
                            y: parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                        },
                        width: isEmptyImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                        height: isEmptyImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                        metadata: {
                            ...(reuseNode ? resetGenerationResult(sourceNode.metadata) : {}),
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            images: imageIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" })),
                            ...generationMetadata,
                        },
                    };

                    setNodes((prev) => [
                        ...prev.map((node) =>
                            node.id === nodeId && (reuseNode || !isFailedGeneration)
                                ? isConfigNode
                                    ? {
                                          ...node,
                                          metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined },
                                      }
                                    : isEmptyImageNode
                                      ? {
                                            ...node,
                                            position: rootNode.position,
                                            width: rootNode.width,
                                            height: rootNode.height,
                                            title: rootNode.title,
                                            metadata: rootNode.metadata,
                                        }
                                      : isImageNode
                                        ? {
                                              ...node,
                                              metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined },
                                          }
                                        : {
                                              ...node,
                                              type: CanvasNodeType.Text,
                                              title: prompt.slice(0, 32) || "Prompt",
                                              width: parentConfig.width,
                                              height: parentConfig.height,
                                              metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
                                          }
                                : node,
                        ),
                        ...(isEmptyImageNode ? [] : [rootNode]),
                    ]);
                    if (!isEmptyImageNode) setConnections((prev) => [...prev, ...copySourceConnections(rootId)]);
                    setSelectedNodeIds(new Set([nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(nodeId);

                    const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                    let hasSuccess = false;
                    let hasFailure = false;
                    let firstError = "";
                    await Promise.all(
                        imageIds.map(async (imageId) => {
                            try {
                                const background = backgroundFor(rootId, generationConfig, imageId, rootNode);
                                const image = referenceImages.length
                                    ? await requestEdit({ ...generationConfig, count: "1" }, effectivePrompt, referenceImages, { signal: controller.signal, background }).then((items) => items[0])
                                    : await requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, { signal: controller.signal, background }).then((items) => items[0]);
                                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                                await recordReceivedGeneration(background.billing, uploaded);
                                const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                                const item: CanvasNodeImage = { id: imageId, status: NODE_STATUS_SUCCESS, content: uploaded.url, storageKey: uploaded.storageKey, naturalWidth: uploaded.width, naturalHeight: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType };
                                setNodes((prev) =>
                                    prev.map((node) => {
                                        if (node.id !== rootId) return node;
                                        const images = node.metadata?.images?.map((image) => (image.id === imageId ? item : image)) || [];
                                        if (node.metadata?.primaryImageId) return { ...node, metadata: { ...node.metadata, images } };
                                        const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                                        return {
                                            ...node,
                                            position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                            ...imageSize,
                                            metadata: {
                                                ...node.metadata,
                                                content: item.content,
                                                storageKey: item.storageKey,
                                                naturalWidth: item.naturalWidth,
                                                naturalHeight: item.naturalHeight,
                                                bytes: item.bytes,
                                                mimeType: item.mimeType,
                                                images,
                                                primaryImageId: imageId,
                                            },
                                        };
                                    }),
                                );
                                hasSuccess = true;
                                if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                                return true;
                            } catch (error) {
                                if (isGenerationCanceled(error)) return false;
                                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                if (!firstError) firstError = errorDetails;
                                hasFailure = true;
                                setNodes((prev) => prev.map((node) => (node.id === rootId ? { ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)) } } : node)));
                            }
                            return false;
                        }),
                    );
                    if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                    if (controller.signal.aborted) {
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    if (hasFailure) {
                        message.error(hasSuccess ? t("canvas.projectPage.partialFailed") : firstError || t("canvas.projectPage.generationFailed"));
                    }
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId && isConfigNode
                                ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : t("canvas.projectPage.generationFailed") } }
                                : node.id === rootId
                                  ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : t("canvas.projectPage.allFailed") } }
                                    : node,
                        ),
                    );
                    return;
                }

                if (mode === "video") {
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const videoCount = formalScriptVideo ? 1 : getVideoGenerationCount(sourceNode?.metadata?.videoCount);
                    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const isEmptyVideoNode = reuseNode;
                    const videoId = isEmptyVideoNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const extra = {
                        size: generationConfig.size,
                        seconds: generationConfig.videoSeconds,
                        vquality: generationConfig.vquality,
                        generateAudio: generationConfig.videoGenerateAudio,
                        watermark: generationConfig.videoWatermark,
                        videoMode: generationConfig.videoMode,
                        references: generationReferenceUrls(generationContext),
                    };
                    const videoIds = videoCount > 1 ? Array.from({ length: videoCount }, () => nanoid()) : [];
                    const videoNode: CanvasNodeData = {
                        id: videoId,
                        type: CanvasNodeType.Video,
                        title: effectivePrompt.slice(0, 32) || "Generated Video",
                        position: isEmptyVideoNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                        width: isEmptyVideoNode ? sourceNode.width : spec.width,
                        height: isEmptyVideoNode ? sourceNode.height : spec.height,
                        metadata: {
                            ...(reuseNode ? resetGenerationResult(sourceNode.metadata) : {}),
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            model: generationConfig.model,
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            seedanceDraft: generationConfig.seedance.draft,
                            seedanceTaskType: generationConfig.seedance.taskType,
                            seedanceSearchEnabled: generationConfig.seedance.searchEnabled,
                            seedanceVideoDuration: generationConfig.seedance.videoDuration,
                            seedanceSeed: generationConfig.seedance.seed,
                            seedanceCameraFixed: generationConfig.seedance.cameraFixed,
                            seedanceReturnLastFrame: generationConfig.seedance.returnLastFrame,
                            seedanceOutputFormat: generationConfig.seedance.outputFormat,
                            seedanceFormalResolution: generationConfig.seedance.formalResolution || generationConfig.vquality,
                            references: extra.references,
                            ...(videoCount > 1 ? { videoCount, videos: videoIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" })), primaryVideoId: undefined } : {}),
                        },
                    };
                    pendingChildIds = [videoId];
                    setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== videoId)));
                    setNodes((prev) =>
                        isEmptyVideoNode
                            ? prev.map((node) => (node.id === nodeId ? { ...node, ...videoNode } : node))
                            : [...prev.map((node) => (node.id === nodeId && !isFailedGeneration ? { ...node, metadata: { ...node.metadata, status: videoCount > 1 && isConfigNode ? NODE_STATUS_LOADING : NODE_STATUS_SUCCESS } } : node)), videoNode],
                    );
                    if (!isEmptyVideoNode) setConnections((prev) => [...prev, ...copySourceConnections(videoId)]);
                    const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                    if (videoCount <= 1) {
                        try {
                            await completeVideoNodeTask(videoId, generationConfig, effectivePrompt, generationContext.referenceImages, controller.signal, extra, generationContext.referenceVideos, generationContext.referenceAudios, videoNode);
                        } finally {
                            finishGenerationRequest(videoId, controller);
                        }
                        return;
                    }
                    let hasSuccess = false;
                    let hasFailure = false;
                    let firstError = "";
                    try {
                        await Promise.all(
                            videoIds.map(async (slotId) => {
                                try {
                                    await completeVideoNodeTask(videoId, generationConfig, effectivePrompt, generationContext.referenceImages, controller.signal, extra, generationContext.referenceVideos, generationContext.referenceAudios, videoNode, slotId);
                                    hasSuccess = true;
                                    if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                                } catch (error) {
                                    if (isGenerationCanceled(error)) return;
                                    const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                    if (!firstError) firstError = errorDetails;
                                    hasFailure = true;
                                    setNodes((prev) =>
                                        prev.map((node) =>
                                            node.id === videoId
                                                ? {
                                                      ...node,
                                                      metadata: {
                                                          ...node.metadata,
                                                          videos: node.metadata?.videos?.map((slot) => (slot.id === slotId ? { ...slot, status: NODE_STATUS_ERROR, errorDetails, ...(isVideoTaskFailed(error) ? { videoTaskId: undefined } : {}) } : slot)),
                                                      },
                                                  }
                                                : node,
                                        ),
                                    );
                                }
                            }),
                        );
                    } finally {
                        if (videoId !== nodeId) finishGenerationRequest(videoId, controller);
                    }
                    if (controller.signal.aborted) {
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    if (hasFailure) {
                        message.error(hasSuccess ? t("canvas.projectPage.partialVideoFailed") : firstError || t("canvas.projectPage.generationFailed"));
                    }
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId && isConfigNode
                                ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : t("canvas.projectPage.generationFailed") } }
                                : node.id === videoId
                                  ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : t("canvas.projectPage.allVideoFailed") } }
                                  : node,
                        ),
                    );
                    return;
                }

                if (mode === "audio") {
                    if (geminiAudioCapabilities(generationConfig.model)?.kind === "tts") generationConfig.geminiAudio = resolveGeminiReferenceVoice(generationConfig.geminiAudio || {}, audioReferencesFromInputs(buildNodeGenerationInputs(nodeId, nodesRef.current, connectionsRef.current)), resolveModelChannel(generationConfig, generationConfig.model).id);
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const isEmptyAudioNode = reuseNode;
                    const audioId = isEmptyAudioNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const audioNode: CanvasNodeData = {
                        id: audioId,
                        type: CanvasNodeType.Audio,
                        title: effectivePrompt.slice(0, 32) || "Generated Audio",
                        position: isEmptyAudioNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                        width: isEmptyAudioNode ? sourceNode.width : spec.width,
                        height: isEmptyAudioNode ? sourceNode.height : spec.height,
                        metadata: { ...(reuseNode ? resetGenerationResult(sourceNode.metadata) : {}), prompt: effectivePrompt, status: NODE_STATUS_LOADING, references: generationReferenceUrls(generationContext), ...buildAudioGenerationMetadata(generationConfig) },
                    };
                    pendingChildIds = [audioId];
                    setNodes((prev) =>
                        isEmptyAudioNode
                            ? prev.map((node) => (node.id === nodeId ? { ...node, ...audioNode } : node))
                            : [...prev.map((node) => (node.id === nodeId && !isFailedGeneration ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode],
                    );
                    if (!isEmptyAudioNode) setConnections((prev) => [...prev, ...copySourceConnections(audioId)]);
                    const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                    try {
                        const background = backgroundFor(audioId, generationConfig, undefined, audioNode);
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal, images: generationContext.referenceImages, audios: generationContext.referenceAudios, videos: generationContext.referenceVideos, background }), generationConfig.audioFormat, (storageKey, durationMs) => {
                            if (durationMs !== undefined) setNodes((prev) => prev.map((node) => node.id === audioId && node.metadata?.storageKey === storageKey ? { ...node, metadata: { ...node.metadata, durationMs } } : node));
                        });
                        await recordReceivedGeneration(background.billing, audio);
                        setNodes((prev) => prev.map((node) => (node.id === audioId ? { ...node, metadata: { ...node.metadata, ...audioMetadata(audio), prompt: effectivePrompt, references: generationReferenceUrls(generationContext), ...buildAudioGenerationMetadata(generationConfig) } } : node)));
                    } finally {
                        finishGenerationRequest(audioId, controller);
                    }
                    return;
                }

                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount || 1));
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
                const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const isEmptyTextNode = reuseNode;
                const rootId = isEmptyTextNode ? nodeId : nanoid();
                const textIds = Array.from({ length: textCount }, () => nanoid());
                const rootNode: CanvasNodeData = {
                    id: rootId,
                    type: CanvasNodeType.Text,
                    title: effectivePrompt.slice(0, 32) || "Generated Text",
                    position: isEmptyTextNode ? sourceNode.position : { x: parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 },
                    width: isEmptyTextNode ? sourceNode.width : textConfig.width,
                    height: isEmptyTextNode ? sourceNode.height : textConfig.height,
                    metadata: {
                        ...(reuseNode ? resetGenerationResult(sourceNode.metadata) : {}),
                        prompt: effectivePrompt,
                        status: NODE_STATUS_LOADING,
                        fontSize: 14,
                        model: generationConfig.model,
                        reasoningEffort: generationConfig.reasoningEffort,
                        textCount,
                        texts: textIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "" })),
                        primaryTextId: textIds[0],
                    },
                };
                pendingChildIds = [rootId];
                setNodes((prev) =>
                    isEmptyTextNode
                        ? prev.map((node) => (node.id === nodeId ? { ...node, ...rootNode } : node))
                        : [...prev.map((node) => (node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)), rootNode],
                );
                if (!isEmptyTextNode) setConnections((prev) => [...prev, ...copySourceConnections(rootId)]);
                setSelectedNodeIds(new Set([nodeId]));
                setSelectedConnectionId(null);
                setDialogNodeId(nodeId);

                const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                const results = await Promise.all(
                    textIds.map(async (textId): Promise<CanvasNodeText | null> => {
                        let streamed = "";
                        try {
                            const background = backgroundFor(rootId, generationConfig, textId, rootNode);
                            const answer = await requestImageQuestion(
                                generationConfig,
                                buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                                (text) => {
                                    streamed = text;
                                    setNodes((prev) =>
                                        prev.map((node) =>
                                            node.id === rootId
                                                ? {
                                                      ...node,
                                                      metadata: {
                                                          ...node.metadata,
                                                          ...(node.metadata?.primaryTextId === textId ? { content: text } : {}),
                                                          texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content: text } : item)),
                                                      },
                                                  }
                                                : node,
                                        ),
                                    );
                                },
                                { signal: controller.signal, background },
                            );
                            const content = answer || streamed;
                            await recordReceivedGeneration(background.billing, { content });
                            setNodes((prev) =>
                                prev.map((node) =>
                                    node.id === rootId
                                        ? {
                                              ...node,
                                              metadata: {
                                                  ...node.metadata,
                                                  ...(node.metadata?.primaryTextId === textId ? { content } : {}),
                                                  texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content, status: NODE_STATUS_SUCCESS } : item)),
                                              },
                                          }
                                        : node,
                                ),
                            );
                            return { id: textId, status: NODE_STATUS_SUCCESS, content } satisfies CanvasNodeText;
                        } catch (error) {
                            if (isGenerationCanceled(error)) return null;
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            setNodes((prev) => prev.map((node) => (node.id === rootId ? { ...node, metadata: { ...node.metadata, texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, status: NODE_STATUS_ERROR, errorDetails } : item)) } } : node)));
                            return { id: textId, status: NODE_STATUS_ERROR, content: "", errorDetails } satisfies CanvasNodeText;
                        }
                    }),
                );
                if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                if (controller.signal.aborted) return;
                const completedTexts = results.flatMap((item) => (item?.status === NODE_STATUS_SUCCESS ? [item] : []));
                const failedTexts = results.filter((item) => item?.status === NODE_STATUS_ERROR);
                const firstText = completedTexts[0];
                if (completedTexts.length <= 1) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== rootId)));
                if (failedTexts.length) message.error(firstText ? t("canvas.projectPage.partialTextFailed") : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed"));
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id === rootId) {
                            const primaryText = completedTexts.find((text) => text.id === node.metadata?.primaryTextId) || firstText;
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: primaryText?.content || "",
                                    texts: completedTexts,
                                    primaryTextId: primaryText?.id,
                                    status: primaryText ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                    errorDetails: primaryText ? undefined : t("canvas.projectPage.generationFailed"),
                                },
                            };
                        }
                        return node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, status: firstText ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: firstText ? undefined : t("canvas.projectPage.generationFailed") } } : node;
                    }),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId || pendingChildIds.includes(node.id)
                            ? node.id === nodeId && !markSourceStatus && !pendingChildIds.includes(node.id)
                                ? node
                                : {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          status: NODE_STATUS_ERROR,
                                          errorDetails,
                                          ...(isVideoTaskFailed(error) && node.type === CanvasNodeType.Video ? { videoTaskId: undefined } : {}),
                                      },
                                  }
                            : node,
                    ),
                );
            } finally {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
            }
            } catch (error) {
                const request = generationRequestsRef.current.get(nodeId);
                if (request) finishGenerationRequest(nodeId, request.controller);
                setRunningNodeId(null);
                if (!isGenerationCanceled(error)) message.error(error instanceof Error ? error.message : "生成准备失败，未自动重试。");
            } finally {
                preparingGenerationRef.current.delete(nodeId);
                setPreparingNodeIds((current) => {
                    const next = new Set(current);
                    next.delete(nodeId);
                    return next;
                });
            }
        },
        [backgroundFor, projectId, completeVideoNodeTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const handleGenerateSeedanceFormal = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            const draftTaskId = node?.metadata?.seedanceDraftTaskId;
            if (!node || !draftTaskId) return;
            const selectedConfig = buildGenerationConfig(effectiveConfig, node, "video");
            const draftSeedance = selectedConfig.seedance;
            if (resolveModelChannel(selectedConfig, selectedConfig.model).apiFormat === "tencent-vod") {
                const resolution = ["720", "1080", "1440", "2160"].includes(node.metadata?.seedanceFormalResolution || "") ? node.metadata!.seedanceFormalResolution! : "1080";
                void handleGenerateNode(nodeId, "video", node.metadata?.prompt || "", { vquality: resolution, seedance: { ...draftSeedance, draft: false, draftTaskId } });
                return;
            }
            if (isSeedanceSeriesScript(resolveModelScript(selectedConfig, selectedConfig.model))) {
                if (preparingGenerationRef.current.has(nodeId) || runningNodeId === nodeId) return;
                preparingGenerationRef.current.add(nodeId);
                void estimateSeedanceFinal(selectedConfig, draftTaskId).then((quote) => {
                    if (!nodesRef.current.some((item) => item.id === nodeId && item.metadata?.seedanceDraftTaskId === draftTaskId)) return;
                    modal.confirm({
                        title: `样片转正片预扣报价：¥${quote.amount}`,
                        content: `报价有效至 ${new Date(quote.expiresAt * 1000).toLocaleString()}。确认后仅提交一次正片任务；平台成功后按实际视频Token结算。取消不会创建正片。`,
                        okText: "确认报价并生成正片", cancelText: "取消",
                        onOk: async () => {
                            const current = nodesRef.current.find((item) => item.id === nodeId);
                            if (!current || current.metadata?.seedanceDraftTaskId !== draftTaskId || buildGenerationConfig(effectiveConfig, current, "video").model !== selectedConfig.model) { message.warning("样片或所选模型已改变，请重新获取报价；未提交。"); throw new Error("样片或所选模型已改变"); }
                            if (quote.expiresAt * 1000 <= Date.now()) { message.warning("报价已过期，请重新点击正式生成；未提交。"); throw new Error("报价已过期"); }
                            await handleGenerateNode(nodeId, "video", node.metadata?.prompt || "", { vquality: "1080", seedance: { ...draftSeedance, draft: false, draftTaskId, draftQuote: quote.quote, draftQuoteExpiresAt: quote.expiresAt } });
                        },
                    });
                }).catch((reason) => message.error(reason instanceof Error ? reason.message : String(reason))).finally(() => preparingGenerationRef.current.delete(nodeId));
                return;
            }
            void handleGenerateNode(nodeId, "video", node.metadata?.prompt || "", {
                // Ark's draft-task continuation is the official 1080p final
                // render route. Never reuse the sample's prior 480p/720p value.
                vquality: "1080",
                seedance: { ...draftSeedance, draft: false, draftTaskId },
            });
        },
        [effectiveConfig, handleGenerateNode, message, modal, runningNodeId],
    );

    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [handleGenerateNode]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, itemId?: string) => {
            const imageId = node.type === CanvasNodeType.Image ? itemId : undefined;
            const videoId = node.type === CanvasNodeType.Video ? itemId : undefined;
            const tasks = (await backgroundTasks(projectId)).filter((task) => task.nodeId === node.id && (!itemId || task.itemId === itemId) && (!task.plugin || task.plugin.index === 0));
            if (tasks.length) {
                const controller = startGenerationRequest(node.id, node.id, node.id);
                const slots = new Set(tasks.map((task) => task.itemId));
                setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined, images: item.metadata?.images?.map((image) => slots.has(image.id) ? { ...image, status: "loading", errorDetails: undefined } : image), videos: item.metadata?.videos?.map((video) => slots.has(video.id) ? { ...video, status: "loading", errorDetails: undefined } : video), texts: item.metadata?.texts?.map((text) => slots.has(text.id) ? { ...text, status: "loading", errorDetails: undefined } : text) } } : item));
                try {
                    for (const task of tasks) {
                        const saved = await recoverBackgroundResult(task, node, controller.signal);
                        setNodes((prev) => prev.map((item) => item.id === node.id ? applyBackgroundResult(item, task, saved) : item));
                    }
                } catch (error) {
                    const errorDetails = error instanceof Error ? error.message : "原任务查询失败，未重新生成。";
                    if (!isGenerationCanceled(error)) setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: item.metadata?.content && (item.metadata?.images?.length || item.metadata?.videos?.length) ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: item.metadata?.content && (item.metadata?.images?.length || item.metadata?.videos?.length) ? undefined : errorDetails, images: item.metadata?.images?.map((image) => slots.has(image.id) && image.status === "loading" ? { ...image, status: "error", errorDetails } : image), videos: item.metadata?.videos?.map((video) => slots.has(video.id) && video.status === "loading" ? { ...video, status: "error", errorDetails } : video), texts: item.metadata?.texts?.map((text) => slots.has(text.id) && text.status === "loading" ? { ...text, status: "error", errorDetails } : text) } } : item));
                } finally { finishGenerationRequest(node.id, controller); }
                return;
            }
            if (hasResumableVideoTask(node)) {
                await pollVideoNodeTask(node, false, videoId);
                return;
            }
            const targetVideo = videoId ? node.metadata?.videos?.find((video) => video.id === videoId) : undefined;
            if (node.metadata?.generationRecovery === "memory" && (targetVideo ? targetVideo.status === NODE_STATUS_ERROR : node.metadata.status === NODE_STATUS_ERROR)) {
                message.warning("原后台任务凭据已丢失，不能安全地重新查询。未重新生成；如需重新付费生成，请新建节点。");
                return;
            }
            const sourceNode = findRetrySourceNode(node.id, nodesRef.current, connectionsRef.current) || node;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? node.metadata : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          geminiImageSize: savedImageMetadata.geminiImageSize ?? effectiveConfig.geminiImageSize,
                          gptImage: savedImageMetadata.gptImage ?? effectiveConfig.gptImage,
                          geminiAspectRatio: savedImageMetadata.geminiAspectRatio ?? effectiveConfig.geminiAspectRatio,
                          geminiThinkingLevel: savedImageMetadata.geminiThinkingLevel ?? effectiveConfig.geminiThinkingLevel,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          background: savedImageMetadata.background ?? effectiveConfig.background,
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, sourceNode, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            const context = hasSavedImageMetadata ? null : await hydrateNodeGenerationContext(buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || node.metadata?.prompt || "", geminiAudioCapabilities(generationConfig.model)?.kind === "tts"));
            const prompt = (savedImageMetadata?.prompt || context?.prompt || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.retryPromptMissing"));
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages =
                hasSavedImageMetadata && savedImageMetadata ? await resolveMetadataReferences(savedImageMetadata) : useReferenceImages ? (context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(sourceNode)) : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error(t("canvas.projectPage.referenceMissing"));
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: item.metadata?.content ? undefined : t("canvas.projectPage.referenceMissing"), images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.referenceMissing") } : image)) } } : item)));
                return;
            }
            const retryImages = retryReferenceImages || [];

            setRunningNodeId(node.id);
            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined, images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined } : image)), videos: item.metadata?.videos?.map((video) => (video.id === videoId ? { ...video, status: NODE_STATUS_LOADING, errorDetails: undefined } : video)) } } : item)));
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id);

            try {
                if (node.type === CanvasNodeType.Text) {
                    if (!context) return;
                    let streamed = "";
                    const background = backgroundFor(node.id, generationConfig);
                    const answer = await requestImageQuestion(
                        generationConfig,
                        buildNodeResponseMessages({ ...context, prompt }),
                        (text) => {
                            streamed = text;
                            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: text, status: NODE_STATUS_LOADING } } : item)));
                        },
                        { signal: controller.signal, background },
                    );
                    await recordReceivedGeneration(background.billing, { content: answer || streamed });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: answer || streamed, prompt, status: NODE_STATUS_SUCCESS } } : item)));
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    await completeVideoNodeTask(node.id, generationConfig, prompt, retryImages, controller.signal, {
                        size: generationConfig.size,
                        seconds: generationConfig.videoSeconds,
                        vquality: generationConfig.vquality,
                        generateAudio: generationConfig.videoGenerateAudio,
                        watermark: generationConfig.videoWatermark,
                        videoMode: generationConfig.videoMode,
                    }, context?.referenceVideos || [], context?.referenceAudios || [], node, videoId);
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    if (geminiAudioCapabilities(generationConfig.model)?.kind === "tts") generationConfig.geminiAudio = resolveGeminiReferenceVoice(generationConfig.geminiAudio || {}, audioReferencesFromInputs(buildNodeGenerationInputs(sourceNode.id, nodesRef.current, connectionsRef.current)), resolveModelChannel(generationConfig, generationConfig.model).id);
                    const background = backgroundFor(node.id, generationConfig);
                    const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, prompt, { signal: controller.signal, images: retryImages, audios: context?.referenceAudios || [], videos: context?.referenceVideos || [], background }), generationConfig.audioFormat, (storageKey, durationMs) => {
                        if (durationMs !== undefined) setNodes((prev) => prev.map((item) => item.id === node.id && item.metadata?.storageKey === storageKey ? { ...item, metadata: { ...item.metadata, durationMs } } : item));
                    });
                    await recordReceivedGeneration(background.billing, audio);
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, ...audioMetadata(audio), prompt, ...buildAudioGenerationMetadata(generationConfig) } } : item)));
                    return;
                }

                const background = backgroundFor(node.id, generationConfig, imageId);
                const image = useReferenceImages
                    ? await requestEdit(generationConfig, prompt, retryImages, { signal: controller.signal, background }).then((items) => items[0])
                    : await requestGeneration(generationConfig, prompt, { signal: controller.signal, background }).then((items) => items[0]);
                const uploadedImage = await uploadImage(image.dataUrl, { signal: controller.signal });
                await recordReceivedGeneration(background.billing, uploadedImage);
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const retryImage: CanvasNodeImage = {
                    id: imageId || node.metadata?.primaryImageId || nanoid(),
                    status: NODE_STATUS_SUCCESS,
                    content: uploadedImage.url,
                    storageKey: uploadedImage.storageKey,
                    naturalWidth: uploadedImage.width,
                    naturalHeight: uploadedImage.height,
                    bytes: uploadedImage.bytes,
                    mimeType: uploadedImage.mimeType,
                };
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          geminiImageSize: generationConfig.geminiImageSize,
                          geminiAspectRatio: generationConfig.geminiAspectRatio,
                          geminiThinkingLevel: generationConfig.geminiThinkingLevel,
                          ...(geminiImageCapabilities(generationConfig.model) ? normalizeGeminiImageSettings(generationConfig.model, generationConfig) : {}),
                          ...(generationConfig.background ? { background: generationConfig.background } : {}),
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                setNodes((prev) =>
                    prev.map((item) => {
                        if (item.id !== node.id) return item;
                        const makePrimary = !imageId || !item.metadata?.content;
                        const edge = imageId ? Math.max(item.width, item.height) : 0;
                        const imageSize = imageId && item.metadata?.freeResize ? { width: item.width, height: item.height } : imageId ? fitNodeSize(uploadedImage.width, uploadedImage.height, edge, edge) : fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                        return {
                            ...item,
                            type: CanvasNodeType.Image,
                            ...(makePrimary ? { width: imageSize.width, height: imageSize.height, ...(imageId ? { position: { x: item.position.x + item.width / 2 - imageSize.width / 2, y: item.position.y + item.height / 2 - imageSize.height / 2 } } : {}) } : {}),
                            metadata: {
                                ...item.metadata,
                                ...(makePrimary ? imageMetadata(uploadedImage) : { status: NODE_STATUS_SUCCESS }),
                                images: item.metadata?.images?.map((current) => (current.id === retryImage.id ? retryImage : current)),
                                primaryImageId: makePrimary ? retryImage.id : item.metadata?.primaryImageId,
                                prompt,
                                ...generationMetadata,
                            },
                        };
                    }),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : errorDetails,
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                      videos: item.metadata?.videos?.map((video) => (video.id === videoId ? { ...video, status: NODE_STATUS_ERROR, errorDetails, ...(isVideoTaskFailed(error) ? { videoTaskId: undefined } : {}) } : video)),
                                      ...(isVideoTaskFailed(error) && item.type === CanvasNodeType.Video && !videoId ? { videoTaskId: undefined } : {}),
                                  },
                              }
                            : item,
                    ),
                );
                await cancelGenerationCosts(projectId, node.id, itemId);
            } finally {
                finishGenerationRequest(node.id, controller);
                setRunningNodeId(null);
            }
        },
        [backgroundFor, projectId, completeVideoNodeTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, pollVideoNodeTask, startGenerationRequest, t],
    );

    const deleteBatchItem = useCallback((nodeId: string, itemId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (node?.type === CanvasNodeType.Video) {
            deactivateCanvasVideo(`${nodeId}:${itemId}`);
            if ((node.metadata?.primaryVideoId || node.metadata?.videos?.[0]?.id) === itemId) deactivateCanvasVideo(nodeId);
            if ((node.metadata?.videos?.length || 0) <= 2) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
            setNodes((prev) =>
                prev.map((item) => {
                    if (item.id !== nodeId) return item;
                    const videos = item.metadata?.videos?.filter((video) => video.id !== itemId) || [];
                    const prevPrimaryId = item.metadata?.primaryVideoId || item.metadata?.videos?.[0]?.id;
                    const removedPrimary = prevPrimaryId === itemId;
                    const nextPrimary = removedPrimary ? (videos.find((video) => video.content) || videos[0]) : (videos.find((video) => video.id === prevPrimaryId) || videos[0]);
                    const size = removedPrimary && nextPrimary?.content ? fitNodeSize(nextPrimary.naturalWidth || item.width, nextPrimary.naturalHeight || item.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT) : null;
                    const stillLoading = videos.some((video) => video.status === NODE_STATUS_LOADING);
                    return {
                        ...item,
                        ...(size ? { ...size, position: { x: item.position.x + item.width / 2 - size.width / 2, y: item.position.y + item.height / 2 - size.height / 2 } } : {}),
                        metadata: {
                            ...item.metadata,
                            videos,
                            videoCount: Math.max(1, videos.length),
                            primaryVideoId: nextPrimary?.id,
                            ...(removedPrimary ? {
                                content: nextPrimary?.content || "",
                                storageKey: nextPrimary?.storageKey,
                                naturalWidth: nextPrimary?.naturalWidth,
                                naturalHeight: nextPrimary?.naturalHeight,
                                bytes: nextPrimary?.bytes,
                                mimeType: nextPrimary?.mimeType,
                                durationMs: nextPrimary?.durationMs,
                                seedanceDraftTaskId: nextPrimary?.seedanceDraftTaskId,
                            } : {}),
                            ...(videos.length <= 1 ? {
                                status: stillLoading ? NODE_STATUS_LOADING : nextPrimary?.content ? NODE_STATUS_SUCCESS : nextPrimary?.status === NODE_STATUS_ERROR ? NODE_STATUS_ERROR : NODE_STATUS_IDLE,
                                errorDetails: nextPrimary?.content ? undefined : nextPrimary?.errorDetails,
                            } : {}),
                        },
                    };
                }),
            );
            return;
        }
        if ((node?.metadata?.images?.length || 0) <= 2) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const images = item.metadata?.images?.filter((image) => image.id !== itemId) || [];
                return { ...item, metadata: { ...item.metadata, images, count: images.length, primaryImageId: item.metadata?.primaryImageId === itemId ? images[0]?.id : item.metadata?.primaryImageId } };
            }),
        );
    }, []);

    const retryBatchItem = useCallback((node: CanvasNodeData, itemId: string) => void handleRetryNode(node, itemId), [handleRetryNode]);

    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.emptyTextImage"));
                return;
            }
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const nodeSize = getNodeSpec(CanvasNodeType.Config);
            const configNode = createCanvasNode(
                CanvasNodeType.Config,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    prompt: "",
                    model: effectiveConfig.imageModel || effectiveConfig.model,
                    size: effectiveConfig.size,
                    count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: configNode.id };
            const nextNodes = nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, t],
    );

    const insertAssistantImage = useCallback(
        async (image: CanvasAssistantImage, offset = { x: 0, y: 0 }) => {
            const blob = image.storageKey ? await getImageBlob(image.storageKey) : null;
            const storedImage = blob ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: blob.size, mimeType: blob.type } : await uploadImage(image.dataUrl);
            await ensureImagePreview(storedImage.storageKey);
            const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
            const config = fitNodeSize(meta.width, meta.height);
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || "Generated Image",
                position: { x: center.x - config.width / 2 + offset.x, y: center.y - config.height / 2 + offset.y },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [screenToCanvas, size.height, size.width],
    );

    const insertAssistantText = useCallback(
        (text: string, title?: string, offset = { x: 0, y: 0 }) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, { x: center.x + offset.x, y: center.y + offset.y }, { content: text, status: NODE_STATUS_SUCCESS }),
                title: title || text.slice(0, 32) || "Assistant Text",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, size.height, size.width],
    );

    const handleAssetInsert = useCallback(
        async (payload: InsertAssetPayload) => {
            if (payload.kind === "text") {
                insertAssistantText(payload.content, payload.title, payload.offset);
            } else if (payload.kind === "video" || payload.kind === "audio") {
                const type = payload.kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Video;
                const spec = NODE_DEFAULT_SIZE[type];
                const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                const id = `${payload.kind}-${nanoid()}`;
                const nextSize = payload.kind === "audio" ? spec : fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) => [
                    ...prev,
                    {
                        id,
                        type,
                        title: payload.title,
                        position: { x: center.x - nextSize.width / 2 + (payload.offset?.x || 0), y: center.y - nextSize.height / 2 + (payload.offset?.y || 0) },
                        width: nextSize.width,
                        height: nextSize.height,
                        metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, naturalWidth: payload.width, naturalHeight: payload.height },
                    },
                ]);
                setSelectedNodeIds(new Set([id]));
            } else {
                await insertAssistantImage({ id: `asset-${Date.now()}`, prompt: payload.title, dataUrl: payload.dataUrl, storageKey: payload.storageKey }, payload.offset);
            }
            setAssetPickerOpen(false);
        },
        [insertAssistantImage, insertAssistantText, screenToCanvas, size.height, size.width],
    );

    // Memoize every callback and render function passed to CanvasNode.
    // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
    // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
    // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);
    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);
    const handleNodeViewImage = useCallback((node: CanvasNodeData, imageId?: string) => {
        setPreviewNodeId(node.id);
        setPreviewImageId(imageId || null);
    }, []);
    const handleNodeRetry = useCallback(
        (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text && (node.metadata?.textCount || 1) > 1) {
                void generateNodeRef.current?.(node.id, "text", node.metadata?.prompt || "");
                return;
            }
            void handleRetryNode(node);
        },
        [handleRetryNode],
    );
    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedNodeIds((current) => (current.has(nodeId) ? current : new Set([nodeId])));
        setSelectedConnectionId(null);
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId });
    }, []);

    const renderNodePanel = useCallback(
        (panelNode: CanvasNodeData) =>
            getNodeDefinition(panelNode.type)?.Panel ? (
                renderPluginPanel(panelNode)
            ) : panelNode.type === CanvasNodeType.Config ? (
                <CanvasConfigComposer
                    nodeId={panelNode.id}
                    nodes={nodes}
                    value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                    inputs={configInputsById.get(panelNode.id) || []}
                    connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
                    onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                    onClose={() => setDialogNodeId(null)}
                    onDisconnectReference={disconnectNodeReference}
                    onStartReferenceSelection={startNodeReferenceSelection}
                />
            ) : (
                <CanvasAudioInputsContext.Provider value={audioReferencesFromInputs(buildNodeGenerationInputs(panelNode.id, nodes, connections))}>
                <CanvasNodePromptPanel
                    node={panelNode}
                    nodes={nodes}
                    isRunning={runningNodeId === panelNode.id}
                    isPreparing={preparingNodeIds.has(panelNode.id)}
                    mentionReferences={mentionReferencesByNodeId.get(panelNode.id) || EMPTY_REFERENCES}
                    connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
                    onPromptChange={handleNodePromptChange}
                    onConfigChange={handleConfigNodeChange}
                    onGenerate={handleGenerateNode}
                    onGenerateFormal={handleGenerateSeedanceFormal}
                    onStop={confirmStopGeneration}
                    onDisconnectReference={disconnectNodeReference}
                    onStartReferenceSelection={startNodeReferenceSelection}
                    modeOverride={getNodeDefinition(panelNode.type)?.useBuiltinPanel?.mode}
                    onImageSettingsOpenChange={(open) => {
                        setNodeImageSettingsOpen(open);
                        if (open) setToolbarNodeId(null);
                    }}
                />
                </CanvasAudioInputsContext.Provider>
            ),
        [configInputsById, confirmStopGeneration, connectedNodesByNodeId, connections, disconnectNodeReference, handleConfigNodeChange, handleGenerateNode, handleGenerateSeedanceFormal, handleNodePromptChange, mentionReferencesByNodeId, nodes, preparingNodeIds, renderPluginPanel, runningNodeId, startNodeReferenceSelection],
    );

    const renderNodeContentPanel = useCallback(
        (contentNode: CanvasNodeData) => (
            <CanvasAudioInputsContext.Provider value={audioReferencesFromInputs(configInputsById.get(contentNode.id) || [])}>
            <CanvasConfigNodePanel
                node={contentNode}
                isRunning={runningNodeId === contentNode.id}
                isPreparing={preparingNodeIds.has(contentNode.id)}
                inputSummary={getInputSummary(configInputsById.get(contentNode.id) || [])}
                onConfigChange={handleConfigNodeChange}
                onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                onStop={confirmStopGeneration}
                onGenerate={(nodeId) => {
                    const target = nodesRef.current.find((item) => item.id === nodeId);
                    void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                }}
            />
            </CanvasAudioInputsContext.Provider>
        ),
        [configInputsById, confirmStopGeneration, handleConfigNodeChange, handleGenerateNode, preparingNodeIds, runningNodeId],
    );

    const hoverPreviewNode = hoverPreviewNodeId ? nodeById.get(hoverPreviewNodeId) || null : null;
    const hoverPreviewResolved = useHoverPreviewSource(hoverPreviewNode);
    const hoverPreviewMedia =
        hoverPreviewNode && hoverPreviewResolved
            ? {
                  video: hoverPreviewResolved.video,
                  src: hoverPreviewResolved.src,
                  width: hoverPreviewNode.metadata?.naturalWidth || hoverPreviewNode.width,
                  height: hoverPreviewNode.metadata?.naturalHeight || hoverPreviewNode.height,
              }
            : null;
    const showHoverPreview = Boolean(hoverPreviewMedia);
    const retainedPreviewRef = useRef<{ video: boolean; src: string; title: string; width: number; height: number } | null>(null);
    // Written during render on purpose: the overlay stays mounted while it fades out, so the last preview has to be
    // retained after the hovered node clears. Sizing reuses the measured container size instead of reading layout here.
    if (hoverPreviewMedia) {
        const previewSize = fitNodeSize(hoverPreviewMedia.width, hoverPreviewMedia.height, size.width * 0.9, size.height * 0.9);
        retainedPreviewRef.current = { video: hoverPreviewMedia.video, src: hoverPreviewMedia.src, title: hoverPreviewNode?.title || "", width: previewSize.width, height: previewSize.height };
    }
    const retainedPreview = retainedPreviewRef.current;

    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <CanvasSidePanel nodes={nodes} selectedNodeIds={selectedNodeIds} onFocusNode={focusNode} onPreviewNode={setPreviewNodeId} onHoverNode={setHoverPreviewNodeId} onInsertAsset={handleAssetInsert} />
            <section className="relative min-w-0 flex-1 overflow-hidden">
                <CanvasTopBar
                    title={currentProjectTitle || t("canvas.projectPage.untitledCanvas")}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    onHome={() => navigate("/")}
                    onProjects={() => navigate("/canvas")}
                    onCreateProject={createAndOpenProject}
                    onDeleteProject={deleteCurrentProject}
                    onExportProject={exportCurrentProject}
                    onImportImage={() => handleUploadRequest()}
                    onOpenPlugins={() => setPluginManagerOpen(true)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    agentOpen={agentPanelOpen}
                    compactAgentStatus={{ connected: localAgentConnected, enabled: localAgentEnabled, activity: localAgentActivity }}
                    onToggleAgent={toggleAgentPanel}
                />

                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    tool={canvasTool}
                    backgroundMode={backgroundMode}
                    onViewportChange={(next) => {
                        setViewport(next);
                        setContextMenu(null);
                    }}
                    onCanvasMouseDown={(event) => {
                        if (!referencePickerNodeId) handleCanvasMouseDown(event);
                    }}
                    onCanvasDeselect={referencePickerNodeId ? undefined : deselectCanvas}
                    onCanvasDoubleClick={(event) => {
                        if (referencePickerNodeId) return;
                        setContextMenu(null);
                        setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
                    }}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                >
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {visibleConnections.map(({ connection, from, to }) => (
                            <ConnectionPath
                                key={connection.id}
                                connection={connection}
                                from={from}
                                to={to}
                                active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                onSelect={() => {
                                    setSelectedConnectionId(connection.id);
                                    setSelectedNodeIds(new Set());
                                    setContextMenu(null);
                                }}
                                onContextMenu={(event) => {
                                    setSelectedConnectionId(connection.id);
                                    setSelectedNodeIds(new Set());
                                    setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId: connection.id });
                                }}
                            />
                        ))}
                        {connectingParams?.nodeIds?.length ? (
                            <ActiveSelectionConnectionPath
                                nodes={connectingParams.nodeIds.map((nodeId) => nodeById.get(nodeId)).filter((node): node is CanvasNodeData => Boolean(node))}
                                handle={connectingParams}
                                mouseWorld={mouseWorld}
                                target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined}
                            />
                        ) : connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                    </svg>

                    {visibleNodes.map((node) => {
                        const showPanel = !isNodeResizing && dialogNodeId === node.id && !selectionBox && !getNodeDefinition(node.type)?.hidePanel;
                        return (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            scale={viewport.k}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(connectingParams)}
                            referenceSelectionState={!referencePickerNodeId ? undefined : node.id === referencePickerNodeId ? "target" : referenceConnectedNodeIds.has(node.id) || !isCanvasReferenceNode(node, nodes) ? "disabled" : "available"}
                            showPanel={showPanel}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            batchExpanded={expandedBatchNodeIds.has(node.id)}
                            showImageInfo={showImageInfo}
                            mentionReferences={mentionReferencesByNodeId.get(node.id) || EMPTY_REFERENCES}
                            pluginHost={pluginHost}
                            registryVersion={nodeRegistryVersion}
                            renderPanel={showPanel ? renderNodePanel : undefined}
                            renderNodeContent={node.type === CanvasNodeType.Config ? renderNodeContentPanel : undefined}
                            onMouseDown={handleNodeMouseDown}
                            onSelectCapture={handleNodeSelectCapture}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onConnectStart={handleConnectStart}
                            onResizeStart={handleNodeResizeStart}
                            onResize={handleNodeResize}
                            onResizeEnd={handleNodeResizeEnd}
                            onContentChange={handleNodeContentChange}
                            onTitleChange={handleNodeTitleChange}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onDuplicateBatchItem={duplicateBatchItem}
                            onDownloadBatchItem={downloadBatchItem}
                            onRetryBatchItem={retryBatchItem}
                            onDeleteBatchItem={deleteBatchItem}
                            onRetry={handleNodeRetry}
                            onViewImage={handleNodeViewImage}
                            onSelectReference={selectNodeReference}
                            onContextMenu={handleNodeContextMenu}
                        />
                        );
                    })}

                    {selectionBox ? (
                        <svg
                            className="pointer-events-none absolute z-[100] overflow-visible"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                            }}
                        >
                            <rect width="100%" height="100%" fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                        </svg>
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} scale={viewport.k} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} /> : null}
                    {nodeCreatePosition ? (
                        <NodeCreateMenu
                            position={nodeCreatePosition}
                            scale={viewport.k}
                            onCreate={(type) => {
                                createNode(type, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            onClose={() => setNodeCreatePosition(null)}
                        />
                    ) : null}
                </InfiniteCanvas>

                {referencePickerNodeId ? <button type="button" className="absolute left-1/2 top-4 z-[90] -translate-x-1/2 rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} onClick={exitNodeReferenceSelection}>{t("canvas.references.selectingHint")}</button> : null}

                <div
                    className="pointer-events-none absolute inset-0 z-[80] flex items-center justify-center transition-opacity duration-200 ease-out"
                    style={{ background: `color-mix(in srgb, ${theme.canvas.background} 76%, transparent)`, opacity: showHoverPreview ? 1 : 0 }}
                >
                    <div
                        className="flex flex-col overflow-hidden rounded-2xl border transition-transform duration-200 ease-out"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: "0 24px 60px rgba(0,0,0,.32)", transform: showHoverPreview ? "scale(1)" : "scale(0.95)" }}
                    >
                        {retainedPreview ? (
                            <>
                                <div className="max-w-full truncate px-3.5 py-2 text-sm font-medium" style={{ color: theme.node.text }}>
                                    {retainedPreview.title || t(retainedPreview.video ? "assets.kinds.video" : "assets.kinds.image")}
                                </div>
                                <div className="overflow-hidden" style={{ width: retainedPreview.width, height: retainedPreview.height }}>
                                    {retainedPreview.video ? <video src={retainedPreview.src} muted playsInline preload="metadata" className="size-full object-contain" /> : <img src={retainedPreview.src} alt={retainedPreview.title} className="size-full object-contain" />}
                                </div>
                            </>
                        ) : null}
                    </div>
                </div>

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || isNodeResizing || nodeImageSettingsOpen || Boolean(referencePickerNodeId) || expandedBatchNodeIds.has(toolbarNode?.id || "") ? null : toolbarNode}
                    viewport={viewport}
                    extraTools={toolbarNode ? buildNodeToolbarItems(toolbarNode) : undefined}
                    onKeep={keepNodeToolbar}
                    onLeave={hideNodeToolbar}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                    onGenerateImage={generateImageFromTextNode}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onMaskEdit={(node) => setMaskEditNodeId(node.id)}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onCropAudio={(node) => setAudioCropNodeId(node.id)}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onViewImage={handleNodeViewImage}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                    onUngroup={(node) => ungroupSelection(new Set([node.id]))}
                />

                {hasMultipleSelectedNodes && !selectionBox ? (
                    <CanvasSelectionToolbar
                        nodes={selectedNodes}
                        viewport={viewport}
                        showToolbar={!isNodeDragging && !isNodeResizing}
                        canGroup={canGroupSelection}
                        canUngroup={canUngroupSelection}
                        onGroup={groupSelection}
                        onUngroup={ungroupSelection}
                        onResizeStart={handleSelectionResizeStart}
                        onResize={handleSelectionResize}
                        onResizeEnd={handleSelectionResizeEnd}
                        onArrange={arrangeSelectedNodes}
                        onConnectStart={handleSelectionConnectStart}
                    />
                ) : null}

                <CanvasToolbar
                    selectedCount={selectedNodeIds.size}
                    canvasTool={canvasTool}
                    onFocusSelected={focusSelectedNode}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    backgroundMode={backgroundMode}
                    showImageInfo={showImageInfo}
                    onAddImage={() => createNode(CanvasNodeType.Image)}
                    onAddVideo={() => createNode(CanvasNodeType.Video)}
                    onAddAudio={() => createNode(CanvasNodeType.Audio)}
                    onAddText={() => createNode(CanvasNodeType.Text)}
                    onAddConfig={() => createNode(CanvasNodeType.Config)}
                    onAddGroup={() => createNode(CanvasNodeType.Group)}
                    onAddExtensionNode={(type) => createNode(type)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    onUpload={() => handleUploadRequest()}
                    onHistory={() => setGenerationHistoryOpen(true)}
                    onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                    onClear={() => setClearConfirmOpen(true)}
                    onCanvasToolChange={setCanvasTool}
                    onBackgroundModeChange={setBackgroundMode}
                    onShowImageInfoChange={setShowImageInfo}
                />

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}

                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} />

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        canCaptureVideoFrame={contextMenuNode?.type === CanvasNodeType.Video && Boolean(contextMenuNode.metadata?.content)}
                        canGroup={contextMenu.type === "node" && canGroupSelection}
                        canUngroup={contextMenu.type === "node" && canUngroupSelection}
                        onClose={() => setContextMenu(null)}
                        onCaptureVideoFrame={(position) => {
                            if (contextMenu.type !== "node") return;
                            void captureVideoNodeFrame(contextMenu.nodeId, position);
                        }}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onGroup={groupSelection}
                        onUngroup={ungroupSelection}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                deleteNodes(new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" multiple accept="image/*,video/*,audio/*,.mp3,.wav,.aac,.adts,.m4a,.ogg,.oga,.opus,.flac,.aif,.aiff" className="hidden" onChange={handleImageInputChange} />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />
                <CanvasPluginManagerModal open={pluginManagerOpen} onClose={() => setPluginManagerOpen(false)} />

                {cropNode && cropImageSrc ? <CanvasNodeCropDialog dataUrl={cropImageSrc} open={Boolean(cropNode)} onClose={() => setCropNodeId(null)} onConfirm={(crop) => void cropImageNode(cropNode, crop)} /> : null}
                {audioCropNode?.metadata?.content ? <CanvasAudioCropDialog key={audioCropNode.id + ":" + audioCropNode.metadata.content} content={audioCropNode.metadata.content} storageKey={audioCropNode.metadata.storageKey} title={audioCropNode.title} onClose={() => setAudioCropNodeId(null)} onConfirm={(audio, start, end) => cropAudioNode(audioCropNode, audio, start, end)} /> : null}

                {maskEditNode && maskEditImageSrc ? (
                    <CanvasNodeMaskEditDialog dataUrl={maskEditImageSrc} open={Boolean(maskEditNode)} allowMarkup={supportsGptMarkup(buildGenerationConfig(effectiveConfig, maskEditNode, "image").model) && !resolveModelScript(effectiveConfig, buildGenerationConfig(effectiveConfig, maskEditNode, "image").model)} onClose={() => setMaskEditNodeId(null)} onConfirm={(payload) => void maskEditImageNode(maskEditNode, payload)} />
                ) : null}

                {splitNode && splitImageSrc ? <CanvasNodeSplitDialog dataUrl={splitImageSrc} open={Boolean(splitNode)} onClose={() => setSplitNodeId(null)} onConfirm={(params) => void splitImageNode(splitNode, params)} /> : null}

                {upscaleNode && upscaleImageSrc ? (
                    <CanvasNodeUpscaleDialog dataUrl={upscaleImageSrc} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params) => void upscaleImageNode(upscaleNode, params)} />
                ) : null}

                <Modal title={t("canvas.projectPage.superResolve")} open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                    <div className="py-8 text-center text-base font-medium">{t("canvas.projectPage.notImplemented")}</div>
                </Modal>

                {angleNode && angleImageSrc ? <CanvasNodeAngleDialog dataUrl={angleImageSrc} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode, params)} /> : null}

                <Modal
                    title={t("canvas.projectPage.imageDetails")}
                    open={Boolean(previewContent)}
                    centered
                    onCancel={() => setPreviewNodeId(null)}
                    footer={null}
                    width="auto"
                    styles={{ body: { padding: 0, display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "80vh" } }}
                >
                    {previewImageSrc ? <img src={previewImageSrc} alt={previewNode?.title || t("assets.kinds.image")} style={{ maxWidth: "100%", maxHeight: "80vh", objectFit: "contain" }} /> : null}
                </Modal>

                <Modal
                    title={t("canvas.projectPage.clearTitle")}
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>{t("common.cancel")}</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                {t("canvas.projectPage.clear")}
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">{t("canvas.projectPage.clearDescription")}</p>
                </Modal>

                <AssetPickerModal open={assetPickerOpen} onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
                <CanvasGenerationHistoryModal open={generationHistoryOpen} onClose={() => setGenerationHistoryOpen(false)} onInsert={handleAssetInsert} />
            </section>
        </main>
    );
}

function assetStoreProtectedKeys() {
    const keys = new Set<string>();
    for (const asset of useAssetStore.getState().assets) {
        if (asset.kind !== "text" && asset.data.storageKey) keys.add(asset.data.storageKey);
    }
    return keys;
}

function useResolvedImageTarget(storageKey?: string, content?: string) {
    const activeKey = storageKey && content ? storageKey : undefined;
    const subscribeKey = useCallback((listener: () => void) => subscribeImageKey(activeKey, listener), [activeKey]);
    const getKeySnapshot = useCallback(() => getImageKeyRevision(activeKey), [activeKey]);
    const sourceRevision = useSyncExternalStore(subscribeKey, getKeySnapshot);
    const [url, setUrl] = useState("");
    useEffect(() => {
        if (!content) {
            setUrl("");
            return;
        }
        if (!storageKey) {
            setUrl(isImageStorageKey(content) ? "" : content);
            return;
        }
        const cached = cachedImageUrlFor(storageKey);
        if (cached) {
            setUrl(cached);
            return;
        }
        setUrl("");
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        let alive = true;
        void resolveImageUrl(storageKey, isImageStorageKey(content) ? "" : content).then((resolved) => {
            if (alive) setUrl(resolved);
        });
        return () => {
            alive = false;
        };
    }, [storageKey, content, sourceRevision]);
    if (!content) return "";
    if (!storageKey) return isImageStorageKey(content) ? "" : content;
    return url || cachedImageUrlFor(storageKey) || "";
}

function useHoverPreviewSource(node: CanvasNodeData | null) {
    const [resolved, setResolved] = useState<{ key: string; video: boolean; src: string } | null>(null);
    const kind = node?.type;
    const content = node?.metadata?.content;
    const storageKey = node?.metadata?.storageKey;
    const key = node ? `${node.id}:${storageKey || content || ""}` : "";

    useEffect(() => {
        if (!node || !content || (kind !== CanvasNodeType.Image && kind !== CanvasNodeType.Video)) {
            setResolved(null);
            return;
        }
        let alive = true;
        if (kind === CanvasNodeType.Video) {
            if (storageKey) {
                const cachedPoster = videoPosterUrlFor(storageKey);
                if (cachedPoster) {
                    setResolved({ key, video: false, src: cachedPoster });
                    return;
                }
                const unsubscribe = subscribeVideoPosters(() => {
                    const poster = videoPosterUrlFor(storageKey);
                    if (alive && poster) setResolved({ key, video: false, src: poster });
                });
                void ensureVideoPoster(storageKey).then((poster) => {
                    if (alive && poster) setResolved({ key, video: false, src: poster });
                });
                return () => {
                    alive = false;
                    unsubscribe();
                };
            }
            if (!isMediaStorageKey(content)) setResolved({ key, video: true, src: content });
            return () => { alive = false; };
        }
        if (storageKey) {
            const immediate = (node.metadata?.mimeType === "image/gif" ? undefined : previewUrlFor(storageKey)) || cachedImageUrlFor(storageKey);
            if (immediate) {
                setResolved({ key, video: false, src: immediate });
                return;
            }
            void (async () => {
                const preview = node.metadata?.mimeType === "image/gif" ? undefined : await ensureImagePreview(storageKey);
                const src = preview || (await resolveImageUrl(storageKey, ""));
                if (alive && src) setResolved({ key, video: false, src });
            })();
            return () => { alive = false; };
        }
        if (!isImageStorageKey(content)) setResolved({ key, video: false, src: content });
        return () => { alive = false; };
    }, [node, kind, content, storageKey, key]);

    if (!node || !content || (kind !== CanvasNodeType.Image && kind !== CanvasNodeType.Video)) return null;
    if (resolved?.key === key) return { video: resolved.video, src: resolved.src };
    if (kind === CanvasNodeType.Video) {
        const poster = storageKey ? videoPosterUrlFor(storageKey) : undefined;
        if (poster) return { video: false, src: poster };
        return !storageKey && !isMediaStorageKey(content) ? { video: true, src: content } : null;
    }
    const imageSrc = storageKey ? (node.metadata?.mimeType === "image/gif" ? undefined : previewUrlFor(storageKey)) || cachedImageUrlFor(storageKey) : isImageStorageKey(content) ? undefined : content;
    return imageSrc ? { video: false, src: imageSrc } : null;
}
