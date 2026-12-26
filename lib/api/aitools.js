import { redis } from '../redis.js';
import fs from 'fs';
import { uploadMediaToR2, uploadImageToR2 } from '../s3.js';
import OpenAi, { toFile } from 'openai';
import { loadSkillDetail } from './loadSkill.js';
import help from '../data/help.json.js';
import redisClient from '../config.js';
import { hasGroupFullAccess, isOwnerOnlyOperation, GROUP_FULL_ACCESS_BOUNDARY } from './group-full-access.js';
import { isNonVisionModel } from '../response/zreply/getChatConfig.js';
import { isPrivateIP, validateURL } from './security.js';
import { spawn } from 'child_process';
import * as dns from 'node:dns/promises';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getMessageTimeString } from './format.js';
import { runLocalBrowser } from './localBrowser.js';
import { runOpencode } from './opencode.js';
import { runCodex } from './codex.js';
import { getAiChatConfigValue } from '../config/app.js';
import { buildGPTImageResponsesRequest, extractGPTImageResponseBase64, shouldFallbackGPTImageMode, saveBase64ImageSource, isBase64ImageSource, saveBase64Image, formatGPTImageError, normalizeGrokImageData } from './gptImage.js';
import { getOpenAIProxyFetch } from './openaiProxy.js';
import { useXianyuGameTool } from './xianyu-game.js';
import { convertToImageUrlContent } from './image-url-tool.js';
import { generateSpeech } from './speech-tool.js';
import { dsTtsSpeak, dsTtsStatus } from './ds-tts/index.js';
import { runSubAgentTool } from './sub-agent.js';
import { credentialVault, redactCredentialValues } from './credential-vault.js';

