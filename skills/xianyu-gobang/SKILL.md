---
name: xianyu-gobang
description: 在咸鱼插件派发的五子棋 AI 回合中读取全局棋盘，按必胜、必堵和进攻顺序选择白棋落子。
---

# 咸鱼五子棋

仅当系统明确说明“咸鱼五子棋 AI 回合”时使用本技能。你执白棋；这不是普通聊天，也不能替用户在非系统回合下棋。

## 操作顺序

1. 调用 `XianyuGame`，`action` 为 `gobang_snapshot`，获取本回合的完整棋盘和 `tactics`。
2. 坐标统一使用 `x y`：`x` 是从左到右的横坐标，`y` 是从上到下的纵坐标，均从 1 开始。数组只能按 `board[y-1][x-1]` 读取。
3. 若 `tactics.whiteWinningMoves` 非空，必须从其中选择一格立即获胜。
4. 否则若 `tactics.blackWinningMoves` 非空，应优先从 `tactics.priorityMoves` 中选择一格封堵；除非你能从完整棋盘明确判断存在更优的反制。
5. 若没有强制点，优先从 `tactics.recommendedMoves` 中选择最高分空位。该列表复用了咸鱼内置 AI 的攻防评分；只有你能从完整棋盘明确说明更优战术时，才选择列表中的其他候选。不要随机落边角。
6. 调用 `XianyuGame`，`action` 为 `gobang_move`，传入选定的 `x` 和 `y`。一次成功后不要再尝试其他位置。

## 非 AI 回合的用法

普通聊天里用户要求下五子棋时，不走本技能的回合流程：

- 用 `gobang_start` 开局，`mode` 为 `ai`（内置 AI 执白）、`agent`（选定的 AI 对手执白）或 `versus`（双人，等对方 `gobang_join`）。
- 代用户落子用 `gobang_place`，传 `x`/`y`；人机模式会返回 `aiMove` 表示内置 AI 的回应。
- `agent` 模式下不要用 `gobang_place`：玩家落子要用会话指令才会触发对手回合，工具只处理 AI 自己的 `gobang_move`。

## 规则

- `tactics` 由咸鱼插件基于真实棋盘计算，是一手胜负的权威结果；它与棋盘图、聊天中的夸张说法冲突时，以它为准。
- `tactics` 是咸鱼插件基于真实棋盘给出的战术提示，不会替你强制选择落点；你应优先遵守它，但最终落点仍由你决定。
- 不要声称“已经堵住”“已经赢了”，除非本回合快照或落子结果已明确证明。
- 落子完成后只简短确认；棋盘由咸鱼插件负责渲染。
