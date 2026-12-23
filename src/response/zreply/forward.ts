import { useClient } from "alemonjs";
import { API } from "@alemonjs/onebot";
import { readForwards } from "@src/api/onebot-forward";

export async function appendForwards(e: any, raw: string, imgs: string[], allowImages: boolean) {
  const text = await readForwards(e, id => {
    const [client] = useClient(e, API);
    return client.getForwardMsg({ id });
  }, allowImages ? imgs : undefined);
  return text ? raw.replace(/\[CQ:forward,[^\]]*\]/g, "") + text.replaceAll("[CQ:", "［CQ:") : raw;
}
