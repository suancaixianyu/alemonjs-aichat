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
export const HELP_PAGE_SIZE = 8;
export const HELP_COMMAND_PATTERN =
  /^(?:\/|#)(?:ai)?(?:指令|帮助|菜单|功能)(?:(?:\s+|(?=\d+(?:\s+\d+)?\s*$))(.+?))?\s*$/i;

export type HelpView =
  | { kind: "home" }
  | {
      kind: "category";
      group: HelpGroup;
      page: number;
      pageCount: number;
      items: HelpItem[];
    }
  | { kind: "error"; message: string };

export const helpCategoryCommand = (group: HelpGroup, page = 1) =>
  `/帮助 ${group.key}${page > 1 ? ` ${page}` : ""}`;

const normalizeCategory = (value: string) =>
  value.replace(/\s+/g, "").toLowerCase();

export const getHelpView = (query = ""): HelpView => {
  const value = query.trim();
  if (!value || /^(首页|总览)$/.test(value)) return { kind: "home" };

  const pageMatch = value.match(/^(.+?)\s+(\d+)$/);
  const category = pageMatch ? pageMatch[1] : value;
  const page = pageMatch ? Number(pageMatch[2]) : 1;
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
      message: `未找到分类「${category}」。\n可用分类：${helpGroups.map((group) => group.key).join("、")}\n格式：/帮助 分类 [页码]，例如 /帮助 聊天 或 /帮助 聊天 2。`,
    };
  }

  const pageCount = Math.ceil(group.items.length / HELP_PAGE_SIZE);
  if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
    return {
      kind: "error",
      message: `「${group.title}」共 ${pageCount} 页，请输入 1～${pageCount} 的页码。\n查看第一页：${helpCategoryCommand(group)}`,
    };
  }

  return {
    kind: "category",
    group,
    page,
    pageCount,
    items: group.items.slice((page - 1) * HELP_PAGE_SIZE, page * HELP_PAGE_SIZE),
  };
};

export const getHelpText = (view: HelpView) => {
  if (view.kind === "error") return view.message;
  if (view.kind === "home") {
    return [
      `${help.title} · 帮助首页`,
      "发送 /帮助 分类，或用 #帮助1 2 查看第 1 类第 2 页",
      ...helpGroups.map(
        (group, index) =>
          `${index + 1}. ${group.title}：${helpCategoryCommand(group)}\n   ${group.desc}`,
      ),
      "常用指令：",
      ...commonHelpItems.map((item) => `${item.cmd} — ${item.desc}`),
    ].join("\n");
  }

  return [
    `${view.group.title} · 第 ${view.page}/${view.pageCount} 页`,
    view.group.desc,
    ...view.items.map((item) => `${item.cmd}\n${item.desc}`),
    ...(view.page > 1
      ? [`上一页：${helpCategoryCommand(view.group, view.page - 1)}`]
      : []),
    ...(view.page < view.pageCount
      ? [`下一页：${helpCategoryCommand(view.group, view.page + 1)}`]
      : []),
    "返回首页：/帮助",
  ].join("\n\n");
};
