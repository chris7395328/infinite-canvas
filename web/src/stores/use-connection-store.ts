import { create } from "zustand";

export type TaskHint = { phase?: "submitting"; warning?: string };

type State = {
    browserOffline: boolean;
    proxyUnreachable: boolean;
    assetError: boolean;
    taskHints: Record<string, TaskHint>;
};

export const useConnectionStore = create<State>(() => ({
    browserOffline: typeof navigator !== "undefined" && navigator.onLine === false,
    proxyUnreachable: false,
    assetError: false,
    taskHints: {},
}));

/** Update transient node generation/polling hint without persisting into canvas metadata. */
export function setTaskHint(nodeId: string, hint?: TaskHint) {
    useConnectionStore.setState((state) => {
        const next = { ...state.taskHints };
        if (hint && (hint.phase || hint.warning)) next[nodeId] = hint;
        else delete next[nodeId];
        return { taskHints: next };
    });
}

/** Record whether the configured local/Docker proxy is currently reachable. */
export function setProxyReachable(ok: boolean) {
    if (useConnectionStore.getState().proxyUnreachable === ok) {
        useConnectionStore.setState({ proxyUnreachable: !ok });
    }
}
