import { affectionCommands } from "@src/utils/command-patterns";
import redisClient from "@src/config";
import { Text } from "alemonjs";
import { useMessage } from "@src/utils/command-message";

export const selects = onSelects(["message.create", "private.message.create"]);
export default onResponse(selects, async (e, next) => {
  // 创建
  const [message] = useMessage(e);

  // 查看好感度
  if (affectionCommands.view.test(e.msg)) {
    const affections = await redisClient.getAffectionLevel(
      e.guid,
      e.UserName as string,
    );
    message.send(
      format(Text(`当前用户\`${e.UserName}\`的好感度为: ${affections}。`)),
    );
    return;
  }

  // 重置好感度
  if (affectionCommands.reset.test(e.msg)) {
    if (
      (e.msg.includes("全部") && e.IsMaster) ||
      (e.msg.includes("所有") && e.IsMaster)
    ) {
      await redisClient.resetAllAffectionLevels();
      message.send(format(Text(`已重置所有用户的好感度。`)));
    } else {
      await redisClient.resetAffectionLevel(e.guid, e.UserName as string);
      message.send(format(Text(`已重置用户\`${e.UserName}\`的好感度。`)));
    }
    return;
  }

  next();
});
