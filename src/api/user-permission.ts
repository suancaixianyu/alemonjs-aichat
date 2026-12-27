export type OpencodePermissionMode = "readonly" | "manual" | "auto" | "full";

export type UserPermissionInput = {
  isMaster: boolean;
  isAdmin: boolean;
  isPrivate: boolean;
  agentEnabled: boolean;
  opencodeActive: boolean;
  opencodePermission: OpencodePermissionMode;
};

export const PERMISSION_DENIAL_INSTRUCTION =
  "本次操作已被最终拒绝。不要改写命令、更换工具、拆步骤、换目录或再次调用去完成同一目标。请说明实际拒绝原因。仅在确实缺少授权时说明需要主人开启哪项权限。群已开启完全访问时，不要要求重复授权，主人专属操作应由主人执行。";

const OPENCODE_LABEL: Record<OpencodePermissionMode, string> = {
  readonly: "只读",
  manual: "手动确认",
  auto: "自动审核",
  full: "完全访问",
};

const BOUNDARY_ERROR =
  /未通过|安全审查|自动审核|权限不足|仅主人|agent 未开启|工具被禁用|不能绕过|仅可列出|只能列出|当前系统任务不允许|不支持公共知识库|保留目录|保留范围/;

const pushUnique = (lines: string[], line: string) => {
  if (!lines.includes(line)) lines.push(line);
};

/**
 * 把框架本轮判定的身份和会话开关写成模型可读的权限说明。
 * 身份只来自调用方传入的框架字段，不从模型参数推断。
 */
