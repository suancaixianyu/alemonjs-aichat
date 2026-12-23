import { useClient } from 'alemonjs';
import { API } from '@alemonjs/onebot';
import { readForwards } from '../../api/onebot-forward.js';

async function appendForwards(e, raw, imgs, allowImages) {
    const text = await readForwards(e, id => {
        const [client] = useClient(e, API);
        return client.getForwardMsg({ id });
    }, allowImages ? imgs : undefined);
    return text ? raw.replace(/\[CQ:forward,[^\]]*\]/g, "") + text.replaceAll("[CQ:", "［CQ:") : raw;
}

export { appendForwards };