const value = getAiChatConfigValue();
const getPrompt = async (text) => {
    // 检查中文
    const hasChinese = /[\u4e00-\u9fa5]/g.test(text);
    const fanyiApi = "https://api.52vmy.cn/api/query/fanyi/youdao?msg=";
    if (hasChinese) {
        try {
            // 调用后端的 send_get_request 函数
            const responseText = await fetch(fanyiApi + encodeURIComponent(text)).then((res) => res.text());
            // 将返回的 JSON 字符串解析为对象
            const data = JSON.parse(responseText);
            console.log("提示词翻译:", data.data.target);
            return data.data.target;
        }
        catch (error) {
            console.error("Error fetching translation:", error);
            return text; // 如果翻译失败，返回原始文本
        }
    }
    else {
        return text;
    }
};
const tools = [
    {
        type: "function",
        function: {
            name: "SendChatFile",
            description: "将文件作为附件发送到当前 scbbs 群聊或私聊。url 发送已有 HTTP(S) 链接；filePath 上传当前会话 public/{guid}/ 内的文件（相对路径）；content 将文字保存成文件（必须提供 name）；attachmentId 转发当前会话已收到的附件。四种来源仅选一个，最大 50 MB。发送成功后不要重复发送或再输出下载链接。",
            parameters: { type: "object", properties: {
                    url: { type: "string", description: "文件 HTTP(S) 下载地址" },
                    filePath: { type: "string", description: "当前会话工作目录中的相对文件路径" },
                    content: { type: "string", description: "要保存为文件的完整文字" },
                    attachmentId: { type: "string", description: "ReadChatFile list 返回的附件 ID" },
                    name: { type: "string", description: "收件人看到的文件名，包含扩展名" },
                    mimeType: { type: "string" }, text: { type: "string", description: "附带的说明文字" },
                } },
        },
    },
    {
        type: "function",
        function: {
            name: "ReadChatFile",
            description: "读取当前会话收到的附件，无需下载链接、Shell、子 agent 或安装解压程序。list 列出附件 ID；inspect 解析文本、图片、PDF/DOCX/XLSX 正文或 ZIP/TAR/tar.gz 的目录（含 .tar(1).gz）；read 配合 entryPath 读取包内指定普通文件，offset/maxChars 分页。图片返回真实图像供主模型看图，纯文本主模型改用已配置的识图 AI。扫描 PDF 需改发页面图片，DOC/XLS 需转为 DOCX/XLSX。只读取，不执行包内程序。文件记录不是内容，拿到 ID 后应实际调用解析再回答。",
            parameters: {
                type: "object",
                properties: {
                    action: { type: "string", enum: ["list", "inspect", "read"] },
                    attachmentId: { type: "string", description: "消息中的附件 ID；不知道时先 list" },
                    entryPath: { type: "string", description: "inspect 返回的压缩包内完整路径" },
                    offset: { type: "number", description: "文本字符偏移或目录项偏移，默认 0" },
                    maxChars: { type: "number", description: "文本最多 30000 字符；目录每页最多 200 项" },
                    question: { type: "string", description: "图片希望关注的问题" },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ManageCredentials",
            description: "仅框架主人私聊可用。主人要求保存账号、密码、Token、SSH 信息等敏感内容时，使用 save 加密保存到专用凭据文件，不要写入普通记忆、公共知识库、源码或聊天回复。list 只返回名称和字段名；delete 删除指定凭据。save 会替换同名凭据的全部字段。后续通过 RunServerCommand.credentialEnv 按名称使用，无需取出或复述原文。",
            parameters: {
                type: "object",
                properties: {
                    action: { type: "string", enum: ["save", "list", "delete"] },
                    name: { type: "string", description: "凭据名称，例如 production_ssh、github、部署服务器" },
                    fields: { type: "object", additionalProperties: { type: "string" }, description: "action=save 必填，例如 host、username、password、token、private_key 等字段；仅保存主人提供或授权保存的信息" },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "MiniMaxVoice",
            description: "使用 MiniMax 合成语音并自动发送音频。默认音色 voice_neko_2。支持情绪语气、文本内语气词，以及拼音声调/自定义发音。合成后不要再输出音频标签或链接。",
            parameters: {
                type: "object",
                properties: {
                    text: {
                        type: "string",
                        description: "要合成的文本，少于 10000 字。普通括号旁白也会被朗读，不要写舞台说明。\n声调：把要改读音的字写成带声调数字的拼音，并用英文小括号包住，例如“这是(he2)平，不是(huo4)面”。1一声，2二声，3三声，4四声，5轻声。\n语气词：可插入 (laughs)笑声、(chuckle)轻笑、(coughs)咳嗽、(clear-throat)清嗓子、(groans)呻吟、(breath)换气、(pant)喘气、(inhale)吸气、(exhale)呼气、(gasps)倒吸气、(sniffs)吸鼻子、(sighs)叹气、(snorts)喷鼻息、(burps)打嗝、(lip-smacking)咂嘴、(humming)哼唱、(hissing)嘶声、(emm)嗯、(sneezes)喷嚏。\n停顿：在两段可发音文本之间插入 <#x#>，x 为秒，范围 0.01 到 99.99，不可连续使用。",
                    },
                    voice_id: {
                        type: "string",
                        description: "音色 ID。省略时使用 voice_neko_2",
                    },
                    emotion: {
                        type: "string",
                        enum: [
                            "happy",
                            "sad",
                            "angry",
                            "fearful",
                            "disgusted",
                            "surprised",
                            "calm",
                        ],
                        description: "整段语气/情绪。happy高兴，sad悲伤，angry愤怒，fearful害怕，disgusted厌恶，surprised惊讶，calm中性。不填则按文本自动匹配。低语、笑声等局部语气用文本里的语气词标签，不要写进本参数。",
                    },
                    tone: {
                        type: "array",
                        items: { type: "string" },
                        description: '自定义声调或发音规则，每项格式为“原文/替换内容”。替换内容可以是括号拼音、IPA 或普通文本。示例：["处理/(chu3)(li3)", "危险/dangerous"]。中文声调：1一声，2二声，3三声，4四声，5轻声。',
                    },
                },
                required: ["text"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "GenerateSpeech",
            description: "使用 OpenAI 一键 TTS（audio.speech）将文本合成为语音并自动发送。推荐 gpt-4o-mini-tts，并用 instructions 描述怎么说（语气/情绪/角色）。可用模型：tts-1 | tts-1-hd | gpt-4o-mini-tts | gpt-4o-mini-tts-2025-12-15。不支持 gpt-4o-realtime 等双工会话模型。密钥优先 OPENAI_TTS_API_KEY（可选 OPENAI_TTS_BASE_URL）；否则用 #添加语音配置。合成后不要再输出音频标签或链接。",
            parameters: {
                type: "object",
                properties: {
                    text: {
                        type: "string",
                        description: "要朗读的文本，不能为空，最多 4096 个字符",
                    },
                    model: {
                        type: "string",
                        enum: [
                            "tts-1",
                            "tts-1-hd",
                            "gpt-4o-mini-tts",
                            "gpt-4o-mini-tts-2025-12-15",
                        ],
                        description: "可选。一键 TTS 模型（与 OpenAI audio.speech 一致）。最自然：gpt-4o-mini-tts（可配 instructions）。tts-1 / tts-1-hd 为旧版。不含 realtime 双工模型。省略时默认 gpt-4o-mini-tts（有 OPENAI_TTS_API_KEY 时）或全局已添加的当前语音模型",
                    },
                    voice: {
                        type: "string",
                        description: "可选。OpenAI 音色，如 alloy、ash、ballad、coral、echo、fable、nova、onyx、sage、shimmer、verse、marin、cedar。省略时用全局配置音色或 alloy。tts-1/tts-1-hd 不支持 marin/cedar/ballad/verse 等部分音色",
                    },
                    speed: {
                        type: "number",
                        description: "可选。语速 0.25–4.0，默认 1.0",
                    },
                    instructions: {
                        type: "string",
                        description: "可选。控制「怎么说」：语气、情绪、角色、节奏。仅 gpt-4o-mini-tts / gpt-4o-mini-tts-2025-12-15 生效；tts-1 / tts-1-hd 会忽略。示例：用年轻少女的声音，略带傲娇和害羞，先假装生气，最后语气变软。",
                    },
                },
                required: ["text"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "DsTtsSpeak",
            description: "使用 DeepSeek 官方朗读音色（贝壳 mira / 白浪 echo / 海星 stella / 暗潮 tide）把文本合成语音并自动发送。需要本机专用浏览器已登录 chat.deepseek.com（CDP），不是 OpenAI TTS。未命中缓存时会往 DS 会话 echo 投递文本。失败不会自动改用 GenerateSpeech。合成后不要再输出音频标签或链接。",
            parameters: {
                type: "object",
                properties: {
                    text: {
                        type: "string",
                        description: "要朗读的文字（可为 Markdown，会做口播归一化）",
                    },
                    voice: {
                        type: "string",
                        enum: ["mira", "echo", "stella", "tide"],
                        description: "可选。DS 官方音色：mira(贝壳/女)、echo(白浪/男)、stella(海星/女)、tide(暗潮/男)。省略用 #DS朗读配置 里的默认音色",
                    },
                    regenerate: {
                        type: "boolean",
                        description: "可选。true 时跳过缓存强制重新合成（DS 每次声音可能不同）",
                    },
                },
                required: ["text"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "DsTtsStatus",
            description: "诊断内嵌 DS 官方朗读状态：专用浏览器是否连通、是否已登录 chat.deepseek.com、账号是否放行、队列与缓存。DsTtsSpeak 失败时先调它。需要本机浏览器，不是 OpenAI。",
            parameters: {
                type: "object",
                properties: {},
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ConvertToImageUrl",
            description: "将图片直链或 alémonjs 主工程内的相对图片路径转换为可供 AI 直接查看的 image_url 内容。远程 HTTP/HTTPS 图片链接会原样返回；本地相对路径会转换为 Base64 Data URL。",
            parameters: {
                type: "object",
                properties: {
                    address: {
                        type: "string",
                        description: "图片 HTTP/HTTPS 直链，或相对于 alémonjs 主工程根目录的图片路径",
                    },
                },
                required: ["address"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "StableDiffusionGenerateImage",
            description: "使用 Stable Diffusion 模型生成图像",
            parameters: {
                type: "object",
                properties: {
                    prompt: {
                        type: "string",
                        description: "正向提示词，越详细越好：主体、动作、服装、场景、风格、光线、画质。推荐全英文标签；动漫人物用英文名可自动触发 lora。[增强] (弱化)，如 '[artist:ciloranko], smile, short_hair, school_uniform'",
                    },
                    bad_prompt: {
                        type: "string",
                        description: "反向提示词，排除不想要的元素，如 'lowres, bad anatomy, bad hands, text, watermark, blurry'",
                        default: "(easynegative:1.1), (verybadimagenegative_v1.3:1), (low quality:1.2), (worst quality:1.2)",
                    },
                    direction: {
                        type: "string",
                        description: "图片方向, 横向: landscape, 纵向: portrait, 方形: square",
                        enum: ["landscape", "portrait", "square"],
                        default: "portrait",
                    },
                },
                required: ["prompt"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "StableDiffusionImageToPrompt",
            description: "使用 Stable Diffusion 将图片转换为提示词, 它只对动漫图片有效, 只能用来提取动漫图片的提示词",
            parameters: {
                type: "object",
                properties: {
                    image_url: {
                        type: "string",
                        description: "图片的URL地址，必须是你所收到的图片地址",
                    },
                },
                required: ["image_url"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "DescribeImage",
            description: "用配置的识图 AI 描述图片（OCR / 通用看图）。主模型是纯文本模型、无法直接看图时必须调用。\n- image_url 必须用消息里给出的完整图片 URL\n- guid 必须传系统提示词中的「当前群号(reviewGuid)」\n- 先拿描述再回答，不要假装看到了图片\n- 返回未配置识图 AI 时，提示用户用 /设置识图ai <AI列表名称> 配置多模态 AI",
            parameters: {
                type: "object",
                properties: {
                    image_url: {
                        type: "string",
                        description: "图片 URL，必须是你在消息中收到的图片地址",
                    },
                    guid: {
                        type: "string",
                        description: "当前群号(reviewGuid)。必填，用于读取该群配置的识图 AI，不是 public/{guid} 工作目录",
                    },
                    question: {
                        type: "string",
                        description: "可选。想重点了解图片的什么，例如「读出图中文字」「描述人物穿着」；不传则做通用详细描述",
                    },
                },
                required: ["image_url", "guid"],
            },
        },
    },
    // {
    //   type: "function",
    //   function: {
    //     name: "SearchScbbsPost",
    //     description:
    //       "搜索《survivalcraft》(译名《生存战争》,也简称sc)论坛的帖子, 搜索时请尽量提供精确的关键词, 关键词最好只有一个. 在这里可以搜索到sc这个游戏相关的各种模组等资源或教程帖子和更新公告等内容, 但请注意不要搜索与游戏无关的内容, 否则可能会得到不相关的结果，若是搜索不到请减少关键词的数量或更换关键词",
    //     parameters: {
    //       type: "object",
    //       properties: {
    //         keyword: {
    //           type: "string",
    //           description: "搜索关键词",
    //         },
    //       },
    //       required: ["keyword"],
    //     },
    //   },
    // },
    {
        type: "function",
        function: {
            name: "GrokGenerateImage",
            description: "使用 Grok 图像模型生成或编辑图片。不传 image_url 时按 instruction 直接生成图片；传入 image_url 时按 instruction 编辑图片。",
            parameters: {
                type: "object",
                properties: {
                    image_url: {
                        type: "string",
                        description: "可选。需要编辑的图片URL地址，必须是你所收到的图片地址；不传时进入文生图模式。",
                    },
                    instruction: {
                        type: "string",
                        description: "图片需求描述，尽量详细和具体。不传 image_url 时描述要生成什么图；传入 image_url 时描述要怎么修改图片。例如：'生成一只在月球上奔跑的柯基，电影感光影' 或 '请将图片中的人物换成一个穿着宇航服的宇航员，背景改成月球表面，保持其他元素不变'",
                    },
                },
                required: ["instruction"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "GPTGenerateImage",
            description: "使用 GPT 图像模型生成或编辑图片，适合各种风格的图像需求。支持中文提示词；传入 image_url 时会基于该图片进行编辑。",
            parameters: {
                type: "object",
                properties: {
                    image_url: {
                        type: "string",
                        description: "可选。需要编辑的图片 URL，必须使用消息中给出的完整图片地址；不传时按 prompt 直接生成图片。",
                    },
                    prompt: {
                        type: "string",
                        description: "图片需求描述，支持中英文。不传 image_url 时描述要生成什么图；传入 image_url 时描述要如何修改图片。",
                    },
                    size: {
                        type: "string",
                        description: "图片尺寸，可选值：'1024x1024'（方形）、'1536x1024'（横向）、'1024x1536'（纵向）、'auto'（自动选择）",
                        enum: ["1024x1024", "1536x1024", "1024x1536", "auto"],
                        default: "1024x1024",
                    },
                    quality: {
                        type: "string",
                        description: "图片质量，可选值：'auto'（自动）、'high'（高质量）、'medium'（中等质量）、'low'（低质量）",
                        enum: ["auto", "high", "medium", "low"],
                        default: "auto",
                    },
                },
                required: ["prompt"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "getSKILLDetail",
            description: "获取技能详情",
            parameters: {
                type: "object",
                properties: {
                    skillName: {
                        type: "string",
                        description: "要获取详情的技能名称",
                    },
                },
                required: ["skillName"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentListWorkspaces",
            description: "列出当前会话 guid 对应的 AI agent 工作目录。只读操作，无需开启 agent。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "当前会话 guid，由系统自动注入",
                    },
                    includeKnowledge: {
                        type: "boolean",
                        description: "是否附带当前工作目录下 knowledge/ 的一级仓库目录名摘要",
                        default: true,
                    },
                    maxResults: {
                        type: "number",
                        description: "最多返回多少个工作目录，默认 50，最大 200",
                        default: 50,
                    },
                },
                required: ["guid"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentCreateWorkspace",
            description: "在当前会话 guid 对应的 public/ 下创建 AI agent 工作目录。agent 权限需先由主人使用 #开启agent 开启。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "当前会话 guid，由系统自动注入",
                    },
                },
                required: ["guid"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentCloneRepository",
            description: "将公开 http/https Git 仓库克隆到 public/{guid}/ 作为 AI 知识库（受限 git clone，默认 knowledge/{仓库名}）。主人需完整 Git 操作（含 SSH 克隆）时用 AgentProjectCommand 的 run。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    repoUrl: {
                        type: "string",
                        description: "要克隆的公开 Git 仓库 URL，只允许 http/https，不允许 SSH、本地路径或带账号密码的 URL",
                    },
                    targetPath: {
                        type: "string",
                        description: "可选。克隆目标目录，必须是 public/{guid}/ 下的相对路径。默认 knowledge/{仓库名}",
                    },
                    branch: {
                        type: "string",
                        description: "可选。要克隆的分支或 tag 名称",
                    },
                    depth: {
                        type: "number",
                        description: "可选。浅克隆深度，默认 1，最大 50",
                        default: 1,
                    },
                },
                required: ["guid", "repoUrl"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentReviewProjectCommand",
            description: "审核将在 public/{guid}/ 工作目录中执行的项目命令是否安全。主人可执行完整 Git 命令并跳过 AI 审核；其他命令和普通用户沿用本地规则及 AI 审查。主人身份由框架判定。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    command: {
                        type: "string",
                        description: "要审查的项目命令，例如 npm.cmd run build 或 npx.cmd create-vite@latest app",
                    },
                    workingDirectory: {
                        type: "string",
                        description: "可选。命令执行目录，必须是 public/{guid}/ 下的相对路径，默认为 .",
                        default: ".",
                    },
                    reviewGuid: {
                        type: "string",
                        description: "可选。当前聊天或当前 AI 配置对应的 guid；不传时会尝试使用全局 AI 配置做二次审查",
                    },
                },
                required: ["guid", "command"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "RunServerCommand",
            description: "在机器人进程所在的真实系统执行命令、管理文件和服务、安装软件、部署项目，也可通过 SSH 管理主人授权的远端。主人私聊完整访问无需开启 agent，也不额外要求确认码；其他会话沿用原权限。执行前先检查实际主机、用户、系统、工作目录和 PATH；command not found 时先定位工具安装路径，不要直接认定缺软件或处于沙盒。每次调用新建 Shell，cd/export/交互式 SSH 不会跨调用保留；使用 workingDirectory、明确加载环境或 ssh 主机 '远程命令'。不要输出全部环境变量。凭据使用 credentialEnv 注入，命令只引用变量，不拼接密码。身份由框架注入，不能伪造。删除、重启按主人明确指定的操作和目标执行。",
            parameters: {
                type: "object",
                properties: {
                    command: {
                        type: "string",
                        description: "要执行的服务器指令，例如 systemctl status nginx、docker ps、pm2 list、tail -n 100 app.log",
                    },
                    credentialEnv: {
                        type: "object",
                        description: "仅主人私聊：将已保存凭据注入本次命令的环境变量。例如 {GITHUB_TOKEN:{name:'github',field:'token'}}。Linux 用 $GITHUB_TOKEN，PowerShell 用 $env:GITHUB_TOKEN；不要打印变量。",
                        additionalProperties: {
                            type: "object",
                            properties: { name: { type: "string" }, field: { type: "string" } },
                            required: ["name", "field"],
                            additionalProperties: false,
                        },
                    },
                    workingDirectory: {
                        type: "string",
                        description: "可选。服务器上的执行目录；主人开启 agent 后可使用 /root 等任意绝对目录，普通用户仍只能使用项目目录。默认为服务进程当前目录",
                    },
                    reviewGuid: {
                        type: "string",
                        description: "必填。传入当前群号，也就是系统提示词里的“当前群号(reviewGuid)”；私聊时也传当前会话的群号/guid。用于读取当前群 AI 配置并执行 AI 自动审核，不是 public/{guid} 项目工作目录ID。",
                    },
                    timeoutSeconds: {
                        type: "number",
                        description: "可选。命令超时时间，默认 120 秒，最大 600 秒",
                        default: 120,
                    },
                },
                required: ["command", "reviewGuid"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentGitOperation",
            description: "在 public/{guid}/ 的 Git 仓库查看当前分支、分支列表、远端列表或切换到已有分支。主人要 commit/push/pull/merge/rebase/reset/tag/stash 等完整操作时用 AgentProjectCommand 的 run；普通用户仍受原有 Git 限制。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    workingDirectory: {
                        type: "string",
                        description: "可选。Git 仓库所在目录，必须是 public/{guid}/ 下的相对路径，默认为 .",
                        default: ".",
                    },
                    action: {
                        type: "string",
                        description: "Git 操作类型：currentBranch 当前分支；listBranches 分支列表；listRemotes 远端列表；switchBranch 切换到已有分支",
                        enum: [
                            "currentBranch",
                            "listBranches",
                            "listRemotes",
                            "switchBranch",
                        ],
                    },
                    branch: {
                        type: "string",
                        description: "action=switchBranch 时必填，要切换到的分支名。只允许已有本地分支，或已有的 origin/<branch> 远端分支。",
                    },
                    includeRemote: {
                        type: "boolean",
                        description: "action=listBranches 时可选，是否同时包含远端分支，默认 true",
                        default: true,
                    },
                },
                required: ["guid", "action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentProjectCommand",
            description: "在 public/{guid}/ 工作目录内执行项目操作：环境检测、命令执行、解压缩、重命名、创建目录。run 会自动审查命令；框架确认是主人时允许完整 Git 子命令和参数（含提交、推送、拉取、合并、重置、SSH 克隆），免 AI 审核。Git 按参数直接执行、每次一条、不经 shell。普通用户和其他命令沿用原有限制。本环境请用 npm/npx（或 pnpm/bun），不要调用 yarn。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    action: {
                        type: "string",
                        description: "操作类型：inspect 环境检测；run 运行受限项目命令；extract 解压缩；rename 重命名；mkdir 创建目录",
                        enum: ["inspect", "run", "extract", "rename", "mkdir"],
                    },
                    workingDirectory: {
                        type: "string",
                        description: "可选。操作目录，必须是 public/{guid}/ 下的相对路径，默认为 .",
                        default: ".",
                    },
                    command: {
                        type: "string",
                        description: "action=run 时必填。主人可传入完整 git 命令，例如 git add -A、git commit -m '更新说明'、git push origin main；其他情况仅允许受限项目命令（包管理请用 npm/npx，不要用 yarn）。",
                    },
                    reviewGuid: {
                        type: "string",
                        description: "可选。当前聊天或当前 AI 配置对应的 guid；用于自动审查 run 命令",
                    },
                    archivePath: {
                        type: "string",
                        description: "action=extract 时必填，要解压的压缩包路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    destinationPath: {
                        type: "string",
                        description: "action=extract 时可选，解压目标目录，必须是 public/{guid}/ 下的相对路径，默认解压到当前目录",
                    },
                    sourcePath: {
                        type: "string",
                        description: "action=rename 时必填，源文件或目录路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    targetPath: {
                        type: "string",
                        description: "action=rename 时必填，目标文件或目录路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    directoryPath: {
                        type: "string",
                        description: "action=mkdir 时必填，要创建的目录路径，必须是 public/{guid}/ 下的相对路径",
                    },
                },
                required: ["guid", "action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentReadFileLines",
            description: "读取项目 public/{guid}/ 目录内指定文本文件的指定行范围。适合写代码前查看文件片段。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要读取的文本文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    startLine: {
                        type: "number",
                        description: "起始行号，从 1 开始",
                        default: 1,
                    },
                    endLine: {
                        type: "number",
                        description: "结束行号，从 1 开始。单次最多返回 500 行",
                    },
                },
                required: ["guid", "filePath"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentWriteFile",
            description: "写入项目 public/{guid}/ 目录内指定文件。默认覆盖整个文件，也可追加到文件末尾。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要写入的文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    content: {
                        type: "string",
                        description: "要写入的完整文本内容",
                    },
                    mode: {
                        type: "string",
                        description: "写入模式：overwrite 覆盖文件，append 追加到末尾",
                        enum: ["overwrite", "append"],
                        default: "overwrite",
                    },
                },
                required: ["guid", "filePath", "content"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentInsertFile",
            description: "向项目 public/{guid}/ 目录内指定文本文件的指定行之前插入内容。这个工具只负责插入，不会替换原有行；路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要插入内容的文本文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    lineNumber: {
                        type: "number",
                        description: "插入位置行号，从 1 开始。内容会插入到该行之前；传入总行数+1 表示追加到文件末尾",
                    },
                    content: {
                        type: "string",
                        description: "要插入的文本内容",
                    },
                },
                required: ["guid", "filePath", "lineNumber", "content"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentReplaceFileRange",
            description: "替换项目 public/{guid}/ 目录内指定文本文件的一段连续行内容。适合修改已有代码、配置或文案，而不是覆盖整个文件。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要替换内容的文本文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    startLine: {
                        type: "number",
                        description: "起始行号，从 1 开始，且为包含关系",
                    },
                    endLine: {
                        type: "number",
                        description: "结束行号，从 1 开始，且为包含关系",
                    },
                    content: {
                        type: "string",
                        description: "替换后的文本内容。传空字符串表示删除该行范围",
                    },
                },
                required: ["guid", "filePath", "startLine", "endLine", "content"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentCreateFile",
            description: "在项目 public/{guid}/ 目录内创建新文件。默认不覆盖已有文件。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要创建的文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    content: {
                        type: "string",
                        description: "新文件内容",
                        default: "",
                    },
                    overwrite: {
                        type: "boolean",
                        description: "是否允许覆盖已存在文件",
                        default: false,
                    },
                },
                required: ["guid", "filePath"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentDeleteFile",
            description: "删除项目 public/{guid}/ 目录内指定文件。只能删除文件，不能删除文件夹。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要删除的文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                },
                required: ["guid", "filePath"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentListFiles",
            description: "获取项目 public/{guid}/ 目录内指定文件夹的文件列表。路径必须是相对 public/{guid}/ 的相对路径。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    folderPath: {
                        type: "string",
                        description: "要列出的文件夹路径，必须是 public/{guid}/ 下的相对路径。默认为当前工作目录根部",
                        default: ".",
                    },
                    recursive: {
                        type: "boolean",
                        description: "是否递归列出子目录",
                        default: false,
                    },
                    maxDepth: {
                        type: "number",
                        description: "递归时的最大深度，默认 3",
                        default: 3,
                    },
                },
                required: ["guid"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentSearchFiles",
            description: "在项目 public/{guid}/ 工作目录内按文件名和内容查找 README、代码符号、配置项或关键字。只读搜索无需开启 Agent。若动态模式下本工具尚未加载，先用 search_tools 查找；available=true 后在下一轮直接调用 AgentSearchFiles，不要因首轮未加载就说无法调用。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    query: {
                        type: "string",
                        description: "要搜索的关键词或文本片段",
                    },
                    folderPath: {
                        type: "string",
                        description: "可选。搜索起始目录，必须是 public/{guid}/ 下的相对路径，默认 .",
                        default: ".",
                    },
                    mode: {
                        type: "string",
                        description: "搜索模式：filename 只搜文件名，content 只搜文件内容，both 两者都搜",
                        enum: ["filename", "content", "both"],
                        default: "both",
                    },
                    maxResults: {
                        type: "number",
                        description: "最多返回多少条结果，默认 20，最大 100",
                        default: 20,
                    },
                },
                required: ["guid", "query"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "AgentUploadFileToR2",
            description: "将项目 public/{guid}/ 目录内的构建产物或媒体文件上传到 R2，返回可公开访问的链接。路径必须是相对 public/{guid}/ 的相对路径；拿到链接后：图片用 <img=链接> 发送，音频/语音用 <audio=链接> 发送（uploadType=audio 时返回的 sendText 已是该标签），普通文件可直接发链接。",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    filePath: {
                        type: "string",
                        description: "要上传的文件路径，必须是 public/{guid}/ 下的相对路径",
                    },
                    fileName: {
                        type: "string",
                        description: "可选。上传后希望使用的文件名，例如 report.zip 或 preview.png。会自动清理非法字符；图片最终扩展名会跟随转换结果。",
                    },
                    uploadType: {
                        type: "string",
                        description: "上传类型。file 用于普通构建产物/压缩包等；image 走图片压缩转换；audio 用于语音/音频，成功后应用 <audio=链接> 发出（不要当普通文件链接发）",
                        enum: ["file", "image", "audio"],
                        default: "file",
                    },
                },
                required: ["guid", "filePath"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ReadRemoteFile",
            description: "按 URL 读取远程文件（如用户消息 [文件] 块的下载链接）。文本类直接返回内容；压缩包/音视频/二进制保存到 public/{guid}/ 并返回路径，可再用 Agent 工具处理。\n- url 必须使用消息中给出的下载链接\n- 内容过长会截断，可用 maxChars/offset 分段获取",
            parameters: {
                type: "object",
                properties: {
                    guid: {
                        type: "string",
                        description: "项目工作目录ID，对应 public/{guid}/",
                    },
                    url: {
                        type: "string",
                        description: "文件的下载链接",
                    },
                    maxChars: {
                        type: "number",
                        description: "文本文件最多返回多少字符，默认 8000，最大 30000",
                        default: 8000,
                    },
                    offset: {
                        type: "number",
                        description: "文本文件从第几个字符开始读取，默认 0",
                        default: 0,
                    },
                },
                required: ["guid", "url"],
            },
        },
    },
    // {
    //   type: "function",
    //   function: {
    //     name: "EvalCode",
    //     description: "执行JavaScript代码",
    //     parameters: {
    //       type: "object",
    //       properties: {
    //         code: {
    //           type: "string",
    //           description: "要执行的JavaScript代码",
    //         },
    //       },
    //       required: ["code"],
    //     },
    //   },
    // },
    {
        type: "function",
        function: {
            name: "GetCommand",
            description: "获取当前框架可用的指令列表及每条指令的用法说明。用户输入“帮助”“指令列表”等时调用。",
            parameters: {
                type: "object",
                properties: {},
            },
        },
    },
    {
        type: "function",
        function: {
            name: "LocalBrowser",
            description: "调用运行 AlemonJS 的本机 Chrome/Edge 浏览器搜索网页或访问网页。需要获取最新信息、读取依赖 JavaScript 渲染的页面、或 SearchWeb 不可用时使用。只用于读取公网 HTTP/HTTPS 页面，不支持本机、局域网、文件地址、登录、点击、提交表单或下载。action=search 时传 query；action=visit 时传 url。",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        description: "操作类型：search 搜索网页；visit 访问并读取网页",
                        enum: ["search", "visit"],
                    },
                    query: {
                        type: "string",
                        description: "action=search 时必填，搜索关键词",
                    },
                    url: {
                        type: "string",
                        description: "action=visit 时必填，要访问的公网 HTTP/HTTPS 地址",
                    },
                    engine: {
                        type: "string",
                        description: "搜索引擎，默认 bing",
                        enum: ["bing", "google", "baidu"],
                        default: "bing",
                    },
                    maxResults: {
                        type: "number",
                        description: "搜索结果数量，默认 5，最大 10",
                        default: 5,
                    },
                    maxChars: {
                        type: "number",
                        description: "访问网页时返回的正文最大字符数，默认 12000，最大 30000",
                        default: 12000,
                    },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ExecuteAlemonCommand",
            description: "执行一条 AlemonJS 框架指令（查看配置、切换 AI/模型、开关功能、管理提示词或 GetCommand 返回的任意指令），返回文字、图片链接等输出；不要在回复中输出 <command=...> 标签。沿用当前消息的真实用户、会话和权限，不会绕过主人或管理员权限检查。默认拦截输出由你统一回复，确需原样发给用户时设 send_to_user=true。每次只执行一条完整指令。",
            parameters: {
                type: "object",
                properties: {
                    command: {
                        type: "string",
                        description: "要执行的完整框架指令，必须以 / 或 # 开头，例如 /ai配置、#切换模型 gpt-5。参数应直接包含在这条字符串中。",
                    },
                    send_to_user: {
                        type: "boolean",
                        description: "是否把指令原始输出同时发送给用户。默认 false，仅将捕获结果返回给 AI；设置为 true 时会同步发送给用户。",
                        default: false,
                    },
                },
                required: ["command"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "SubscribeNextUserMessage",
            description: "【高优先级群聊衔接】订阅当前用户的下一条发言。用户表示要在下一条或稍后发内容（如“给你看个东西”“等下发图/文件”“我分几条说”）时必须调用，不要只回“发吧”；其他想获取其下一条发言时也可直接调用。之后该用户下一条非命令群消息即使未艾特也会触发 AI 回复；触发一次或 10 分钟无消息即失效，可再次调用。参数由框架注入，不要向用户索要。",
            parameters: {
                type: "object",
                properties: {},
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ScheduleAITask",
            description: "设置、查看或取消当前会话的定时 AI 任务。创建任务后，到点会由 AI 主动向当前用户或群聊发消息。时间必须使用带时区的 ISO 8601 格式，例如 2026-08-12T08:00:00+08:00；repeat= daily 表示每天同一时间触发，once 表示只触发一次。任务只允许作用于当前会话，用户ID、平台和群号由系统自动记录，不要伪造。",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        description: "操作类型：create 创建；list 查看；cancel 取消",
                        enum: ["create", "list", "cancel"],
                    },
                    runAt: {
                        type: "string",
                        description: "action=create 时必填，带时区的 ISO 8601 时间，例如 2026-08-12T08:00:00+08:00",
                    },
                    prompt: {
                        type: "string",
                        description: "action=create 时必填，到点触发 AI 时使用的事件和消息目标，例如“提醒用户起床，并用轻松的语气问候”",
                    },
                    repeat: {
                        type: "string",
                        description: "重复方式，默认 once",
                        enum: ["once", "daily"],
                        default: "once",
                    },
                    taskID: {
                        type: "string",
                        description: "action=cancel 时必填，要取消的任务ID",
                    },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ConfigureRandomHeartbeat",
            description: "查看或调整当前会话的随机心跳区间。仅当主人已开启随机心跳时可用。set 时 min/max 必须夹在主人设定的上下限内，且不超过随机心跳上限；不能开关随机心跳、不能改权限或上限。时间可用 15m/2h 或毫秒数。",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        description: "操作类型：get 查看；set 在主人上下限内调整区间",
                        enum: ["get", "set"],
                    },
                    min: {
                        type: "string",
                        description: "action=set 时可选，新下限，如 20m 或毫秒数字符串",
                    },
                    max: {
                        type: "string",
                        description: "action=set 时可选，新上限，如 1h 或毫秒数字符串",
                    },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "MemoryOperation",
            description: "读写用户长期记忆、检索历史聊天归档。用户透露以后有用的信息时主动记录，不必等“记住”。日常记录用 operation=append、dataType=user（服务端自动加时间并追加，不覆盖）。记录要保留昵称或ID、谁说了什么、涉及对象和原话关键细节，不要压缩成标签；第三方评价记为说话者的主观看法。set 仅用于确需整体替换。不要记录密码、令牌等秘密、一次性指令或未经表达的推测。不要记录或修改机器人的真实名字，用户对机器人的称呼只记为当时的称呼。延续旧话题可获取或搜索 chatHistory。",
            parameters: {
                type: "object",
                properties: {
                    userID: {
                        type: "string",
                        description: "要获取或修改的用户数据的用户ID",
                    },
                    operation: {
                        type: "string",
                        description: "操作类型：append 追加一条带服务端时间的用户记忆，是日常记录的默认操作；get 获取数据；set 整体替换数据，仅用于确实需要完整重写的特殊情况",
                        enum: ["get", "append", "set"],
                    },
                    dataType: {
                        type: "string",
                        description: "要获取或修改的数据类型，例如'user'表示用户相关,获取或修改用户数据，'chatHistory'表示历史对话与历史归档,历史对话只能获取不能修改",
                        enum: ["user", "chatHistory"],
                    },
                    data: {
                        type: "string",
                        description: "记忆内容。append user 时只传本轮新增的详细记录，必须写清说话者昵称或ID、说过的内容、涉及对象和必要上下文，尽量保留原话信息，不要自行添加时间，时间由服务端附加。set user 时传完整替换内容。get user 时可留空；get chatHistory 时，留空返回摘要列表，传入 guid:id 获取归档详情，传入 search:关键词 搜索相关历史归档。",
                    },
                },
                required: ["userID", "operation", "dataType"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "ping",
            description: `
检测目标主机是否可达。

【限制】
- 仅允许公网域名
- 禁止 IP 地址（防止内网扫描）
- 自动限制次数（例如 3 次）

`,
            parameters: {
                type: "object",
                properties: {
                    host: { type: "string" },
                },
                required: ["host"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "http_request",
            description: "发送 HTTP GET/POST 请求获取网页或 API 数据，返回文本或 JSON。优先于 shell 抓取网页。\n【限制】禁止访问云元数据地址（如 169.254.169.254）；超时 5 秒；响应大小有限制（约 1MB）",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string" },
                    method: { type: "string", enum: ["GET", "POST"] },
                    body: { type: "string" },
                },
                required: ["url"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "getAlemonjsConfig",
            description: `获取框架配置,详情请参考use-alemon技能说明`,
            parameters: {
                type: "object",
                properties: {
                    key: {
                        type: "string",
                        description: "配置项的键,可用值请参考use-alemon技能说明",
                    },
                    value: {
                        type: "string",
                        description: "查找时传入值,可用值请参考use-alemon技能说明",
                    },
                },
            },
        },
    },
    {
        type: "function",
        function: {
            name: "RunOpencode",
            description: "启动本地 opencode（opencode serve，带 Web 界面），让它真实读写代码、运行命令完成编程任务（实现、修改、重构、调试），返回输出结果。\n- projectPath 必须是本机已存在项目目录的绝对路径\n- 首次不传 sessionId；延续同一任务时传回上次的 sessionId；复杂任务可分步调用\n- prompt 写清目标与期望产出\n- autoApprove 默认 true；只分析不改动传 false\n- model 用 provider/model 格式，默认用 opencode 配置\n- 可打开返回的 serverUrl 查看完整过程",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        description: "操作类型：run 运行任务(默认)；listSessions 列出该项目已有的会话；serverInfo 只确保启动 opencode 服务并返回地址",
                        enum: ["run", "listSessions", "serverInfo"],
                        default: "run",
                    },
                    prompt: {
                        type: "string",
                        description: "action=run 时必填。要交给 opencode 执行的任务描述/提示词，例如「实现一个计算器页面并跑通测试」",
                    },
                    sessionId: {
                        type: "string",
                        description: "可选。opencode 会话 ID，传入则在该会话基础上继续(保留上下文)，不传则新建会话",
                    },
                    projectPath: {
                        type: "string",
                        description: "必填。项目目录的绝对路径，opencode 将在此目录中真实地工作",
                    },
                    model: {
                        type: "string",
                        description: "可选。指定模型，格式 provider/model，如 anthropic/claude-sonnet-4-5；不传使用 opencode 默认模型",
                    },
                    agent: {
                        type: "string",
                        description: "可选。指定 agent，默认 build",
                    },
                    autoApprove: {
                        type: "boolean",
                        description: "可选，默认 true。是否自动允许 opencode 执行命令/修改文件等操作；关闭后遇到需授权的操作会自动拒绝(适合只读分析)",
                        default: true,
                    },
                    timeoutSeconds: {
                        type: "number",
                        description: "可选。单次运行超时时间(秒)，默认 600，最大 1800",
                        default: 600,
                    },
                },
                required: ["projectPath"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "RunCodex",
            description: "调用本机已安装并认证的 Codex CLI 在允许的工作目录执行编程任务（实现、修改、重构、调试），返回结果、活动、会话 UUID 和用量；支持多轮续接。\n- action=run：prompt 必填；省略 sessionId 自动续接当前聊天/用户/目录的上次会话；独立新任务传 newSession=true\n- 恢复旧任务先 action=listSessions，再传 sessionId 或 action=switchSession；只能访问本工具在当前聊天、用户、目录创建的会话\n- projectPath 可省略（默认 codexTool.projectPath，否则 public/{guid}/）；显式目录必须在此范围内\n- autoApprove 默认 true；只读分析传 false。model 仅在覆盖默认模型时传",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        enum: ["run", "listSessions", "switchSession"],
                        default: "run",
                        description: "run 执行或继续任务；listSessions 查询当前用户的会话；switchSession 切换到 sessionId 指定的已有会话",
                    },
                    prompt: {
                        type: "string",
                        description: "action=run 时必填。要交给 Codex 执行的任务描述或后续消息",
                    },
                    newSession: {
                        type: "boolean",
                        default: false,
                        description: "run 时传 true 开始独立任务；默认自动续接上次会话。不能同时传 sessionId",
                    },
                    sessionId: {
                        type: "string",
                        description: "可选。listSessions 返回的 Codex 会话 UUID；run 时继续该会话，switchSession 时必填",
                    },
                    projectPath: {
                        type: "string",
                        description: "可选，允许范围内的本地目录绝对路径。省略时使用配置的工作目录或当前聊天的 public/{guid}/",
                    },
                    model: {
                        type: "string",
                        description: "可选。覆盖 Codex 配置中的默认模型",
                    },
                    autoApprove: {
                        type: "boolean",
                        description: "可选，默认 true。true 使用 workspace-write 并自动审核；false 使用 read-only",
                        default: true,
                    },
                    timeoutSeconds: {
                        type: "number",
                        description: "可选。单次运行超时时间(秒)，默认 600，最大 1800",
                        default: 600,
                    },
                },
                required: [],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "XianyuGame",
            description: `检查同一 AlemonJS 宿主中是否已加载咸鱼游戏插件，并按当前真实玩家作用域读取或操作五子棋、扫雷、24 点、推箱子、中国象棋和斗兽棋。

【使用要求】
- action=status：查询插件是否可用、可用游戏和当前会话的 AI 对手状态。
- action=gobang_snapshot：读取当前会话五子棋的结构化棋盘。棋盘数组必须按 board[y-1][x-1] 读取：x 是从左到右的横坐标，y 是从上到下的纵坐标，均从 1 开始。
- action=gobang_start：用户要求下五子棋时开局，mode 为 ai（内置 AI 执白，缺省）、agent（选定 AI 对手执白）或 versus（双人等待加入）。已有对局时返回 alreadyRunning=true 和当前棋盘，不要重开。
- action=gobang_join：加入 gobang_start 以 mode=versus 发起的双人对局。
- action=gobang_place：代真实玩家落子，传 x/y。只有该用户是参与者且轮到他时成功；人机模式会自动返回内置 AI 的白棋回应（aiMove）。
- action=gobang_exit：由参与者结束五子棋，按模式返回胜方。
- action=gobang_move：仅在系统明确要求处理咸鱼五子棋 AI 回合时调用，先读取棋盘，再选择空位落子。必须传 x（横坐标）和 y（纵坐标），不得交换。系统会绑定当前会话和回合令牌，不能用于普通聊天代走；AI 对手模式下的玩家落子请用会话指令或 gobang_place。
- action=minesweeper_start：当用户要求开始或重开扫雷、或要求你全程玩一局扫雷时调用，由你直接选择难度，不要反问用户。difficulty 只接受 简单、中等、困难，缺省为 简单。当前会话已有进行中的扫雷时会返回 alreadyRunning=true 和当前棋盘，此时不要重复开始。开始前如需先看局面，可先调用 minesweeper_snapshot。
- action=minesweeper_exit：随时结束当前会话中的扫雷。用户要求结束、放弃时，或你判断这局已无法继续（剩余未知格只能靠瞎猜且用户没有要求继续猜）时调用。
- action=minesweeper_snapshot：读取当前会话的扫雷可见棋盘，可用于自动游玩或普通聊天中给建议。快照只含已翻开数字、旗标和未知格，不含雷区答案；数组按 board[y][x] 读取，指令坐标使用 A0 形式。
- action=minesweeper_open/minesweeper_mark/minesweeper_unmark：当用户明确要求 Aichat 操作或自动玩扫雷时使用；cells 传 A0 形式的坐标数组，可批量操作，并应持续读取结果直至游戏结束。用户只询问建议时不得修改棋盘。
- 24 点：points24_snapshot/start/action/exit。开始后读取 cards，action 的 expression 必须恰好使用四张牌各一次并算出 24（A=1、J=11、Q=12、K=13，只允许 + - * / 和括号）；用户要求你代答时直接提交表达式。
- 推箱子：sokoban_levels/snapshot/start/action/exit。sokoban_levels 只列关卡编号与箱子数，不下发地图；start 的 level 从 1 开始，共 15 关；action 的 operation 为 move 或 undo，move 时 directions 只传 wasd，每段不超过 100 字符。board[row][col] 是 16×16，格子值见快照 legend（0 空、1 墙、2 目标、3 箱子、4 玩家、5 目标上的箱子、6 目标上的玩家）。会话已有进行中的对局时 start 不会重开也不会换关，要换关必须先 exit 再 start。
- 中国象棋：chinese_chess_snapshot/start/action/undo/exit。start 发起或加入对局；action 的 move 用 A1 A2 坐标。坐标 A1-J9：字母 A-J 是从上到下的行（A 是红方底线），数字 1-9 是从左到右的列；红方在上先手，黑方在下。只有当前玩家可走棋，先看快照的 board[row][col] 与 current，再按用户要求代走。悔棋用 chinese_chess_undo，undoAction 为 request（刚走完或轮不到自己时申请）、approve、reject，且只有被申请方可以同意或拒绝。
- 斗兽棋：animal_chess_snapshot/start/action/exit。start 发起或加入对局；action 的 move 用 A0 B0 格式。坐标 A0-I6：字母 A-I 是从上到下的行（A 是红方底线），数字 0-6 是从左到右的列；红方在上先手，蓝方在下。先看快照的 board[row][col]（含 piece/terrain/owner）与 current，再按用户要求代走。
- 需要按规则细致操作时（推箱子多步规划、象棋走子、斗兽棋吃子、24 点求解），先调用 getSKILLDetail 读取同名技能：xianyu-points24、xianyu-sokoban、xianyu-chinese-chess、xianyu-animal-chess、xianyu-gobang、xianyu-minesweeper，再按技能流程调用本工具。
- 开始、操作、退出使用的是系统注入的 session（含 UserId）；双人棋类必须该用户已在插件里加入对局且轮到他，才能代走，不要替另一位玩家操作。
- 用户只是询问局面或建议时只用 snapshot；仅在用户明确要求开始、操作、接管或结束时调用会修改对局的动作。棋类游戏遵守插件的参与者和回合限制，不伪造另一位玩家。
- 会话作用域由系统覆盖式注入（session 字段），不要自己填写或猜测 session、guid。`,
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        enum: [
                            "status",
                            "gobang_snapshot",
                            "gobang_start",
                            "gobang_join",
                            "gobang_place",
                            "gobang_move",
                            "gobang_exit",
                            "minesweeper_start",
                            "minesweeper_exit",
                            "minesweeper_snapshot",
                            "minesweeper_open",
                            "minesweeper_mark",
                            "minesweeper_unmark",
                            "points24_snapshot",
                            "points24_start",
                            "points24_action",
                            "points24_exit",
                            "sokoban_levels",
                            "sokoban_snapshot",
                            "sokoban_start",
                            "sokoban_action",
                            "sokoban_exit",
                            "chinese_chess_snapshot",
                            "chinese_chess_start",
                            "chinese_chess_action",
                            "chinese_chess_undo",
                            "chinese_chess_exit",
                            "animal_chess_snapshot",
                            "animal_chess_start",
                            "animal_chess_action",
                            "animal_chess_exit",
                        ],
                        description: "要执行的咸鱼游戏操作",
                    },
                    x: {
                        type: "number",
                        description: "五子棋横坐标 x，左到右为 1 到 17；gobang_move 与 gobang_place 需要",
                    },
                    y: {
                        type: "number",
                        description: "五子棋纵坐标 y，上到下为 1 到 17；gobang_move 与 gobang_place 需要",
                    },
                    cells: {
                        type: "array",
                        items: { type: "string" },
                        description: '扫雷坐标数组，例如 ["A0", "B3"]；仅扫雷操作需要',
                    },
                    difficulty: {
                        type: "string",
                        enum: ["简单", "中等", "困难"],
                        description: "扫雷难度，由你自己选择；仅 minesweeper_start 需要，缺省为简单。简单 9×9/10 雷，中等 16×16/40 雷，困难 25×25/99 雷",
                    },
                    expression: {
                        type: "string",
                        description: "24 点表达式；仅 points24_action 需要。必须使用本局四张牌各一次，只允许 + - * / 和括号，A=1、J=11、Q=12、K=13",
                    },
                    level: {
                        type: "number",
                        description: "推箱子关卡编号，从 1 开始，共 15 关；仅 sokoban_start 使用",
                    },
                    operation: {
                        type: "string",
                        enum: ["move", "undo"],
                        description: "推箱子操作；仅 sokoban_action 使用",
                    },
                    directions: {
                        type: "string",
                        description: "推箱子移动方向，只能由 wasd 组成，每段不超过 100 字符；sokoban_action 且 operation=move 时使用",
                    },
                    move: {
                        type: "string",
                        description: "棋类走法：中国象棋如 A1 A2（坐标范围 A1-J9），斗兽棋如 A0 B0（坐标范围 A0-I6）；仅对应棋类 action 使用",
                    },
                    nickname: {
                        type: "string",
                        description: "棋类发起或加入对局时显示的昵称；可省略",
                    },
                    mode: {
                        type: "string",
                        enum: ["ai", "agent", "versus"],
                        description: "五子棋开局模式：ai 内置 AI 执白（缺省）、agent 选定的 AI 对手执白、versus 双人等待加入；仅 gobang_start 使用",
                    },
                    undoAction: {
                        type: "string",
                        enum: ["request", "approve", "reject"],
                        description: "中国象棋悔棋动作：request 申请、approve 同意、reject 拒绝；仅 chinese_chess_undo 使用，缺省 request",
                    },
                    session: {
                        type: "object",
                        description: "由系统自动注入的真实会话作用域，模型不能填写",
                    },
                },
                required: ["action"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "SubAgent",
            description: "派遣后台子agent独立执行长时间任务或独立并行工作（与你相同的工具和权限），自动展示进度并回传结果。私聊优先自己直接执行：查看服务器状态、SSH 连接、读目录或少量文件、解释代码等，即使需要几次工具调用也不要默认派子agent。只有用户指定后台执行或任务确实长时间运行、批量处理、需要独立并行时再派遣。spawn 的 task 必填，写清目标、范围、产出与验收标准，背景写进 context。status 查状态，result 取报告，cancel 中止。同一会话最多 3 个运行任务，失败或权限拒绝后不得原样重复派遣。",
            parameters: {
                type: "object",
                properties: {
                    action: {
                        type: "string",
                        enum: ["spawn", "status", "result", "cancel"],
                        default: "spawn",
                        description: "spawn 派遣新任务（默认）；status 查看任务状态和进度；result 获取最终报告；cancel 关闭运行中的任务",
                    },
                    task: {
                        type: "string",
                        description: "action=spawn 时必填。交给子agent的完整任务描述，包含目标、范围、期望产出和验收标准",
                    },
                    context: {
                        type: "string",
                        description: "可选。任务需要的补充背景（相关文件路径、之前的对话结论、约束条件），子agent看不到当前聊天记录",
                    },
                    taskID: {
                        type: "string",
                        description: "status/result/cancel 时必填（status 可省略 taskID 列出当前会话全部任务）",
                    },
                    notify: {
                        type: "boolean",
                        default: true,
                        description: "可选，默认 true。是否在当前会话主动发送任务进度及结束通知；终端日志始终记录安全的阶段信息，不包含参数原文",
                    },
                },
                required: ["action"],
            },
        },
    },
];
const AGENT_FILE_MAX_READ_LINES = 500;
const AGENT_FILE_MAX_LIST_ENTRIES = 500;
const AGENT_FILE_MAX_SEARCH_RESULTS = 100;
const PROJECT_COMMAND_MAX_OUTPUT = 24000;
const PROJECT_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const ALLOWED_PROJECT_COMMAND_BASES = new Set([
    "dotnet",
    "dotnet.exe",
    "npm",
    "npm.cmd",
    "npx",
    "npx.cmd",
    "pnpm",
    "pnpm.cmd",
    "bun",
    "bunx",
    "node",
    "node.exe",
    "git",
    "where",
    "where.exe",
]);
const ALLOWED_GIT_PROJECT_SUBCOMMANDS = new Set([
    "init",
    "status",
    "branch",
    "rev-parse",
    "log",
    "describe",
    "remote",
]);
const ALLOWED_DOTNET_PROJECT_SUBCOMMANDS = new Set([
    "--version",
    "--info",
    "--list-sdks",
    "--list-runtimes",
    "new",
    "restore",
    "build",
    "run",
    "test",
    "publish",
    "clean",
    "add",
    "remove",
    "list",
    "sln",
]);
const BLOCKED_PROJECT_COMMAND_PATTERNS = [
    {
        pattern: /&&|\|\||[;|<>`]|[$][(]/,
        reason: "不允许使用 shell 控制符、重定向、命令替换或反引号",
    },
    {
        pattern: /(^|[\s])(rm|del|erase|rmdir|rd)([\s]|$)/i,
        reason: "不允许使用删除命令",
    },
    {
        pattern: /(^|[\s])(powershell|pwsh|cmd|bash|sh|docker|ssh|scp|sftp|curl|wget)([\s]|$)/i,
        reason: "不允许执行受限外部命令",
    },
    { pattern: /\.\.[\\/]/, reason: "不允许通过 .. 离开 public 工作目录" },
];
const SERVER_COMMAND_DEFAULT_TIMEOUT_SECONDS = 120;
const SERVER_COMMAND_MAX_TIMEOUT_SECONDS = 600;
const BLOCKED_SERVER_COMMAND_PATTERNS = [
    {
        pattern: /\0/,
        reason: "命令包含非法空字符",
    },
    {
        pattern: /:\s*\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
        reason: "不允许执行 fork bomb",
    },
    {
        pattern: /(^|[\s;&|])rm\s+(-[^\s]*r[^\s]*f|-f[^\s]*r|-[^\s]*rf[^\s]*)\s+(\/|\/\*|~|~\/|\$HOME)(\s|$)/i,
        reason: "不允许递归强制删除系统根目录或用户主目录",
    },
    {
        pattern: /(^|[\s;&|])(mkfs|mkswap|fdisk|parted|wipefs)([\s]|$)/i,
        reason: "不允许执行磁盘格式化或分区破坏类命令",
    },
    {
        pattern: /(^|[\s;&|])dd\s+[\s\S]*\bof=\/dev\//i,
        reason: "不允许使用 dd 写入块设备",
    },
    {
        pattern: /(^|[\s;&|])(env|printenv)([\s;&|]|$)|\/(?:proc|sys)\/[^\s;&|]*environ\b|\b(?:Get-ChildItem|Get-Item|gci|gi|dir)\s+env:/i,
        reason: "不允许读取完整环境变量，避免泄露密钥和服务器信息",
    },
    {
        pattern: /(?:169\.254\.169\.254|metadata\.google\.internal)/i,
        reason: "不允许访问云主机元数据服务",
    },
];
const SERVER_OUTPUT_REDACTED_VALUE = "[敏感信息已隐藏]";
const SERVER_PUBLIC_IP_REDACTED_VALUE = "[公网IP已隐藏]";
const isPublicIPv4Address = (value) => {
    const octets = value.split(".").map(Number);
    if (octets.length !== 4 ||
        octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return false;
    }
    const [first, second, third] = octets;
    if (first === 0 ||
        first === 10 ||
        first === 127 ||
        first >= 224 ||
        (first === 100 && second >= 64 && second <= 127) ||
        (first === 169 && second === 254) ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 192 && second === 0 && third === 0) ||
        (first === 192 && second === 0 && third === 2) ||
        (first === 198 && (second === 18 || second === 19)) ||
        (first === 198 && second === 51 && third === 100) ||
        (first === 203 && second === 0 && third === 113)) {
        return false;
    }
    return true;
};
const imageUrlToFile = async (imageUrl) => {
    const response = await fetch(imageUrl);
    if (!response.ok) {
        throw new Error(`读取待编辑图片失败: HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type")?.split(";")[0] || "image/png";
    if (!contentType.startsWith("image/")) {
        throw new Error(`待编辑链接不是图片: ${contentType}`);
    }
    const extension = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1] || "png";
    return toFile(await response.arrayBuffer(), `input.${extension}`, {
        type: contentType,
    });
};
const redactPublicIpAddresses = (value, replacement) => {
    let redacted = false;
    let text = value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (address) => {
        if (!isPublicIPv4Address(address))
            return address;
        redacted = true;
        return replacement;
    });
    text = text.replace(/[0-9a-f:]*:[0-9a-f:]+/gi, (address) => {
        if (isIP(address) !== 6)
            return address;
        const normalized = address.toLowerCase();
        if (normalized === "::" ||
            normalized === "::1" ||
            normalized.startsWith("fc") ||
            normalized.startsWith("fd") ||
            normalized.startsWith("fe80:") ||
            normalized.startsWith("2001:db8:")) {
            return address;
        }
        redacted = true;
        return replacement;
    });
    return { text, redacted };
};
const removePublicIpFromOutput = (value, isMaster) => {
    if (isMaster === true || !value)
        return value;
    return redactPublicIpAddresses(value, "").text;
};
const PUBLIC_CONTENT_TOOL_FIELDS = {
    AgentWriteFile: ["content"],
    AgentInsertFile: ["content"],
    AgentReplaceFileRange: ["content"],
    AgentCreateFile: ["content"],
    RunServerCommand: ["command"],
};
const removePublicIpFromToolArguments = (functionName, args, isMaster) => {
    if (isMaster === true ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)) {
        return args;
    }
    const fields = PUBLIC_CONTENT_TOOL_FIELDS[functionName] || [];
    const target = args;
    for (const field of fields) {
        if (typeof target[field] === "string") {
            target[field] = removePublicIpFromOutput(target[field], false);
        }
    }
    return target;
};
const AGENT_TOOL_NAMES = new Set([
    "AgentListWorkspaces",
    "AgentCreateWorkspace",
    "AgentCloneRepository",
    "AgentReviewProjectCommand",
    "RunServerCommand",
    "AgentGitOperation",
    "AgentProjectCommand",
    "AgentReadFileLines",
    "AgentWriteFile",
    "AgentInsertFile",
    "AgentReplaceFileRange",
    "AgentCreateFile",
    "AgentDeleteFile",
    "AgentListFiles",
    "AgentSearchFiles",
    "AgentUploadFileToR2",
]);
const isAgentTool = (functionName) => AGENT_TOOL_NAMES.has(functionName);
const READ_ONLY_AGENT_TOOL_NAMES = new Set([
    "AgentListWorkspaces",
    "AgentReadFileLines",
    "AgentListFiles",
    "AgentSearchFiles",
]);
const PUBLIC_KNOWLEDGE_GUID = "knowledge";
const SERVER_ROOT_GUID = "__server_root__";
const AGENT_WORKSPACE_TOOL_NAMES = new Set([...AGENT_TOOL_NAMES].filter((name) => name !== "RunServerCommand"));
// 同一套文件和 Git 工具复用两种目录范围，不允许模型指定其他会话的 guid。
for (const tool of tools) {
    if (tool.type === "function" && AGENT_TOOL_NAMES.has(tool.function.name)) {
        tool.function.description += " 框架主人私聊无需开启 agent 即可使用本工具；不额外要求确认码；删除及服务操作以主人明确指定的操作和目标为准。";
    }
    if (tool.type !== "function" ||
        !AGENT_WORKSPACE_TOOL_NAMES.has(tool.function.name)) {
        continue;
    }
    const parameters = tool.function.parameters;
    parameters.properties = {
        ...parameters.properties,
        guid: {
            type: "string",
            description: "由系统按 scope 自动绑定，无需自行选择或修改会话 ID",
        },
        scope: {
            type: "string",
            enum: ["session", "public", "root"],
            default: "session",
            description: "session（默认）当前会话项目；public 为共享 public/knowledge/；root 为服务器 /root（Windows 为盘根）。主人私聊直接可用，其他会话按原权限及 agent 开关判断。路径参数均相对所选目录。",
        },
    };
    parameters.required = parameters.required.filter((name) => name !== "guid");
    tool.function.description +=
        " scope=public 时 public/{guid}/ 指 public/knowledge/ 公共知识库；scope=root 时路径相对服务器 /root（Windows 为盘根），主人私聊直接可用，其他会话按原权限及 agent 开关判断。";
}
const assertAgentEnabled = async (guid) => {
    if (!guid?.trim() || (await redisClient.getAgentSwitch(guid)) !== "1") {
        throw new Error("agent 未开启，当前仅可列出、搜索和读取项目；其他操作请先由主人使用 #开启agent");
    }
};
const assertAgentToolAccess = async (functionName, guid, scope, isMaster, groupFullAccess = false, isPrivate = false) => {
    const ownerPrivate = isMaster === true && isPrivate;
    const isWorkspaceTool = AGENT_WORKSPACE_TOOL_NAMES.has(functionName);
    if (isWorkspaceTool) {
        if (scope !== undefined &&
            scope !== "session" &&
            scope !== "public" &&
            scope !== "root") {
            throw new Error("scope 只能是 session、public 或 root");
        }
        if (scope === "root") {
            if (isMaster !== true && !groupFullAccess) {
                throw new Error("服务器 root 目录仅主人可访问");
            }
            if (!groupFullAccess && !ownerPrivate)
                await assertAgentEnabled(guid);
            return SERVER_ROOT_GUID;
        }
        if (scope === "public") {
            if (!READ_ONLY_AGENT_TOOL_NAMES.has(functionName)) {
                if (isMaster !== true && !groupFullAccess) {
                    throw new Error("公共知识库仅主人可维护，其他用户只能列出、搜索和读取");
                }
                // 开关属于真实会话，不能读取 knowledge 这个目录名对应的开关。
                if (!groupFullAccess && !ownerPrivate)
                    await assertAgentEnabled(guid);
            }
            return PUBLIC_KNOWLEDGE_GUID;
        }
        if (guid?.trim().toLowerCase() === PUBLIC_KNOWLEDGE_GUID) {
            throw new Error("knowledge 为公共知识库保留目录，请使用 scope=public");
        }
        if (guid?.trim().toLowerCase() === SERVER_ROOT_GUID) {
            throw new Error("服务器 root 为保留范围，请使用 scope=root");
        }
    }
    else if (isAgentTool(functionName) && scope === "public") {
        throw new Error("此工具不支持公共知识库范围，请使用 Agent 工作目录工具");
    }
    if (isAgentTool(functionName) &&
        !READ_ONLY_AGENT_TOOL_NAMES.has(functionName)) {
        if (!groupFullAccess && !ownerPrivate)
            await assertAgentEnabled(guid);
    }
    return guid;
};
const redactServerToolText = (value) => {
    let redacted = false;
    const mark = (replacement) => {
        redacted = true;
        return replacement;
    };
    let text = value.replace(/-----BEGIN [^-\r\n]*(?:PRIVATE KEY|CERTIFICATE)[^-\r\n]*-----[\s\S]*?-----END [^-\r\n]*(?:PRIVATE KEY|CERTIFICATE)[^-\r\n]*-----/gi, () => mark(SERVER_OUTPUT_REDACTED_VALUE));
    text = text.replace(/\b(?:https?|wss?|ftp):\/\/[^\s/@:]+:[^\s/@]+@/gi, (match) => mark(match.replace(/\/\/[^@]+@/, `//${SERVER_OUTPUT_REDACTED_VALUE}@`)));
    text = text.replace(/(^|[\s,{[])(["']?(?:password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret|private[_-]?key|authorization|cookie)["']?\s*[:=]\s*)([^\s,}\]\r\n]+)/gim, (_match, prefix, key) => `${prefix}${key}${mark(SERVER_OUTPUT_REDACTED_VALUE)}`);
    const ipResult = redactPublicIpAddresses(text, SERVER_PUBLIC_IP_REDACTED_VALUE);
    text = ipResult.text;
    redacted ||= ipResult.redacted;
    return { text, redacted };
};
const toToolError = (error) => ({
    success: false,
    error: error instanceof Error ? error.message : String(error),
});
const assertPathInside = (root, target) => {
    const relative = path.relative(root, target);
    if (relative && (relative.startsWith("..") || path.isAbsolute(relative))) {
        throw new Error("路径超出 public/{guid}/ 工作目录");
    }
};
const getExistingAncestor = (target) => {
    let current = target;
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) {
            throw new Error("无法解析目标路径");
        }
        current = parent;
    }
    return current;
};
const assertRealPathInside = (root, target) => {
    const realRoot = fs.realpathSync.native(root);
    const existing = getExistingAncestor(target);
    const realExisting = fs.realpathSync.native(existing);
    assertPathInside(realRoot, realExisting);
    if (fs.existsSync(target)) {
        const realTarget = fs.realpathSync.native(target);
        assertPathInside(realRoot, realTarget);
    }
};
const resolveAgentRoot = (guid, createIfMissing = true) => {
    if (!guid || typeof guid !== "string") {
        throw new Error("guid 不能为空");
    }
    const safeGuid = guid.trim();
    if (safeGuid === SERVER_ROOT_GUID) {
        const serverRoot = process.platform === "win32" ? path.parse(process.cwd()).root : "/root";
        if (!fs.existsSync(serverRoot)) {
            throw new Error("服务器 root 目录不存在");
        }
        if (!fs.statSync(serverRoot).isDirectory()) {
            throw new Error("服务器 root 路径不是目录");
        }
        return fs.realpathSync.native(serverRoot);
    }
    if (!safeGuid || safeGuid === "." || safeGuid === "..") {
        throw new Error("guid 必须是 public 下的有效目录名");
    }
    if (path.isAbsolute(safeGuid) ||
        safeGuid.includes("/") ||
        safeGuid.includes("\\") ||
        safeGuid.includes("\0")) {
        throw new Error("guid 只能作为 public 下的单级目录名");
    }
    const publicRoot = path.resolve(process.cwd(), "public");
    const root = path.resolve(publicRoot, safeGuid);
    assertPathInside(publicRoot, root);
    if (createIfMissing) {
        fs.mkdirSync(root, { recursive: true });
    }
    else if (!fs.existsSync(root)) {
        throw new Error("项目工作目录不存在");
    }
    if (safeGuid.toLowerCase() === PUBLIC_KNOWLEDGE_GUID &&
        fs.lstatSync(root).isSymbolicLink()) {
        throw new Error("公共知识库根目录不能是符号链接");
    }
    assertRealPathInside(publicRoot, root);
    return root;
};
const createAgentGuid = (guid) => {
    if (guid && guid.trim()) {
        resolveAgentRoot(guid);
        return guid.trim();
    }
    const guidValue = randomUUID();
    resolveAgentRoot(guidValue);
    return guidValue;
};
const listAgentWorkspaces = (guid, includeKnowledge = true, maxResults = 50) => {
    if (guid === SERVER_ROOT_GUID) {
        return [
            {
                guid: SERVER_ROOT_GUID,
                path: process.platform === "win32"
                    ? path.parse(process.cwd()).root
                    : "/root",
                hasKnowledge: false,
                knowledgeProjects: [],
            },
        ];
    }
    const publicRoot = path.resolve(process.cwd(), "public");
    if (!fs.existsSync(publicRoot)) {
        return [];
    }
    const limit = Math.max(1, Math.min(normalizePositiveInteger(maxResults, 50, "maxResults"), 200));
    const ignoredNames = new Set(["sandbox", "image_out"]);
    return fs
        .readdirSync(publicRoot, { withFileTypes: true })
        .filter((entry) => entry.name === guid &&
        entry.isDirectory() &&
        !ignoredNames.has(entry.name))
        .map((entry) => {
        const root = path.join(publicRoot, entry.name);
        const knowledgeRoot = guid === PUBLIC_KNOWLEDGE_GUID ? root : path.join(root, "knowledge");
        const knowledgeProjects = includeKnowledge && fs.existsSync(knowledgeRoot)
            ? fs
                .readdirSync(knowledgeRoot, { withFileTypes: true })
                .filter((item) => item.isDirectory())
                .map((item) => item.name)
                .slice(0, 20)
            : [];
        return {
            guid: entry.name,
            path: `public/${entry.name}`,
            hasKnowledge: knowledgeProjects.length > 0,
            knowledgeProjects,
        };
    })
        .sort((a, b) => a.guid.localeCompare(b.guid))
        .slice(0, limit);
};
const sanitizeRepositoryName = (repoUrl) => {
    const url = new URL(repoUrl);
    const lastSegment = url.pathname.split("/").filter(Boolean).pop() || "repo";
    const withoutGit = lastSegment.replace(/\.git$/i, "");
    const safeName = withoutGit.replace(/[^a-zA-Z0-9._-]/g, "-");
    return safeName || "repo";
};
const validateRepositoryUrl = async (repoUrl) => {
    const url = new URL(repoUrl);
    if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("仓库地址只允许 http/https");
    }
    if (url.username || url.password) {
        throw new Error("仓库地址不能包含账号密码或 token");
    }
    await validateURL(repoUrl);
};
const validateGitRef = (ref) => {
    if (!/^[a-zA-Z0-9._/-]+$/.test(ref) || ref.includes("..")) {
        throw new Error("branch 只能包含字母、数字、点、下划线、短横线和斜杠");
    }
};
const normalizeCloneDepth = (depth) => {
    const safeDepth = normalizePositiveInteger(depth, 1, "depth");
    return Math.min(safeDepth, 50);
};
const resolveCloneTargetPath = (repoUrl, targetPath) => {
    const safeTargetPath = targetPath?.trim();
    if (safeTargetPath) {
        if (safeTargetPath === "." || safeTargetPath === "/") {
            throw new Error("targetPath 不能是工作目录根部");
        }
        return safeTargetPath;
    }
    return `knowledge/${sanitizeRepositoryName(repoUrl)}`;
};
const resolveAgentPath = (guid, inputPath = ".", createIfMissing = true) => {
    if (path.isAbsolute(inputPath) || inputPath.includes("\0")) {
        throw new Error("只能使用相对 public/{guid}/ 的路径");
    }
    const root = resolveAgentRoot(guid, createIfMissing);
    const target = path.resolve(root, inputPath || ".");
    assertPathInside(root, target);
    assertRealPathInside(root, target);
    return {
        root,
        target,
        relativePath: path.relative(root, target).replace(/\\/g, "/") || ".",
    };
};
const ensureParentDirectory = (target) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
};
const ensureGitRepository = async (cwd) => {
    const result = await runSpawnCommand({
        file: "git",
        args: ["rev-parse", "--is-inside-work-tree"],
        cwd,
    });
    if (result.exitCode !== 0 || result.output.trim().toLowerCase() !== "true") {
        throw new Error("目标目录不是 Git 仓库");
    }
};
const getGitCurrentBranch = async (cwd) => {
    const result = await runSpawnCommand({
        file: "git",
        args: ["branch", "--show-current"],
        cwd,
    });
    if (result.exitCode !== 0) {
        throw new Error(result.output.trim() || "获取当前分支失败");
    }
    return result.output.trim();
};
const listGitBranches = async (cwd, includeRemote) => {
    const args = ["branch", "--list"];
    if (includeRemote) {
        args.push("--all");
    }
    const result = await runSpawnCommand({
        file: "git",
        args,
        cwd,
    });
    if (result.exitCode !== 0) {
        throw new Error(result.output.trim() || "获取分支列表失败");
    }
    return result.output
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .map((line) => {
        const current = line.startsWith("*");
        const name = line.replace(/^\*\s*/, "").trim();
        if (!name || name === "HEAD detached at") {
            return null;
        }
        return {
            name,
            current,
            remote: name.startsWith("remotes/"),
        };
    })
        .filter((item) => !!item);
};
const listGitRemotes = async (cwd) => {
    const result = await runSpawnCommand({
        file: "git",
        args: ["remote", "-v"],
        cwd,
    });
    if (result.exitCode !== 0) {
        throw new Error(result.output.trim() || "获取远端列表失败");
    }
    const remotes = new Map();
    for (const line of result.output.split(/\r?\n/)) {
        const match = line.trim().match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
        if (!match)
            continue;
        const [, name, url, type] = match;
        const current = remotes.get(name) || { name };
        if (type === "fetch")
            current.fetch = url;
        if (type === "push")
            current.push = url;
        remotes.set(name, current);
    }
    return [...remotes.values()];
};
const switchGitBranch = async (cwd, branch) => {
    validateGitRef(branch);
    const localBranches = await listGitBranches(cwd, false);
    const localExists = localBranches.some((item) => item.name === branch);
    if (localExists) {
        const result = await runSpawnCommand({
            file: "git",
            args: ["switch", branch],
            cwd,
        });
        if (result.exitCode !== 0) {
            throw new Error(result.output.trim() || "切换本地分支失败");
        }
        return {
            branch,
            source: "local",
            output: result.output,
        };
    }
    const remoteBranches = await listGitBranches(cwd, true);
    const remoteName = `remotes/origin/${branch}`;
    const remoteExists = remoteBranches.some((item) => item.name === remoteName);
    if (!remoteExists) {
        throw new Error("目标分支不存在，本地和 origin 远端都未找到该分支");
    }
    const result = await runSpawnCommand({
        file: "git",
        args: ["switch", "--track", `origin/${branch}`],
        cwd,
    });
    if (result.exitCode !== 0) {
        throw new Error(result.output.trim() || "切换远端跟踪分支失败");
    }
    return {
        branch,
        source: "origin",
        output: result.output,
    };
};
const readStructuredTextFile = (target) => {
    const raw = fs.readFileSync(target, "utf-8");
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const hasTrailingNewline = raw.endsWith("\r\n") || raw.endsWith("\n");
    const withoutTrailingNewline = hasTrailingNewline
        ? raw.replace(/(?:\r\n|\n)$/, "")
        : raw;
    return {
        raw,
        lines: withoutTrailingNewline.length
            ? withoutTrailingNewline.split(/\r?\n/)
            : [],
        eol,
        hasTrailingNewline,
    };
};
const readTextLines = (target) => readStructuredTextFile(target).lines;
const writeStructuredTextFile = ({ target, lines, eol, hasTrailingNewline, }) => {
    let nextContent = lines.join(eol);
    if (hasTrailingNewline && lines.length > 0) {
        nextContent += eol;
    }
    fs.writeFileSync(target, nextContent, "utf-8");
};
const isLikelyTextFile = (filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    if (!ext)
        return true;
    const binaryExtensions = new Set([
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".bmp",
        ".ico",
        ".zip",
        ".tar",
        ".gz",
        ".tgz",
        ".7z",
        ".rar",
        ".pdf",
        ".mp3",
        ".wav",
        ".ogg",
        ".mp4",
        ".avi",
        ".mov",
        ".exe",
        ".dll",
        ".so",
        ".bin",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
    ]);
    return !binaryExtensions.has(ext);
};
const normalizePositiveInteger = (value, fallback, fieldName) => {
    const numeric = value === undefined ? fallback : Number(value);
    if (!Number.isInteger(numeric) || numeric < 1) {
        throw new Error(`${fieldName} 必须是大于等于 1 的整数`);
    }
    return numeric;
};
const getAgentFileList = (root, folder, depth, maxDepth, entries) => {
    if (entries.length >= AGENT_FILE_MAX_LIST_ENTRIES)
        return;
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
        if (entries.length >= AGENT_FILE_MAX_LIST_ENTRIES)
            return;
        const fullPath = path.join(folder, item.name);
        assertPathInside(root, fullPath);
        const stat = fs.statSync(fullPath);
        const type = item.isDirectory() ? "directory" : "file";
        entries.push({
            path: path.relative(root, fullPath).replace(/\\/g, "/"),
            type,
            size: stat.size,
            modifiedAt: stat.mtime.toISOString(),
        });
        if (item.isDirectory() && depth < maxDepth) {
            getAgentFileList(root, fullPath, depth + 1, maxDepth, entries);
        }
    }
};
const searchFilesWithinWorkspace = ({ root, folder, query, mode, maxResults, }) => {
    const results = [];
    const lowerQuery = query.toLowerCase();
    const walk = (currentFolder) => {
        if (results.length >= maxResults)
            return;
        for (const item of fs.readdirSync(currentFolder, { withFileTypes: true })) {
            if (results.length >= maxResults)
                return;
            const fullPath = path.join(currentFolder, item.name);
            assertPathInside(root, fullPath);
            if (item.isDirectory()) {
                walk(fullPath);
                continue;
            }
            if (!item.isFile()) {
                continue;
            }
            const relativePath = path.relative(root, fullPath).replace(/\\/g, "/");
            if (mode !== "content" && item.name.toLowerCase().includes(lowerQuery)) {
                results.push({
                    path: relativePath,
                    type: "filename",
                    preview: item.name,
                });
                if (results.length >= maxResults)
                    return;
            }
            if (mode === "filename" || !isLikelyTextFile(fullPath)) {
                continue;
            }
            try {
                const lines = readTextLines(fullPath);
                for (let index = 0; index < lines.length; index += 1) {
                    if (results.length >= maxResults)
                        return;
                    const line = lines[index];
                    if (line.toLowerCase().includes(lowerQuery)) {
                        results.push({
                            path: relativePath,
                            type: "content",
                            lineNumber: index + 1,
                            preview: line.trim().slice(0, 240),
                        });
                    }
                }
            }
            catch {
                continue;
            }
        }
    };
    walk(folder);
    return results;
};
const runGitClone = ({ repoUrl, target, branch, depth, }) => {
    return new Promise((resolve, reject) => {
        const args = ["clone", "--depth", String(depth)];
        if (branch) {
            args.push("--branch", branch);
        }
        args.push("--", repoUrl, target);
        const child = spawn("git", args, {
            env: {
                ...process.env,
                GIT_TERMINAL_PROMPT: "0",
            },
        });
        let output = "";
        const appendOutput = (data) => {
            output += data.toString();
            if (output.length > 12000) {
                output = output.slice(-12e3);
            }
        };
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error("git clone 超时"));
        }, 120000);
        child.stdout.on("data", appendOutput);
        child.stderr.on("data", appendOutput);
        child.on("error", (error) => {
            clearTimeout(timeout);
            reject(new Error(error.code === "ENOENT"
                ? "未找到 git 命令，无法克隆仓库"
                : `git clone 启动失败: ${error.message}`));
        });
        child.on("close", (code) => {
            clearTimeout(timeout);
            if (code === 0) {
                resolve(output.trim());
                return;
            }
            reject(new Error(`git clone 失败，退出码 ${code}${output ? `\n${output}` : ""}`));
        });
    });
};
const tokenizeCommand = (command) => {
    const tokens = [];
    let current = "";
    let quote = null;
    for (let i = 0; i < command.length; i += 1) {
        const char = command[i];
        if ((char === '"' || char === "'") && (!quote || quote === char)) {
            if (quote === char) {
                quote = null;
            }
            else {
                quote = char;
            }
            continue;
        }
        if (!quote && /\s/.test(char)) {
            if (current) {
                tokens.push(current);
                current = "";
            }
            continue;
        }
        current += char;
    }
    if (quote) {
        throw new Error("命令引号未闭合");
    }
    if (current) {
        tokens.push(current);
    }
    return tokens;
};
const trimProjectCommandOutput = (output) => output.length > PROJECT_COMMAND_MAX_OUTPUT
    ? `${output.slice(0, PROJECT_COMMAND_MAX_OUTPUT)}\n[output truncated]`
    : output;
const isUnsafePathToken = (token) => {
    if (!token)
        return false;
    if (token.includes("\0"))
        return true;
    if (token === ".." || token.startsWith("../") || token.startsWith("..\\")) {
        return true;
    }
    if (/^[a-zA-Z]:[\\/]/.test(token)) {
        return true;
    }
    return false;
};
const buildProjectCommandReview = (command, isMaster) => {
    const trimmed = command.trim();
    if (!trimmed) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["命令不能为空"],
            baseCommand: "",
            tokens: [],
        };
    }
    // 身份仅由框架注入。Git 使用 spawn(file, args) 直接执行，不经过 shell，
    // 因此主人可使用全部子命令和参数，包括 rm、SSH 地址及含标点的提交说明。
    if (isMaster === true && /^git(?:\.exe)?(?:\s|$)/i.test(trimmed)) {
        try {
            if (trimmed.includes("\0")) {
                throw new Error("命令包含非法空字符");
            }
            const tokens = tokenizeCommand(trimmed);
            return {
                allowed: true,
                risk: "high",
                reasons: ["主人权限，允许完整 Git 功能"],
                baseCommand: tokens[0].toLowerCase(),
                tokens,
            };
        }
        catch (error) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: [error instanceof Error ? error.message : String(error)],
                baseCommand: "",
                tokens: [],
            };
        }
    }
    for (const item of BLOCKED_PROJECT_COMMAND_PATTERNS) {
        if (item.pattern.test(trimmed)) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: [item.reason],
                baseCommand: "",
                tokens: [],
            };
        }
    }
    let tokens;
    try {
        tokens = tokenizeCommand(trimmed);
    }
    catch (error) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: [error instanceof Error ? error.message : String(error)],
            baseCommand: "",
            tokens: [],
        };
    }
    if (!tokens.length) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["命令不能为空"],
            baseCommand: "",
            tokens,
        };
    }
    if (tokens.some(isUnsafePathToken)) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["命令参数中包含试图离开 public 工作目录的路径"],
            baseCommand: "",
            tokens,
        };
    }
    const baseCommand = tokens[0].toLowerCase();
    if (!ALLOWED_PROJECT_COMMAND_BASES.has(baseCommand)) {
        const yarnHint = baseCommand === "yarn" || baseCommand === "yarn.cmd"
            ? "本环境请用 npm/npx，请改用 npm/npx"
            : "仅允许受限的项目命令，当前基础命令不在允许列表中";
        return {
            allowed: false,
            risk: "blocked",
            reasons: [yarnHint],
            baseCommand,
            tokens,
        };
    }
    const reasons = [];
    let risk = "low";
    if (["node", "node.exe"].includes(baseCommand)) {
        if (!["-v", "--version"].includes(tokens[1] || "")) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: ["node 仅允许用于版本检测"],
                baseCommand,
                tokens,
            };
        }
        reasons.push("版本检测命令");
        return {
            allowed: true,
            risk,
            reasons,
            baseCommand,
            tokens,
        };
    }
    if (["dotnet", "dotnet.exe"].includes(baseCommand)) {
        const subcommand = (tokens[1] || "").toLowerCase();
        if (!ALLOWED_DOTNET_PROJECT_SUBCOMMANDS.has(subcommand)) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: ["dotnet 仅允许受限的项目和环境检测子命令"],
                baseCommand,
                tokens,
            };
        }
        risk = [
            "new",
            "restore",
            "build",
            "run",
            "test",
            "publish",
            "clean",
        ].includes(subcommand)
            ? "medium"
            : "low";
        reasons.push(risk === "medium"
            ? ".NET 项目命令会创建、还原或编译工作目录内的项目"
            : ".NET 环境检测或受限项目查询命令");
        return {
            allowed: true,
            risk,
            reasons,
            baseCommand,
            tokens,
        };
    }
    if (["where", "where.exe"].includes(baseCommand)) {
        reasons.push("环境探测命令");
        return {
            allowed: true,
            risk,
            reasons,
            baseCommand,
            tokens,
        };
    }
    if (baseCommand === "git") {
        const subcommand = (tokens[1] || "").toLowerCase();
        if (!ALLOWED_GIT_PROJECT_SUBCOMMANDS.has(subcommand)) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: ["git 仅允许受限的只读/初始化子命令"],
                baseCommand,
                tokens,
            };
        }
        risk = subcommand === "init" ? "medium" : "low";
        reasons.push(subcommand === "init" ? "git init 会创建仓库元数据" : "受限 git 查询命令");
        return {
            allowed: true,
            risk,
            reasons,
            baseCommand,
            tokens,
        };
    }
    if (tokens.includes("-g") || tokens.includes("--global")) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["不允许全局安装或修改全局环境"],
            baseCommand,
            tokens,
        };
    }
    if (tokens.some((token) => /^https?:\/\//i.test(token))) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["项目命令中不允许直接传入外部 URL"],
            baseCommand,
            tokens,
        };
    }
    const subcommand = (tokens[1] || "").toLowerCase();
    const blockedPackageManagerSubcommands = new Set([
        "publish",
        "login",
        "logout",
        "config",
        "cache",
        "owner",
        "team",
    ]);
    if (blockedPackageManagerSubcommands.has(subcommand)) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["不允许执行账号、发布或全局配置相关命令"],
            baseCommand,
            tokens,
        };
    }
    if (["create", "init", "dlx", "exec"].includes(subcommand) ||
        ["npx", "npx.cmd", "bunx"].includes(baseCommand)) {
        risk = "medium";
        reasons.push("脚手架或外部执行命令会下载并运行第三方包");
    }
    else if (["install", "i", "add", "ci"].includes(subcommand)) {
        risk = "medium";
        reasons.push("依赖安装命令会写入项目依赖和锁文件");
    }
    else if (["run", "test", "build"].includes(subcommand) ||
        subcommand === "") {
        risk = "low";
        reasons.push("项目内脚本或常规包管理命令");
    }
    else {
        risk = "medium";
        reasons.push("已通过基础命令检查，但属于较少见的包管理子命令");
    }
    return {
        allowed: true,
        risk,
        reasons,
        baseCommand,
        tokens,
    };
};
const buildServerCommandLocalReview = (command) => {
    const trimmed = command.trim();
    if (!trimmed) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["命令不能为空"],
        };
    }
    if (/(?:^|[\s"'=])(?:[a-zA-Z]:[\\/]|\\\\|\/(?:[^/]|$)|~[\\/]|\.\.(?:[\\/]|$))/i.test(trimmed) ||
        /(^|[\s;&|])(cd|pushd|popd|set-location|sl)([\s]|$)/i.test(trimmed)) {
        return {
            allowed: false,
            risk: "blocked",
            reasons: ["服务器指令不得访问或切换到项目目录以外的路径"],
        };
    }
    for (const item of BLOCKED_SERVER_COMMAND_PATTERNS) {
        if (item.pattern.test(trimmed)) {
            return {
                allowed: false,
                risk: "blocked",
                reasons: [item.reason],
            };
        }
    }
    const highRiskPatterns = [
        /(^|[\s;&|])(sudo|su)([\s]|$)/i,
        /(^|[\s;&|])(systemctl|service|supervisorctl|pm2)([\s]|$)/i,
        /(^|[\s;&|])(docker|docker-compose|kubectl)([\s]|$)/i,
        /(^|[\s;&|])(apt|apt-get|yum|dnf|pacman|apk)([\s]|$)/i,
        /(^|[\s;&|])(iptables|ufw|firewall-cmd)([\s]|$)/i,
        /(^|[\s;&|])(rm|mv|cp|chmod|chown|kill|pkill)([\s]|$)/i,
    ];
    const mediumRiskPatterns = [
        /(^|[\s;&|])(curl|wget|git|tar|unzip|npm|pnpm|yarn|node)([\s]|$)/i,
        /[;&|<>`]|[$][(]/,
    ];
    if (highRiskPatterns.some((pattern) => pattern.test(trimmed))) {
        return {
            allowed: true,
            risk: "high",
            reasons: ["服务器管理或文件/进程/网络配置相关命令，必须经过 AI 审核"],
        };
    }
    if (mediumRiskPatterns.some((pattern) => pattern.test(trimmed))) {
        return {
            allowed: true,
            risk: "medium",
            reasons: [
                "可能修改服务状态、下载内容或使用 shell 控制符，必须经过 AI 审核",
            ],
        };
    }
    return {
        allowed: true,
        risk: "low",
        reasons: ["常规服务器查询或低风险命令，仍需 AI 审核确认"],
    };
};
const getReviewAIConfig = async (reviewGuid) => {
    const guid = reviewGuid?.trim();
    const config = await redisClient.getAIConfig(guid || undefined);
    const currentAI = guid ? await redisClient.getCurrentAI(guid) : "";
    if (!config.host.trim() || !config.key.trim() || !config.model.trim()) {
        return null;
    }
    return {
        guid: guid || "global",
        currentAI,
        config,
    };
};
const reviewProjectCommandWithAI = async ({ command, localReview, reviewGuid, }) => {
    const aiConfig = await getReviewAIConfig(reviewGuid);
    if (!aiConfig) {
        return {
            status: "skipped",
            reason: "未找到可用的当前 AI 配置，已仅使用本地规则审查",
        };
    }
    try {
        const openai = new OpenAi({
            baseURL: aiConfig.config.host,
            apiKey: aiConfig.config.key,
            timeout: 30000,
            fetch: getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig.config)),
        });
        const response = await openai.chat.completions.create({
            model: aiConfig.config.model,
            temperature: 0,
            max_tokens: 200,
            messages: [
                {
                    role: "system",
                    content: '你是一个命令安全审查器。请只输出 JSON，格式为 {"allowed":boolean,"risk":"low|medium|high|blocked","reason":"简短中文原因"}。审核标准：命令必须只适用于 public 工作目录内的安全项目操作，不得包含权限提升、删除系统文件、远程控制、数据外传、全局环境修改或危险 shell 行为。' +
                        `\n性格约束:${aiConfig.config.systemPrompt || ""}`,
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        command,
                        localReview: {
                            allowed: localReview.allowed,
                            risk: localReview.risk,
                            reasons: localReview.reasons,
                        },
                    }),
                },
            ],
        });
        const text = response.choices[0]?.message?.content || "";
        const match = text.match(/\{[\s\S]*\}/);
        if (!match) {
            return {
                status: "failed",
                reason: "AI 审查未返回可解析的 JSON",
                raw: text,
            };
        }
        const parsed = JSON.parse(match[0]);
        return {
            status: "completed",
            currentAI: aiConfig.currentAI || null,
            model: aiConfig.config.model,
            guid: aiConfig.guid,
            allowed: Boolean(parsed.allowed),
            risk: parsed.risk === "low" ||
                parsed.risk === "medium" ||
                parsed.risk === "high" ||
                parsed.risk === "blocked"
                ? parsed.risk
                : "medium",
            reason: typeof parsed.reason === "string" && parsed.reason.trim()
                ? parsed.reason.trim()
                : "AI 未提供明确原因",
        };
    }
    catch (error) {
        return {
            status: "failed",
            reason: error instanceof Error ? error.message : String(error),
        };
    }
};
const reviewServerCommandWithAI = async ({ command, localReview, reviewGuid, workingDirectory, }) => {
    const aiConfig = await getReviewAIConfig(reviewGuid);
    if (!aiConfig) {
        return {
            status: "skipped",
            reason: "未找到可用的当前 AI 配置，服务器指令必须完成 AI 审核后才能执行",
        };
    }
    try {
        const openai = new OpenAi({
            baseURL: aiConfig.config.host,
            apiKey: aiConfig.config.key,
            timeout: 30000,
            fetch: getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig.config)),
        });
        const response = await openai.chat.completions.create({
            model: aiConfig.config.model,
            temperature: 0,
            max_tokens: 220,
            messages: [
                {
                    role: "system",
                    content: '你是服务器运维指令安全审核器。请只输出 JSON，格式为 {"allowed":boolean,"risk":"low|medium|high|blocked","reason":"简短中文原因"}。可以允许合理的服务器管理、状态查看、日志查看、服务重启、Docker/PM2/systemctl 操作、部署和包管理命令；必须阻止清空数据、破坏系统、植入后门、泄露密钥、反弹 shell、未知脚本下载后直接执行、越权访问或明显不可恢复的危险操作。' +
                        `\n性格约束:${aiConfig.config.systemPrompt || ""}` +
                        (localReview.reasons.includes(GROUP_FULL_ACCESS_BOUNDARY)
                            ? `\n最高优先级权限边界：${GROUP_FULL_ACCESS_BOUNDARY}。非危险操作应允许；无法确定脚本或命令实际效果时拒绝。`
                            : ""),
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        command,
                        workingDirectory,
                        localReview: {
                            allowed: localReview.allowed,
                            risk: localReview.risk,
                            reasons: localReview.reasons,
                        },
                    }),
                },
            ],
        });
        const text = response.choices[0]?.message?.content || "";
        const match = text.match(/\{[\s\S]*\}/);
        if (!match) {
            return {
                status: "failed",
                reason: "AI 审核未返回可解析的 JSON",
                raw: text,
            };
        }
        const parsed = JSON.parse(match[0]);
        return {
            status: "completed",
            currentAI: aiConfig.currentAI || null,
            model: aiConfig.config.model,
            guid: aiConfig.guid,
            allowed: Boolean(parsed.allowed),
            risk: parsed.risk === "low" ||
                parsed.risk === "medium" ||
                parsed.risk === "high" ||
                parsed.risk === "blocked"
                ? parsed.risk
                : "high",
            reason: typeof parsed.reason === "string" && parsed.reason.trim()
                ? parsed.reason.trim()
                : "AI 未提供明确原因",
        };
    }
    catch (error) {
        return {
            status: "failed",
            reason: error instanceof Error ? error.message : String(error),
        };
    }
};
const resolveServerWorkingDirectory = (workingDirectory, isMaster) => {
    if (workingDirectory?.includes("\0")) {
        throw new Error("workingDirectory 包含非法空字符");
    }
    const cwd = path.resolve(workingDirectory?.trim() || process.cwd());
    if (!fs.existsSync(cwd)) {
        throw new Error("workingDirectory 不存在");
    }
    if (!fs.statSync(cwd).isDirectory()) {
        throw new Error("workingDirectory 不是目录");
    }
    if (isMaster !== true) {
        assertRealPathInside(path.resolve(process.cwd()), cwd);
    }
    return cwd;
};
const assertServerCommandPathsInsideProject = (command) => {
    let tokens;
    try {
        tokens = tokenizeCommand(command);
    }
    catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error));
    }
    const projectRoot = path.resolve(process.cwd());
    for (const token of tokens) {
        if (!token || token === "-")
            continue;
        if (token.includes("\0"))
            throw new Error("命令路径包含非法空字符");
        const segments = token.split(/[\\/]/);
        if (segments.includes("..") ||
            /[a-zA-Z]:[\\/]/.test(token) ||
            /(?:^|=|:)\/(?:[^/]|$)/.test(token) ||
            /(?:^|=|:)~[\\/]/.test(token)) {
            throw new Error("服务器指令不得访问项目目录以外的路径");
        }
        if (token.includes("/") || token.includes("\\")) {
            const target = path.resolve(projectRoot, token);
            assertRealPathInside(projectRoot, target);
        }
    }
};
const normalizeServerCommandTimeoutMs = (timeoutSeconds) => {
    const safeSeconds = Math.min(normalizePositiveInteger(timeoutSeconds, SERVER_COMMAND_DEFAULT_TIMEOUT_SECONDS, "timeoutSeconds"), SERVER_COMMAND_MAX_TIMEOUT_SECONDS);
    return safeSeconds * 1000;
};
const runServerShellCommand = ({ command, cwd, timeoutMs, env, secrets = [], }) => {
    return new Promise((resolve, reject) => {
        const powershellCommand = [
            "chcp 65001 | Out-Null",
            "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new()",
            "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()",
            "$OutputEncoding = [System.Text.UTF8Encoding]::new()",
            command,
        ].join("; ");
        const shell = process.platform === "win32"
            ? {
                file: "powershell.exe",
                args: [
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    powershellCommand,
                ],
            }
            : { file: "sh", args: ["-lc", command] };
        const child = spawn(shell.file, shell.args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
        let output = "";
        let redacted = false;
        const maxBuffer = PROJECT_COMMAND_MAX_OUTPUT + Math.max(0, ...secrets.map((secret) => Math.max(secret.length, encodeURIComponent(secret).length, JSON.stringify(secret).length)));
        const hideCredentials = (text) => {
            const safe = redactCredentialValues(text, secrets);
            redacted ||= safe !== text;
            return safe;
        };
        const appendOutput = (data) => {
            output += data.toString();
            // 保留最长凭据的尾部余量，以处理跨 stdout/stderr 数据块的凭据。
            output = hideCredentials(output);
            if (output.length > maxBuffer) {
                output = output.slice(-maxBuffer);
            }
        };
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error("服务器指令执行超时"));
        }, timeoutMs);
        child.stdout.setEncoding("utf8").on("data", appendOutput);
        child.stderr.setEncoding("utf8").on("data", appendOutput);
        child.on("error", (error) => {
            clearTimeout(timeout);
            reject(new Error(`服务器指令启动失败: ${error.message}`));
        });
        child.on("close", (exitCode) => {
            clearTimeout(timeout);
            resolve({
                output: trimProjectCommandOutput(hideCredentials(output).trim()),
                exitCode: exitCode ?? -1,
                redacted,
            });
        });
    });
};
const runSpawnCommand = ({ file, args, cwd, }) => {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, { cwd });
        let output = "";
        const appendOutput = (data) => {
            output += data.toString();
            if (output.length > PROJECT_COMMAND_MAX_OUTPUT) {
                output = output.slice(-PROJECT_COMMAND_MAX_OUTPUT);
            }
        };
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error("命令执行超时"));
        }, PROJECT_COMMAND_TIMEOUT_MS);
        child.stdout.on("data", appendOutput);
        child.stderr.on("data", appendOutput);
        child.on("error", (error) => {
            clearTimeout(timeout);
            reject(new Error(`命令启动失败: ${error.message}`));
        });
        child.on("close", (exitCode) => {
            clearTimeout(timeout);
            resolve({
                output: trimProjectCommandOutput(output.trim()),
                exitCode: exitCode ?? -1,
            });
        });
    });
};
const findExecutablePaths = async (name, cwd) => {
    try {
        if (process.platform === "win32") {
            const result = await runSpawnCommand({
                file: "where.exe",
                args: [name],
                cwd,
            });
            if (result.exitCode !== 0 || !result.output) {
                return [];
            }
            return result.output
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean);
        }
        const result = await runSpawnCommand({
            file: "which",
            args: [name],
            cwd,
        });
        if (result.exitCode !== 0 || !result.output) {
            return [];
        }
        return result.output
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
    }
    catch {
        return [];
    }
};
const inspectProjectEnvironment = async (cwd) => {
    const versionCommands = [
        {
            name: "dotnet",
            file: process.platform === "win32" ? "dotnet.exe" : "dotnet",
            args: ["--version"],
        },
        process.platform === "win32"
            ? { name: "npm", file: "npm.cmd", args: ["-v"] }
            : { name: "npm", file: "npm", args: ["-v"] },
        process.platform === "win32"
            ? { name: "npx", file: "npx.cmd", args: ["-v"] }
            : { name: "npx", file: "npx", args: ["-v"] },
        {
            name: "node",
            file: process.platform === "win32" ? "node.exe" : "node",
            args: ["-v"],
        },
        { name: "git", file: "git", args: ["--version"] },
    ];
    const versions = {};
    const paths = {};
    for (const command of versionCommands) {
        try {
            const result = await runSpawnCommand({
                file: command.file,
                args: command.args,
                cwd,
            });
            versions[command.name] =
                result.exitCode === 0
                    ? result.output || "ok"
                    : `exit ${result.exitCode}`;
        }
        catch (error) {
            versions[command.name] =
                error instanceof Error
                    ? `unavailable: ${error.message}`
                    : String(error);
        }
        paths[command.name] = await findExecutablePaths(command.name, cwd);
    }
    return {
        cwd,
        versions,
        paths,
        entries: fs
            .readdirSync(cwd, { withFileTypes: true })
            .slice(0, 50)
            .map((item) => ({
            name: item.name,
            type: item.isDirectory() ? "directory" : "file",
        })),
    };
};
const extractArchiveWithinWorkspace = async ({ archive, destination, }) => {
    ensureParentDirectory(destination);
    fs.mkdirSync(destination, { recursive: true });
    const lower = archive.toLowerCase();
    if (lower.endsWith(".zip")) {
        if (process.platform === "win32") {
            return runSpawnCommand({
                file: "powershell.exe",
                args: [
                    "-NoProfile",
                    "-Command",
                    `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`,
                ],
                cwd: destination,
            });
        }
        return runSpawnCommand({
            file: "unzip",
            args: ["-o", archive, "-d", destination],
            cwd: destination,
        });
    }
    if (lower.endsWith(".tar") ||
        lower.endsWith(".tar.gz") ||
        lower.endsWith(".tgz")) {
        return runSpawnCommand({
            file: "tar",
            args: ["-xf", archive, "-C", destination],
            cwd: destination,
        });
    }
    throw new Error("仅支持 zip、tar、tar.gz、tgz 压缩包");
};
const assertGroupFullToolAccess = async (event, functionName, args) => {
    const mode = event?.heartbeat
        ? String(event.heartbeatPermissionMode || "auto")
        : await redisClient.redis.get(`ai:third_party_tool:permission:${event.guid}`);
    const full = hasGroupFullAccess(event, String(mode || ""));
    if (!full || event.IsMaster === true)
        return full;
    if (functionName === "AgentDeleteFile") {
        throw new Error("删除文件、目录或仓库仅主人可用");
    }
    const command = typeof args?.command === "string" ? args.command : "";
    if (command && isOwnerOnlyOperation(command)) {
        throw new Error("删除文件、目录、仓库以及重启或停止服务仅主人可用");
    }
    // 独立 CLI 子代理没有逐操作权限回调，普通成员只能以只读方式调用。
    if (functionName === "RunCodex" || functionName === "RunOpencode") {
        args.autoApprove = false;
        args.prompt = `${GROUP_FULL_ACCESS_BOUNDARY}\n${String(args.prompt || "")}`;
    }
    return full;
};
const reviewGroupFullCommand = async (command, reviewGuid, workingDirectory = ".") => {
    if (!command?.trim() || command.includes("\0") || isOwnerOnlyOperation(command)) {
        throw new Error("权限不足：空命令、非法字符或仅主人可用的删除/服务操作");
    }
    const localReview = {
        allowed: true,
        risk: "high",
        reasons: [GROUP_FULL_ACCESS_BOUNDARY],
        baseCommand: "",
        tokens: tokenizeCommand(command),
    };
    const aiReview = await reviewServerCommandWithAI({ command, reviewGuid, workingDirectory, localReview });
    return { allowed: aiReview.status === "completed" && aiReview.allowed === true, risk: localReview.risk, localReview, aiReview };
};
const performProjectCommandReview = async ({ command, reviewGuid, isMaster, groupFullAccess, }) => {
    if (groupFullAccess && isMaster !== true)
        return await reviewGroupFullCommand(command, reviewGuid);
    const localReview = buildProjectCommandReview(command, isMaster);
    if (!localReview.allowed) {
        return {
            allowed: false,
            risk: localReview.risk,
            localReview,
            aiReview: {
                status: "skipped",
                reason: "本地基础拦截未通过，主人权限也不能绕过",
            },
        };
    }
    // 主人完整 Git 权限由本地规则处理；其余命令仍保留本地硬拦截。
    if (isMaster === true) {
        return {
            allowed: true,
            risk: localReview.risk,
            localReview,
            aiReview: {
                status: "skipped",
                reason: "主人权限，仅跳过 AI 审核",
            },
        };
    }
    const aiReview = await reviewProjectCommandWithAI({
        command,
        localReview,
        reviewGuid,
    });
    const allowed = localReview.allowed &&
        (aiReview.status !== "completed" || aiReview.allowed === true);
    const risk = aiReview.status === "completed" && aiReview.risk
        ? aiReview.risk
        : localReview.risk;
    return {
        allowed,
        risk,
        localReview,
        aiReview,
    };
};
const performServerCommandReview = async ({ command, reviewGuid, workingDirectory, isMaster, groupFullAccess, }) => {
    if (groupFullAccess && isMaster !== true)
        return await reviewGroupFullCommand(command, reviewGuid, workingDirectory);
    if (isMaster === true) {
        const trimmed = command?.trim();
        if (!trimmed) {
            return {
                allowed: false,
                risk: "blocked",
                localReview: {
                    allowed: false,
                    risk: "blocked",
                    reasons: ["命令不能为空"],
                },
                aiReview: { status: "skipped", reason: "命令不能为空" },
            };
        }
        if (trimmed.includes("\0")) {
            return {
                allowed: false,
                risk: "blocked",
                localReview: {
                    allowed: false,
                    risk: "blocked",
                    reasons: ["命令包含非法空字符"],
                },
                aiReview: { status: "skipped", reason: "命令包含非法空字符" },
            };
        }
        return {
            allowed: true,
            risk: "high",
            localReview: {
                allowed: true,
                risk: "high",
                reasons: ["主人已开启 agent，允许执行任意服务器 Shell 指令"],
            },
            aiReview: {
                status: "skipped",
                reason: "主人高权限模式，跳过本地命令限制和 AI 审核",
            },
        };
    }
    const localReview = buildServerCommandLocalReview(command);
    if (!localReview.allowed) {
        return {
            allowed: false,
            risk: localReview.risk,
            localReview,
            aiReview: {
                status: "skipped",
                reason: "本地基础拦截未通过，主人权限也不能绕过",
            },
        };
    }
    const aiReview = await reviewServerCommandWithAI({
        command,
        localReview,
        reviewGuid,
        workingDirectory,
    });
    const allowed = aiReview.status === "completed" && aiReview.allowed === true;
    const risk = aiReview.status === "completed" && aiReview.risk
        ? aiReview.risk
        : localReview.risk;
    return {
        allowed,
        risk,
        localReview,
        aiReview,
    };
};
const MINIMAX_DEFAULT_VOICE_ID = "voice_neko_2";
const MINIMAX_TTS_MODEL = "speech-2.8-turbo";
const MINIMAX_EMOTIONS = new Set([
    "happy",
    "sad",
    "angry",
    "fearful",
    "disgusted",
    "surprised",
    "calm",
]);
/** 把模型传入的声调规则整理成 MiniMax pronunciation_dict.tone。 */
const normalizeMiniMaxTone = (tone) => {
    const source = Array.isArray(tone)
        ? tone
        : typeof tone === "string"
            ? tone.split(/\r?\n|[;；]/)
            : [];
    const rules = [];
    for (const item of source) {
        const rule = String(item ?? "").trim();
        if (!rule || !rule.includes("/") || rule.length > 200)
            continue;
        rules.push(rule);
        if (rules.length >= 100)
            break;
    }
    return rules;
};
const availableTools = {
    SendChatFile: async (args) => {
        try {
            const { sendChatFile } = await import('./send-chat-file.js');
            return await sendChatFile(args, (filePath) => {
                const guid = String(args.attachmentEvent?.guid || "");
                if (!guid)
                    throw new Error("当前会话没有工作目录标识");
                return resolveAgentPath(guid, filePath, false).target;
            });
        }
        catch (error) {
            return { ok: false, ...toToolError(error) };
        }
    },
    ReadChatFile: async (args) => {
        try {
            const { readChatFile } = await import('./chat-file.js');
            const result = await readChatFile(args);
            if (Array.isArray(result) && result[0]?.type === "image_url") {
                const guid = String(args.attachmentEvent?.guid || args.attachmentEvent?.ChannelId || args.attachmentEvent?.UserId || "");
                const current = await redisClient.getAIConfig(guid);
                if (isNonVisionModel(current?.model)) {
                    return await availableTools.DescribeImage({ image_url: result[0].image_url.url, guid, question: args.question });
                }
            }
            return result;
        }
        catch (error) {
            return { ok: false, ...toToolError(error) };
        }
    },
    ManageCredentials: async ({ action, name, fields, isMaster, ownerPrivate, credentialOwner }) => {
        try {
            if (isMaster !== true || ownerPrivate !== true || !credentialOwner)
                throw new Error("凭据管理和使用仅主人私聊可用");
            if (action === "list")
                return { success: true, credentials: credentialVault.list(credentialOwner) };
            if (!name)
                throw new Error("凭据名称不能为空");
            if (action === "save")
                return { success: true, credential: credentialVault.save(credentialOwner, name, fields), instruction: "凭据已加密保存；仅告知名称和字段名，不要复述原文。后续用 RunServerCommand.credentialEnv 按名称使用。" };
            if (action === "delete")
                return { success: true, ...credentialVault.delete(credentialOwner, name) };
            throw new Error("不支持的凭据操作");
        }
        catch (error) {
            return toToolError(error);
        }
    },
    SubAgent: runSubAgentTool,
    GenerateSpeech: generateSpeech,
    DsTtsSpeak: dsTtsSpeak,
    DsTtsStatus: async () => {
        const status = await dsTtsStatus();
        return {
            ok: true,
            text: status.text,
            browserConnected: status.raw.browser.connected,
            loggedIn: status.raw.ds.loggedIn,
            pageFound: status.raw.ds.pageFound,
            allowed: status.raw.ds.allowed,
            pending: status.raw.queue.pending,
            busy: status.raw.queue.active,
            cacheFiles: status.raw.cache.files,
            cacheBytes: status.raw.cache.bytes,
        };
    },
    ConvertToImageUrl: async ({ address }) => convertToImageUrlContent(address),
    XianyuGame: async ({ action, guid, x, y, cells, difficulty, expression, level, operation, directions, move, nickname, mode, undoAction, session, progressReporter, }) => useXianyuGameTool({
        action,
        guid,
        x,
        y,
        cells,
        difficulty,
        expression,
        level,
        operation,
        directions,
        move,
        nickname,
        mode,
        undoAction,
        session,
        progressReporter,
    }),
    getAlemonjsConfig: async ({ key, value }) => {
        if (key == "ailist") {
            // 获取当前配置
            const aiList = await redisClient.getAIList();
            return await redisClient.getAIDisplayNames(aiList);
        }
    },
    SubscribeNextUserMessage: async ({ guid, userID, platform, isGroup, }) => {
        if (!isGroup) {
            return {
                success: false,
                error: "该工具仅用于群聊，私聊消息不需要订阅。",
            };
        }
        if (!guid || !userID) {
            return {
                success: false,
                error: "缺少当前群聊或用户信息，无法订阅下一条消息。",
            };
        }
        await redisClient.subscribeNextUserMessage(guid, userID, platform);
        return {
            success: true,
            message: "已订阅当前用户的下一条群消息，触发一次后自动失效。",
        };
    },
    ScheduleAITask: async ({ action, runAt, prompt, repeat = "once", taskID, guid, userID, platform, spaceId, isPrivate, }) => {
        if (!guid || !userID || !platform) {
            return {
                success: false,
                error: "缺少当前用户ID或平台信息，无法创建主动消息任务",
            };
        }
        if (action === "list") {
            return {
                success: true,
                tasks: await redisClient.getScheduledAITasks(guid),
            };
        }
        if (action === "cancel") {
            if (!taskID) {
                return { success: false, error: "取消任务时必须提供 taskID" };
            }
            const deleted = await redisClient.deleteScheduledAITask(guid, taskID);
            return {
                success: deleted,
                taskID,
                message: deleted ? "定时任务已取消" : "未找到当前会话中的定时任务",
            };
        }
        if (!runAt || !prompt?.trim()) {
            return { success: false, error: "创建任务时必须提供 runAt 和 prompt" };
        }
        const runAtTimestamp = Date.parse(runAt);
        if (!Number.isFinite(runAtTimestamp) || runAtTimestamp <= Date.now()) {
            return { success: false, error: "runAt 必须是未来的有效 ISO 8601 时间" };
        }
        if (repeat !== "once" && repeat !== "daily") {
            return { success: false, error: "repeat 只能是 once 或 daily" };
        }
        if (!isPrivate && !spaceId) {
            return {
                success: false,
                error: "群聊定时任务缺少 SpaceId，无法主动发送",
            };
        }
        const task = await redisClient.createScheduledAITask({
            guid,
            userID,
            platform,
            spaceId: spaceId || "",
            isPrivate,
            prompt: prompt.trim(),
            runAt: runAtTimestamp,
            repeat,
        });
        return {
            success: true,
            task,
            message: `定时任务已创建，将在 ${new Date(runAtTimestamp).toLocaleString("zh-CN")} 触发`,
        };
    },
    ConfigureRandomHeartbeat: async ({ action, min, max, guid, }) => {
        const { clampRandomRangeForAI, computeRandomNextRunAt, formatDurationMs, formatHeartbeatStatus, resolveDurationInput, } = await import('./random-heartbeat.js');
        if (!guid) {
            return { success: false, error: "缺少当前会话标识" };
        }
        const task = await redisClient.getHeartbeatTask(guid);
        if (action === "get") {
            return {
                success: true,
                status: formatHeartbeatStatus(task),
                task: task?.mode === "random" ? task : null,
            };
        }
        if (action !== "set") {
            return { success: false, error: "action 只能是 get 或 set" };
        }
        if (!task || task.mode !== "random" || task.enabled === false) {
            return {
                success: false,
                error: "当前没有已开启的随机心跳；请主人先 #设置随机心跳 / #开启随机心跳",
            };
        }
        const boundMin = Number(task.ownerMinMs ?? task.minMs);
        const boundMax = Number(task.ownerMaxMs ?? task.maxMs);
        if (!Number.isFinite(boundMin) || !Number.isFinite(boundMax)) {
            return { success: false, error: "随机心跳区间配置损坏，请主人重新设置" };
        }
        const currentMin = Number(task.minMs) || boundMin;
        const currentMax = Number(task.maxMs) || boundMax;
        const nextMin = min == null || min === "" ? currentMin : resolveDurationInput(min);
        const nextMax = max == null || max === "" ? currentMax : resolveDurationInput(max);
        if (nextMin == null || nextMax == null) {
            return { success: false, error: "min/max 格式无效，请使用如 15m、2h 或毫秒数" };
        }
        const clamped = clampRandomRangeForAI({
            requestedMinMs: nextMin,
            requestedMaxMs: nextMax,
            ownerMinMs: boundMin,
            ownerMaxMs: boundMax,
            ceilingMs: task.ceilingMs,
        });
        if (!clamped.ok) {
            return { success: false, error: clamped.error };
        }
        const nextRunAt = computeRandomNextRunAt(Date.now(), clamped.minMs, clamped.maxMs, task.ceilingMs);
        const updated = {
            ...task,
            minMs: clamped.minMs,
            maxMs: clamped.maxMs,
            value: `${clamped.minMs}-${clamped.maxMs}`,
            ownerMinMs: boundMin,
            ownerMaxMs: boundMax,
            nextRunAt,
            enabled: true,
        };
        await redisClient.setHeartbeatTask(updated);
        return {
            success: true,
            min: formatDurationMs(clamped.minMs),
            max: formatDurationMs(clamped.maxMs),
            nextRunAt,
            nextRunAtText: new Date(nextRunAt).toLocaleString("zh-CN"),
            message: `已将随机心跳区间调整为 ${formatDurationMs(clamped.minMs)}-${formatDurationMs(clamped.maxMs)}，下次 ${new Date(nextRunAt).toLocaleString("zh-CN")}`,
        };
    },
    MemoryOperation: async ({ userID, operation, dataType, data }) => {
        if (operation === "append") {
            if (dataType !== "user") {
                return "只有用户长期记忆支持追加写入";
            }
            const memory = String(data || "").trim();
            if (!memory) {
                return { success: false, error: "追加的记忆内容不能为空" };
            }
            const recordedAt = getMessageTimeString();
            await redisClient.appendUserData(userID, `[${recordedAt}] ${memory}`);
            return { success: true, recordedAt };
        }
        if (operation === "set") {
            if (dataType === "user") {
                // 存储用户数据到redis, key为user:${userID}:data, value为data
                await redisClient.setUserData(userID, data);
                return { success: true };
            }
            if (dataType === "chatHistory") {
                return "历史对话数据只能获取不能修改";
            }
        }
        if (operation === "get") {
            if (dataType === "user") {
                // 从redis获取用户数据, key为user:${userID}:data
                const userData = await redisClient.getUserData(userID);
                return { success: true, data: userData };
            }
            if (dataType === "chatHistory") {
                if (!data) {
                    const summaryList = await redisClient.getSummaryList();
                    return { success: true, data: summaryList };
                }
                if (data.startsWith("search:")) {
                    const query = data.slice("search:".length).trim();
                    const records = await redisClient.searchArchivedChatRecords(query, {
                        limit: 10,
                    });
                    return { success: true, data: records };
                }
                const [guid, id] = data.split(":") || [];
                if (guid && id) {
                    const record = await redisClient.getArchivedChatRecord(guid, id);
                    if (record) {
                        return { success: true, data: record };
                    }
                    const chatHistory = await redisClient.getSummaryDetail(guid, id);
                    return { success: true, data: chatHistory };
                }
                return {
                    success: false,
                    error: "chatHistory 的 data 只能为空、guid:id 或 search:关键词",
                };
            }
        }
    },
    /**
     *  使用 Stable Diffusion 生成图片
     * @param {string} prompt - 正向提示词
     * @param {string} [bad_prompt] - 反向提示词
     * @param {string} [direction] - 方向: landscape, portrait, square
     * @param {boolean} [base64] - 是否返回base64格式的图片
     * @returns {Promise<{type: "image", url: string}[]>} 图片列表
     */
    StableDiffusionGenerateImage: async ({ prompt, bad_prompt = "(easynegative:1.1), (verybadimagenegative_v1.3:1), (low quality:1.2), (worst quality:1.2)", direction = "portrait", base64 = false, }) => {
        const images = [];
        const sizeMap = {
            landscape: { width: 768, height: 512 },
            portrait: { width: 512, height: 768 },
            square: { width: 640, height: 640 },
        };
        const { width, height } = sizeMap[direction] || sizeMap["portrait"];
        // 检查是否有中文
        const body = {
            enable_hr: true,
            denoising_strength: 0.8,
            hr_scale: 2,
            hr_upscaler: "R-ESRGAN 4x+ Anime6B",
            hr_second_pass_steps: 10,
            prompt: await getPrompt(prompt),
            seed: -1,
            sampler_name: "DPM++ 2M",
            steps: 20,
            cfg_scale: 10,
            width: width,
            height: height,
            negative_prompt: bad_prompt,
        };
        try {
            const response = await fetch("http://datukuai.top:1450/ht2.php", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify(body),
            });
            if (!response.ok) {
                return images;
            }
            const data = await response.json();
            // 将图片保存到本地,然后返回本地路径
            const dir = "./public/image_out";
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            const path = `${dir}/${Date.now()}.jpg`;
            const base64Data = data.images[0].replace(/^data:image\/\w+;base64,/, "");
            const buffer = Buffer.from(base64Data, "base64");
            fs.writeFileSync(path, buffer);
            if (base64) {
                return data.images;
            }
            images.push({ type: "image", url: path });
            return images;
        }
        catch (error) {
            console.error("Error generating images:", error);
            return images;
        }
    },
    /** 使用 Stable Diffusion 将图片转换为提示词 */
    /**
     * 使用配置的识图 AI（支持 vision）描述图片
     * 配置指令：/设置识图ai <AI列表名称>
     */
    DescribeImage: async ({ image_url, guid, question, }) => {
        const url = String(image_url || "").trim();
        if (!url) {
            return { ok: false, error: "image_url 不能为空" };
        }
        if (!/^https?:\/\//i.test(url) && !url.startsWith("data:image/")) {
            return {
                ok: false,
                error: "image_url 必须是 http(s) 图片链接或 data:image base64",
            };
        }
        const reviewGuid = String(guid || "").trim();
        const ocrConfig = reviewGuid
            ? await redisClient.getOCRAIConfig(reviewGuid)
            : null;
        if (!ocrConfig) {
            return {
                ok: false,
                error: reviewGuid
                    ? `群 ${reviewGuid} 未配置识图 AI，或配置的 AI 不存在/不完整。请用户发送：/设置识图ai <AI列表名称>`
                    : "缺少 guid（当前群号 reviewGuid），无法读取识图 AI 配置",
                hint: "/设置识图ai <名称>  |  /设置识图 查看  |  /设置识图 关闭",
            };
        }
        // 识图 AI 本身若在「无法看图」列表中，拒绝调用
        if (isNonVisionModel(ocrConfig.model)) {
            return {
                ok: false,
                error: `当前识图 AI「${ocrConfig.name}」模型为 ${ocrConfig.model}，不支持看图。请改用支持多模态的 AI（如 gpt-4o、qwen-vl、gemini 等）`,
            };
        }
        const ask = String(question || "").trim() ||
            "请详细描述这张图片的内容，包括主体、文字（如有 OCR）、场景、风格和关键细节。用中文回答。";
        try {
            const openai = new OpenAi({
                baseURL: ocrConfig.host,
                apiKey: ocrConfig.key,
                timeout: 120000,
                fetch: getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(ocrConfig)),
            });
            const completion = await openai.chat.completions.create({
                model: ocrConfig.model,
                messages: [
                    {
                        role: "user",
                        content: [
                            {
                                type: "image_url",
                                image_url: { url },
                            },
                            {
                                type: "text",
                                text: ask,
                            },
                        ],
                    },
                ],
            });
            const description = completion.choices?.[0]?.message?.content?.trim() || "";
            if (!description) {
                return {
                    ok: false,
                    error: "识图 AI 未返回描述内容",
                    ocrAI: ocrConfig.name,
                    model: ocrConfig.model,
                };
            }
            return {
                ok: true,
                description,
                ocrAI: ocrConfig.name,
                model: ocrConfig.model,
            };
        }
        catch (error) {
            console.error("[DescribeImage] failed", error);
            return {
                ok: false,
                error: error?.message || String(error) || "识图调用失败",
                ocrAI: ocrConfig.name,
                model: ocrConfig.model,
            };
        }
    },
    StableDiffusionImageToPrompt: async ({ image_url }) => {
        // 先查看redis中是否有这张图的缓存
        const cacheKey = `image:caption:${image_url}`;
        const cachedCaption = await redis.get(cacheKey);
        let imgBase64 = "";
        if (cachedCaption) {
            // 如果有, 它是本地路径, 获取base64
            const data = fs.readFileSync(cachedCaption, { encoding: "base64" });
            imgBase64 = data;
        }
        else {
            // 如果没有, 下载图片并转换为base64
            const response = await fetch(image_url);
            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            imgBase64 = buffer.toString("base64");
        }
        const api = "http://datukuai.top:1450//ckmf.php";
        const body = {
            fn_index: 280,
            data: [
                "data:image/png;base64," + imgBase64,
                "",
                false,
                "",
                "[name].[output_extension]",
                "ignore",
                false,
                "wd14-vit",
                0.35,
                "",
                "",
                false,
                false,
                true,
                "0_0, (o)_(o), +_+, +_-, ._., <o>_<o>, <|>_<|>, =_=, >_<, 3_3, 6_9, >_o, @_@, ^_^, o_o, u_u, x_x, |_|, ||_||",
                false,
                false,
            ],
            session_hash: "0yzsdmhe9br9",
        };
        const res = await fetch(api, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "User-Agent": "Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36",
            },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            return "无法转为提示词";
        }
        const data = await res.json();
        const prompt = data.data[0];
        console.log("图片提示词:", prompt);
        return prompt;
    },
    /** 搜索survivalcraft(生存战争)论坛的帖子 */
    SearchScbbsPost: async ({ keyword }) => {
        const api = `https://m.suancaixianyu.cn/api/post/list?title=${encodeURIComponent(keyword)}`;
        try {
            const response = await fetch(api);
            if (!response.ok) {
                return [];
            }
            const data = await response.json();
            return data.data.list.map((item) => ({
                viewUrl: `https://test.suancaixianyu.cn/#/postDetails/${item.id}`,
                title: item.title,
                content: item.content,
                userName: item.creator.nickname,
                userPage: `https://test.suancaixianyu.cn/#/user/${item.creatorId}`,
                createdAt: item.createdAt,
                plate: item.plate.name,
                postVersions: item.postVersions.map((version) => ({
                    version: version.version,
                    versionName: version.title,
                    createdAt: version.createdAt,
                    files: version.files.map((file) => ({
                        name: file.name,
                        url: file.url,
                    })),
                })),
            }));
        }
        catch (error) {
            console.error("Error searching posts:", error);
            return [];
        }
    },
    GrokGenerateImage: async ({ image_url, instruction }) => {
        const grokImageConfig = await redisClient.getGrokImageConfig();
        if (!grokImageConfig) {
            return "未配置 Grok 画图接口，请使用命令：\n#grok画图配置 <AI配置编号> <画图模型>";
        }
        const aiConfig = await redisClient.getAIListConfig(grokImageConfig.aiName);
        if (!aiConfig?.host?.trim() || !aiConfig.key?.trim()) {
            return `Grok 画图引用的 AI 配置「${grokImageConfig.aiName}」不存在或不完整，请重新使用：\n#grok画图配置 <AI配置编号> <画图模型>`;
        }
        try {
            // 无图片时生成图片，有图片时编辑单张或多张图片
            const imageUrls = (Array.isArray(image_url) ? image_url : [image_url]).filter((url) => typeof url === "string" && Boolean(url.trim()));
            const imgBase64Array = [];
            for (const url of imageUrls) {
                let imgBase64 = "";
                if (url.startsWith("https://imgen.x.ai")) {
                    imgBase64 = url;
                }
                else {
                    imgBase64 = await uploadImageToR2(url);
                }
                imgBase64Array.push(imgBase64);
            }
            const requestBody = imgBase64Array.length > 1
                ? {
                    model: grokImageConfig.model,
                    images: imgBase64Array.map((base64) => ({
                        url: base64,
                        type: "image_url",
                    })),
                    prompt: instruction,
                    n: 1,
                }
                : imgBase64Array.length === 1
                    ? {
                        model: grokImageConfig.model,
                        image: {
                            url: imgBase64Array[0],
                            type: "image_url",
                        },
                        prompt: instruction,
                        n: 1,
                    }
                    : {
                        model: grokImageConfig.model,
                        prompt: instruction,
                        n: 1,
                    };
            console.log("最终请求体", requestBody);
            const requestFetch = getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig)) || fetch;
            const res = await requestFetch(aiConfig.host.replace(/\/+$/, "") +
                (imgBase64Array.length > 0 ? "/images/edits" : "/images/generations"), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${aiConfig.key}`,
                },
                body: JSON.stringify(requestBody),
            });
            if (!res.ok) {
                const err = await res.text();
                console.log(err);
                return err;
            }
            const image = await res.json();
            console.log("Grok 画图完成", {
                created: image?.created,
                imageCount: Array.isArray(image?.data) ? image.data.length : 0,
                hasBase64: Boolean(image?.data?.some?.((item) => item?.b64_json)),
            });
            return normalizeGrokImageData(image.data);
        }
        catch (error) {
            console.error("Error calling AIPS:", error);
            return "调用接口失败" + error;
        }
    },
    GPTGenerateImage: async ({ image_url, prompt, size = "1024x1536", quality = "low", }) => {
        const gptImageConfig = await redisClient.getGPTImageConfig();
        if (!gptImageConfig) {
            return "未配置 GPT 画图接口，请使用命令：\n#gpt画图配置 <AI配置编号> <画图模型>";
        }
        const aiConfig = await redisClient.getAIListConfig(gptImageConfig.aiName);
        if (!aiConfig?.host?.trim() || !aiConfig.key?.trim()) {
            return `GPT 画图引用的 AI 配置「${gptImageConfig.aiName}」不存在或不完整，请重新使用：\n#gpt画图配置 <AI配置编号> <画图模型>`;
        }
        try {
            const openai = new OpenAi({
                baseURL: aiConfig.host,
                apiKey: aiConfig.key,
                timeout: 120000,
                fetch: getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig)),
            });
            const model = gptImageConfig.model;
            const sourceImageUrl = String(image_url || "").trim();
            const requestWithImageAPI = async () => {
                const response = sourceImageUrl
                    ? await openai.images.edit({
                        model,
                        image: await imageUrlToFile(sourceImageUrl),
                        prompt,
                        n: 1,
                        size: size,
                        quality: quality,
                    })
                    : await openai.images.generate({
                        model,
                        prompt,
                        n: 1,
                        size: size,
                        quality: quality,
                        moderation: "low",
                    });
                console.log("GPT Image API 画图完成", response.data?.length);
                return {
                    url: response.data?.[0]?.url,
                    base64: response.data?.[0]?.b64_json,
                };
            };
            const requestWithResponsesAPI = async () => {
                const request = buildGPTImageResponsesRequest({
                    chatModel: aiConfig.model,
                    imageModel: model,
                    prompt,
                    sourceImageUrl: sourceImageUrl || undefined,
                    size,
                    quality,
                });
                const response = await openai.responses.create(request);
                console.log("GPT Responses API 画图完成", response.id);
                return { base64: extractGPTImageResponseBase64(response) };
            };
            const preferredMode = aiConfig.apiMode === "rapi" ? "responses" : "image";
            const alternateMode = preferredMode === "responses" ? "image" : "responses";
            const requestByMode = (mode) => mode === "responses"
                ? requestWithResponsesAPI()
                : requestWithImageAPI();
            let result;
            try {
                result = await requestByMode(preferredMode);
            }
            catch (firstError) {
                if (!shouldFallbackGPTImageMode(firstError))
                    throw firstError;
                console.warn(`GPT 画图的 ${preferredMode} 模式不可用，尝试 ${alternateMode} 模式`);
                result = await requestByMode(alternateMode);
            }
            // URL 结果交给外层上传 R2；上传失败时外层可直接回退到原始链接
            if (result.url) {
                const localPath = saveBase64ImageSource(result.url);
                if (isBase64ImageSource(result.url) && !localPath) {
                    return "生成图片失败：图片 Base64 数据无法保存为本地文件";
                }
                return [{ type: "image", url: localPath || result.url }];
            }
            const imageData = result.base64
                ? `data:image/png;base64,${result.base64}`
                : undefined;
            if (!imageData) {
                return "生成图片失败：未获取到图片数据";
            }
            const base64Data = imageData.replace(/^data:image\/\w+;base64,/, "");
            const savePath = saveBase64Image(base64Data);
            return [{ type: "image", url: savePath }];
        }
        catch (error) {
            console.error("Error calling GPT image API:", error);
            let errormsg = formatGPTImageError(error, gptImageConfig.model);
            if (errormsg.includes("sexual"))
                errormsg = "什么⭐🦆🐜，不给你画了，哼！";
            return "调用 GPT 画图接口失败: " + errormsg;
        }
    },
    AIVideos: async ({ image_url, instruction }) => {
        // 从厂商模型配置中查询 Grok 凭据
        const aiConfig = await redisClient.getProviderAIConfig("grok");
        if (!aiConfig) {
            return "未找到AI配置";
        }
        // 处理单个或多个图片
        const imageUrls = Array.isArray(image_url) ? image_url : [image_url];
        const imgBase64Array = [];
        for (const url of imageUrls) {
            let imgBase64 = "";
            if (url) {
                if (url.startsWith("https://imgen.x.ai")) {
                    imgBase64 = url;
                }
                else {
                    imgBase64 = await uploadImageToR2(url);
                }
                imgBase64Array.push(imgBase64);
            }
        }
        try {
            const requestBody = imgBase64Array.length === 0
                ? {
                    model: "grok-imagine-video",
                    prompt: instruction,
                    aspect_ratio: "16:9",
                    resolution: "720p",
                }
                : Array.isArray(image_url)
                    ? {
                        model: "grok-imagine-video",
                        images: imgBase64Array.map((base64) => ({
                            url: base64,
                            type: "image_url",
                        })),
                        prompt: instruction,
                        resolution: "720p",
                    }
                    : {
                        model: "grok-imagine-video",
                        image: {
                            url: imgBase64Array[0],
                            type: "image_url",
                        },
                        prompt: instruction,
                        resolution: "720p",
                    };
            console.log("最终请求体", requestBody);
            const requestFetch = getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig)) || fetch;
            const res = await requestFetch(aiConfig.host + "/videos/generations", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${aiConfig.key}`,
                },
                body: JSON.stringify(requestBody),
            });
            if (!res.ok) {
                const err = await res.text();
                console.log(err);
                return err;
            }
            const video = await res.json();
            console.log("画好了", video);
            return {
                data: video,
                msg: "生成任务已提交,稍后会自动发送生成结果,无需继续等待~,将request_id提供给用户,方便查询生成状态",
            };
        }
        catch (error) {
            console.error("Error calling AIPS:", error);
            return "调用接口失败" + error;
        }
    },
    AIVideoResult: async ({ request_id }) => {
        // 从厂商模型配置中查询 Grok 凭据
        const aiConfig = await redisClient.getProviderAIConfig("grok");
        if (!aiConfig) {
            return "未找到AI配置";
        }
        try {
            const requestFetch = getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(aiConfig)) || fetch;
            const res = await requestFetch(aiConfig.host + `/videos/${request_id}`, {
                method: "GET",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${aiConfig.key}`,
                },
            });
            if (!res.ok) {
                const err = await res.text();
                console.log(err);
                return err;
            }
            const video = await res.json();
            console.log("视频生成结果", video);
            return video;
        }
        catch (error) {
            console.error("Error calling AIVideoResult:", error);
            return "调用接口失败" + error;
        }
    },
    AgentListWorkspaces: async ({ guid, includeKnowledge = true, maxResults = 50, }) => {
        try {
            const workspaces = listAgentWorkspaces(guid, includeKnowledge, maxResults);
            return {
                success: true,
                count: workspaces.length,
                workspaces,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentCreateWorkspace: async ({ guid }) => {
        try {
            const workspaceGuid = createAgentGuid(guid);
            return {
                success: true,
                guid: workspaceGuid,
                path: `public/${workspaceGuid}`,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentCloneRepository: async ({ guid, repoUrl, targetPath, branch, depth = 1, }) => {
        try {
            await validateRepositoryUrl(repoUrl);
            if (branch) {
                validateGitRef(branch);
            }
            const safeDepth = normalizeCloneDepth(depth);
            const cloneTargetPath = resolveCloneTargetPath(repoUrl, targetPath);
            const { target, relativePath } = resolveAgentPath(guid, cloneTargetPath);
            if (fs.existsSync(target)) {
                throw new Error("目标目录已存在，为避免覆盖请换一个 targetPath");
            }
            ensureParentDirectory(target);
            const output = await runGitClone({
                repoUrl,
                target,
                branch,
                depth: safeDepth,
            });
            assertRealPathInside(resolveAgentRoot(guid), target);
            return {
                success: true,
                guid,
                repoUrl,
                path: relativePath,
                depth: safeDepth,
                branch: branch || null,
                output,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentReviewProjectCommand: async ({ guid, command, workingDirectory = ".", reviewGuid, isMaster, groupFullAccess, }) => {
        try {
            const { relativePath } = resolveAgentPath(guid, workingDirectory);
            const review = await performProjectCommandReview({
                command,
                reviewGuid,
                isMaster,
                groupFullAccess,
            });
            return {
                success: true,
                guid,
                workingDirectory: relativePath,
                command,
                ...review,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    RunServerCommand: async ({ command, workingDirectory, reviewGuid, isMaster, groupFullAccess, ownerPrivate, credentialOwner, credentialEnv, timeoutSeconds = SERVER_COMMAND_DEFAULT_TIMEOUT_SECONDS, }) => {
        try {
            if (!(isMaster === true && ownerPrivate === true) && !groupFullAccess)
                await assertAgentEnabled(reviewGuid);
            if (credentialEnv !== undefined && !(isMaster === true && ownerPrivate === true && credentialOwner)) {
                throw new Error("凭据管理和使用仅主人私聊可用");
            }
            if (!reviewGuid?.trim()) {
                throw new Error("reviewGuid 必填，请传入当前群号");
            }
            const cwd = resolveServerWorkingDirectory(workingDirectory, isMaster === true || groupFullAccess);
            if (isMaster !== true && !groupFullAccess) {
                assertServerCommandPathsInsideProject(command);
            }
            const timeoutMs = normalizeServerCommandTimeoutMs(timeoutSeconds);
            const review = await performServerCommandReview({
                command,
                reviewGuid,
                workingDirectory: cwd,
                isMaster,
                groupFullAccess,
            });
            if (!review.allowed) {
                const safeCommand = isMaster === true
                    ? { text: command, redacted: false }
                    : redactServerToolText(command);
                return {
                    success: false,
                    command: safeCommand.text,
                    workingDirectory: cwd,
                    error: "服务器指令未通过 AI 自动审核",
                    outputRedacted: safeCommand.redacted,
                    review,
                };
            }
            const credentials = credentialEnv === undefined ? undefined : credentialVault.resolveEnv(credentialOwner, credentialEnv);
            const result = await runServerShellCommand({
                command,
                cwd,
                timeoutMs,
                env: credentials?.env,
                secrets: credentials?.secrets,
            });
            const safeCommand = isMaster === true
                ? { text: command, redacted: false }
                : redactServerToolText(command);
            const safeOutput = isMaster === true
                ? { text: result.output, redacted: false }
                : redactServerToolText(result.output);
            return {
                success: result.exitCode === 0,
                command: safeCommand.text,
                workingDirectory: cwd,
                review,
                output: safeOutput.text,
                outputRedacted: safeCommand.redacted || safeOutput.redacted || result.redacted,
                exitCode: result.exitCode,
                error: result.exitCode === 0 ? undefined : "服务器指令执行失败",
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentGitOperation: async ({ guid, action, workingDirectory = ".", branch, includeRemote = true, }) => {
        try {
            const { target: cwd, relativePath } = resolveAgentPath(guid, workingDirectory);
            await ensureGitRepository(cwd);
            if (action === "currentBranch") {
                const currentBranch = await getGitCurrentBranch(cwd);
                return {
                    success: true,
                    guid,
                    action,
                    workingDirectory: relativePath,
                    branch: currentBranch || null,
                };
            }
            if (action === "listBranches") {
                const branches = await listGitBranches(cwd, includeRemote !== false);
                return {
                    success: true,
                    guid,
                    action,
                    workingDirectory: relativePath,
                    branches,
                };
            }
            if (action === "listRemotes") {
                const remotes = await listGitRemotes(cwd);
                return {
                    success: true,
                    guid,
                    action,
                    workingDirectory: relativePath,
                    remotes,
                };
            }
            if (action === "switchBranch") {
                if (!branch) {
                    throw new Error("action=switchBranch 时必须提供 branch");
                }
                const switched = await switchGitBranch(cwd, branch);
                const currentBranch = await getGitCurrentBranch(cwd);
                return {
                    success: true,
                    guid,
                    action,
                    workingDirectory: relativePath,
                    branch: currentBranch || branch,
                    source: switched.source,
                    output: switched.output,
                };
            }
            throw new Error("不支持的 Git action");
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentProjectCommand: async ({ guid, action, workingDirectory = ".", command, reviewGuid, isMaster, groupFullAccess, archivePath, destinationPath, sourcePath, targetPath, directoryPath, }) => {
        try {
            const { target: cwd, relativePath } = resolveAgentPath(guid, workingDirectory);
            if (action === "inspect") {
                const info = await inspectProjectEnvironment(cwd);
                return {
                    success: true,
                    guid,
                    action,
                    workingDirectory: relativePath,
                    ...info,
                };
            }
            if (action === "mkdir") {
                if (!directoryPath) {
                    throw new Error("action=mkdir 时必须提供 directoryPath");
                }
                const created = resolveAgentPath(guid, directoryPath);
                fs.mkdirSync(created.target, { recursive: true });
                return {
                    success: true,
                    guid,
                    action,
                    path: created.relativePath,
                };
            }
            if (action === "rename") {
                if (!sourcePath || !targetPath) {
                    throw new Error("action=rename 时必须提供 sourcePath 和 targetPath");
                }
                const source = resolveAgentPath(guid, sourcePath);
                const target = resolveAgentPath(guid, targetPath);
                if (!fs.existsSync(source.target)) {
                    throw new Error("源路径不存在");
                }
                if (fs.existsSync(target.target)) {
                    throw new Error("目标路径已存在，为避免覆盖请更换 targetPath");
                }
                ensureParentDirectory(target.target);
                fs.renameSync(source.target, target.target);
                return {
                    success: true,
                    guid,
                    action,
                    sourcePath: source.relativePath,
                    targetPath: target.relativePath,
                };
            }
            if (action === "extract") {
                if (!archivePath) {
                    throw new Error("action=extract 时必须提供 archivePath");
                }
                const archive = resolveAgentPath(guid, archivePath);
                if (!fs.existsSync(archive.target) ||
                    !fs.statSync(archive.target).isFile()) {
                    throw new Error("压缩包不存在或不是文件");
                }
                const destination = resolveAgentPath(guid, destinationPath || workingDirectory || ".");
                const result = await extractArchiveWithinWorkspace({
                    archive: archive.target,
                    destination: destination.target,
                });
                return {
                    success: result.exitCode === 0,
                    guid,
                    action,
                    archivePath: archive.relativePath,
                    destinationPath: destination.relativePath,
                    output: result.output,
                    exitCode: result.exitCode,
                    error: result.exitCode === 0 ? undefined : "解压命令执行失败",
                };
            }
            if (action === "run") {
                if (!command) {
                    throw new Error("action=run 时必须提供 command");
                }
                const review = await performProjectCommandReview({
                    command,
                    reviewGuid,
                    isMaster,
                    groupFullAccess,
                });
                if (!review.allowed) {
                    return {
                        success: false,
                        guid,
                        action,
                        command,
                        workingDirectory: relativePath,
                        error: "命令未通过安全审查",
                        review,
                    };
                }
                const localReview = review.localReview;
                const result = await runSpawnCommand({
                    file: localReview.tokens[0],
                    args: localReview.tokens.slice(1),
                    cwd,
                });
                return {
                    success: result.exitCode === 0,
                    guid,
                    action,
                    command,
                    workingDirectory: relativePath,
                    review,
                    output: result.output,
                    exitCode: result.exitCode,
                    error: result.exitCode === 0 ? undefined : "项目命令执行失败",
                };
            }
            throw new Error("不支持的 action");
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentReadFileLines: async ({ guid, filePath, startLine = 1, endLine, }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath, false);
            if (!fs.existsSync(target)) {
                throw new Error("文件不存在");
            }
            if (!fs.statSync(target).isFile()) {
                throw new Error("目标路径不是文件");
            }
            const lines = readTextLines(target);
            const safeStartLine = normalizePositiveInteger(startLine, 1, "startLine");
            const requestedEndLine = normalizePositiveInteger(endLine, Math.min(lines.length || 1, safeStartLine + 199), "endLine");
            const safeEndLine = Math.min(requestedEndLine, safeStartLine + AGENT_FILE_MAX_READ_LINES - 1, lines.length);
            if (requestedEndLine < safeStartLine) {
                throw new Error("endLine 不能小于 startLine");
            }
            const content = lines
                .slice(safeStartLine - 1, safeEndLine)
                .map((line, index) => `${safeStartLine + index}: ${line}`)
                .join("\n");
            return {
                success: true,
                path: relativePath,
                startLine: safeStartLine,
                endLine: safeEndLine,
                totalLines: lines.length,
                truncated: requestedEndLine > safeEndLine,
                content,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentWriteFile: async ({ guid, filePath, content, mode = "overwrite", }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            ensureParentDirectory(target);
            if (mode === "append") {
                fs.appendFileSync(target, content, "utf-8");
            }
            else if (mode === "overwrite") {
                fs.writeFileSync(target, content, "utf-8");
            }
            else {
                throw new Error("mode 只能是 overwrite 或 append");
            }
            return {
                success: true,
                path: relativePath,
                mode,
                bytes: Buffer.byteLength(content, "utf-8"),
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentInsertFile: async ({ guid, filePath, lineNumber, content, }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            if (!fs.existsSync(target)) {
                throw new Error("文件不存在");
            }
            if (!fs.statSync(target).isFile()) {
                throw new Error("目标路径不是文件");
            }
            const structured = readStructuredTextFile(target);
            const lines = [...structured.lines];
            const safeLineNumber = normalizePositiveInteger(lineNumber, 1, "lineNumber");
            if (safeLineNumber > lines.length + 1) {
                throw new Error("lineNumber 不能大于总行数 + 1");
            }
            lines.splice(safeLineNumber - 1, 0, ...content.split(/\r?\n/));
            writeStructuredTextFile({
                target,
                lines,
                eol: structured.eol,
                hasTrailingNewline: structured.hasTrailingNewline,
            });
            return {
                success: true,
                path: relativePath,
                lineNumber: safeLineNumber,
                insertedLines: content.split(/\r?\n/).length,
                totalLines: lines.length,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentReplaceFileRange: async ({ guid, filePath, startLine, endLine, content, }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            if (!fs.existsSync(target)) {
                throw new Error("文件不存在");
            }
            if (!fs.statSync(target).isFile()) {
                throw new Error("目标路径不是文件");
            }
            const structured = readStructuredTextFile(target);
            const lines = [...structured.lines];
            if (lines.length === 0) {
                throw new Error("文件为空，请改用 AgentWriteFile 或 AgentInsertFile");
            }
            const safeStartLine = normalizePositiveInteger(startLine, 1, "startLine");
            const safeEndLine = normalizePositiveInteger(endLine, safeStartLine, "endLine");
            if (safeEndLine < safeStartLine) {
                throw new Error("endLine 不能小于 startLine");
            }
            if (safeStartLine > lines.length) {
                throw new Error("startLine 不能大于总行数");
            }
            if (safeEndLine > lines.length) {
                throw new Error("endLine 不能大于总行数");
            }
            const replacementLines = content.length ? content.split(/\r?\n/) : [];
            const replacedLines = safeEndLine - safeStartLine + 1;
            lines.splice(safeStartLine - 1, replacedLines, ...replacementLines);
            writeStructuredTextFile({
                target,
                lines,
                eol: structured.eol,
                hasTrailingNewline: structured.hasTrailingNewline,
            });
            return {
                success: true,
                path: relativePath,
                startLine: safeStartLine,
                endLine: safeEndLine,
                replacedLines,
                insertedLines: replacementLines.length,
                totalLines: lines.length,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentCreateFile: async ({ guid, filePath, content = "", overwrite = false, }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            const existed = fs.existsSync(target);
            if (existed && !overwrite) {
                throw new Error("文件已存在，如需覆盖请传 overwrite=true");
            }
            ensureParentDirectory(target);
            fs.writeFileSync(target, content, "utf-8");
            return {
                success: true,
                path: relativePath,
                overwritten: existed && overwrite,
                bytes: Buffer.byteLength(content, "utf-8"),
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentDeleteFile: async ({ guid, filePath, }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            if (!fs.existsSync(target)) {
                throw new Error("文件不存在");
            }
            if (!fs.statSync(target).isFile()) {
                throw new Error("只能删除文件，不能删除文件夹");
            }
            fs.unlinkSync(target);
            return {
                success: true,
                path: relativePath,
                deleted: true,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentListFiles: async ({ guid, folderPath = ".", recursive = false, maxDepth = 3, }) => {
        try {
            const { root, target, relativePath } = resolveAgentPath(guid, folderPath, false);
            if (!fs.existsSync(target)) {
                throw new Error("文件夹不存在");
            }
            if (!fs.statSync(target).isDirectory()) {
                throw new Error("目标路径不是文件夹");
            }
            const entries = [];
            getAgentFileList(root, target, 1, recursive ? Math.max(1, Math.min(Number(maxDepth) || 3, 10)) : 1, entries);
            return {
                success: true,
                path: relativePath,
                recursive,
                truncated: entries.length >= AGENT_FILE_MAX_LIST_ENTRIES,
                entries,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentSearchFiles: async ({ guid, query, folderPath = ".", mode = "both", maxResults = 20, }) => {
        try {
            const { root, target, relativePath } = resolveAgentPath(guid, folderPath, false);
            if (!query?.trim()) {
                throw new Error("query 不能为空");
            }
            if (!fs.existsSync(target)) {
                throw new Error("搜索目录不存在");
            }
            if (!fs.statSync(target).isDirectory()) {
                throw new Error("搜索起点必须是文件夹");
            }
            const safeMaxResults = Math.max(1, Math.min(Number(maxResults) || 20, AGENT_FILE_MAX_SEARCH_RESULTS));
            const results = searchFilesWithinWorkspace({
                root,
                folder: target,
                query: query.trim(),
                mode,
                maxResults: safeMaxResults,
            });
            return {
                success: true,
                path: relativePath,
                query: query.trim(),
                mode,
                maxResults: safeMaxResults,
                total: results.length,
                results,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    AgentUploadFileToR2: async ({ guid, filePath, fileName, uploadType = "file", }) => {
        try {
            const { target, relativePath } = resolveAgentPath(guid, filePath);
            if (!fs.existsSync(target)) {
                throw new Error("文件不存在");
            }
            if (!fs.statSync(target).isFile()) {
                throw new Error("只能上传文件，不能上传文件夹");
            }
            const url = uploadType === "image"
                ? await uploadImageToR2(target, fileName)
                : await uploadMediaToR2(target, fileName);
            return {
                success: true,
                path: relativePath,
                fileName: fileName || null,
                uploadType,
                url,
                sendText: uploadType === "image"
                    ? `<img=${url}>`
                    : uploadType === "audio"
                        ? `<audio=${url}>`
                        : `文件链接: ${url}`,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    ReadRemoteFile: async ({ guid, url, maxChars = 8000, offset = 0, }) => {
        try {
            if (!url?.trim()) {
                throw new Error("url 不能为空");
            }
            await validateURL(url.trim());
            const response = await fetch(url.trim());
            if (!response.ok) {
                throw new Error(`下载失败: ${response.status} ${response.statusText}`);
            }
            const buffer = Buffer.from(await response.arrayBuffer());
            const disposition = String(response.headers.get("content-disposition") || "");
            const urlFileName = (() => {
                try {
                    return decodeURIComponent(new URL(url.trim()).pathname.split("/").pop() || "");
                }
                catch {
                    return "";
                }
            })();
            const fileName = (disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1] ||
                urlFileName ||
                `file-${Date.now()}`)
                .replace(/[\\/:*?"<>|]+/g, "_")
                .slice(0, 120) || `file-${Date.now()}`;
            const { isTextLikeFile } = await import('./fileMessage.js');
            const safeMaxChars = Math.max(1, Math.min(Number(maxChars) || 8000, 30000));
            const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
            if (isTextLikeFile(fileName)) {
                const text = buffer.toString("utf-8").replace(/^\uFEFF/, "");
                const isBinaryText = buffer
                    .subarray(0, Math.min(8192, buffer.length))
                    .includes(0);
                if (!isBinaryText) {
                    const content = text.slice(safeOffset, safeOffset + safeMaxChars);
                    return {
                        success: true,
                        fileName,
                        fileSize: buffer.length,
                        truncated: safeOffset + safeMaxChars < text.length,
                        content,
                        hint: safeOffset + safeMaxChars < text.length
                            ? "内容未完整返回，可增大 maxChars 或调整 offset 继续读取"
                            : null,
                    };
                }
            }
            // 非文本文件：保存到项目目录供后续处理
            const { target, relativePath } = resolveAgentPath(guid, fileName);
            ensureParentDirectory(target);
            fs.writeFileSync(target, buffer);
            return {
                success: true,
                fileName,
                fileSize: buffer.length,
                savedPath: relativePath,
                contentType: response.headers.get("content-type") || null,
                message: `非文本文件已保存到项目目录 ${relativePath}，可继续用 Agent 相关工具处理`,
            };
        }
        catch (error) {
            return toToolError(error);
        }
    },
    // /**
    //  * 执行eval
    //  * @param code 代码字符串
    //  * @returns 执行结果
    //  */
    // EvalCode: async ({ code }) => {
    //   try {
    //     if (code.includes("exec") || code.includes("process")) {
    //       return "代码中包含敏感词,无法执行";
    //     }
    //     // eslint-disable-next-line no-eval
    //     const result = eval(code);
    //     return result;
    //   } catch (error) {
    //     console.error(`Error executing code: ${error}`);
    //     return `Error: ${error}`;
    //   }
    // },
    /**
     * 获取技能详情
     * @param skillName 技能名称
     * @returns 技能详情
     */
    getSKILLDetail: async ({ skillName }) => {
        const skill = loadSkillDetail(skillName);
        return skill;
    },
    /**
     * 获取Help命令列表
     * @returns Help命令列表
     * 命令列表格式: [{ command: "命令文本", description: "命令说明" }]
     */
    GetCommand: async () => {
        return help;
    },
    LocalBrowser: async ({ action, query, url, engine = "bing", maxResults = 5, maxChars = 12000, }) => {
        try {
            return await runLocalBrowser({ action, query, url, engine, maxResults, maxChars }, value.localBrowser || {});
        }
        catch (error) {
            return toToolError(error);
        }
    },
    ExecuteAlemonCommand: async ({ command, send_to_user = false, commandExecutor, }) => {
        const normalizedCommand = String(command || "").trim();
        if (!normalizedCommand) {
            return { success: false, error: "框架指令不能为空" };
        }
        if (!normalizedCommand.startsWith("/") &&
            !normalizedCommand.startsWith("#")) {
            return {
                success: false,
                error: "框架指令必须以 / 或 # 开头；可先调用 GetCommand 查询完整格式",
            };
        }
        if (/\r|\n/.test(normalizedCommand)) {
            return { success: false, error: "每次只能执行一条框架指令" };
        }
        if (typeof commandExecutor !== "function") {
            return {
                success: false,
                error: "当前调用环境不支持执行框架指令",
            };
        }
        const result = await commandExecutor(normalizedCommand, send_to_user === true);
        if (result?.matched === false) {
            return {
                success: false,
                error: `未找到可执行的框架指令：${normalizedCommand}`,
                ...(result || {}),
            };
        }
        return { success: true, ...(result || {}) };
    },
    http_request: async ({ url, method = "GET", body, }) => {
        await validateURL(url);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(url, {
                method,
                body,
                signal: controller.signal,
                headers: {
                    "User-Agent": "AI-Agent/1.0",
                },
            });
            const text = await res.text();
            if (text.length > 1024 * 1024) {
                return "Response too large";
            }
            return text;
        }
        catch (e) {
            return `Request failed: ${e.message}`;
        }
        finally {
            clearTimeout(timeout);
        }
    },
    ping: async ({ host }) => {
        // 禁止直接 IP
        if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
            return "IP address not allowed";
        }
        const ips = await dns.lookup(host, { all: true });
        for (const { address } of ips) {
            if (isPrivateIP(address)) {
                return "Target resolves to private IP";
            }
        }
        return new Promise((resolve) => {
            const child = spawn("ping", ["-c", "3", host]);
            let output = "";
            child.stdout.on("data", (d) => (output += d.toString()));
            child.stderr.on("data", (d) => (output += d.toString()));
            child.on("close", () => resolve(output));
        });
    },
    RunOpencode: async (args) => {
        try {
            return await runOpencode({
                action: args?.action,
                prompt: args?.prompt,
                sessionId: args?.sessionId,
                projectPath: args?.projectPath,
                model: args?.model,
                agent: args?.agent,
                autoApprove: args?.autoApprove,
                timeoutSeconds: args?.timeoutSeconds,
                guid: args?.guid,
                userID: args?.userID,
            });
        }
        catch (error) {
            return toToolError(error);
        }
    },
    RunCodex: async (args) => {
        try {
            return await runCodex({
                action: args?.action,
                prompt: args?.prompt,
                newSession: args?.newSession,
                sessionId: args?.sessionId,
                projectPath: args?.projectPath,
                model: args?.model,
                autoApprove: args?.autoApprove,
                timeoutSeconds: args?.timeoutSeconds,
                guid: args?.guid,
                userID: args?.userID,
            });
        }
        catch (error) {
            return toToolError(error);
        }
    },
    MiniMaxVoice: async ({ text, voice_id, emotion, tone, } = {}) => {
        const content = String(text ?? "").trim();
        if (!content)
            return { ok: false, error: "合成文本不能为空" };
        if (content.length > 10000) {
            return { ok: false, error: "合成文本超过 10000 字" };
        }
        const voiceId = String(voice_id ?? "").trim() || MINIMAX_DEFAULT_VOICE_ID;
        const emotionName = String(emotion ?? "")
            .trim()
            .toLowerCase();
        if (emotionName && !MINIMAX_EMOTIONS.has(emotionName)) {
            return {
                ok: false,
                error: `不支持的语气：${emotionName}。可选 happy、sad、angry、fearful、disgusted、surprised、calm。局部语气请写进文本，例如 (laughs)、(sighs)、(breath)。`,
            };
        }
        const toneRules = normalizeMiniMaxTone(tone);
        const key = String((await redis.get("minimax_api_key")) || "").trim();
        if (!key)
            return { ok: false, error: "未配置 MiniMax API Key（minimax_api_key）" };
        let directory = "";
        try {
            const res = await fetch("https://api.minimax.cn/v1/t2a_v2", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${key}`,
                },
                body: JSON.stringify({
                    model: MINIMAX_TTS_MODEL,
                    text: content,
                    stream: false,
                    output_format: "hex",
                    voice_setting: {
                        voice_id: voiceId,
                        speed: 1,
                        vol: 1,
                        pitch: 0,
                        ...(emotionName ? { emotion: emotionName } : {}),
                    },
                    ...(toneRules.length
                        ? { pronunciation_dict: { tone: toneRules } }
                        : {}),
                    audio_setting: {
                        sample_rate: 32000,
                        bitrate: 128000,
                        format: "mp3",
                        channel: 1,
                    },
                }),
                signal: AbortSignal.timeout(60000),
            });
            const payload = await res.json().catch(() => null);
            const statusCode = Number(payload?.base_resp?.status_code ?? -1);
            if (!res.ok || statusCode !== 0) {
                const statusMsg = String(payload?.base_resp?.status_msg || "").trim();
                return {
                    ok: false,
                    error: statusMsg
                        ? `MiniMax 语音合成失败：${statusMsg}`
                        : `MiniMax 语音合成失败（HTTP ${res.status}）`,
                };
            }
            const hexAudio = String(payload?.data?.audio || "").trim();
            if (!/^[0-9a-fA-F]+$/.test(hexAudio) || hexAudio.length % 2 !== 0) {
                return { ok: false, error: "MiniMax 未返回有效音频" };
            }
            const audio = Buffer.from(hexAudio, "hex");
            if (!audio.length)
                return { ok: false, error: "MiniMax 返回了空音频" };
            directory = await mkdtemp(path.join(tmpdir(), "aichat-minimax-"));
            const file = path.join(directory, "speech.mp3");
            await writeFile(file, audio);
            const url = await uploadMediaToR2(file);
            return {
                ok: true,
                type: "audio",
                url,
                model: MINIMAX_TTS_MODEL,
                voice: voiceId,
            };
        }
        catch (error) {
            console.error("MiniMax 语音合成失败：", error);
            return {
                ok: false,
                error: error?.message
                    ? `MiniMax 语音合成失败：${error.message}`
                    : "MiniMax 语音合成失败，请稍后重试",
            };
        }
        finally {
            if (directory)
                await rm(directory, { recursive: true, force: true }).catch(() => undefined);
        }
    },
};

export { ALLOWED_PROJECT_COMMAND_BASES, assertAgentEnabled, assertAgentToolAccess, assertGroupFullToolAccess, availableTools, buildProjectCommandReview, isAgentTool, removePublicIpFromOutput, removePublicIpFromToolArguments, tools };