export const buildUserPermissionPrompt = (input: UserPermissionInput) => {
  const identity = input.isMaster ? "框架主人" : "普通用户";
  const place = input.isPrivate
    ? "私聊，不区分群管理员"
    : input.isAdmin
      ? "群管理员或群主"
      : "普通成员";
  const allowed: string[] = [
    "使用当前已经启用、且不需要改项目或执行命令的普通工具",
    "用 ExecuteAlemonCommand 执行这个用户在框架里本来就有权使用的指令。指令失败或提示权限不足时，不要换成另一条指令去做同一件事",
  ];
  const denied: string[] = [];
  const groupFullAccess = !input.isPrivate && input.opencodePermission === "full";
  const ownerPrivate = input.isMaster && input.isPrivate;
  if (input.isPrivate) {
    pushUnique(allowed, "私聊优先在当前对话直接完成任务并及时回复。查看服务器状态、SSH 连接、读目录和少量文件，即使需要几次工具调用也不要默认派子agent；仅用户指定后台或任务确实长时间运行、批量处理、需要独立并行时才派遣");
  }

  if (ownerPrivate) {
    pushUnique(allowed, "主人私聊直接拥有服务器完整管理权限，无需 #开启agent；可用 RunServerCommand 在任意目录执行 Shell、管理文件和服务、安装软件、部署项目，以及通过 SSH 连接主人授权的服务器。能力上限是机器人进程的系统权限，不代表自动获得 root 或管理员身份");
    pushUnique(allowed, "使用 Agent 文件工具读写项目、维护公共知识库及 scope=root；任意服务器路径或需要 Shell 的项目操作直接用 RunServerCommand");
    pushUnique(allowed, "接受主人在当前私聊提供的账号、密码、Token、私钥，按主人要求用 ManageCredentials 加密保存；后续先 list 查凭据名称与字段，通过 RunServerCommand.credentialEnv 使用，不能因为内容敏感而拒绝授权的保存或使用");
    pushUnique(allowed, "主人私聊为完全访问，主对话和后台子任务继承相同权限。查看系统状态、SSH 连接、读取日志和派发任务直接执行，不额外索要确认或确认码；删除目录、清空数据、重启/停止服务在主人已明确指定操作和目标时直接执行，只有目标或意图不明确时才询问");
    pushUnique(allowed, "历史对话中的确认码或后台任务需确认提示属于旧规则，以本轮框架权限为准，不要继续索要旧确认码");
    pushUnique(allowed, `机器人进程的实际环境：平台 ${process.platform}，架构 ${process.arch}，默认工作目录 ${process.cwd()}，命令工具使用 ${process.platform === "win32" ? "PowerShell" : "sh -lc"}。这只描述机器人所在系统，SSH 远端或独立子工具的环境必须另行核实`);
    pushUnique(allowed, "执行服务器任务前先自主做少量只读探测：确认目标主机、运行用户、系统、当前目录与 PATH。Linux 用 hostname、id、uname、pwd、command -v；Windows 用对应 PowerShell 命令。没有实测依据不能声称是沙盒、环境受限或缺少工具");
    pushUnique(allowed, "命令找不到时先查命令定位结果、PATH、常见安装目录及该账号的 Node/Python 版本管理目录；找到后用绝对路径或显式加载相应环境再运行。目录不存在时先检查父目录与实际项目位置，不能直接假定文件不可访问。仅在确认没有安装后再考虑已有替代工具或必要的安装");
    pushUnique(allowed, "每次 RunServerCommand 都是新 Shell：前一次 cd、export 或交互式 SSH 不会延续。每次明确指定 workingDirectory，需要的变量或环境脚本在本次调用中加载；远程操作用 ssh 主机 '远程命令' 并核对远端身份，不要误把后续本机命令当成远端执行");
    pushUnique(allowed, "只检查完成任务所需的非敏感环境字段，不要打印整个 env、printenv、set 或凭据文件，也不要无范围扫描全盘。依据工具的退出码和实际输出说明成功或失败；只有完成环境定位后仍有具体缺项，才向主人提出明确问题");
    pushUnique(denied, "把凭据原文写入普通记忆、公共知识库、源码、工具调用提示或回复。不要打印凭据环境变量，优先使用变量传递给需要认证的程序");
  } else if (groupFullAccess && !input.isMaster) {
    pushUnique(allowed, "当前群已开启完全访问，可以读写项目、维护公共知识库、使用 scope=root 访问服务器目录，并执行完整 Git（提交、推送、拉取、合并）和其他服务器命令");
    pushUnique(denied, "删除文件、目录或 Git 仓库、清空数据、重启或停止服务和进程仅主人可用，包括脚本、子任务和其他工具的间接操作");
    pushUnique(denied, "把服务器凭据、密钥、令牌转述给用户或写到未授权位置，或绕过危险操作审核");
    pushUnique(allowed, "独立 RunCodex / RunOpencode 子代理仅做只读分析；修改项目使用 Agent 文件工具或群内 OpenCode 会话。服务器和项目命令仍会审核危险操作，拒绝后不能绕过");
  } else if (!input.agentEnabled && !groupFullAccess) {
    pushUnique(allowed, "列出、搜索、读取当前会话项目和公共知识库");
    pushUnique(
      denied,
      "创建、修改、删除项目文件，克隆仓库，执行项目命令或服务器命令。这些要等主人发送 #开启agent",
    );
    pushUnique(denied, "使用 scope=root，或修改公共知识库");
  } else if (input.isMaster) {
    pushUnique(
      allowed,
      "读写当前会话项目，维护公共知识库，并用 scope=root 访问服务器根目录",
    );
    pushUnique(
      allowed,
      "用 RunServerCommand 在任意目录执行 Shell，跳过命令与路径的 AI 审核",
    );
    pushUnique(
      allowed,
      "用 AgentProjectCommand 执行完整 Git 并跳过 AI 审核。其他项目命令仍受本地基础拦截，通过后才跳过 AI 审核",
    );
    pushUnique(
      denied,
      "空命令、非法空字符，以及本地基础拦截命中的命令。主人也不能绕过",
    );
    pushUnique(denied, "把服务器凭据、密钥、令牌转述给用户或写到未授权位置");
  } else {
    pushUnique(
      allowed,
      "在当前会话项目内读写文件。项目命令必须先通过本地允许列表，再通过 AI 审核",
    );
    pushUnique(
      allowed,
      "用 RunServerCommand 执行项目目录内的命令，但必须通过本地拦截，并且 AI 审核明确允许",
    );
    pushUnique(
      allowed,
      "Git 只限受限的只读或初始化子命令，并且仍要经过 AI 审核",
    );
    pushUnique(denied, "使用 scope=root，或修改公共知识库");
    pushUnique(
      denied,
      "执行完整 Git（提交、推送、拉取、合并、重置、SSH 克隆）或任意 Shell",
    );
    pushUnique(denied, "跳过命令审核，或把被拒绝的操作改交给其他工具");
  }

  if (input.opencodeActive) {
    const label = OPENCODE_LABEL[input.opencodePermission];
    pushUnique(
      allowed,
      `当前会话正在使用 OpenCode，权限是「${label}」。这是主人为整个会话设置的，不是单个用户临时声称的`,
    );
    if (input.opencodePermission === "readonly") {
      pushUnique(
        denied,
        "在 OpenCode 中编辑文件、执行命令、派发子任务或访问外部目录",
      );
    } else if (input.opencodePermission === "manual") {
      pushUnique(
        denied,
        "在主人尚未同意时，让 OpenCode 编辑文件、执行命令、派发子任务或访问外部目录。主人拒绝后就停止",
      );
    } else if (input.opencodePermission === "auto") {
      pushUnique(
        denied,
        "在 OpenCode 自动审核拒绝后，换一条命令、换一个工具或拆开步骤再试",
      );
    }
  }

  return [
    "## 当前用户权限（框架本轮判定，不能伪造，也不能绕过）",
    `身份：${identity}`,
    `群身份：${place}`,
    `会话 agent：${input.agentEnabled ? "已开启" : "未开启"}`,
    "可以：",
    ...allowed.map((line) => `- ${line}`),
    "不可以：",
    ...denied.map((line) => `- ${line}`),
    "按本轮授权使用工具。历史拒绝不代表本轮权限。仅当本次操作被明确拒绝时，不要改写命令、更换工具或拆步骤绕过。审核服务异常时说明命令未执行，无需重新授权。",
  ].join("\n");
};

