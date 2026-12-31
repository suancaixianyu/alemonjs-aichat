import db from "../config";
import { getAiChatConfigValue } from "../config/app";
import { memoryInstructions, type ReviewMemory } from "../memory-review";
import { requestAIText } from "./ai-text";

export const reviewMemory: ReviewMemory = async (records, guid) => {
  let config = await db.getAIConfig(guid);
  const ready = () =>
    config.model?.trim() &&
    config.key?.trim() &&
    (config.provider === "gemini" || config.host?.trim());
  if (!ready() && guid) config = await db.getAIConfig();
  if (!ready()) throw Error("没有可用的记忆整理模型");
  const timeoutMs = 60000;
  return requestAIText(
    config,
    [
      { role: "system", content: memoryInstructions },
      { role: "user", content: JSON.stringify(records) },
    ],
    {
      useProxy: await db.isToolProxyEnabled(config),
      httpProxy: getAiChatConfigValue().httpProxy,
      timeoutMs,
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
};
