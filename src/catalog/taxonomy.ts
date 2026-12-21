import type { UpstreamId } from "../plans/upstreams";

/** A product surface: the first segment of every Execution Plan id. */
export type CatalogSurface = "codex" | "grok" | "xai";

/**
 * What bounded Live evidence says about an operation, per release.
 * - tested: the named task completed on a test connection.
 * - untested: the relay has a route, but no task result has been confirmed.
 * - exploring: whether a subscription can use the interface at all is still unknown.
 */
export type CapabilityEvidence = "tested" | "untested" | "exploring";

/** The response check a connection test applies to a credit-free catalog read. */
export type ProbeScenario = "codex.models" | "voices" | "models";

/**
 * One operation as declared. Facts an Execution Plan holds (method, path, protocol, credit,
 * personal-only, upstream) are never declared here for a connected operation; they are derived.
 */
export interface OperationDeclaration {
  readonly id: string;
  readonly name: string;
  /** The Execution Plans that perform the operation; empty when Agency Relay has not connected it. */
  readonly planIds: readonly string[];
  /** Connected operations only. Omitted means no task result has been confirmed. */
  readonly evidence?: CapabilityEvidence;
  /** A plan cannot say it carries MCP; an operation that does declares it. */
  readonly protocol?: "mcp";
  readonly scenario?: ProbeScenario;
  /** An operation without a plan: the reference that names it and where it would go. */
  readonly unconnected?: {
    readonly surface: CatalogSurface;
    readonly upstream?: UpstreamId;
    readonly reference: string;
  };
}

export interface CapabilityDeclaration {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** A per-surface remark on the evidence or on what the surface leaves out. */
  readonly notes?: Partial<Record<CatalogSurface, string>>;
  readonly operations: readonly OperationDeclaration[];
}

export interface GroupDeclaration {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CapabilityDeclaration[];
}

type Facts = Pick<OperationDeclaration, "evidence" | "scenario">;

/** A connected operation performed by one plan, identified by that plan's id. */
const op = (planId: string, name: string, facts: Facts = {}): OperationDeclaration =>
  ({ id: planId, name, planIds: [planId], ...facts });
const tested = (planId: string, name: string, facts: Facts = {}) => op(planId, name, { ...facts, evidence: "tested" });
const exploring = (planId: string, name: string) => op(planId, name, { evidence: "exploring" });
/** The same operation on the Grok and xAI API surfaces, which declare it identically. */
const xaiPair = (planName: string, name: string) => [op(`grok.${planName}`, name), op(`xai.${planName}`, name)];

