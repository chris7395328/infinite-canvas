import { create } from "zustand";
import localforage from "localforage";
import { sha256Hex } from "@/lib/browser-crypto";

export type GenerationResourceKind = "image" | "video" | "audio" | "text";
export type GenerationResource = {
    id: string;
    kind: GenerationResourceKind;
    projectId: string;
    projectTitle: string;
    nodeId: string;
    title: string;
    prompt: string;
    model: string;
    createdAt: string;
    approximateDate?: boolean;
    storageKey?: string;
    content: string;
    mimeType?: string;
    width?: number;
    height?: number;
    bytes?: number;
    durationMs?: number;
    channel?: string;
    parameters?: Record<string, string | number | boolean>;
    references?: string[];
};

const storage = localforage.createInstance({ name: "infinite-canvas", storeName: "generation_resources" });
const deletions = localforage.createInstance({ name: "infinite-canvas", storeName: "generation_resource_deletions" });
const deleted = new Set<string>();
export const useGenerationResourceStore = create<{ resources: GenerationResource[]; hydrated: boolean }>(() => ({ resources: [], hydrated: false }));
let loading: Promise<void> | undefined;
let mutations: Promise<unknown> = Promise.resolve();
function mutate<T>(action: () => Promise<T>) {
    const next = mutations.catch(() => undefined).then(action);
    mutations = next;
    return next;
}

export function loadGenerationResources() {
    if (!loading) loading = (async () => {
        const resources: GenerationResource[] = [];
        await deletions.iterate<{ id: string }, void>((value) => { deleted.add(value.id); });
        await storage.iterate<GenerationResource, void>((value) => { resources.push(value); });
        useGenerationResourceStore.setState({ resources: resources.filter((entry) => !deleted.has(entry.id)), hydrated: true });
    })().catch((error) => { loading = undefined; throw error; });
    return loading;
}

// Repeated receipt recovery/backfill must not produce another history item for the same saved result.
export async function saveGenerationResource(resource: Omit<GenerationResource, "id">, itemId = "") {
    await loadGenerationResources();
    const identity = resource.storageKey || JSON.stringify([resource.projectId, resource.nodeId, itemId, resource.content]);
    const id = await sha256Hex(identity);
    await mutate(async () => {
        if (deleted.has(id) || useGenerationResourceStore.getState().resources.some((entry) => entry.id === id)) return;
        const entry = { ...resource, id, content: resource.storageKey ? "" : resource.content };
        await storage.setItem(id, entry);
        useGenerationResourceStore.setState((state) => ({ resources: [entry, ...state.resources.filter((value) => value.id !== id)] }));
    });
}

/** Delete history and release corresponding local media files; a durable marker prevents backfill resurrection. */
export async function removeGenerationResources(ids: Iterable<string>) {
    await loadGenerationResources();
    const removedKeys = new Set<string>();
    await mutate(async () => {
        const current = useGenerationResourceStore.getState().resources;
        for (const id of new Set(ids)) {
            const target = current.find((entry) => entry.id === id);
            if (target?.storageKey) removedKeys.add(target.storageKey);
            await deletions.setItem(id, { id });
            deleted.add(id);
            useGenerationResourceStore.setState((state) => ({ resources: state.resources.filter((entry) => entry.id !== id) }));
            await storage.removeItem(id);
        }
    });
    const keys = Array.from(removedKeys);
    if (keys.length) {
        const imageKeys = keys.filter((key) => key.startsWith("image:"));
        const mediaKeys = keys.filter((key) => !key.startsWith("image:"));
        const [{ deleteStoredImages }, { deleteStoredMedia }] = await Promise.all([
            import("@/services/image-storage"),
            import("@/services/file-storage"),
        ]);
        await Promise.all([
            imageKeys.length ? deleteStoredImages(imageKeys) : Promise.resolve(),
            mediaKeys.length ? deleteStoredMedia(mediaKeys) : Promise.resolve(),
        ]);
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("canvas-storage-deleted", { detail: { keys } }));
        }
    }
    return keys;
}

export async function generationResourceKeys() {
    await loadGenerationResources();
    return useGenerationResourceStore.getState().resources.flatMap((entry) => [...(entry.storageKey ? [entry.storageKey] : []), ...(entry.references || []).filter((value) => /^(image:|video:|audio:)/.test(value))]);
}
