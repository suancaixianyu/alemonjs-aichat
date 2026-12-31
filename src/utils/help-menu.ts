import help from "@src/data/help.json";

export type HelpItem = {
  cmd: string;
  desc: string;
  common?: boolean;
};

export type HelpGroup = {
  id: string;
  key: string;
  title: string;
  aliases: string[];
  desc: string;
  items: HelpItem[];
};

export const helpGroups: HelpGroup[] = help.list.map(({ group }) => group);
export const commonHelpItems = helpGroups
  .flatMap((group) => group.items)
  .filter((item) => item.common);
export const HELP_HOME_HINT = "发送 #帮助1 或 #帮助 聊天 查看分类，也可使用 #ai帮助";
export const HELP_COMMAND_PATTERN =
  /^(?:\/|#)(?:ai)?(?:指令|帮助|菜单|功能)(?:(?:\s+|(?=\d+(?:\s+\d+)?\s*$))(.+?))?\s*$/i;

export type HelpView =
  | { kind: "home" }
  | {
      kind: "category";
      group: HelpGroup;
      items: HelpItem[];
    }
  | { kind: "error"; message: string };

export const helpCategoryCommand = (group: HelpGroup) => `/帮助 ${group.key}`;

const normalizeCategory = (value: string) =>
  value.replace(/\s+/g, "").toLowerCase();

export const getHelpView = (query = ""): HelpView => {
  const value = query.trim();
  if (!value || /^(首页|总览)$/.test(value)) return { kind: "home" };

  // 兼容旧指令中的页码，始终展示完整分类。
  const category = value.replace(/\s+\d+$/, "").trim();
  const normalized = normalizeCategory(category);
  const group = /^\d+$/.test(category)
    ? helpGroups[Number(category) - 1]
    : helpGroups.find((group) =>
        [group.key, group.title, ...group.aliases].some(
          (alias) => normalizeCategory(alias) === normalized,
        ),
      );

  if (!group) {
    return {
      kind: "error",
      message: `未找到分类「${category}」。\n可用分类：${helpGroups.map((group) => group.key).join("、")}\n格式：/帮助 分类，例如 /帮助 聊天 或 #帮助1。`,
    };
  }

  return { kind: "category", group, items: group.items };
};

export const getHelpText = (view: HelpView) => {
  if (view.kind === "error") return view.message;
  if (view.kind === "home") {
    return [
      `${help.title} · 帮助首页`,
      HELP_HOME_HINT,
      ...helpGroups.map(
        (group, index) =>
          `${index + 1}. ${group.title}：${helpCategoryCommand(group)}\n   ${group.desc}`,
      ),
      "常用指令：",
      ...commonHelpItems.map((item) => `${item.cmd} — ${item.desc}`),
    ].join("\n");
  }

  return [
    `${view.group.title} · 共 ${view.items.length} 条指令`,
    view.group.desc,
    ...view.items.map((item) => `${item.cmd}\n${item.desc}`),
    "返回首页：/帮助",
  ].join("\n\n");
};
