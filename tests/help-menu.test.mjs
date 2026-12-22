import test from "node:test";
import assert from "node:assert/strict";
import { HELP_COMMAND_PATTERN, getHelpView } from "../lib/utils/help-menu.js";

test("帮助支持紧跟分类编号和空格分页，保留完整写法", () => {
  for (const command of ["#帮助1 2", "/帮助 1 2", "#AI帮助1  2", "/帮助 聊天 2"]) {
    const view = getHelpView(command.match(HELP_COMMAND_PATTERN)?.[1]);
    assert.equal(view.kind, "category");
    assert.equal(view.group.key, "聊天");
    assert.equal(view.page, 2);
  }
  assert.equal(getHelpView("#帮助1".match(HELP_COMMAND_PATTERN)?.[1]).page, 1);
  assert.equal(getHelpView("#帮助".match(HELP_COMMAND_PATTERN)?.[1]).kind, "home");
  assert.equal(HELP_COMMAND_PATTERN.test("#帮助1abc"), false);
});
