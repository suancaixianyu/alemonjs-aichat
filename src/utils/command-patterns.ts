import { AGENT_SWITCH_COMMAND } from '@src/api/group-full-access';

// 路由与处理器共用完整匹配规则，指令正文中引用的其他命令不参与派发。
export const settingCommands = {
  testMessage: /^([#/])测试$/i,
  contextLimit: /^([#/])设置(AI)?上下文(长度)?\s*([0-9]+)(k|m)$/i,
  ocrAI: /^([#/])(配|配置|设置)(ocr|识图)(ai)?\s*(.*)$/i,
  // 兼容“设置文件开启”，未知参数需要空格分隔，避免占用“设置文件夹”等指令。
  fileMessage: /^[/#]设置文件(?:\s*(开启|打开|启用|on|enable|1)|\s*(关闭|关掉|停用|off|disable|0)|(\s+.+))?$/i,
  addPrompt: /^[/#]添加提示词(?:\s+(\S+)(?:\s+([\s\S]+))?)?$/,
  deletePrompt: /^[/#]删除提示词(?:列表(?=\s|$))?(.*)$/,
  switchPrompt: /^[/#](?:切换|设置)提示词(.*)$/,
  clearPrompt: /^([#/])清空提示词$/i,
  deleteAI: /^[/#]删除ai(?:\s+(.+))?$/i,
  affection: /^([#/])(开启|启用|关闭|禁用)好感度$/i,
  chat: /^([#/])(开启|关闭)(全部)?聊天$/i,
  imageHost: /^([#/])(开启|关闭)图床$/i,
  imageRelay: /^[#/](开启|关闭)图片中转$/,
  proxy: /^([#/])(开启|关闭)代理$/i,
  toolProxy: /^([#/])(开启|关闭)工具代理$/i,
  toolSearchMode: /^([#/])工具搜索模式(动态|全量)$/i,
  toolSwitch: /^([#/])(开启|关闭)(MCP)?工具$/i,
  rateLimit: /^([#/])(开启|关闭)限制([0-9]+)?$/i,
  chatHistory: /^[/#]设置聊天记录(?=$|\s|\d)(.*)$/,
  switchImageHost: /^([#/])切换图床(.*)$/i,
  editModel: /^([#/])修改 ?(.+) ?模型 ?(.+)$/i,
  switchModel: /^[/#]切换模型(.*)$/,
  modelList: /^([#/])模型列表(?:\s+(\d+))?\s*$/i,
  complexReply: /^([#/])(关闭|开启)复杂(输出|回复)$/i,
  r18: /^([#/])(关闭|禁止|不可以|不允许|开启|可以|允许)(涩涩|色色)$/i,
  closeHeartbeat: /^([#/])关闭心跳$/i,
  setHeartbeat: /^([#/])设置心跳\s+(.+)$/i,
  heartbeatStatus: /^([#/])心跳状态$/i,
  enableRandomHeartbeat: /^([#/])开启随机心跳$/i,
  disableRandomHeartbeat: /^([#/])关闭随机心跳$/i,
  randomHeartbeat: /^([#/])设置随机心跳\s+(.+)$/i,
  randomLimit: /^([#/])随机心跳上限\s+(.+)$/i,
  randomNext: /^([#/])随机心跳下次\s+(.+)$/i,
  randomPermission: /^([#/])随机心跳权限\s+(.+)$/i,
  randomModel: /^([#/])随机心跳模型(?:\s+(.*))?$/i,
  proactive: /^([#/])(关闭|开启)主动(搭话|回复)$/i,
  deepThought: /^([#/])(开启|关闭)深度思考$/i,
  effort: /^([#/])思考深度(?:\s+(\S+))?$/i,
  addRegex: /^([#/])添加正则规则\s+(.+)$/,
  deleteRegex: /^([#/])(删除|移除)正则规则\s+(.+)$/,
  listRegex: /^([#/])正则规则列表$/i,
  clearRegex: /^([#/])清空正则规则$/i,
  mentionOnly: /^([#/])(开启|关闭)仅艾特触发$/i,
  botInfo: /^([#/])(开启|关闭)bot信息$/i,
  listTools: /^([#/])工具列表$/i,
  toolPrompt: /^([#/])(开启|关闭)工具(调用)?提示$/i,
  toolPromptRevoke: /^([#/])(开启|关闭)工具(调用)?提示撤回$/i,
  toolPromptDetail: /^([#/])(开启|关闭)工具(调用)?提示详情$/i,
  toolContent: /^([#/])(开启|关闭)工具调用内容$/i,
  namedTool: /^([#/])(开启|关闭)工具(.*)$/i,
  renderPrecision: /^([#/])设置渲染精度\s*(中|高|超高)$/i,
  agent: AGENT_SWITCH_COMMAND
};

export const mediaCommands = {
  grokConfig: /^[/#]grok画图配置(?:\s+[\s\S]*)?$/i,
  grok: /^[/#]grok画图(?:\s+([\s\S]*))?$/i,
  gptConfig: /^[/#]gpt画图配置(?:\s+[\s\S]*)?$/i,
  gpt: /^[/#]gpt画图(?:\s+([\s\S]*))?$/i,
  optimization: /^[/#](?:ai)?(开启|关闭)?画图提示词优化$/i,
  draw: /^[/#](?:ai)?画图([\s\S]*)$/i,
  video: /^[/#](?:ai)?生成视频([\s\S]*)$/i,
  query: /^[/#](?:ai)?查询(.*)$/i,
  describe: /^[/#]看魔法$/,
  convert: /^[/#]转图片$/
};

export const affectionCommands = {
  view: /^[/#](?:查看)?好感度?$/,
  reset: /^[/#](?:重置|清空)(?:全部|所有)?好感度?$/
};
