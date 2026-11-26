import { Alert, Button, Form, Input, Select, Switch } from "antd";
import { useState } from "react";
import { defaultTencentVodConfig, TENCENT_VOD_BASE_URL, TENCENT_VOD_VERSIONS } from "@/lib/tencent-vod";
import { createModelChannel, defaultSeedanceConfig, modelOptionsFromChannels, resolveChannelSeedanceConfig, useConfigStore, type ModelChannel } from "@/stores/use-config-store";
import { getTencentVodScript } from "@/services/api/model-plugin";
import { sha256Hex } from "@/lib/browser-crypto";

export function ConfigTencentVod() {
    const { config, updateConfig } = useConfigStore();
    const [selectedId, setSelectedId] = useState("");
    const channels = config.channels.filter((channel) => channel.apiFormat === "tencent-vod");
    const channel = channels.find((item) => item.id === selectedId) || channels[0];
    const vod = { ...defaultTencentVodConfig, ...channel?.tencentVod };
    const cos = channel ? resolveChannelSeedanceConfig(config, channel) : defaultSeedanceConfig;
    const saveChannels = (next: ModelChannel[]) => { updateConfig("channels", next); updateConfig("models", modelOptionsFromChannels(next)); };
    const patch = (patch: Partial<ModelChannel>) => { if (channel) saveChannels(config.channels.map((item) => item.id === channel.id ? { ...item, ...patch } : item)); };
    const updateVod = <K extends keyof typeof vod>(key: K, value: (typeof vod)[K]) => patch({ tencentVod: { ...vod, [key]: value } });
    const updateCos = <K extends keyof typeof cos>(key: K, value: (typeof cos)[K]) => patch({ seedance: { ...cos, [key]: value } });
    const addChannel = () => {
        const added = createModelChannel({ name: "腾讯VOD国际站 WAND-Vega", apiFormat: "tencent-vod", baseUrl: TENCENT_VOD_BASE_URL, tencentVod: { ...defaultTencentVodConfig }, seedance: { ...defaultSeedanceConfig, bridgeUrl: config.proxyUrl }, models: TENCENT_VOD_VERSIONS.map((name) => ({ name, capability: "video", script: getTencentVodScript() })) });
        saveChannels([...config.channels, added]);
        setSelectedId(added.id);
    };
    const copyCos = (id: string) => {
        const source = config.channels.find((item) => item.id === id);
        if (!source) return;
        const from = resolveChannelSeedanceConfig(config, source);
        patch({ seedance: { ...cos, cosEnabled: from.cosEnabled, cosBucket: from.cosBucket, cosEndpoint: from.cosEndpoint, cosPublicBaseUrl: from.cosPublicBaseUrl, cosObjectPrefix: from.cosObjectPrefix, cosSecretId: from.cosSecretId, cosSecretKey: from.cosSecretKey } });
    };
    const refreshModels = async () => {
        if (!channel) return;
        const models = await Promise.all(channel.models.map(async (item) => {
            const script = (item.script || "").trim().replace(/\r\n/g, "\n");
            // Only the exact prior bundled template is replaced; edited copies remain user scripts.
            const bundled = !script || script === getTencentVodScript() || await sha256Hex(script) === "edcf75145169347ae25da2f7c4d634e50f7da65a00406faf6fcab9d02c853f87";
            return TENCENT_VOD_VERSIONS.includes(item.name) && bundled ? { ...item, script: getTencentVodScript() } : item;
        }));
        for (const name of TENCENT_VOD_VERSIONS) if (!models.some((item) => item.name === name)) models.push({ name, capability: "video", script: getTencentVodScript() });
        patch({ models });
    };
    return <Form layout="vertical" requiredMark={false} className="space-y-4">
        <div className="flex flex-wrap items-center gap-3"><Select className="min-w-64 flex-1" placeholder="选择腾讯VOD渠道" value={channel?.id} options={channels.map((item) => ({ value: item.id, label: item.name }))} onChange={setSelectedId} /><Button onClick={addChannel}>添加腾讯VOD海外渠道</Button><Button disabled={!channel} onClick={refreshModels}>补齐模型并更新内置模板</Button></div>
        <Alert type="info" showIcon message="ModelName 固定为 wand-vega-video，所选模型名作为 ModelVersion" description="1.0-pro／fast／mini 对应2.0，1.5-pro 对应2.5，另提供1.0-lite／1.5-lite；不请求/models。补齐按钮保留已配价格、凭据和自定义脚本，只更新可识别的内置模板。1.5-pro支持480P草稿及按原任务转正。Lite不使用Pro私域素材库。" />
        {!channel ? <Alert type="info" message="请先添加腾讯VOD渠道" /> : <>
            <Alert type="warning" showIcon message="凭据保存在当前浏览器，生成时仅发送给你配置的Docker代理" description="导出的配置文件也包含密钥，请妥善保管。请启用本地代理并使用HTTPS及访问控制。不会把密钥写入脚本或Docker任务文件。" />
            <div className="grid gap-4 md:grid-cols-2">
                <Form.Item label="VOD SecretId" className="mb-0"><Input.Password value={vod.secretId} onChange={(event) => updateVod("secretId", event.target.value)} /></Form.Item>
                <Form.Item label="VOD SecretKey" className="mb-0"><Input.Password value={vod.secretKey} onChange={(event) => updateVod("secretKey", event.target.value)} /></Form.Item>
                <Form.Item label="SubAppId" className="mb-0"><Input value={vod.subAppId} onChange={(event) => updateVod("subAppId", event.target.value)} /></Form.Item>
                <Form.Item label="VOD素材组ID" extra="仅用于本VOD应用，不能填火山／Pixmax素材组ID；按文档可自定义。" className="mb-0"><Input value={vod.groupId} onChange={(event) => updateVod("groupId", event.target.value)} /></Form.Item>
                <Form.Item label="VOD素材入库（人像推荐保持开启）" className="mb-0"><Switch checked={vod.usePrivateAssets} onChange={(value) => updateVod("usePrivateAssets", value)} /></Form.Item>
                <Form.Item label="提示词优化（默认关闭）" className="mb-0"><Switch checked={vod.enhancePrompt} onChange={(value) => updateVod("enhancePrompt", value)} /></Form.Item>
            </div>
            <div className="text-sm font-semibold">COS素材上传</div>
            <div className="grid gap-4 md:grid-cols-2">
                <Form.Item label="1.0 Lite 生成模式" extra="仅1.0-lite使用，其他模型不发送。" className="mb-0"><Select value={vod.generateMode || "Standard"} options={[{ value: "Standard", label: "标准" }, { value: "Fast", label: "快速" }, { value: "StandardMovie", label: "电影质感" }]} onChange={(value) => updateVod("generateMode", value)} /></Form.Item>
                <Form.Item label="1.0 Lite 画质模式" extra="仅1.0-lite使用，与输出分辨率一并提交。" className="mb-0"><Select value={vod.videoQualityMode || "Standard"} options={[{ value: "Standard", label: "标准" }, { value: "Fast", label: "快速" }, { value: "SuperFast", label: "极速" }]} onChange={(value) => updateVod("videoQualityMode", value)} /></Form.Item>
            </div>
            <Select className="w-full" value={undefined} placeholder="从已有渠道复制COS配置（只复制，不修改来源）" options={config.channels.filter((item) => item.id !== channel.id && item.seedance?.cosBucket).map((item) => ({ value: item.id, label: item.name }))} onChange={copyCos} />
            <div className="grid gap-4 md:grid-cols-2">
                <Form.Item label="启用COS上传" className="mb-0"><Switch checked={cos.cosEnabled} onChange={(value) => updateCos("cosEnabled", value)} /></Form.Item>
                <Form.Item label="代理地址" extra="Docker使用同域 /canvas-proxy，须同时启用本地代理。" className="mb-0"><Input value={cos.bridgeUrl} onChange={(event) => updateCos("bridgeUrl", event.target.value)} /></Form.Item>
                {([ ["cosBucket", "Bucket"], ["cosEndpoint", "上传Endpoint"], ["cosPublicBaseUrl", "公网访问基址（可选）"], ["cosObjectPrefix", "对象前缀"] ] as const).map(([key, label]) => <Form.Item key={key} label={label} className="mb-0"><Input value={cos[key]} onChange={(event) => updateCos(key, event.target.value)} /></Form.Item>)}
                <Form.Item label="COS SecretId（不是VOD SecretId）" className="mb-0"><Input.Password value={cos.cosSecretId} onChange={(event) => updateCos("cosSecretId", event.target.value)} /></Form.Item>
                <Form.Item label="COS SecretKey" className="mb-0"><Input.Password value={cos.cosSecretKey} onChange={(event) => updateCos("cosSecretKey", event.target.value)} /></Form.Item>
            </div>
            <div className="text-xs text-stone-500">生成流程：画布素材 → 已配置COS → Pro可选本VOD素材入库／Lite直接公网URL → 视频生成 → 后台保存成片24小时。节点按版本显示分辨率、时长、草稿和Pro编辑／延长参数。草稿转正不重复上传素材；只有点击正式生成才提交新的付费任务。改价及费用统计继续使用各模型自己的设置。</div>
        </>}
    </Form>;
}
