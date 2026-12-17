export const MAX_ACTIVE_CANVAS_VIDEOS = 2;

type ActiveVideoEntry = {
    nodeId: string;
    storageKey?: string;
    playing: boolean;
    activatedAt: number;
};

const activeEntries = new Map<string, ActiveVideoEntry>();
const listeners = new Set<() => void>();
let revision = 0;
let sequence = 0;

function notify() {
    revision += 1;
    listeners.forEach((listener) => listener());
}

function evictOldestIfNeeded(incomingNodeId: string) {
    while (activeEntries.size >= MAX_ACTIVE_CANVAS_VIDEOS) {
        let victim: ActiveVideoEntry | undefined;
        for (const entry of activeEntries.values()) {
            if (entry.nodeId === incomingNodeId) continue;
            if (!victim) {
                victim = entry;
                continue;
            }
            if (victim.playing && !entry.playing) {
                victim = entry;
            } else if (victim.playing === entry.playing && entry.activatedAt < victim.activatedAt) {
                victim = entry;
            }
        }
        if (!victim) break;
        activeEntries.delete(victim.nodeId);
    }
}

export function activateCanvasVideo(nodeId: string, storageKey?: string) {
    const existing = activeEntries.get(nodeId);
    if (existing) {
        existing.storageKey = storageKey;
        existing.activatedAt = ++sequence;
        notify();
        return;
    }
    evictOldestIfNeeded(nodeId);
    activeEntries.set(nodeId, { nodeId, storageKey, playing: false, activatedAt: ++sequence });
    notify();
}

export function deactivateCanvasVideo(nodeId: string) {
    if (!activeEntries.delete(nodeId)) return;
    notify();
}

export function setCanvasVideoPlaying(nodeId: string, playing: boolean) {
    const existing = activeEntries.get(nodeId);
    if (!existing || existing.playing === playing) return;
    existing.playing = playing;
    if (playing) existing.activatedAt = ++sequence;
    notify();
}

export function isCanvasVideoActive(nodeId: string) {
    return activeEntries.has(nodeId);
}

export function activeCanvasVideoStorageKeys() {
    const keys = new Set<string>();
    for (const entry of activeEntries.values()) {
        if (entry.storageKey) keys.add(entry.storageKey);
    }
    return keys;
}

export function releaseIdleCanvasVideos() {
    let changed = false;
    for (const [nodeId, entry] of Array.from(activeEntries.entries())) {
        if (entry.playing) continue;
        activeEntries.delete(nodeId);
        changed = true;
    }
    if (changed) notify();
}

export function releaseAllCanvasVideos() {
    if (!activeEntries.size) return;
    activeEntries.clear();
    notify();
}

export function subscribeVideoPlaybackPool(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getVideoPlaybackPoolRevision() {
    return revision;
}
