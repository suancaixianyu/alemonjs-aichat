import redisClient from "@src/config";
import { Text } from "alemonjs";
import { useMessage } from "@src/utils/command-message";

const selects = onSelects(["message.create", "private.message.create"]);

export default onResponse(selects, async (e, next) => {
  const match = String(e.msg || "")
    .trim()
    .match(/^(#|\/)切换接口(?:\s+(capi|rapi))?$/i);
  if (!match) return next();

  const [message] = useMessage(e);
  const requestedMode = String(match[2] || "").toLowerCase();
  const currentConfig = await redisClient.getAIConfig(e.guid);
  if (currentConfig.provider === "gemini") {
    await message.send(
      format(
        Text(
          requestedMode
            ? "Gemini 使用独立的 Interactions API，不支持切换为 CAPI 或 RAPI。"
            : "当前接口：Gemini Interactions\nGemini 使用独立协议，无需切换 CAPI/RAPI。",
        ),
      ),
    );
    return;
  }
  if (!requestedMode) {
    const currentMode = currentConfig.apiMode === "rapi" ? "RAPI" : "CAPI";
    await message.send(
      format(
        Text(
          `当前接口：${currentMode}\n切换指令：#切换接口 capi 或 #切换接口 rapi`,
        ),
      ),
    );
    return;
  }
  const config = await redisClient.switchCurrentAIAPI(
    e.guid,
    requestedMode as "capi" | "rapi",
  );
  if (!config) {
    await message.send(format(Text("当前没有可用的 AI 配置。")));
    return;
  }

  await message.send(
    format(
      Text(
        `已将当前 AI 的接口切换为 ${requestedMode.toUpperCase()}，下次切换回该 AI 时仍会沿用。`,
      ),
    ),
  );
});
