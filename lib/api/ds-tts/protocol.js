// src/api/ds-tts/protocol.ts
/** audio 路由的 id 形态校验（内容寻址 id）。 */
const AUDIO_ID_PATTERN = /^[0-9a-f]{16}$/;
/** audio 路由允许的扩展名。 */
const AUDIO_EXTS = [
	"wav",
	"mp3",
	"opus"
];
/** DS 网页侧账号级"朗读音色"接口可用的官方 voice_id（用于前端兜底展示）。 */
const KNOWN_DS_VOICES = [
	{
		id: "mira",
		name: "贝壳",
		gender: "female",
		description: "百变活泼"
	},
	{
		id: "echo",
		name: "白浪",
		gender: "male",
		description: "明朗坚定"
	},
	{
		id: "stella",
		name: "海星",
		gender: "female",
		description: "俏皮甜美"
	},
	{
		id: "tide",
		name: "暗潮",
		gender: "male",
		description: "低沉浑厚"
	}
];

export { AUDIO_EXTS, AUDIO_ID_PATTERN, KNOWN_DS_VOICES };