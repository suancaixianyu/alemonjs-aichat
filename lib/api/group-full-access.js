// 路由和指令处理器使用同一套匹配规则，普通消息里引用指令不会修改权限。
const AGENT_SWITCH_COMMAND = /^\s*[#/]\s*(开启|关闭)\s*agent\s*$/i;
const SESSION_PERMISSION_COMMAND = /^\s*[#/]\s*(?:修改|设置)权限(?:\s*(只读|手动确认|自动审核|完全访问))?\s*$/i;
const sessionPermissionKey = (guid) => `ai:third_party_tool:permission:${guid}`;
/** 指令、工具派发和后台任务统一识别会话中已保存的权限值。 */
const parseSessionPermission = (value) => {
    switch (String(value ?? "").trim().toLowerCase()) {
        case "readonly":
        case "只读":
            return "readonly";
        case "manual":
        case "手动确认":
            return "manual";
        case "auto":
        case "自动审核":
            return "auto";
        case "full":
        case "完全访问":
            return "full";
        default:
            return null;
    }
};
/** 群权限不能改变框架身份；危险操作始终保留给主人。 */
const GROUP_FULL_ACCESS_BOUNDARY = "当前群已开启完全访问，允许其他操作、服务器目录和完整 Git；但删除文件/目录/仓库、清空数据、重启/停止服务或进程仅主人可用。必须检查脚本、间接调用和子任务的实际效果，禁止换工具绕过。";
const hasGroupFullAccess = (event, mode) => parseSessionPermission(mode) === "full" &&
    event.name !== "private.message.create" &&
    event.Name !== "private.message.create";
const isOwnerOnlyOperation = (text) => {
    const normalized = String(text || "").replace(/["'`]/g, "");
    return [
        /(?:^|[\s;&|/(:])(?:rm|rmdir|unlink|shred|del|erase|rd|remove-item|ri|remove-itemproperty)(?:\s|\(|$)/i,
        /\b(?:unlink|rmdir|rmtree|rmSync|unlinkSync|rmdirSync|deleteFile|deleteDirectory)\s*\(/i,
        /\b(?:fs\s*\.\s*(?:promises\s*\.\s*)?(?:rm|unlink|rmdir)|os\s*\.\s*(?:remove|unlink|rmdir))\s*\(/i,
        /\b(?:git(?:\.exe)?\s+(?:[^;&|]*?\s)?(?:rm|clean)|git\s+reset\s+--hard)\b/i,
        /\bgh\s+(?:repo\s+delete|api\b[^\r\n]*\b(?:DELETE|--method\s+delete))\b/i,
        /\bgit\s+push\b[^\r\n;&|]*\s(?:--delete|-d|:[^\s]+)/i,
        /(?:^|[\s;&|/(:])(?:reboot|shutdown|halt|poweroff|kill|pkill|killall|taskkill|stop-service|restart-service|stop-process|restart-computer|stop-computer)(?:\.exe)?(?:\s|\(|$)/i,
        /\b(?:pm2|systemctl|service|supervisorctl|docker|docker-compose|kubectl)\b[^\r\n;&|]*\b(?:restart|reload|reboot|stop|delete|remove|rm|down|scale)\b/i,
        /(?:删除|移除|清空|销毁).{0,20}(?:文件|目录|仓库|git库|数据)|(?:重启|停止|关闭).{0,12}(?:服务|进程|服务器)/i,
    ].some((pattern) => pattern.test(normalized));
};

export { AGENT_SWITCH_COMMAND, GROUP_FULL_ACCESS_BOUNDARY, SESSION_PERMISSION_COMMAND, hasGroupFullAccess, isOwnerOnlyOperation, parseSessionPermission, sessionPermissionKey };
