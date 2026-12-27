import { defineRouter, lazy } from "alemonjs";
import { Regular } from "alemonjs/utils";
import { HELP_COMMAND_PATTERN } from "@src/utils/help-menu";
import { AGENT_SWITCH_COMMAND, SESSION_PERMISSION_COMMAND } from "@src/api/group-full-access";
import {
  COMMAND_OUTPUT_CAPTURE,
  resolveCommandOutput,
  type CommandOutputCapture,
} from "@src/utils/command-message";

export const commandChildren = [
  // 优先匹配朗读指令，正文中的其他指令也应作为语音内容。
  {
    regular: /^(#|\/)ds说[\s\S]*$/i,
    handler: lazy(() => import("../response/ds-tts/res")),
  },
  {
    regular: /^(#|\/)(?:添加语音配置|设置音色|切换语音模型|语音列表)(?:\s+[\s\S]*)?$/,
    handler: lazy(() => import("../response/speech/res")),
  },
  {
    regular: /^(?:#|\/)\s*(?:设置|清空)?\s*minimax\s*(?:密钥|秘钥)(?:\s+\S+)?\s*$/i,
    handler: lazy(() => import("../response/minimax/res")),
  },
  {
    regular: /^(#|\/)DS朗读(?:配置|状态)(?:\s+[\s\S]*)?$/i,
    handler: lazy(() => import("../response/ds-tts/res")),
  },
  {
    regular: /^(\/|#)(开启网页(?:\s+.*)?|关闭网页|网页状态|登录面板)$/,
    handler: lazy(() => import("../response/panel/res")),
  },
  // help
  {
    regular: HELP_COMMAND_PATTERN,
    handler: lazy(() => import("../response/help/res")),
  },

  // system status
  {
    regular: /^(\/|#)系统状态$/i,
    handler: lazy(() => import("../response/system-status/res")),
  },

  // revoke
  {
    regular: /^(\/|#)撤回(消息)?$/i,
    handler: lazy(() => import("../response/revoke/res")),
  },

  // restart
  {
    regular: /^(\/|#)重启$/i,
    handler: lazy(() => import("../response/restart/res")),
  },

  // aichat update
  {
    regular: /^(\/|#)aichat更新$/i,
    handler: lazy(() => import("../response/update/res")),
  },

  // stop task
  {
    regular: /^(\/|#)(终止|停止)任务$/i,
    handler: lazy(() => import("../response/stop/res")),
  },

  // tools (多条正则合并)
  {
    regular: Regular.or(
      /^(\/|#)grok画图(?:\s+[\s\S]*)?$/i,
      /(\/|#)(ai)?(画图)(.*)$/i,
      /(\/|#)(ai)?(生成视频)(.*)$/i,
      /(\/|#)(ai)?(查询)(.*)$/i,
      /(\/|#)(ai)?(开启|关闭)?画图提示词优化$/i,
      /^(\/|#)看魔法$/i,
      /^(\/|#)转图片$/i,
      /^(\/|#)grok画图配置(?:\s+[\s\S]*)?$/i,
      /^(\/|#)gpt画图配置(?:\s+[\s\S]*)?$/i,
      /^(\/|#)gpt画图(?:\s+[\s\S]*)?$/i,
    ),
    handler: lazy(() => import("../response/tools/res")),
  },

  // config
  {
    regular: Regular.or(
      /^(\/|#)(ai配置|当前提示词|查看提示词)$/i,
      /^(\/|#)ai列表$/i,
      /^(\/|#)提示词列表$/i,
      /^(\/|#)清空对话$/i,
      /^(\/|#)删除对话$/i,
      /^(\/|#)清空(所有|全部)对话$/i,
      /^(\/|#)get (.+)$/i,
      /^(\/|#)ai状态$/i,
    ),
    handler: lazy(() => import("../response/config/res")),
  },

  // lock AI
  {
    regular: /^(#|\/)(?:锁定ai列表|(?:锁定|解锁)ai(?:\s+[\s\S]+)?)$/i,
    handler: lazy(() => import("../response/ai-lock/res")),
  },

  // switch AI
  {
    regular: /^(#|\/)切换(?:ai|配置)(?:\s+.+)?$/i,
    handler: lazy(() => import("../response/switch-ai/res")),
  },

  // switch API protocol
  {
    regular: /^(#|\/)切换接口(?:\s+(?:capi|rapi))?$/i,
    handler: lazy(() => import("../response/switch-api/res")),
  },

  // third-party tool sessions
  {
    regular: Regular.or(
      /^(#|\/)切换工具(?:\s*(?:opencode|默认))?$/i,
      SESSION_PERMISSION_COMMAND,
      /^(#|\/)new$/i,
      /^(#|\/)会话列表$/i,
      /^(#|\/)models$/i,
      /^(#|\/)model(?:\s+.+)?$/i,
      /^(#|\/)切换会话(?:\s+.+)?$/i,
    ),
    handler: lazy(() => import("../response/tool-session/res")),
  },

  // provider built-in tools
  {
    regular: /^(#|\/)(关闭|开启)(ai)?内置工具 ?(.*)$/i,
    handler: lazy(() => import("../response/builtin-tools/res")),
  },

  // setting (包含大量子命令)
  {
    regular: Regular.or(
      /(\/|#)添加提示词$/i,
      /(\/|#)添加提示词 (\S+) ([\s\S]+)/i,
      /(\/|#)(删除)(提示词|提示词列表) ?(.*)/i,
      /(\/|#)(切换|设置)提示词 ?(.*)$/i,
      /(\/|#)清空提示词$/i,
      /(\/|#)删除ai\s+(.+)$/i,
      /(\/|#)(开启|启用|关闭|禁用)好感度$/i,
      /(\/|#)(开启|关闭)(全部)?聊天$/i,
      /(\/|#)(开启|关闭)图床$/i,
      /^(\/|#)(开启|关闭)(代理|图片中转)$/i,
      /^(\/|#)(开启|关闭)工具代理$/i,
      /(\/|#)切换图床(.*)$/i,
      /(\/|#)修改 ?(.+) ?模型 ?(.+)$/i,
      /(\/|#)(关闭|开启)复杂(输出|回复)$/i,
      /(\/|#)(关闭|禁止|不可以|不允许|开启|可以|允许)(涩涩|色色)$/i,
      /(\/|#)切换模型(.*)$/i,
      /(\/|#)(关闭|开启)主动(搭话|回复)$/i,
      /(\/|#)(开启|关闭)深度思考$/i,
      /^(\/|#)思考深度(?:\s+\S+)?$/i,
      /^(\/|#)模型列表$/i,
      /(#|\/)设置(AI)?上下文(长度)? ?([0-9]+)(k|m)/i,
      /^(#|\/)(配|配置|设置)(ocr|识图)(ai)?\s*(.*)$/i,
      /(\/|#)(开启|关闭)仅艾特触发$/i,
      /(\/|#)(开启|关闭)bot信息$/i,
      /(\/|#)添加正则规则 (.+)$/i,
      /(\/|#)(删除|移除)正则规则 (.+)$/i,
      /(\/|#)正则规则列表$/i,
      /(\/|#)清空正则规则$/i,
      /(\/|#)工具列表$/i,
      /^(\/|#)工具搜索模式(动态|全量)$/i,
      /(\/|#)(开启|关闭)(MCP)?工具$/i,
      /(\/|#)(开启|关闭)工具(.*)$/i,
      /(\/|#)(开启|关闭)限制([0-9]+)?$/i,
      /(\/|#)(开启|关闭)工具提示$/i,
      /(\/|#)(开启|关闭)工具(调用)?提示撤回$/i,
      /(\/|#)(开启|关闭)工具(调用)?提示详情$/i,
      /(\/|#)(开启|关闭)工具调用内容$/i,
      /(\/|#)测试$/i,
      /(\/|#)设置渲染精度\s*(中|高|超高)$/i,
      AGENT_SWITCH_COMMAND,
      /(\/|#)设置心跳\s+(.+)$/i,
      /(\/|#)关闭心跳$/i,
      /(\/|#)开启随机心跳$/i,
      /(\/|#)关闭随机心跳$/i,
      /(\/|#)设置随机心跳\s+(.+)$/i,
      /(\/|#)随机心跳上限\s+(.+)$/i,
      /(\/|#)随机心跳下次\s+(.+)$/i,
      /(\/|#)心跳状态$/i,
      /(\/|#)随机心跳权限\s+(.+)$/i,
      /(\/|#)随机心跳模型(?:\s+(.*))?$/i,
    ),
    handler: lazy(() => import("../response/setting/res")),
  },

  // affection
  {
    regular: Regular.or(
      /(\/|#)(查看)?好感度?$/i,
      /(\/|#)(重置|清空)(全部|所有)?好感度?$/i,
    ),
    handler: lazy(() => import("../response/affection/res")),
  },
];

export const children = [
  ...commandChildren,
  // 普通 AI 对话放在响应路由末尾，不参与全局中间件处理。
  {
    regular: /.*/,
    handler: lazy(() => import("../response/ai-chat/res")),
  },
];

/**
 * 使用当前消息事件直接执行一条本插件框架指令。
 *
 * 旧式 defineRouter 会在进入中间件前完成子路由匹配，因此中间件结束后再改
 * MessageText 并调用 next() 不会重新匹配命令。AI 工具需要显式找到同一份路由
 * 定义并调用对应处理器，才能真正执行指令，同时保留原用户、会话和权限字段。
 */
export const executeAlemonCommand = async (
  event: any,
  command: string,
  options: { sendToUser?: boolean } = {},
) => {
  const normalizedCommand = String(command || "").trim();
  if (!normalizedCommand) {
    return { matched: false, command: normalizedCommand };
  }

  for (const route of commandChildren) {
    if (!route.regular || !route.handler) continue;
    route.regular.lastIndex = 0;
    if (!route.regular.test(normalizedCommand)) continue;

    const capture: CommandOutputCapture = {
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

    const loadedHandler: any = await route.handler();
    const selectedEvents = Array.isArray(loadedHandler?.select)
      ? loadedHandler.select
      : [loadedHandler?.select].filter(Boolean);
    if (
      selectedEvents.length > 0 &&
      !selectedEvents.includes(commandEvent.name)
    ) {
      continue;
    }

    const executables =
      typeof loadedHandler === "function"
        ? [loadedHandler]
        : Array.isArray(loadedHandler?.current)
          ? loadedHandler.current
          : [loadedHandler?.current].filter(
              (current): current is (...args: any[]) => any =>
                typeof current === "function",
            );
    if (executables.length === 0) {
      throw new Error(`指令处理器不可执行: ${normalizedCommand}`);
    }

    for (const executable of executables) {
      const result = await executable(commandEvent, () => undefined);
      if (result !== true) break;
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
export default defineRouter([
  {
    selects: ["message.create", "private.message.create"],
    handler: lazy(() => import("../response/mw")),
    children: children,
  },
]);
