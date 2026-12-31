import test from "node:test";
import assert from "node:assert/strict";
import { HELP_COMMAND_PATTERN, getHelpView, getHelpText, helpGroups } from "../lib/utils/help-menu.js";

test("帮助首页可省略 ai", () => {
  for (const command of ["#帮助", "#ai帮助", "/AI帮助", "/帮助"]) {
    assert.match(command, HELP_COMMAND_PATTERN);
    assert.equal(getHelpView(command.match(HELP_COMMAND_PATTERN)[1]).kind, "home");
  }
  assert.equal(HELP_COMMAND_PATTERN.test("#帮助1abc"), false);
});

test("分类编号、名称和旧页码都返回完整分类", () => {
  for (const command of ["#帮助1", "#帮助1 2", "#AI帮助1  2", "/帮助 聊天 2", "#帮助 聊天"]) {
    const view = getHelpView(command.match(HELP_COMMAND_PATTERN)[1]);
    assert.equal(view.group.key, "聊天");
    assert.deepEqual(view.items, helpGroups[0].items);
  }
  for (const group of helpGroups) {
    const view = getHelpView(group.key);
    assert.deepEqual(view.items, group.items);
    const text = getHelpText(view);
    assert.ok(text.includes(group.items.at(-1).cmd));
    assert.doesNotMatch(text, /上一页|下一页|第 \d+\/\d+ 页/);
  }
});