export const CONNECTED_GROUPS: readonly GroupDeclaration[] = [
  {
    id: "build_reason",
    name: "构建与推理",
    capabilities: [
      {
        id: "responses",
        name: "模型响应",
        description: "按该服务自己的协议创建模型响应。",
        notes: { codex: "已实测图片、录音和音频文件引用。可用输入类型取决于模型。" },
        operations: [
          tested("codex.responses", "创建模型响应"),
          op("grok.responses", "创建模型响应"),
          op("xai.responses", "创建模型响应")
        ]
      },
      {
        id: "context_compaction",
        name: "上下文压缩",
        description: "让长对话保持可用，不发明跨服务商的格式。",
        // Codex and Grok compact inside their own clients; only xAI exposes a remote operation.
        notes: { codex: "在 Codex CLI 中", grok: "在 Grok Build 中" },
        operations: [op("xai.responses_compact", "压缩上下文")]
      },
      {
        id: "chat_completions",
        name: "对话补全",
        description: "服务商的对话调用。支持的服务可以稍后取回延迟结果。",
        operations: [
          ...xaiPair("chat_completions", "创建对话补全"),
          op("xai.chat_deferred_completion", "取回延迟结果")
        ]
      },
      {
        id: "stored_responses",
        name: "已保存的模型响应",
        description: "按标识读取或删除服务商保存的模型响应。",
        operations: [
          op("xai.response", "读取模型响应"),
          op("xai.response_delete", "删除模型响应")
        ]
      }
    ]
  },
  {
    id: "create_media",
    name: "创建媒体",
    capabilities: [
      {
        id: "image_generation",
        name: "图像生成",
        description: "按服务商支持的提示和选项生成图像。",
        operations: [
          tested("codex.images_generations", "生成图像"),
          ...xaiPair("images_generations", "生成图像")
        ]
      },
      {
        id: "image_variations",
        name: "图片变体",
        description: "以原图为基础生成不同版本。",
        operations: [exploring("codex.image_variations", "生成图片变体")]
      },
      {
        id: "web_search",
        name: "网页与图片搜索",
        description: "可搜索图片。PDF 截图尚未验证成功。",
        notes: { codex: "图片链接已实测。" },
        operations: [tested("codex.search", "搜索网页与图片")]
      },
      {
        id: "image_editing",
        name: "图像编辑",
        description: "按服务商的图像协议编辑图像。",
        operations: [
          tested("codex.images_edits", "编辑图像"),
          ...xaiPair("images_edits", "编辑图像")
        ]
      },
      {
        id: "video",
        name: "视频创建与编辑",
        description: "生成、编辑、延长视频，并查询异步任务。",
        notes: { codex: "仅创建和查询，未接入编辑或延长。" },
        operations: [
          exploring("codex.videos_create", "创建视频"),
          exploring("codex.video_status", "查询视频任务"),
          ...xaiPair("videos_generations", "生成视频"),
          ...xaiPair("videos_edits", "编辑视频"),
          ...xaiPair("videos_extensions", "延长视频"),
          op("grok.videos_poll", "查询视频任务"),
          op("xai.video", "查询视频任务")
        ]
      }
    ]
  },
  {
    id: "speak_listen",
    name: "语音",
    capabilities: [
      {
        id: "text_to_speech",
        name: "文字转语音",
        description: "通过 HTTP 生成语音。支持的服务也可以使用 WebSocket。",
        notes: { codex: "测试订阅未开通独立合成计费。实时通话可输出语音。" },
        operations: [
          exploring("codex.audio_speech", "合成语音"),
          ...xaiPair("tts", "合成语音"),
          op("xai.tts_websocket", "流式合成语音")
        ]
      },
      {
        id: "speech_to_text",
        name: "语音转文字",
        description: "通过 HTTP 转写语音。支持的服务也可以使用 WebSocket。",
        operations: [
          tested("codex.audio_transcriptions", "转写语音"),
          ...xaiPair("stt", "转写语音"),
          op("xai.stt_websocket", "流式转写语音")
        ]
      },
      {
        id: "audio_translation",
        name: "音频翻译",
        description: "翻译录音中的语音。",
        operations: [exploring("codex.audio_translations", "翻译音频")]
      },
      {
        id: "set_voice",
        name: "选择默认音色",
        description: "修改个人 ChatGPT 账号的默认音色。",
        operations: [op("codex.set_voice", "选择默认音色")]
      },
      {
        id: "voice_catalog",
        name: "音色目录",
        description: "列出标准音色，并在支持时查看单个音色。",
        notes: { codex: "试听使用音色目录返回的地址。" },
        operations: [
          tested("codex.voices", "列出音色", { scenario: "voices" }),
          ...xaiPair("tts_voices", "列出音色"),
          ...xaiPair("tts_voice", "查看音色")
        ]
      },
      {
        id: "custom_voices",
        name: "自定义音色",
        description: "查看自定义音色。这不表示可以修改它们。",
        operations: [op("xai.custom_voices", "列出自定义音色")]
      },
      {
        id: "realtime_voice",
        name: "实时会话",
        description: "与服务商建立双向实时会话。",
        notes: { codex: "已实测双向语音。可在回复时插话。可传输实时视频，尚未验证画面识别。" },
        operations: [
          tested("codex.realtime_calls", "创建实时通话"),
          {
            id: "openai.realtime_multipart",
            name: "公开实时通话创建（需要 OpenAI API 授权）",
            planIds: [],
            unconnected: { surface: "codex", upstream: "openai", reference: "multipart POST /v1/realtime/calls" }
          },
          op("xai.realtime_websocket", "建立实时会话")
        ]
      }
    ]
  },
  {
    id: "work_data",
    name: "处理数据",
    capabilities: [
      {
        id: "model_catalogs",
        name: "模型目录与详情",
        description: "查看每个服务提供的模型。",
        operations: [
          tested("codex.models", "列出模型", { scenario: "codex.models" }),
          op("grok.models", "列出模型", { scenario: "models" }),
          op("xai.models", "列出模型", { scenario: "models" }),
          op("xai.model", "查看模型"),
          ...xaiPair("language_models", "列出语言模型"),
          ...xaiPair("language_model", "查看语言模型"),
          ...xaiPair("image_generation_models", "列出图像生成模型"),
          ...xaiPair("image_generation_model", "查看图像生成模型"),
          ...xaiPair("video_generation_models", "列出视频生成模型"),
          ...xaiPair("video_generation_model", "查看视频生成模型")
        ]
      },
      {
        id: "tokenization",
        name: "文本分词",
        description: "按已接受的服务商协议，请 xAI 对文本分词。",
        operations: xaiPair("tokenize_text", "文本分词")
      },
      {
        id: "files_core",
        name: "文件上传、读取与删除",
        description: "在该服务的权限模型内创建和使用服务商文件。",
        notes: { codex: "上传和下载已实测。使用签名地址传输文件。可按文件 ID 识别录音，未接入删除。" },
        operations: [
          tested("codex.files_create", "创建文件上传"),
          tested("codex.files_uploaded", "确认文件已上传"),
          op("grok.files_upload", "上传文件"),
          op("grok.files_metadata", "读取文件信息"),
          op("grok.files_content", "下载文件内容"),
          op("grok.files_delete", "删除文件"),
          op("xai.files_upload", "上传文件"),
          op("xai.file", "读取文件信息"),
          op("xai.file_content", "下载文件内容"),
          op("xai.file_delete", "删除文件")
        ]
      },
      {
        id: "files_team",
        name: "文件列表与公开链接",
        description: "列出共享文件，并管理临时公开链接。",
        operations: [
          op("xai.files_list", "列出文件"),
          op("xai.file_public_url", "创建公开链接"),
          op("xai.file_public_url_revoke", "撤销公开链接")
        ]
      },
      {
        id: "document_search",
        name: "文档搜索",
        description: "通过已接受的推理服务搜索服务商集合。",
        operations: [op("xai.documents_search", "搜索文档")]
      },
      {
        id: "batches",
        name: "批处理",
        description: "创建、查看、填充、收集和取消异步批处理。",
        operations: [
          op("xai.batches", "列出批处理"),
          op("xai.batches_create", "创建批处理"),
          op("xai.batch", "查看批处理"),
          op("xai.batch_requests", "列出批处理请求"),
          op("xai.batch_requests_add", "添加批处理请求"),
          op("xai.batch_results", "收集批处理结果"),
          op("xai.batch_cancel", "取消批处理")
        ]
      },
      {
        id: "account_data",
        name: "个人账号与配置",
        description: "查看个人资料、安全设置、工作区消息及配置。",
        operations: [
          op("codex.personal_user_settings", "读取用户设置"),
          op("codex.personal_profile", "读取个人资料"),
          op("codex.personal_security_setup", "读取安全设置"),
          op("codex.personal_workspace_messages", "读取工作区消息"),
          op("codex.personal_config_bundle", "读取配置包"),
          op("codex.personal_custom_bundle", "读取自定义配置包"),
          op("codex.personal_statsig", "读取实验配置")
        ]
      },
      {
        id: "account_usage",
        name: "用量与费用",
        description: "查看额度和使用记录，查询任务、线程与轮次费用。",
        operations: [
          op("codex.personal_usage", "查看用量"),
          op("codex.personal_reset_credits", "查看可用重置次数"),
          op("codex.personal_task_usage", "查询任务用量"),
          op("codex.personal_thread_usage", "查询线程用量"),
          op("codex.personal_plan_history", "查看套餐限额历史"),
          op("codex.personal_thread_estimates", "估算线程费用"),
          op("codex.turn_costs", "查询轮次费用"),
          op("codex.personal_daily_tokens", "查看每日令牌用量"),
          op("codex.personal_credit_events", "查看额度使用记录")
        ]
      },
      {
        id: "account_writes",
        name: "额度申请与重置",
        description: "会向管理员发送邮件或消耗重置次数。",
        operations: [
          op("codex.personal_credit_nudge", "请管理员添加额度"),
          op("codex.personal_consume_reset", "使用一次重置")
        ]
      },
      {
        id: "workspace_reports",
        name: "工作区报表",
        description: "汇总工作区用量、插件和技能使用情况。需要上游权限。",
        operations: [
          op("codex.personal_workspace_tokens", "工作区每日令牌用量"),
          op("codex.personal_workspace_credits", "工作区每日额度用量"),
          op("codex.personal_workspace_counts", "工作区每日使用次数"),
          op("codex.personal_plugin_metrics", "每日插件使用情况"),
          op("codex.personal_skill_metrics", "每日技能使用情况")
        ]
      },
      {
        id: "configuration_gateway",
        name: "网关与云端模型",
        description: "查询组织消息、个人支出和云端模型。部分接口需要独立网关。",
        operations: [
          op("codex.organization_messages", "读取组织消息"),
          op("codex.provider_usage", "查看个人支出"),
          op("codex.cloud_models", "列出云端模型")
        ]
      },
      {
        id: "trace_summary",
        name: "记忆摘要",
        description: "将会话记录提交给模型生成摘要。",
        operations: [op("codex.personal_memory_summary", "生成记忆摘要")]
      },
      {
        id: "feedback_events",
        name: "反馈与分析",
        description: "提交反馈或使用事件。内容会发送给上游。",
        operations: [
          op("codex.personal_feedback_share", "提交反馈"),
          op("codex.personal_analytics_events", "提交使用事件")
        ]
      },
      {
        id: "apps_directory",
        name: "应用与连接器",
        description: "浏览可连接的应用和工作区目录。",
        operations: [
          op("codex.personal_connectors", "浏览应用目录"),
          op("codex.personal_workspace_connectors", "浏览工作区应用目录"),
          op("codex.personal_apps_batch", "批量读取应用")
        ]
      },
      {
        id: "mcp_session",
        name: "应用工具会话",
        description: "通过 MCP 连接应用。调用工具可能更改应用数据。",
        operations: [
          {
            // One MCP session spans the three HTTP methods of its single endpoint.
            id: "codex.personal_mcp",
            name: "应用工具会话",
            planIds: ["codex.personal_mcp_post", "codex.personal_mcp_get", "codex.personal_mcp_delete"],
            protocol: "mcp"
          }
        ]
      },
      {
        id: "plugin_directory",
        name: "插件目录",
        description: "搜索插件，查看推荐、已安装和共享的插件。",
        operations: [
          op("codex.personal_suggested_plugins", "查看推荐插件"),
          op("codex.personal_featured_plugins", "查看精选插件"),
          op("codex.personal_plugins", "列出插件"),
          op("codex.personal_plugin_search", "搜索插件"),
          op("codex.personal_plugin", "查看插件详情"),
          op("codex.personal_installed_plugins", "查看已安装插件"),
          op("codex.personal_shared_plugins", "查看共享插件"),
          op("codex.personal_plugin_keys", "读取插件签名密钥")
        ]
      },
      {
        id: "plugin_changes",
        name: "安装与移除插件",
        description: "安装、启用或卸载个人账号的插件。",
        operations: [
          op("codex.personal_plugin_install", "安装插件"),
          op("codex.personal_plugin_uninstall", "卸载插件"),
          op("codex.personal_legacy_enable", "启用插件（旧接口）"),
          op("codex.personal_legacy_uninstall", "卸载插件（旧接口）")
        ]
      },
      {
        id: "workspace_plugins",
        name: "发布与共享插件",
        description: "管理工作区插件。更新、共享和删除会影响其他成员。",
        operations: [
          op("codex.personal_created_plugins", "查看已创建的插件"),
          op("codex.personal_plugin_upload", "获取插件上传地址"),
          op("codex.personal_plugin_create", "发布插件"),
          op("codex.personal_plugin_update", "更新插件"),
          op("codex.personal_plugin_shares", "共享插件"),
          op("codex.personal_plugin_delete", "删除插件")
        ]
      },
      {
        id: "skill_catalog",
        name: "技能文件",
        description: "列出已安装技能，查看插件技能并下载文件。",
        operations: [
          op("codex.personal_skills", "列出已安装技能"),
          op("codex.personal_plugin_skill", "查看插件技能"),
          op("codex.personal_skill_download", "下载技能文件")
        ]
      },
      {
        id: "remote_devices",
        name: "远程控制",
        description: "注册和配对设备，连接控制通道，查看或撤销客户端授权。",
        operations: [
          op("codex.personal_remote_enroll", "注册设备"),
          op("codex.personal_remote_refresh", "刷新设备注册"),
          op("codex.personal_remote_pair", "配对设备"),
          op("codex.personal_remote_pair_status", "查询配对状态"),
          op("codex.remote_socket", "连接控制通道"),
          op("codex.personal_remote_clients", "查看客户端授权"),
          op("codex.personal_remote_revoke", "撤销客户端授权")
        ]
      },
      {
        id: "dot_discovery",
        name: "查找 Dot",
        description: "查看账号、Dot 列表、主要 Dot 和详情。",
        operations: [
          exploring("codex.dot_accounts", "查看账号"),
          exploring("codex.dot_catalog", "列出 Dot"),
          exploring("codex.dot_primary", "查看主要 Dot"),
          exploring("codex.dot_detail", "查看 Dot 详情")
        ]
      },
      {
        id: "dot_rooms",
        name: "Dot 私聊",
        description: "打开共享 Dot 的个人私聊，查看房间与成员。",
        operations: [
          exploring("codex.dot_dm", "打开私聊"),
          exploring("codex.dot_room", "查看房间与成员")
        ]
      },
      {
        id: "dot_messages",
        name: "Dot 消息",
        description: "读取、发送或回复消息，添加或移除表情。",
        operations: [
          exploring("codex.dot_messages", "读取消息"),
          exploring("codex.dot_send", "发送消息"),
          exploring("codex.dot_react", "添加表情"),
          exploring("codex.dot_unreact", "移除表情")
        ]
      },
      {
        id: "dot_activity",
        name: "Dot 会话动态",
        description: "标记已读、发送输入状态、订阅在线状态并获取通知连接地址。",
        operations: [
          exploring("codex.dot_read", "标记已读"),
          exploring("codex.dot_typing", "发送输入状态"),
          exploring("codex.dot_presence", "订阅在线状态"),
          exploring("codex.dot_socket", "获取通知连接地址")
        ]
      },
      {
        id: "dot_automations",
        name: "Dot 自动化",
        description: "查看有权访问的自动化任务。",
        operations: [exploring("codex.dot_automations", "查看自动化任务")]
      },
      {
        id: "room_files",
        name: "消息附件",
        description: "上传房间附件，查询附件信息和下载地址。",
        operations: [
          op("codex.room_upload", "上传房间附件"),
          op("codex.room_file", "查看附件")
        ]
      },
      {
        id: "media_content",
        name: "媒体内容",
        description: "读取附件原文、加密内容或上游解密结果。",
        operations: [
          op("codex.content", "读取附件原文"),
          op("codex.encrypted_content", "读取加密内容"),
          op("codex.decryption_proxy", "读取解密结果")
        ]
      }
    ]
  },
  {
    id: "realtime_advanced",
    name: "实时与高级",
    capabilities: [
      {
        id: "responses_websocket",
        name: "模型响应长连接",
        description: "通过持久的双向连接流式传输模型响应。",
        operations: [
          tested("codex.responses_websocket", "建立模型响应长连接"),
          op("xai.responses_websocket", "建立模型响应长连接")
        ]
      },
      {
        id: "realtime_control",
        name: "实时语音控制",
        description: "可独立通话，也可用同一密钥和通话 ID 加入已有会话。",
        operations: [tested("codex.realtime_websocket", "连接实时语音")]
      },
      {
        id: "live_sideband",
        name: "Live 通话控制",
        description: "使用创建通话的密钥加入已有通话，接收语音和转写事件。",
        operations: [tested("codex.live_sideband", "加入 Live 通话")]
      },
      {
        id: "live",
        name: "独立 Live 会话",
        description: "创建或独立连接 Live 会话，测试订阅尚未成功。",
        operations: [
          exploring("codex.live", "创建 Live 会话"),
          exploring("codex.live_websocket", "连接 Live 会话"),
          {
            id: "openai.live_multipart",
            name: "公开 Live 通话创建（需要 OpenAI API 授权）",
            planIds: [],
            unconnected: { surface: "codex", upstream: "openai", reference: "multipart POST /v1/live" }
          }
        ]
      },
      {
        id: "hangup",
        name: "结束通话",
        description: "结束由当前密钥创建的实时通话。",
        operations: [exploring("codex.hangup", "结束通话")]
      },
      {
        id: "ephemeral_credential",
        name: "临时访问凭证",
        description: "把短期访问凭证交给明确受信任的调用方。",
        notes: { codex: "签发后，短期凭据可在中继之外使用。" },
        operations: [
          exploring("codex.client_secrets", "签发临时凭证"),
          op("xai.realtime_client_secrets", "签发临时凭证")
        ]
      }
    ]
  }
];
