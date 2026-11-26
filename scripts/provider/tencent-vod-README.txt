腾讯VOD国际站 WAND-Vega 接入

1. 本机需更新前后端：所有任务结束后停止本机画布，再启动，启动器按源码指纹构建。Docker需构建新镜像并同时更新app、proxy，保持task-data映射不变。本次未推送Git、发布镜像。
2. 配置 → 腾讯VOD → 选择原渠道 →「补齐模型并更新内置模板」。补入六个版本，保留价格、凭据及未识别的自定义脚本，只更新可识别的内置模板；也可新建渠道。
3. 在该页填写SecretId、SecretKey、SubAppId，不需要Bearer API Key。
4. 从已有渠道复制COS，确认Bucket／Endpoint／公网基址／COS Secret均为你已有的可用配置。复制不改动来源渠道，不把VOD密钥当COS密钥。
5. 启用本地代理；Docker使用同域/canvas-proxy。在画布选择1.0-pro、1.0-pro-fast、1.0-pro-mini、1.5-pro、1.0-lite或1.5-lite，按节点连入图片、视频、音频并提交。

独立脚本源码：web/src/services/api/tencent-vod-script.js（异步函数体，整体复制到模型调用脚本编辑器，不直接作为普通JS模块运行）。
脚本读取当前模型版本及渠道配置；不在脚本里填写密钥。清空脚本也可使用同一VOD默认适配。
请求由本机／Docker代理构造并签名：Pro仅在有素材且不是首帧／首尾帧时发送omni_reference_task_type；纯文字、首尾帧及Lite不发送。编辑／延长的图片始终作为Reference，不受旧frames选择影响。需要新版proxy能力tencentVodDraft=1，单换脚本不能修复旧代理；不自动重跑旧失败任务。

API固定国际站https://vod.intl.tencentcloudapi.com/，ModelName=wand-vega-video，所选模型名作为ModelVersion。文档没有/models，不调用列表接口。
Pro素材流程：本地节点 → 现有COS URL → 可选当前VOD应用素材库 → asset:// → 视频生成。Lite直接使用同一COS的公网URL，不调用Pro入库，也不接受asset://。国际站沿用接入文档IsRealPerson="False"，不调用国内站活体认证。旧火山/Pixmax的asset ID不能跨应用使用。
默认入库，可在VOD设置关闭；直接URL包含人像时可能被拒绝。共享SubAppId的权限、费用与资源归属需向提供方确认。

模型区分（按用户确认1.0 Pro对应Seedance2.0、1.5 Pro对应2.5；不改写请求ID）：
- 1.0-pro／fast／mini：480P／720P／1080P／2K／4K，4～15秒或-1；参考／自动／编辑／延长；最多9图／3视频／3音频，合计15份。
- 1.5-pro：正式输出720P～4K，4～30秒或-1；最多30图／10视频／10音频，合计50份。480P用于草稿。
- 1.0-lite：480P／768P／1080P／2K／4K，4～15秒，不支持-1、草稿和Pro私域ID；最多9图／3视频／3音频，合计12份。渠道页可选标准／快速／电影质感及标准／快速／极速画质。
- 1.5-lite：480P／720P／1080P／2K／4K，2～30秒或-1；最多10图／5视频／5音频。不发送1.0 Lite专属GenerateMode／VideoQualityMode。
首尾帧只用1～2图，不混用其他素材；Pro首尾帧为adaptive。音频需搭配图或视频。编辑需视频并使用adaptive和-1时长，延长需视频且adaptive。返回尾帧仍不自动另建图片节点。

1.5 Pro草稿：节点开启草稿后，提交与费用快照固定480P，保存腾讯TaskId。成功后点击正式生成，使用开启草稿前记录的正式清晰度（缺失时1080P），只传原draft_task_id及目标分辨率；不再传Prompt、FileInfos、Seed或时长，不重复上传。转正是用户主动提交的另一次付费生成，不自动连发两步。显式脚本标记使刷新只领取原回执并恢复草稿ID，不重跑脚本。

后台每10秒重新签名查询同一任务，不因网络查询失败重新创建；完成视频存入映射目录，24小时后清理，领取不提前删除。不会持久化请求体、SecretKey或鉴权头。关闭网页不停止已经接收的任务；素材读取/提交前关闭不保证已受理。重启容器会切断运行中任务，保留已收到的任务ID并提示不确定，不自动重发；请在更新前等待现有生成完成。
费用沿用提交参数快照，不读成片时长；自动时长按秒无法估算，本地估算不是腾讯账单。模型开通、付费出片、真人入库、草稿转正及浏览器界面仍需实际账号验收，本次仅完成协议模拟。

文档依据：腾讯官方通用API https://www.tencentcloud.com/zh/document/product/266/76684 定义Action、签名、OutputConfig、FileInfos和ExtInfo。公开页面没有列出完整WAND版本扩展；版本及ExtInfo细节参考WAND专项补充 https://docs.moonheart.space/wand/docs/vega-video.zh 及各版本独立页。补充说明不冒充腾讯通用参数页，也不证明账号权限；Tokenhub接口的同名模型限制不能混用到VOD。

安全：配置导出文件含密钥，请勿公开。不要公开无访问控制的canvas-proxy；优先HTTPS和反向代理认证/内网访问。