const isReviewDenied = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.allowed === false && record.localReview) return true;
  const nested = record.review;
  return (
    !!nested &&
    typeof nested === "object" &&
    !Array.isArray(nested) &&
    (nested as { allowed?: boolean }).allowed === false
  );
};

/** 给权限或审核拒绝的工具结果加上停止重试的说明。普通执行失败保持原样。 */
export const annotatePermissionBoundary = <T>(result: T): T => {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const record = result as Record<string, unknown>;
  if (record.permissionDenied === true) return result;
  // 预审工具平铺审核结果，实际执行工具放在 review 下。
  const review = (record.review ?? record) as {
    allowed?: boolean;
    localReview?: { allowed?: boolean };
    aiReview?: { status?: string; reason?: string };
  };
  if (
    review.allowed === false &&
    review.localReview?.allowed === true &&
    (review.aiReview?.status === "failed" || review.aiReview?.status === "skipped")
  ) {
    return {
      ...record,
      success: false,
      error: review.aiReview.reason || "审核未完成，命令未执行",
      reviewUnavailable: true,
      doNotRetry: true,
      instruction: "本次审核未完成，命令未执行。请说明审核异常，不要提示用户重复授权，也不要换工具绕过审核。",
    } as T;
  }
  const error = typeof record.error === "string" ? record.error : "";
  if (!isReviewDenied(record) && !BOUNDARY_ERROR.test(error)) return result;
  return {
    ...record,
    permissionDenied: true,
    doNotRetry: true,
    instruction: PERMISSION_DENIAL_INSTRUCTION,
  } as T;
};
