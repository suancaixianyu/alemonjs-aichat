import { getAiChatConfigValue } from "../config/app.js";
import { getConfigValue } from "alemonjs";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

// src/api/loadSkill.ts
const value = getAiChatConfigValue();
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_NAPCAT_HTTP_BASE = "http://127.0.0.1:3005";
/** NapCat HTTP 技能占位符：Token←onebot.token；Base←配置/环境/默认 loopback。 */
const resolveNapcatSkillPlaceholders = () => {
	const root = getConfigValue() || {};
	const onebot = root.onebot && typeof root.onebot === "object" ? root.onebot : {};
	const aiChat = getAiChatConfigValue();
	const fromConfig = String(aiChat.napcatHttpBase || "").trim();
	const fromEnv = String(process.env.NAPCAT_BASE_URL || "").trim();
	return {
		baseUrl: fromConfig || fromEnv || DEFAULT_NAPCAT_HTTP_BASE,
		token: String(process.env.NAPCAT_TOKEN || "").trim() || String(onebot.token || "").trim()
	};
};
const injectSkillPlaceholders = (content) => {
	const { baseUrl, token } = resolveNapcatSkillPlaceholders();
	return content.replaceAll("{{NAPCAT_BASE_URL}}", baseUrl).replaceAll("{{NAPCAT_TOKEN}}", token || "{{NAPCAT_TOKEN}}");
};
const loadSkillsFromPath = (skillsDir) => {
	if (!fs.existsSync(skillsDir)) {
		console.warn(`技能目录 ${skillsDir} 不存在`);
		return [];
	}
	return fs.readdirSync(skillsDir).filter((file) => {
		const skillPath = path.join(skillsDir, file);
		return fs.statSync(skillPath).isDirectory();
	}).map((folder) => {
		const skillPath = path.join(skillsDir, folder);
		const skillFile = path.join(skillPath, "SKILL.md");
		if (fs.existsSync(skillFile)) {
			const lines = fs.readFileSync(skillFile, "utf-8").split("\n").map((line) => line.trim());
			const nameLine = lines.find((line) => line.startsWith("name:"));
			const descLine = lines.find((line) => line.startsWith("description:"));
			return {
				name: nameLine ? nameLine.replace("name:", "").trim() : folder,
				description: descLine ? descLine.replace("description:", "").trim() : ""
			};
		} else return {
			name: folder,
			description: ""
		};
	});
};
let skillsCache = null;
const clearSkillsCache = () => {
	skillsCache = null;
};
const loadSkills = (forceReload = false) => {
	if (!forceReload && skillsCache) return skillsCache;
	const skillsDir = path.join(currentDir, "../../skills");
	const skills = loadSkillsFromPath(skillsDir);
	const externalSkills = loadExternalSkills();
	const uniqueSkills = [...skills, ...externalSkills].filter((skill, index, self) => index === self.findIndex((s) => s.name === skill.name && s.description === skill.description));
	skillsCache = uniqueSkills;
	return uniqueSkills;
};
const loadSkillDetail = (skillName) => {
	const localSkillsDir = path.join(currentDir, "../../skills");
	let result = loadSkillDetailFromPath(localSkillsDir, skillName);
	if (!result && value.skills_dir) {
		const externalDirs = Array.isArray(value.skills_dir) ? value.skills_dir : [value.skills_dir];
		for (const dir of externalDirs) {
			result = loadSkillDetailFromPath(dir, skillName);
			if (result) break;
		}
	}
	if (!result) return null;
	return {
		...result,
		details: result.details.map((item) => ({
			...item,
			content: injectSkillPlaceholders(item.content)
		}))
	};
};
const loadSkillDetailFromPath = (skillsDir, skillName) => {
	if (!fs.existsSync(skillsDir)) return null;
	const skillFolder = fs.readdirSync(skillsDir).filter((file) => {
		const skillPath = path.join(skillsDir, file);
		return fs.statSync(skillPath).isDirectory();
	}).find((folder) => folder === skillName);
	if (!skillFolder) return null;
	const skillPath = path.join(skillsDir, skillFolder);
	return {
		name: skillName,
		details: fs.readdirSync(skillPath).filter((file) => file.endsWith(".md")).map((file) => {
			const filePath = path.join(skillPath, file);
			return {
				file,
				content: fs.readFileSync(filePath, "utf-8")
			};
		})
	};
};
const loadExternalSkills = () => {
	if (Array.isArray(value.skills_dir)) return value.skills_dir.flatMap((dir) => {
		return loadSkillsFromPath(dir);
	});
	const skillsDir = value.skills_dir || path.join(currentDir, "../../skills");
	return loadSkillsFromPath(skillsDir);
};

export { clearSkillsCache, loadExternalSkills, loadSkillDetail, loadSkills, loadSkillsFromPath, resolveNapcatSkillPlaceholders };