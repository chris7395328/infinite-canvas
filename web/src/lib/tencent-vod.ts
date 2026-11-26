export const TENCENT_VOD_BASE_URL = "https://vod.intl.tencentcloudapi.com";
export const TENCENT_VOD_VERSIONS = ["1.0-pro", "1.0-pro-fast", "1.0-pro-mini", "1.5-pro", "1.0-lite", "1.5-lite"];
export function tencentVodCapabilities(model: string) {
    const version = model.split("::").at(-1) || "";
    if (!TENCENT_VOD_VERSIONS.includes(version)) return undefined;
    const pro = version.includes("pro");
    return { pro, draft: version === "1.5-pro", minSeconds: version === "1.5-lite" ? 2 : 4, maxSeconds: version.startsWith("1.5-") ? 30 : 15, autoDuration: version !== "1.0-lite", resolutions: version === "1.5-pro" ? ["720", "1080", "1440", "2160"] : version === "1.0-lite" ? ["480", "768", "1080", "1440", "2160"] : ["480", "720", "1080", "1440", "2160"] };
}
export type TencentVodConfig = {
    secretId: string;
    secretKey: string;
    subAppId: string;
    groupId: string;
    usePrivateAssets: boolean;
    taskType: "reference" | "auto" | "edit" | "extend";
    seed: string;
    returnLastFrame: boolean;
    enhancePrompt: boolean;
    generateMode?: "Standard" | "Fast" | "StandardMovie";
    videoQualityMode?: "Standard" | "Fast" | "SuperFast";
};
export const defaultTencentVodConfig: TencentVodConfig = { secretId: "", secretKey: "", subAppId: "", groupId: "infinite-canvas", usePrivateAssets: true, taskType: "reference", seed: "-1", returnLastFrame: false, enhancePrompt: false };
