import { useEffect, useRef } from "react";
import { Alert, Button } from "antd";

import { normalizeLocalProxyUrl, useConfigStore } from "@/stores/use-config-store";
import { setProxyReachable, useConnectionStore } from "@/stores/use-connection-store";

const CHUNK_ERROR_PATTERN = /dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i;

/** Displays top-level network, proxy reachability, and dynamic asset load error banners. */
export function ConnectionBanner() {
    const browserOffline = useConnectionStore((state) => state.browserOffline);
    const proxyUnreachable = useConnectionStore((state) => state.proxyUnreachable);
    const assetError = useConnectionStore((state) => state.assetError);
    const proxyEnabled = useConfigStore((state) => state.config.proxyEnabled);
    const proxyUrl = useConfigStore((state) => state.config.proxyUrl);
    const probingRef = useRef(false);

    useEffect(() => {
        const syncOnline = () => useConnectionStore.setState({ browserOffline: !navigator.onLine });
        const onPreloadError = () => useConnectionStore.setState({ assetError: true });
        const onUnhandledRejection = (event: PromiseRejectionEvent) => {
            const reason = event.reason as { message?: unknown } | undefined;
            if (CHUNK_ERROR_PATTERN.test(String(reason?.message || event.reason))) {
                useConnectionStore.setState({ assetError: true });
            }
        };

        syncOnline();
        window.addEventListener("online", syncOnline);
        window.addEventListener("offline", syncOnline);
        window.addEventListener("vite:preloadError", onPreloadError);
        window.addEventListener("unhandledrejection", onUnhandledRejection);
        return () => {
            window.removeEventListener("online", syncOnline);
            window.removeEventListener("offline", syncOnline);
            window.removeEventListener("vite:preloadError", onPreloadError);
            window.removeEventListener("unhandledrejection", onUnhandledRejection);
        };
    }, []);

    useEffect(() => {
        const base = normalizeLocalProxyUrl(proxyUrl);
        if (!proxyEnabled || !base) {
            setProxyReachable(true);
            return;
        }
        const probeUrl = `${new URL(base, window.location.href).href.replace(/\/$/, "")}/`;
        let active = true;

        const probe = async () => {
            if (document.visibilityState !== "visible" || probingRef.current) return;
            probingRef.current = true;
            try {
                const response = await fetch(probeUrl, { cache: "no-store" });
                if (active) setProxyReachable(response.ok);
            } catch {
                if (active) setProxyReachable(false);
            } finally {
                probingRef.current = false;
            }
        };

        const onVisible = () => {
            if (document.visibilityState === "visible") void probe();
        };

        void probe();
        const timer = window.setInterval(() => void probe(), 10_000);
        window.addEventListener("online", probe);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            active = false;
            window.clearInterval(timer);
            window.removeEventListener("online", probe);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [proxyEnabled, proxyUrl]);

    if (assetError) {
        return (
            <Alert
                banner
                showIcon
                type="error"
                title="页面资源加载失败或已更新，部分功能可能失效。画布数据保存在浏览器本地，刷新不会丢失。"
                action={<Button size="small" type="text" onClick={() => window.location.reload()}>刷新页面</Button>}
            />
        );
    }

    if (browserOffline) {
        return (
            <Alert
                banner
                showIcon
                type="warning"
                title="网络已断开，正在等待恢复…已提交的后台任务不会重复提交，恢复后自动继续查询。"
            />
        );
    }

    if (proxyUnreachable) {
        return (
            <Alert
                banner
                showIcon
                type="warning"
                title="与画布服务连接中断，正在重连…已提交的后台任务不会重复提交，恢复后自动继续查询。"
            />
        );
    }

    return null;
}
