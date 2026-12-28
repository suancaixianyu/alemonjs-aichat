import { lazy, defineRouter } from 'alemonjs';
import { Regular } from 'alemonjs/utils';
import { HELP_COMMAND_PATTERN } from '../utils/help-menu.js';
import { mediaCommands, settingCommands, affectionCommands } from '../utils/command-patterns.js';
import { SESSION_PERMISSION_COMMAND } from '../api/group-full-access.js';
import { resolveCommandOutput, COMMAND_OUTPUT_CAPTURE } from '../utils/command-message.js';

const commandChildren = [
    // 优先匹配朗读指令，正文中的其他指令也应作为语音内容。
    {
        regular: /^(#|\/)ds说[\s\S]*$/i,
        handler: lazy(() => import('../response/ds-tts/res.js')),
    },
    {
        regular: /^(#|\/)(?:添加语音配置|设置音色|切换语音模型|语音列表)(?:\s+[\s\S]*)?$/,
        handler: lazy(() => import('../response/speech/res.js')),
    },
    {
        regular: /^(?:#|\/)\s*(?:设置|清空)?\s*minimax\s*(?:密钥|秘钥)(?:\s+\S+)?\s*$/i,
        handler: lazy(() => import('../response/minimax/res.js')),
    },
    {
        regular: /^(#|\/)DS朗读(?:配置|状态)(?:\s+[\s\S]*)?$/i,
        handler: lazy(() => import('../response/ds-tts/res.js')),
    },
    {
        regular: /^(\/|#)(开启网页(?:\s+.*)?|关闭网页|网页状态|登录面板)$/,
        handler: lazy(() => import('../response/panel/res.js')),
    },
    // help
    {
        regular: HELP_COMMAND_PATTERN,
        handler: lazy(() => import('../response/help/res.js')),
    },
    // system status
    {
        regular: /^(\/|#)系统状态$/i,
        handler: lazy(() => import('../response/system-status/res.js')),
    },
    // revoke
    {
        regular: /^(\/|#)撤回(消息)?$/i,
        handler: lazy(() => import('../response/revoke/res.js')),
    },
    // restart
    {
        regular: /^(\/|#)重启$/i,
        handler: lazy(() => import('../response/restart/res.js')),
    },
    // aichat update
    {
        regular: /^(\/|#)aichat更新$/i,
        handler: lazy(() => import('../response/update/res.js')),
    },
    // stop task
    {
        regular: /^(\/|#)(终止|停止)任务$/i,
        handler: lazy(() => import('../response/stop/res.js')),
    },
    // tools (多条正则合并)
    {
        regular: Regular.or(...Object.values(mediaCommands)),
        handler: lazy(() => import('../response/tools/res.js')),
    },
    // config
    {
        regular: Regular.or(/^(\/|#)(ai配置|当前提示词|查看提示词)$/i, /^(\/|#)ai列表$/i, /^(\/|#)提示词列表$/i, /^(\/|#)清空对话$/i, /^(\/|#)删除对话$/i, /^(\/|#)清空(所有|全部)对话$/i, /^(\/|#)get (.+)$/i, /^(\/|#)ai状态$/i),
        handler: lazy(() => import('../response/config/res.js')),
    },
    // lock AI
    {
        regular: /^(#|\/)(?:锁定ai列表|(?:锁定|解锁)ai(?:\s+[\s\S]+)?)$/i,
        handler: lazy(() => import('../response/ai-lock/res.js')),
    },
    // switch AI
    {
        regular: /^(#|\/)切换(?:ai|配置)(?:\s+.+)?$/i,
        handler: lazy(() => import('../response/switch-ai/res.js')),
    },
    // switch API protocol
    {
        regular: /^(#|\/)切换接口(?:\s+(?:capi|rapi))?$/i,
        handler: lazy(() => import('../response/switch-api/res.js')),
    },
    // third-party tool sessions
    {
        regular: Regular.or(/^(#|\/)切换工具(?:\s*(?:opencode|默认))?$/i, SESSION_PERMISSION_COMMAND, /^(#|\/)new$/i, /^(#|\/)会话列表$/i, /^(#|\/)models$/i, /^(#|\/)model(?:\s+.+)?$/i, /^(#|\/)切换会话(?:\s+.+)?$/i),
        handler: lazy(() => import('../response/tool-session/res.js')),
    },
    // provider built-in tools
    {
        regular: /^(#|\/)(关闭|开启)(ai)?内置工具 ?(.*)$/i,
        handler: lazy(() => import('../response/builtin-tools/res.js')),
    },
    // setting (包含大量子命令)
    {
        regular: Regular.or(...Object.values(settingCommands)),
        handler: lazy(() => import('../response/setting/res.js')),
    },
    // affection
    {
        regular: Regular.or(...Object.values(affectionCommands)),
        handler: lazy(() => import('../response/affection/res.js')),
    },
];
const children = [
    ...commandChildren,
    // 普通 AI 对话放在响应路由末尾，不参与全局中间件处理。
    {
        regular: /.*/,
        handler: lazy(() => import('../response/ai-chat/res.js')),
    },
];
/**
 * 使用当前消息事件直接执行一条本插件框架指令。
 *
 * 旧式 defineRouter 会在进入中间件前完成子路由匹配，因此中间件结束后再改
 * MessageText 并调用 next() 不会重新匹配命令。AI 工具需要显式找到同一份路由
 * 定义并调用对应处理器，才能真正执行指令，同时保留原用户、会话和权限字段。
 */
const executeAlemonCommand = async (event, command, options = {}) => {
    const normalizedCommand = String(command || "").trim();
    if (!normalizedCommand) {
        return { matched: false, command: normalizedCommand };
    }
    for (const route of commandChildren) {
        if (!route.regular || !route.handler)
            continue;
        route.regular.lastIndex = 0;
        if (!route.regular.test(normalizedCommand))
            continue;
        const capture = {
            sendToUser: options.sendToUser === true,
            payloads: [],
        };
        const commandEvent = {
            ...event,
            MessageText: normalizedCommand,
            msg: normalizedCommand,
            raw_message: normalizedCommand,
            Xianyu: false,
            [COMMAND_OUTPUT_CAPTURE]: capture,
        };
        delete commandEvent.__route;
        const loadedHandler = await route.handler();
        const selectedEvents = Array.isArray(loadedHandler?.select)
            ? loadedHandler.select
            : [loadedHandler?.select].filter(Boolean);
        if (selectedEvents.length > 0 &&
            !selectedEvents.includes(commandEvent.name)) {
            continue;
        }
        const executables = typeof loadedHandler === "function"
            ? [loadedHandler]
            : Array.isArray(loadedHandler?.current)
                ? loadedHandler.current
                : [loadedHandler?.current].filter((current) => typeof current === "function");
        if (executables.length === 0) {
            throw new Error(`指令处理器不可执行: ${normalizedCommand}`);
        }
        for (const executable of executables) {
            const result = await executable(commandEvent, () => undefined);
            if (result !== true)
                break;
        }
        return {
            matched: true,
            command: normalizedCommand,
            sentToUser: capture.sendToUser,
            output: await resolveCommandOutput(capture),
        };
    }
    return { matched: false, command: normalizedCommand };
};
// 路由优先级：exact -> prefix -> regular
var commands = defineRouter([
    {
        selects: ["message.create", "private.message.create"],
        handler: lazy(() => import('../response/mw.js')),
        children: children,
    },
]);

export { children, commandChildren, commands as default, executeAlemonCommand };
