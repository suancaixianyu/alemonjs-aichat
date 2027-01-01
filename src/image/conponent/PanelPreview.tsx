import React, { useContext } from 'react';
import { PanelBasePath, PanelLink, PanelForm, PanelImage } from '@src/panel/urls';
import type { AIConfig } from '@src/types';
import type { PanelChatMessage } from '@src/panel/chat';
import { panelGroupSwitchDefinitions, DEEP_THOUGHT_EFFORTS, type PanelGroupConfigDraft } from '@src/panel/groupConfig';

type PanelPage = 'config' | 'chat';
type AIConfigDraft = Pick<AIConfig, 'provider' | 'host' | 'key' | 'model' | 'alias'> & {
  name: string;
  displayName: string;
};

type PromptOption = {
  name: string;
  content: string;
};

type PanelPreviewProps = {
  page?: PanelPage;
  aiConfigs?: AIConfigDraft[];
  groupConfigs?: PanelGroupConfigDraft[];
  currentAI?: string;
  currentGuid?: string;
  redisError?: string;
  panelStatus?: string;
  panelMessage?: string;
  restoreGroupListOpen?: boolean;
  restoreOpenGroups?: string[];
  restoreAiListOpen?: boolean;
  restoreOpenRows?: string[];
  restoreScrollY?: number;
  chatGuid?: string;
  chatUserId?: string;
  chatNickname?: string;
  chatBotId?: string;
  chatModel?: string;
  groupGuidOptions?: string[];
  workspaceNames?: string[];
  promptOptions?: PromptOption[];
  currentPrompt?: string;
  chatMessages?: PanelChatMessage[];
  currentGroupConfig?: PanelGroupConfigDraft | null;
  chatConfigOpen?: boolean;
};

const configValue = `app:
  - alemonjs-aichat

master_id:
  - "3501869534"

ai:
  current: OpenAI
  capiContextLimit: 512k

features:
  chat: true
  tools: true
  onlyAt: false
  toolCallContent: false
  affection: true
`;

const countEnabledGroupSwitches = (group: PanelGroupConfigDraft) => panelGroupSwitchDefinitions.filter(item => group.switches[item.key]).length;

const createRedisPreview = (items: AIConfigDraft[], currentAI?: string, redisError?: string) => {
  if (redisError) {
    return `# AI列表来自 Redis, 但当前读取失败
# ${redisError}
keys ai:model:*

ai:currentAI:{guid} = 当前会话选中的 AI 名称
ai:config:{guid} = 当前会话实际使用的 AIConfig
`;
  }

  const listPreview = items.length
    ? items
        .map(item => {
          const storageKey = item.provider ? `ai:model:${item.provider}:${encodeURIComponent(item.name)}` : `ai:list:${item.name}`;
          return `${storageKey} = {
  "provider": "${item.provider || 'legacy'}",
  "host": "${item.host}",
  "key": "${item.key}",
  "model": "${item.model}",
  "temperature": 0.7,
  "max_tokens": 4096,
  "systemPrompt": ""
}`;
        })
        .join('\n\n')
    : '# 当前 Redis 中没有 AI 模型配置';

  return `# AI列表来自 Redis, 不是配置文件
keys ai:model:*

${listPreview}

ai:currentAI:{guid} = "${currentAI || '按会话记录'}"
ai:config:{guid} = 当前会话实际使用的 AIConfig
`;
};

const renderNav = (page: PanelPage) => (
  <nav className='nav' aria-label='面板导航'>
    <PanelLink className={`nav-link ${page === 'config' ? 'active' : ''}`} href='/panel/config'>
      配置
    </PanelLink>
    <PanelLink className={`nav-link ${page === 'chat' ? 'active' : ''}`} href='/panel/chat'>
      聊天
    </PanelLink>
  </nav>
);

const ChatConfigPanel = ({
  aiConfigs,
  currentAI,
  chatGuid,
  chatUserId,
  chatNickname,
  chatModel,
  groupGuidOptions,
  workspaceNames,
  promptOptions,
  currentPrompt,
  currentGroupConfig,
  chatHref,
  idPrefix,
  className,
  defaultOpen = false
}: {
  aiConfigs: AIConfigDraft[];
  currentAI: string;
  chatGuid: string;
  chatUserId: string;
  chatNickname: string;
  chatModel: string;
  groupGuidOptions: string[];
  workspaceNames: string[];
  promptOptions: PromptOption[];
  currentPrompt: string;
  currentGroupConfig?: PanelGroupConfigDraft | null;
  chatHref: string;
  idPrefix: string;
  className: string;
  defaultOpen?: boolean;
}) => {
  const currentAILabel = currentAI || '未选择';
  const currentNicknameLabel = chatNickname || chatUserId;
  const groupOptions = [...new Set([...groupGuidOptions, chatGuid])];

  return (
    <details className={className} open={defaultOpen}>
      <summary className='chat-config-summary'>
        <span className='chat-menu-icon' aria-hidden='true'>
          <span />
          <span />
        </span>
        <span className='chat-config-summary-main'>
          <span className='chat-config-summary-title'>聊天配置</span>
          <span className='chat-config-summary-desc'>{currentAILabel}</span>
        </span>
        <span className='chat-config-summary-toggle' aria-hidden='true'>
          收起
        </span>
      </summary>

      <div className='chat-config-body'>
        <nav className='chat-side-nav' aria-label='聊天面板导航'>
          <PanelLink className='active' href={chatHref}>
            聊天
          </PanelLink>
          <PanelLink href='/panel/config'>配置</PanelLink>
        </nav>

        <section className='chat-config-block'>
          <div className='chat-config-block-title'>当前会话</div>
          <PanelLink className='conversation active' href={chatHref}>
            <div className='conversation-name'>群号 {chatGuid}</div>
            <div className='conversation-last'>
              账号 {chatUserId} / 昵称 {currentNicknameLabel}
            </div>
          </PanelLink>
          <PanelForm action='/panel/chat' className='chat-sidebar-form' method='get'>
            <input type='hidden' name='guid' value={chatGuid} />
            <div className='chat-info-grid'>
              <label className='chat-info-item'>
                <span>设置账号</span>
                <input name='userId' defaultValue={chatUserId} autoComplete='off' />
              </label>
              <label className='chat-info-item'>
                <span>设置昵称</span>
                <input name='nickname' defaultValue={currentNicknameLabel} autoComplete='off' />
              </label>
            </div>
            <button className='subtle chat-inline-action' type='submit'>
              应用
            </button>
          </PanelForm>
        </section>

        <section className='chat-config-block'>
          <div className='chat-config-block-title'>当前群配置</div>
          {currentGroupConfig ? (
            <>
              <div className='chat-info-grid'>
                <PanelForm action='/panel/chat' className='chat-info-form' data-auto-submit='change' method='get'>
                  <input type='hidden' name='userId' value={chatUserId} />
                  <input type='hidden' name='nickname' value={currentNicknameLabel} />
                  <label className='chat-info-item'>
                    <span>群号</span>
                    <select name='guid' defaultValue={currentGroupConfig.guid}>
                      {groupOptions.map(item => (
                        <option key={`${idPrefix}-group-guid-${item}`} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                </PanelForm>
                <PanelForm action='/panel/action/chat/use-ai' className='chat-info-form' data-auto-submit='change' method='post'>
                  <input type='hidden' name='guid' value={chatGuid} />
                  <input type='hidden' name='userId' value={chatUserId} />
                  <input type='hidden' name='nickname' value={currentNicknameLabel} />
                  <label className='chat-info-item'>
                    <span>当前AI</span>
                    <select name='name' defaultValue={currentGroupConfig.currentAI}>
                      {aiConfigs.length ? (
                        aiConfigs.map(item => (
                          <option key={`${idPrefix}-group-ai-${item.name}`} value={item.name}>
                            {item.displayName}
                          </option>
                        ))
                      ) : (
                        <option value=''>暂无AI配置</option>
                      )}
                    </select>
                  </label>
                </PanelForm>
                <PanelForm action='/panel/action/chat/switch-model' className='chat-info-form' data-auto-submit='blur' method='post'>
                  <input type='hidden' name='guid' value={chatGuid} />
                  <input type='hidden' name='userId' value={chatUserId} />
                  <input type='hidden' name='nickname' value={currentNicknameLabel} />
                  <label className='chat-info-item full'>
                    <span>当前模型</span>
                    <input name='model' defaultValue={currentGroupConfig.model || chatModel} autoComplete='off' />
                  </label>
                </PanelForm>
                <PanelForm action='/panel/action/chat/switch-context-limit' className='chat-info-form' data-auto-submit='blur' method='post'>
                  <input type='hidden' name='guid' value={chatGuid} />
                  <input type='hidden' name='userId' value={chatUserId} />
                  <input type='hidden' name='nickname' value={currentNicknameLabel} />
                  <label className='chat-info-item full'>
                    <span>CAPI上下文长度</span>
                    <input name='capiContextLimit' type='number' inputMode='numeric' defaultValue={String(currentGroupConfig.capiContextLimit)} />
                  </label>
                </PanelForm>
                <PanelForm action='/panel/action/chat/switch-prompt' className='chat-info-form' data-auto-submit='change' method='post'>
                  <input type='hidden' name='guid' value={chatGuid} />
                  <input type='hidden' name='userId' value={chatUserId} />
                  <input type='hidden' name='nickname' value={currentNicknameLabel} />
                  <label className='chat-info-item full'>
                    <span>提示词</span>
                    <select name='prompt' defaultValue={currentPrompt}>
                      <option value=''>默认提示词</option>
                      {promptOptions.map(item => (
                        <option key={`${idPrefix}-group-prompt-${item.name}`} value={item.name}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </PanelForm>
              </div>
              <div className='chat-switch-status-list'>
                {panelGroupSwitchDefinitions.map(item => {
                  const enabled = currentGroupConfig.switches[item.key];
                  return (
                    <PanelForm action='/panel/action/update-group-config' key={`${idPrefix}-group-switch-${item.key}`} method='post'>
                      <input type='hidden' name='source' value='chat' />
                      <input type='hidden' name='guid' value={chatGuid} />
                      <input type='hidden' name='userId' value={chatUserId} />
                      <input type='hidden' name='nickname' value={currentNicknameLabel} />
                      <input type='hidden' name='currentAI' value={currentGroupConfig.currentAI} />
                      <input type='hidden' name='capiContextLimit' value={String(currentGroupConfig.capiContextLimit)} />
                      <input type='hidden' name='deepThoughtEffort' value={currentGroupConfig.deepThoughtEffort} />
                      {panelGroupSwitchDefinitions.map(stateItem => {
                        const nextEnabled = stateItem.key === item.key ? !enabled : currentGroupConfig.switches[stateItem.key];
                        return nextEnabled ? <input key={`${idPrefix}-${item.key}-${stateItem.key}`} type='hidden' name={stateItem.key} value='1' /> : null;
                      })}
                      <button className={`chat-switch-status ${enabled ? 'enabled' : ''}`} type='submit'>
                        <span>{item.label}</span>
                        <strong>{enabled ? '开' : '关'}</strong>
                      </button>
                    </PanelForm>
                  );
                })}
              </div>
              <PanelForm action='/panel/action/update-group-config' method='post'>
                <input type='hidden' name='source' value='chat' />
                <input type='hidden' name='guid' value={chatGuid} />
                <input type='hidden' name='userId' value={chatUserId} />
                <input type='hidden' name='nickname' value={currentNicknameLabel} />
                <input type='hidden' name='currentAI' value={currentGroupConfig.currentAI} />
                <input type='hidden' name='capiContextLimit' value={String(currentGroupConfig.capiContextLimit)} />
                {panelGroupSwitchDefinitions.map(stateItem =>
                  currentGroupConfig.switches[stateItem.key] ? <input key={`chat-deep-${stateItem.key}`} type='hidden' name={stateItem.key} value='1' /> : null
                )}
                <div className='chat-switch-status enabled' style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <span>深度思考</span>
                  <select name='deepThoughtEffort' defaultValue={currentGroupConfig.deepThoughtEffort}>
                    {DEEP_THOUGHT_EFFORTS.map(level => (
                      <option key={level} value={level}>
                        {level === 'none' ? '关闭 (none)' : level}
                      </option>
                    ))}
                  </select>
                  <button className='primary' type='submit'>
                    应用
                  </button>
                </div>
              </PanelForm>
            </>
          ) : (
            <div className='empty-state'>当前 guid 暂无群配置。</div>
          )}
        </section>

        <section className='chat-config-block'>
          <div className='chat-config-block-title'>工作区目录</div>
          {workspaceNames.length ? (
            <div className='chat-directory-list'>
              {workspaceNames.map(item => (
                <div className='chat-directory-item' key={`${idPrefix}-workspace-${item}`}>
                  <div className='conversation-name'>{item}</div>
                  <div className='conversation-last'>public/{item}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className='empty-state'>当前还没有创建过工作区目录。</div>
          )}
        </section>
      </div>
    </details>
  );
};

const AppStyle = () => (
  <style>{`
    * {
      box-sizing: border-box;
    }

    :root {
      color-scheme: light;
      --bg: #f5f7fb;
      --surface: #ffffff;
      --surface-soft: #f1f4f9;
      --border: #e5eaf1;
      --text: #202a39;
      --muted: #58687e;
      --strong: #202a39;
      --accent: #216fd1;
      --green: #2c7a4b;
      --amber: #b45309;
      --violet: #6d28d9;
      --shadow: 0 1px 2px rgba(39, 35, 30, 0.05);
    }

    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      color: var(--text);
      background: var(--bg);
    }

    button,
    input,
    textarea,
    select {
      font: inherit;
    }

    button {
      height: 34px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0 12px;
      color: var(--strong);
      background: var(--surface);
      font-weight: 650;
    }

    button.primary {
      border-color: var(--accent);
      color: #ffffff;
      background: var(--accent);
    }

    button.subtle {
      background: var(--surface-soft);
    }

    button.danger {
      color: #b91c1c;
      background: #fff5f5;
      border-color: #fecaca;
    }

    .notice {
      margin: 0 18px 14px;
      border: 1px solid #bbf7d0;
      border-radius: 8px;
      padding: 10px 12px;
      color: #166534;
      background: #f0fdf4;
      font-size: 13px;
      font-weight: 700;
      transition:
        opacity 0.18s ease,
        transform 0.18s ease;
    }

    .notice.is-hiding {
      opacity: 0;
      pointer-events: none;
    }

    .notice.error {
      border-color: #fecaca;
      color: #b91c1c;
      background: #fff5f5;
    }

    .shell {
      width: min(1180px, calc(100vw - 28px));
      margin: 0 auto;
      padding: 22px 0 28px;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 16px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    .logo {
      width: 38px;
      height: 38px;
      border-radius: 8px;
      display: grid;
      place-items: center;
      color: #ffffff;
      background: var(--accent);
      font-weight: 800;
    }

    h1 {
      margin: 0;
      font-size: 20px;
      line-height: 1.2;
      letter-spacing: 0;
    }

    .meta {
      margin-top: 3px;
      color: var(--muted);
      font-size: 13px;
    }

    .nav {
      display: flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px;
      background: rgba(255, 255, 255, 0.72);
    }

    .nav-link {
      min-width: 78px;
      border-radius: 6px;
      padding: 8px 14px;
      color: var(--muted);
      text-align: center;
      text-decoration: none;
      font-size: 14px;
      font-weight: 700;
    }

    .nav-link.active {
      color: var(--accent);
      background: #e3efff;
    }

    .stats {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 12px;
    }

    .stat {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      background: var(--surface);
      box-shadow: 0 8px 22px rgba(15, 23, 42, 0.04);
    }

    .stat-label {
      color: var(--muted);
      font-size: 12px;
    }

    .stat-value {
      margin-top: 5px;
      font-size: 16px;
      font-weight: 800;
    }

    .tone-green {
      color: var(--green);
    }

    .tone-blue {
      color: var(--accent);
    }

    .tone-amber {
      color: var(--amber);
    }

    .tone-violet {
      color: var(--violet);
    }

    .panel {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      box-shadow: var(--shadow);
      overflow: hidden;
    }

    .panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 52px;
      border-bottom: 1px solid var(--border);
      padding: 0 16px;
      background: var(--surface-soft);
    }

    .panel-title {
      font-size: 15px;
      font-weight: 800;
      white-space: nowrap;
    }

    .toolbar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }

    .config-layout {
      display: grid;
      grid-template-columns: minmax(320px, 0.9fr) minmax(0, 1.1fr);
      gap: 0;
    }

    .section {
      padding: 16px;
    }

    .section + .section {
      border-left: 1px solid var(--border);
    }

    .section-title {
      margin: 0 0 10px;
      color: var(--strong);
      font-size: 14px;
      font-weight: 800;
    }

    .switch-list {
      display: grid;
      gap: 8px;
    }

    .group-list {
      display: grid;
      gap: 10px;
    }

    .group-add-card {
      display: grid;
      gap: 12px;
      margin: 12px 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      background: var(--surface-soft);
    }

    .group-add-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .group-add-toggle {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 700;
    }

    .group-row {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      overflow: hidden;
    }

    .group-summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px;
      cursor: pointer;
      list-style: none;
      background: var(--surface-soft);
    }

    .group-summary::-webkit-details-marker {
      display: none;
    }

    .group-body {
      display: grid;
      gap: 12px;
      padding: 0 12px 12px;
    }

    details.group-row:not([open]) > .group-body {
      display: none;
    }

    .group-fields {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }

    .group-form-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    .switch-row {
      display: grid;
      grid-template-columns: 1fr auto;
      align-items: center;
      gap: 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      background: var(--surface);
    }

    .switch-label {
      font-weight: 750;
    }

    .switch-desc {
      margin-top: 3px;
      color: var(--muted);
      font-size: 12px;
    }

    .switch {
      position: relative;
      width: 42px;
      height: 24px;
      flex: 0 0 auto;
    }

    .switch input {
      position: absolute;
      inset: 0;
      opacity: 0;
      cursor: pointer;
    }

    .track {
      position: absolute;
      inset: 0;
      border-radius: 999px;
      background: #cbd5e1;
      transition: background 0.18s ease;
    }

    .track::after {
      content: "";
      position: absolute;
      top: 3px;
      left: 3px;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      background: #ffffff;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.18);
      transition: transform 0.18s ease;
    }

    .switch input:checked + .track {
      background: var(--accent);
    }

    .switch input:checked + .track::after {
      transform: translateX(18px);
    }

    .field-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 12px;
    }

    .field {
      display: grid;
      gap: 5px;
    }

    .field label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 700;
    }

    .field input,
    .field select {
      width: 100%;
      height: 34px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0 10px;
      color: var(--strong);
      background: #ffffff;
    }

    .group-manager,
    .ai-manager {
      display: grid;
      gap: 10px;
      margin-bottom: 14px;
    }

    .group-manager-summary,
    .ai-manager-summary,
    .ai-row-summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      cursor: pointer;
      list-style: none;
    }

    .group-manager-summary::-webkit-details-marker,
    .ai-manager-summary::-webkit-details-marker,
    .ai-row-summary::-webkit-details-marker {
      display: none;
    }

    .group-manager-summary,
    .ai-manager-summary {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      background: var(--surface-soft);
    }

    details.group-manager:not([open]) > .source-note,
    details.group-manager:not([open]) > .group-add-card,
    details.group-manager:not([open]) > .group-list,
    details.ai-manager:not([open]) > .source-note,
    details.ai-manager:not([open]) > .error-note,
    details.ai-manager:not([open]) > .ai-manager-actions,
    details.ai-manager:not([open]) > .ai-list {
      display: none;
    }

    .summary-title {
      display: grid;
      gap: 3px;
      min-width: 0;
    }

    .summary-main {
      color: var(--strong);
      font-weight: 850;
    }

    .summary-meta {
      color: var(--muted);
      font-size: 12px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .summary-caret {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--muted);
      background: #ffffff;
      transition: transform 0.16s ease;
    }

    details[open] > .group-manager-summary .summary-caret,
    details[open] > .ai-manager-summary .summary-caret,
    details[open] > .ai-row-summary .summary-caret {
      transform: rotate(90deg);
    }

    .source-note {
      border: 1px solid #e5eaf1;
      border-radius: 8px;
      padding: 10px 12px;
      color: var(--accent);
      background: #e3efff;
      font-size: 13px;
      line-height: 1.6;
    }

    .error-note,
    .empty-state {
      border: 1px solid #fed7aa;
      border-radius: 8px;
      padding: 12px;
      color: #9a3412;
      background: #fff7ed;
      font-size: 13px;
      line-height: 1.6;
    }

    .ai-list {
      display: grid;
      gap: 8px;
    }

    .ai-row {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-soft);
      overflow: hidden;
    }

    .ai-row-summary {
      padding: 12px;
      background: #ffffff;
    }

    .ai-row-body {
      display: grid;
      gap: 10px;
      padding: 0 12px 12px;
    }

    details.ai-row:not([open]) > .ai-row-body {
      display: none;
    }

    .ai-row-title {
      font-weight: 850;
    }

    .ai-row-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .ai-row-actions form {
      margin: 0;
    }

    .ai-fields {
      display: grid;
      grid-template-columns: minmax(120px, 0.8fr) minmax(180px, 1.4fr) minmax(140px, 1fr) minmax(150px, 1fr) minmax(92px, 0.5fr);
      gap: 10px;
    }

    .editor {
      width: 100%;
      min-height: 220px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      color: #dbeafe;
      background: #202a39;
      line-height: 1.55;
      resize: vertical;
      font-family: "Cascadia Code", Consolas, monospace;
      font-size: 13px;
    }

    .chat-shell {
      width: 100%;
      min-height: 100vh;
      padding: 0;
    }

    .chat-page-header {
      display: none;
    }

    .chat-panel {
      min-height: 100vh;
      border: 0;
      border-radius: 0;
      background: var(--surface);
      box-shadow: none;
      overflow: hidden;
    }

    .chat-panel .notice {
      position: fixed;
      top: 14px;
      left: 50%;
      z-index: 50;
      width: min(520px, calc(100vw - 28px));
      margin: 0;
      transform: translateX(-50%);
      box-shadow: 0 14px 34px rgba(15, 23, 42, 0.12);
    }

    .chat-panel .notice.is-hiding {
      transform: translate(-50%, -8px);
    }

    .chat-layout {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      height: 100vh;
      min-height: 0;
      background: var(--surface);
    }

    .chat-config-panel {
      width: 336px;
      min-height: 0;
      height: 100vh;
      border-right: 1px solid var(--border);
      background: var(--bg);
      overflow: hidden;
      transition: width 0.18s ease;
    }

    .chat-config-panel:not([open]) {
      width: 64px;
    }

    .chat-config-panel-mobile {
      display: none;
    }

    .chat-config-summary {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 64px;
      padding: 10px 14px;
      cursor: pointer;
      list-style: none;
      color: var(--text);
      background: var(--bg);
      user-select: none;
    }

    .chat-config-summary::-webkit-details-marker {
      display: none;
    }

    .chat-menu-icon {
      display: inline-grid;
      align-content: center;
      justify-items: center;
      gap: 5px;
      flex: 0 0 auto;
      width: 38px;
      height: 38px;
      border-radius: 999px;
      background: var(--surface);
      box-shadow: 0 1px 8px rgba(15, 23, 42, 0.05);
    }

    .chat-menu-icon span {
      display: block;
      width: 16px;
      height: 2px;
      border-radius: 999px;
      background: var(--accent);
    }

    .chat-menu-icon span + span {
      margin-top: 0;
    }

    .chat-config-summary-main {
      display: grid;
      min-width: 0;
      gap: 3px;
    }

    .chat-config-summary-title {
      font-weight: 850;
    }

    .chat-config-summary-desc {
      overflow: hidden;
      color: var(--muted);
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chat-config-summary-toggle {
      flex: 0 0 auto;
      margin-left: auto;
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 4px 8px;
      color: var(--muted);
      background: var(--surface);
      font-size: 12px;
      font-weight: 800;
    }

    .chat-config-panel:not([open]) .chat-config-summary {
      justify-content: center;
      padding: 13px 0;
    }

    .chat-config-panel:not([open]) .chat-config-summary-main {
      display: none;
    }

    .chat-config-panel:not([open]) .chat-config-summary-toggle,
    .chat-config-panel:not([open]) .chat-config-body {
      display: none;
    }

    .chat-config-body {
      display: grid;
      gap: 10px;
      max-height: calc(100vh - 64px);
      overflow-y: auto;
      padding: 10px 12px 16px;
    }

    .chat-config-block {
      display: grid;
      gap: 10px;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px;
      background: var(--surface);
    }

    .chat-config-block-title {
      color: var(--strong);
      font-size: 13px;
      font-weight: 850;
    }

    .chat-side-nav {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }

    .chat-side-nav a {
      border-radius: 10px;
      padding: 9px 10px;
      color: var(--muted);
      background: var(--surface);
      text-align: center;
      text-decoration: none;
      font-size: 13px;
      font-weight: 780;
    }

    .chat-side-nav a.active {
      color: var(--text);
      background: var(--surface-soft);
    }

    .chat-info-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .chat-info-form {
      display: block;
      margin: 0;
      min-width: 0;
    }

    .chat-info-item {
      display: grid;
      gap: 3px;
      min-width: 0;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px;
      background: var(--bg);
    }

    .chat-info-item.full {
      grid-column: 1 / -1;
    }

    .chat-info-item span {
      color: var(--muted);
      font-size: 11px;
      font-weight: 750;
    }

    .chat-info-item strong {
      overflow: hidden;
      color: var(--strong);
      font-size: 13px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chat-info-item input,
    .chat-info-item select {
      width: 100%;
      min-width: 0;
      border: 0;
      padding: 0;
      color: var(--strong);
      background: transparent;
      font-size: 13px;
      font-weight: 800;
      outline: none;
      appearance: none;
    }

    .chat-info-item select {
      cursor: pointer;
    }

    .chat-inline-action {
      width: 100%;
    }

    .chat-switch-status-list {
      display: grid;
      gap: 7px;
    }

    .chat-switch-status-list form {
      margin: 0;
    }

    .chat-switch-status {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
      height: auto;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 10px;
      color: var(--muted);
      background: var(--bg);
      font-size: 12px;
      font-weight: 780;
      text-align: left;
      cursor: pointer;
    }

    .chat-switch-status strong {
      flex: 0 0 auto;
      border-radius: 999px;
      padding: 2px 7px;
      color: var(--muted);
      background: var(--surface);
      font-size: 12px;
    }

    .chat-switch-status.enabled {
      color: var(--text);
      border-color: #d7f2e8;
      background: #f0fbf7;
    }

    .chat-switch-status.enabled strong {
      color: #08785f;
      background: #dff7ee;
    }

    .chat-sidebar-form {
      display: grid;
      gap: 9px;
      margin: 0;
    }

    .conversation {
      display: block;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 13px 14px;
      color: inherit;
      text-decoration: none;
    }

    .conversation.active {
      background: var(--surface-soft);
      box-shadow: none;
    }

    .conversation-name {
      font-weight: 800;
    }

    .conversation-last {
      margin-top: 5px;
      color: var(--muted);
      font-size: 12px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chat-directory-list {
      display: grid;
      gap: 8px;
    }

    .chat-directory-item {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 10px 12px;
      background: var(--bg);
    }

    .chat-main {
      display: grid;
      grid-template-rows: auto 1fr auto;
      min-width: 0;
      height: 100vh;
      background: var(--surface);
    }

    .chat-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 64px;
      padding: 10px 20px;
    }

    .chat-model-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      max-width: min(420px, 48vw);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 9px 14px;
      color: var(--text);
      background: var(--surface);
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.06);
      font-size: 16px;
      font-weight: 760;
    }

    .chat-model-pill span:first-child {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .clear-chat-form {
      margin: 0;
    }

    .chat-top-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
    }

    .chat-icon-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 44px;
      height: 42px;
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 0 13px;
      color: var(--text);
      background: var(--surface);
      text-decoration: none;
      font-size: 13px;
      font-weight: 760;
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.05);
    }

    .messages {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 20px;
      min-height: 0;
      overflow-y: auto;
      padding: 28px max(24px, calc((100% - 820px) / 2)) 18px;
      background: var(--surface);
    }

    .messages.empty {
      justify-content: center;
      padding-bottom: 120px;
    }

    .chat-empty-state {
      display: grid;
      justify-items: center;
      gap: 10px;
      color: var(--text);
      text-align: center;
    }

    .chat-empty-state h2 {
      margin: 0;
      font-size: clamp(30px, 4vw, 46px);
      font-weight: 780;
      letter-spacing: 0;
      line-height: 1.16;
    }

    .chat-empty-meta {
      color: var(--muted);
      font-size: 13px;
      font-weight: 680;
    }

    .message {
      align-self: center;
      width: min(100%, 820px);
      border: 0;
      border-radius: 0;
      padding: 0;
      color: var(--text);
      background: transparent;
      box-shadow: none;
    }

    .message.user {
      align-self: flex-end;
      width: auto;
      max-width: min(76%, 720px);
      border-radius: 24px;
      padding: 12px 16px;
      color: var(--text);
      background: var(--surface-soft);
    }

    .message.system {
      align-self: center;
      width: min(92%, 720px);
      border-radius: 18px;
      padding: 11px 14px;
      color: var(--muted);
      background: var(--bg);
      box-shadow: none;
    }

    .message-meta {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 5px;
      font-size: 12px;
      font-weight: 800;
      color: var(--muted);
    }

    .message-text {
      line-height: 1.65;
      font-size: 15px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .message.user .message-meta {
      display: none;
    }

    .message-images {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;
    }

    .message-images img {
      width: min(180px, 100%);
      max-height: 180px;
      border: 1px solid var(--border);
      border-radius: 12px;
      object-fit: cover;
    }

    .composer {
      border: 0;
      padding: 12px max(20px, calc((100% - 820px) / 2)) 22px;
      background: var(--surface);
    }

    .composer-row {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
      align-items: center;
      border: 1px solid var(--border);
      border-radius: 28px;
      padding: 8px 8px 8px 16px;
      background: var(--surface);
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.1);
    }

    .composer textarea {
      width: 100%;
      min-height: 24px;
      max-height: 150px;
      border: 0;
      border-radius: 0;
      padding: 9px 0;
      resize: none;
      color: var(--strong);
      background: transparent;
      line-height: 1.55;
      outline: none;
    }

    .send-stack {
      display: grid;
      gap: 8px;
    }

    .chat-form-actions {
      display: grid;
      gap: 8px;
    }

    .send-button {
      display: grid;
      place-items: center;
      width: 42px;
      height: 42px;
      border: 0;
      border-radius: 999px;
      padding: 0;
      color: #ffffff;
      background: var(--accent);
      font-size: 25px;
      font-weight: 800;
      line-height: 1;
    }

    @media (max-width: 860px) {
      .header {
        align-items: flex-start;
        flex-direction: column;
      }

      .nav {
        width: 100%;
      }

      .nav-link {
        flex: 1;
      }

      .stats,
      .config-layout,
      .ai-fields {
        grid-template-columns: 1fr;
      }

      .section + .section {
        border-left: 0;
        border-right: 0;
        border-top: 1px solid var(--border);
      }

      .chat-layout {
        grid-template-columns: 1fr;
        height: 100vh;
        min-height: 0;
      }

      .chat-config-panel-desktop {
        display: none;
      }

      .chat-config-panel-mobile {
        display: block;
        width: auto;
        height: auto;
        min-height: 0;
        border: 0;
        background: transparent;
        overflow: visible;
      }

      .chat-config-panel-mobile:not([open]) {
        width: auto;
      }

      .chat-config-panel-mobile .chat-config-summary,
      .chat-config-panel-mobile:not([open]) .chat-config-summary {
        justify-content: center;
        width: 48px;
        min-height: 48px;
        height: 48px;
        border: 0;
        border-radius: 999px;
        padding: 0;
        background: var(--bg);
        box-shadow: none;
      }

      .chat-config-panel-mobile .chat-config-summary-main,
      .chat-config-panel-mobile .chat-config-summary-toggle,
      .chat-config-panel-mobile:not([open]) .chat-config-summary-main,
      .chat-config-panel-mobile:not([open]) .chat-config-summary-toggle {
        display: none;
      }

      .chat-config-panel-mobile .chat-menu-icon {
        width: 48px;
        height: 48px;
        background: transparent;
        box-shadow: none;
      }

      .chat-config-panel-mobile[open]::after {
        content: "";
        position: fixed;
        inset: 0;
        z-index: 20;
        background: rgba(15, 23, 42, 0.34);
      }

      .chat-config-panel-mobile[open] .chat-config-summary {
        position: fixed;
        top: 12px;
        left: 12px;
        z-index: 32;
        width: 48px;
        border: 0;
        border-radius: 999px;
        box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
      }

      .chat-config-panel-mobile[open] .chat-config-body {
        position: fixed;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 31;
        width: min(86vw, 360px);
        max-height: none;
        padding: 78px 12px 16px;
        border-right: 1px solid var(--border);
        background: var(--bg);
        box-shadow: 18px 0 40px rgba(15, 23, 42, 0.2);
      }

      .chat-main {
        height: 100vh;
        min-height: 0;
      }

      .chat-head {
        min-height: 70px;
        padding: 12px;
      }

      .chat-model-pill {
        max-width: calc(100vw - 176px);
        padding: 9px 14px;
        font-size: 16px;
      }

      .chat-top-actions {
        gap: 6px;
      }

      .chat-top-actions .clear-chat-form {
        display: none;
      }

      .chat-icon-button {
        width: 48px;
        min-width: 48px;
        height: 48px;
        padding: 0;
        font-size: 12px;
        box-shadow: none;
      }

      .messages {
        padding: 18px 16px 12px;
      }

      .messages.empty {
        padding-bottom: 92px;
      }

      .chat-empty-state h2 {
        font-size: 30px;
      }

      .message {
        width: 100%;
      }

      .message.user {
        max-width: 86%;
      }

      .composer {
        padding: 10px 12px 14px;
      }
    }

    @media (max-width: 620px) {
      .shell {
        width: min(100vw - 20px, 1180px);
        padding-top: 14px;
      }

      .chat-shell {
        width: 100%;
        padding: 0;
      }

      .stats,
      .field-grid,
      .group-fields,
      .ai-fields {
        grid-template-columns: 1fr;
      }

      .message-meta {
        display: grid;
        gap: 3px;
      }

      .message.user .message-meta {
        display: none;
      }

      .toolbar {
        width: 100%;
      }

      .toolbar button {
        flex: 1;
      }
    }
    .shell>.header{display:flex;flex-direction:row;align-items:center;background:linear-gradient(105deg,#277ae0,#65a9f4);color:white;border-radius:13px;padding:10px 18px}
    .header .brand h1,.header .meta{color:white}
    .header .nav{width:auto;flex-shrink:0;background:#ffffff29;border:none}
    .header .nav-link{color:white;white-space:nowrap}
    .header .nav-link.active{background:white;color:#216fd1}
    .chat-shell>.header{border-radius:0;margin:0;height:54px}
    .chat-shell .chat-panel{min-height:0}
    .chat-shell :is(.chat-layout,.chat-main,.chat-config-panel-desktop){height:calc(100vh - 54px);height:calc(100dvh - 54px)}
    .chat-main .messages{background:#f5f7fb}
    .messages .message:not(.user,.system){align-self:flex-start;background:white;padding:13px 17px;border-radius:4px 15px 15px;width:fit-content;max-width:min(85%,800px)}
    .messages .message.user{background:#daebff;border-radius:15px 4px 15px 15px}
    .chat-main .composer-row{border-radius:14px;box-shadow:none}
    .chat-main .composer-row:focus-within{border-color:var(--accent)}
    [data-filter]{padding:10px 12px;width:100%;border-radius:9px;background:var(--surface-soft);border:1px solid var(--border)}
    [data-count]{color:var(--muted);font-size:13px}
    [data-count]:empty,.group-row[hidden],.ai-row[hidden]{display:none}
    .config-index{display:flex;gap:10px;overflow:auto;padding:10px 14px;border-block:1px solid var(--border)}
    .config-index a{white-space:nowrap;background:#eaf3ff;color:var(--accent);border-radius:8px;font-size:13px;padding:8px 12px;text-decoration:none}
    .config-index a:hover{background:#daeaff}
    .config-layout .section{min-width:0}
    @media(max-width:600px){
      .shell>.header{gap:6px;padding:8px 10px}.header .meta,.header .logo{display:none}
      .header .brand h1{font-size:16px}.header .nav-link{padding:7px 11px}
      .panel-head{flex-wrap:wrap}.chat-main .messages{padding-inline:12px}
    }
  `}</style>
);

const ConfigPage = ({
  aiConfigs = [],
  groupConfigs = [],
  currentAI = '',
  currentGuid = 'global',
  redisError = '',
  panelStatus = '',
  panelMessage = '',
  restoreGroupListOpen = true,
  restoreOpenGroups = [],
  restoreAiListOpen = false,
  restoreOpenRows = []
}: Required<
  Pick<
    PanelPreviewProps,
    | 'aiConfigs'
    | 'groupConfigs'
    | 'currentAI'
    | 'currentGuid'
    | 'redisError'
    | 'panelStatus'
    | 'panelMessage'
    | 'restoreGroupListOpen'
    | 'restoreOpenGroups'
    | 'restoreAiListOpen'
    | 'restoreOpenRows'
  >
>) => {
  const selectedAI = currentAI || aiConfigs[0]?.name || '';
  const selectedModel = aiConfigs.find(item => item.name === selectedAI)?.model || aiConfigs[0]?.model || '';
  const runtimeStats = [
    { label: '服务状态', value: '在线', tone: 'green' },
    {
      label: '群配置',
      value: `${groupConfigs.length} 个guid`,
      tone: 'blue'
    },
    { label: 'AI列表', value: `${aiConfigs.length} 个`, tone: 'amber' },
    {
      label: '当前预览',
      value: currentGuid || 'global',
      tone: 'violet'
    }
  ];

  return (
    <>
      <div className='stats'>
        {runtimeStats.map(item => (
          <div className='stat' key={item.label}>
            <div className='stat-label'>{item.label}</div>
            <div className={`stat-value tone-${item.tone}`}>{item.value}</div>
          </div>
        ))}
      </div>

      <section className='panel'>
        <div className='panel-head'>
          <div className='panel-title'>配置管理</div>
          <div className='toolbar'>
            <button className='subtle' type='button' data-reload>
              重新加载
            </button>
          </div>
        </div>
        {panelMessage ? <div className={`notice ${panelStatus === 'error' ? 'error' : 'success'}`}>{panelMessage}</div> : null}
        <nav className='config-index' aria-label='配置分类'>
          <a href='#groups'>群聊配置</a>
          <a href='#models'>模型管理</a>
          <a href='#redis-data'>Redis 数据</a>
          <a href='#config-file'>配置文件</a>
        </nav>
        <div className='config-layout'>
          <div className='section'>
            <details id='groups' className='group-manager' open={restoreGroupListOpen || groupConfigs.length <= 3}>
              <summary className='group-manager-summary'>
                <div className='summary-title'>
                  <span className='summary-main'>群配置</span>
                  <span className='summary-meta'>Redis 群配置视图，共 {groupConfigs.length} 个 guid</span>
                </div>
                <span className='summary-caret' aria-hidden='true'>
                  ›
                </span>
              </summary>
              <div className='source-note'>
                先按 <strong>guid</strong> 查看群配置。展开后修改当前AI、上下文长度和各个开关， 保存时写回这个 guid 对应的 Redis 配置。
              </div>
              <PanelForm action='/panel/action/add-group-config' className='panel-action-form group-add-card' method='post'>
                <div className='group-fields'>
                  <div className='field'>
                    <label htmlFor='new-group-guid'>新增群号 guid</label>
                    <input id='new-group-guid' name='guid' placeholder='例如 123456789' />
                  </div>
                  <div className='field'>
                    <label htmlFor='new-group-ai'>默认AI</label>
                    <select id='new-group-ai' name='currentAI' defaultValue=''>
                      <option value=''>先不指定</option>
                      {aiConfigs.map(item => (
                        <option key={`new-group-${item.name}`} value={item.name}>
                          {item.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className='field'>
                    <label htmlFor='new-group-chat-switch'>聊天总开关</label>
                    <select id='new-group-chat-switch' name='chatSwitch' defaultValue='0'>
                      <option value='0'>先关闭</option>
                      <option value='1'>创建时开启</option>
                    </select>
                  </div>
                </div>
                <div className='group-add-actions'>
                  <div className='group-add-toggle'>创建后会自动出现在下面的群配置列表里。</div>
                  <button className='primary' type='submit'>
                    添加群
                  </button>
                </div>
              </PanelForm>
              <input type='search' data-filter='group' aria-label='查找群配置' placeholder='搜索群 ID 或当前模型' />
              <p role='status' data-count='group'></p>
              <div className='group-list'>
                {groupConfigs.length ? (
                  groupConfigs.map(group => (
                    <details className='group-row' data-guid={group.guid} key={group.guid} open={restoreOpenGroups.includes(group.guid)}>
                      <summary className='group-summary'>
                        <div className='summary-title'>
                          <span className='summary-main'>群号 {group.guid}</span>
                          <span className='summary-meta'>
                            {group.currentAI || '未切换AI'} / {group.model || '未设置模型'} / 已开
                            {countEnabledGroupSwitches(group)} 项
                          </span>
                        </div>
                        <span className='summary-caret' aria-hidden='true'>
                          ›
                        </span>
                      </summary>
                      <div className='group-body'>
                        <PanelForm action='/panel/action/update-group-config' className='panel-action-form' method='post'>
                          <input type='hidden' name='guid' value={group.guid} />
                          <div className='group-fields'>
                            <div className='field'>
                              <label htmlFor={`group-ai-${group.guid}`}>当前AI</label>
                              <select id={`group-ai-${group.guid}`} name='currentAI' defaultValue={group.currentAI}>
                                <option value=''>保持当前</option>
                                {aiConfigs.map(item => (
                                  <option key={`${group.guid}-${item.name}`} value={item.name}>
                                    {item.displayName}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className='field'>
                              <label htmlFor={`group-model-${group.guid}`}>当前模型</label>
                              <input id={`group-model-${group.guid}`} value={group.model || '未设置'} readOnly />
                            </div>
                            <div className='field'>
                              <label htmlFor={`group-context-${group.guid}`}>CAPI上下文长度</label>
                              <input id={`group-context-${group.guid}`} name='capiContextLimit' defaultValue={String(group.capiContextLimit)} />
                            </div>
                          </div>

                          <div className='field' style={{ marginBottom: '12px' }}>
                            <label htmlFor={`group-deep-${group.guid}`}>深度思考</label>
                            <select id={`group-deep-${group.guid}`} name='deepThoughtEffort' defaultValue={group.deepThoughtEffort}>
                              {DEEP_THOUGHT_EFFORTS.map(level => (
                                <option key={level} value={level}>
                                  {level === 'none' ? '关闭 (none)' : level}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className='switch-list'>
                            {panelGroupSwitchDefinitions.map(item => (
                              <div className='switch-row' key={`${group.guid}-${item.key}`}>
                                <div>
                                  <div className='switch-label'>{item.label}</div>
                                  <div className='switch-desc'>{item.desc}</div>
                                </div>
                                <label className='switch' aria-label={`${group.guid}-${item.label}`}>
                                  <input defaultChecked={group.switches[item.key]} name={item.key} type='checkbox' />
                                  <span className='track'></span>
                                </label>
                              </div>
                            ))}
                          </div>

                          <div className='group-form-actions'>
                            <button className='primary' type='submit'>
                              保存本群配置
                            </button>
                          </div>
                        </PanelForm>
                      </div>
                    </details>
                  ))
                ) : (
                  <div className='empty-state'>还没有发现任何 guid 配置。等群聊里产生 AI 配置或开关数据后，这里就会列出来。</div>
                )}
              </div>
            </details>
          </div>

          <div className='section'>
            <h2 className='section-title'>模型预览 · 切换预览不会更改群配置</h2>
            <div className='field-grid'>
              <div className='field'>
                <label htmlFor='current-ai'>当前AI</label>
                <select id='current-ai' defaultValue={selectedAI}>
                  {aiConfigs.length ? (
                    aiConfigs.map(item => (
                      <option data-model={item.model} key={item.name} value={item.name}>
                        {item.displayName}
                      </option>
                    ))
                  ) : (
                    <option value=''>暂无Redis AI配置</option>
                  )}
                </select>
              </div>
              <div className='field'>
                <label htmlFor='model'>模型</label>
                <input id='model' readOnly defaultValue={selectedModel} />
              </div>
            </div>

            <details id='models' className='ai-manager' open={restoreAiListOpen || aiConfigs.length <= 3}>
              <summary className='ai-manager-summary'>
                <div className='summary-title'>
                  <span className='summary-main'>AI列表</span>
                  <span className='summary-meta'>Redis ai:model:*，共 {aiConfigs.length} 个配置</span>
                </div>
                <span className='summary-caret' aria-hidden='true'>
                  ›
                </span>
              </summary>
              <div className='source-note'>
                数据来源：Redis 的 <strong>ai:model:*</strong>。旧版
                <strong> ai:list:*</strong> 会自动归类为 other 并迁移；添加后写入带厂商 ID 的模型键，切换当前会话时写入
                <strong> ai:currentAI:&lt;guid&gt;</strong> 并同步
                <strong> ai:config:&lt;guid&gt;</strong>。当前操作目标：
                <strong> {currentGuid}</strong>。
              </div>
              {redisError ? <div className='error-note'>Redis读取失败：{redisError}</div> : null}
              <div className='ai-manager-actions'>
                <p className='source-note'>
                  添加 AI 请向机器人私聊发送 <code>#添加ai</code>，完成后重新加载列表。
                </p>
              </div>
              <input type='search' data-filter='ai' aria-label='查找模型' placeholder='搜索名称、模型或主机' />
              <p role='status' data-count='ai'></p>
              <div className='ai-list'>
                {aiConfigs.length ? (
                  aiConfigs.map(item => (
                    <details className='ai-row' data-ai-name={item.name} key={item.name} open={restoreOpenRows.includes(item.name)}>
                      <summary className='ai-row-summary'>
                        <div className='summary-title'>
                          <span className='summary-main'>{item.displayName}</span>
                          <span className='summary-meta'>
                            {item.model || '未设置模型'} / {item.host || '未设置host'}
                          </span>
                        </div>
                        <span className='summary-caret' aria-hidden='true'>
                          ›
                        </span>
                      </summary>
                      <div className='ai-row-body'>
                        <div className='ai-row-actions'>
                          <PanelForm action='/panel/action/use-ai' className='panel-action-form' method='post'>
                            <input type='hidden' name='name' value={item.name} />
                            <input type='hidden' name='guid' value={currentGuid} />
                            <button className='primary' type='submit'>
                              使用这个AI
                            </button>
                          </PanelForm>
                          <PanelForm action='/panel/action/delete-ai' className='panel-action-form' method='post'>
                            <input type='hidden' name='name' value={item.name} />
                            <button className='subtle danger' type='submit'>
                              删除AI
                            </button>
                          </PanelForm>
                        </div>
                        <div className='ai-fields'>
                          <div className='field'>
                            <label htmlFor={`ai-name-${item.name}`}>AI名称</label>
                            <input readOnly id={`ai-name-${item.name}`} defaultValue={item.name} />
                          </div>
                          <div className='field'>
                            <label htmlFor={`ai-host-${item.name}`}>主机地址 host</label>
                            <input readOnly id={`ai-host-${item.name}`} defaultValue={item.host} />
                          </div>
                          <div className='field'>
                            <label htmlFor={`ai-key-${item.name}`}>api_key</label>
                            <input readOnly id={`ai-key-${item.name}`} type='password' defaultValue={item.key} />
                          </div>
                          <div className='field'>
                            <label htmlFor={`ai-model-${item.name}`}>模型</label>
                            <input readOnly id={`ai-model-${item.name}`} defaultValue={item.model} />
                          </div>
                        </div>
                      </div>
                    </details>
                  ))
                ) : (
                  <div className='empty-state'>Redis 中还没有 AI 模型配置，可通过 #添加ai 或后续面板表单创建。</div>
                )}
              </div>
            </details>

            <h2 id='redis-data' className='section-title'>
              Redis数据预览
            </h2>
            <textarea readOnly className='editor' spellCheck={false} defaultValue={createRedisPreview(aiConfigs, currentAI, redisError)} />

            <h2 id='config-file' className='section-title'>
              配置文件示例 · 只读
            </h2>
            <textarea readOnly className='editor' spellCheck={false} defaultValue={configValue} />
          </div>
        </div>
      </section>
    </>
  );
};

const ChatPage = ({
  aiConfigs = [],
  currentAI = '',
  chatGuid = 'global',
  chatUserId = 'webuser',
  chatNickname = chatUserId,
  chatModel = '',
  groupGuidOptions = [],
  workspaceNames = [],
  promptOptions = [],
  currentPrompt = '',
  chatMessages = [],
  currentGroupConfig = null,
  panelStatus = '',
  panelMessage = '',
  chatConfigOpen = false
}: {
  aiConfigs?: AIConfigDraft[];
  currentAI?: string;
  chatGuid?: string;
  chatUserId?: string;
  chatNickname?: string;
  chatModel?: string;
  groupGuidOptions?: string[];
  workspaceNames?: string[];
  promptOptions?: PromptOption[];
  currentPrompt?: string;
  chatMessages?: PanelChatMessage[];
  currentGroupConfig?: PanelGroupConfigDraft | null;
  panelStatus?: string;
  panelMessage?: string;
  chatConfigOpen?: boolean;
}) => {
  const chatHref = `/panel/chat?guid=${encodeURIComponent(chatGuid)}&userId=${encodeURIComponent(chatUserId)}&nickname=${encodeURIComponent(chatNickname)}`;
  const modelLabel = chatModel || currentAI || 'AI Chat';
  const hasMessages = chatMessages.length > 0;

  return (
    <section className='panel chat-panel'>
      {panelMessage ? <div className={`notice ${panelStatus === 'error' ? 'error' : 'success'}`}>{panelMessage}</div> : null}
      <div className='chat-layout'>
        <ChatConfigPanel
          aiConfigs={aiConfigs}
          currentAI={currentAI}
          chatGuid={chatGuid}
          chatUserId={chatUserId}
          chatNickname={chatNickname}
          chatModel={chatModel}
          groupGuidOptions={groupGuidOptions}
          workspaceNames={workspaceNames}
          promptOptions={promptOptions}
          currentPrompt={currentPrompt}
          currentGroupConfig={currentGroupConfig}
          chatHref={chatHref}
          idPrefix='desktop'
          className='chat-config-panel chat-config-panel-desktop'
          defaultOpen
        />

        <div className='chat-main'>
          <div className='chat-head'>
            <ChatConfigPanel
              aiConfigs={aiConfigs}
              currentAI={currentAI}
              chatGuid={chatGuid}
              chatUserId={chatUserId}
              chatNickname={chatNickname}
              chatModel={chatModel}
              groupGuidOptions={groupGuidOptions}
              workspaceNames={workspaceNames}
              promptOptions={promptOptions}
              currentPrompt={currentPrompt}
              currentGroupConfig={currentGroupConfig}
              chatHref={chatHref}
              idPrefix='mobile'
              className='chat-config-panel chat-config-panel-mobile'
              defaultOpen={chatConfigOpen}
            />
            <div className='chat-model-pill'>
              <span>{modelLabel}</span>
            </div>
            <div className='chat-top-actions'>
              <PanelLink className='chat-icon-button' href={chatHref} aria-label='刷新'>
                刷新
              </PanelLink>
              <PanelForm action='/panel/action/clear-chat' className='clear-chat-form' method='post'>
                <input type='hidden' name='guid' value={chatGuid} />
                <input type='hidden' name='userId' value={chatUserId} />
                <input type='hidden' name='nickname' value={chatNickname} />
                <button className='chat-icon-button' type='submit' aria-label='清空聊天'>
                  清空
                </button>
              </PanelForm>
            </div>
          </div>

          <div className={`messages ${hasMessages ? '' : 'empty'}`}>
            {hasMessages ? (
              chatMessages.map((item, index) => (
                <div className={`message ${item.from}`} key={`${item.from}-${index}-${item.time}`}>
                  <div className='message-meta'>
                    <span>{item.name}</span>
                    <span>{item.time}</span>
                  </div>
                  {item.text ? <div className='message-text'>{item.text}</div> : null}
                  {item.images?.length ? (
                    <div className='message-images'>
                      {item.images.map((image, imageIndex) => (
                        <PanelImage alt='AI回复图片' key={`${image}-${imageIndex}`} src={image} />
                      ))}
                    </div>
                  ) : null}
                </div>
              ))
            ) : (
              <div className='chat-empty-state'>
                <h2>有什么可以帮忙的？</h2>
                <div className='chat-empty-meta'>
                  群号 {chatGuid} / {chatNickname}({chatUserId})
                </div>
              </div>
            )}
          </div>

          <div className='composer'>
            <PanelForm action='/panel/action/chat' className='chat-composer-form' method='post'>
              <input type='hidden' name='guid' value={chatGuid} />
              <input type='hidden' name='userId' value={chatUserId} />
              <input type='hidden' name='nickname' value={chatNickname} />
              <div className='composer-row'>
                <textarea aria-label='聊天输入' name='message' placeholder='输入消息...' required defaultValue='' />
                <div className='chat-form-actions'>
                  <button className='send-button' type='submit' aria-label='发送'>
                    ↑
                  </button>
                </div>
              </div>
            </PanelForm>
          </div>
        </div>
      </div>
    </section>
  );
};

const PanelStateScript = ({ restoreScrollY }: { restoreScrollY?: number }) => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(function () {
  document.querySelectorAll(".config-index a").forEach(function(link){
    link.addEventListener("click",function(){
      var target = document.querySelector(link.hash);
      if(target && target.tagName === "DETAILS") target.open = true;
    });
  });
  document.querySelectorAll("[data-filter]").forEach(function (input) {
    input.addEventListener("input", function () {
      var kind = input.dataset.filter;
      var query = input.value.trim().toLowerCase();
      var matches = 0;
      document.querySelectorAll("." + kind + "-row").forEach(function (row) {
        var title = row.querySelector("summary").textContent;
        row.hidden = !(title + " " + (row.dataset.guid || row.dataset.aiName || "")).toLowerCase().includes(query);
        if (!row.hidden) matches++;
      });
      document.querySelector('[data-count="' + kind + '"]').textContent = !query ? "" : matches ? "找到 " + matches + " 项" : "没有匹配结果";
    });
  });
  var reload = document.querySelector("[data-reload]");
  if (reload) reload.addEventListener("click", function () {
    if (window.confirm("重新加载会丢弃未提交的修改，继续吗？")) window.location.reload();
  });
  var picker = document.querySelector("#current-ai");
  if (picker) picker.addEventListener("change", function () {
    document.querySelector("#model").value = picker.selectedOptions[0].dataset.model || "";
  });
  var restoreScrollY = ${Number.isFinite(restoreScrollY) ? restoreScrollY : 'null'};

  function upsertHidden(form, name, value) {
    var input = form.querySelector('input[name="' + name + '"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      form.appendChild(input);
    }
    input.value = value;
  }

  function capturePanelState(event) {
    var form = event.target;
    if (!form || !form.matches) {
      return;
    }

    var mobileChatPanel = document.querySelector(".chat-config-panel-mobile");
    if (mobileChatPanel && form.closest && form.closest(".chat-panel")) {
      upsertHidden(
        form,
        "chatConfigOpen",
        mobileChatPanel.open ? "1" : "0",
      );
    }

    if (!form.matches("form.panel-action-form")) {
      return;
    }

    var groupManager = document.querySelector("details.group-manager");
    var manager = document.querySelector("details.ai-manager");
    var openGroups = Array.prototype.slice
      .call(document.querySelectorAll("details.group-row[open]"))
      .map(function (row) {
        return row.getAttribute("data-guid") || "";
      })
      .filter(Boolean);
    var openRows = Array.prototype.slice
      .call(document.querySelectorAll("details.ai-row[open]"))
      .map(function (row) {
        return row.getAttribute("data-ai-name") || "";
      })
      .filter(Boolean);

    upsertHidden(form, "panelOpenGroups", JSON.stringify(openGroups));
    upsertHidden(
      form,
      "panelGroupListOpen",
      groupManager && groupManager.open ? "1" : "0",
    );
    upsertHidden(form, "panelAiListOpen", manager && manager.open ? "1" : "0");
    upsertHidden(form, "panelOpenRows", JSON.stringify(openRows));
    upsertHidden(
      form,
      "panelScrollY",
      String(
        window.scrollY ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0,
      ),
    );
  }

  function restorePanelScroll() {
    if (!Number.isFinite(restoreScrollY)) return;
    requestAnimationFrame(function () {
      setTimeout(function () {
        window.scrollTo(0, restoreScrollY);
      }, 0);
    });
  }

  document.addEventListener("change", function (event) {
    var target = event.target;
    if (!target || !target.form) return;
    if (target.form.getAttribute("data-auto-submit") !== "change") return;
    if (typeof target.form.requestSubmit === "function") {
      target.form.requestSubmit();
    } else {
      target.form.submit();
    }
  });

  document.addEventListener(
    "focusout",
    function (event) {
      var target = event.target;
      if (!target || !target.form) return;
      if (target.form.getAttribute("data-auto-submit") !== "blur") return;
      if (
        target.tagName !== "INPUT" ||
        target.type === "hidden" ||
        target.value === target.defaultValue
      ) {
        return;
      }
      if (typeof target.form.requestSubmit === "function") {
        target.form.requestSubmit();
      } else {
        target.form.submit();
      }
    },
    true,
  );

  document.addEventListener("keydown", function (event) {
    var target = event.target;
    if (!target || !target.form) return;
    if (target.form.getAttribute("data-auto-submit") !== "blur") return;
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    if (target.tagName !== "INPUT") return;
    event.preventDefault();
    if (typeof target.form.requestSubmit === "function") {
      target.form.requestSubmit();
    } else {
      target.form.submit();
    }
  });

  document.addEventListener("submit", capturePanelState, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", restorePanelScroll);
  } else {
    restorePanelScroll();
  }
})();
`
    }}
  />
);

const PanelNoticeScript = () => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(function () {
  var notices = Array.prototype.slice.call(document.querySelectorAll(".notice"));
  if (!notices.length) return;

  function cleanNoticeParams() {
    try {
      var url = new URL(window.location.href);
      var changed = false;
      ["panelStatus", "panelMessage"].forEach(function (key) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      });
      if (!changed || !window.history || !window.history.replaceState) return;
      var query = url.searchParams.toString();
      window.history.replaceState(null, "", url.pathname + (query ? "?" + query : "") + url.hash);
    } catch {}
  }

  setTimeout(function () {
    notices.forEach(function (notice) {
      notice.classList.add("is-hiding");
      setTimeout(function () {
        if (notice.parentNode) notice.parentNode.removeChild(notice);
      }, 220);
    });
    cleanNoticeParams();
  }, 2600);
})();
`
    }}
  />
);

const PanelChatScript = () => (
  <script
    data-panel-base-path={useContext(PanelBasePath)}
    dangerouslySetInnerHTML={{
      __html: `
(function () {
  var basePath = document.currentScript.dataset.panelBasePath || "";
  var form = document.querySelector(".chat-composer-form");
  var messages = document.querySelector(".messages");
  if (!form || !messages || !window.fetch || !window.ReadableStream) return;

  var textarea = form.querySelector('textarea[name="message"]');
  var sendButton = form.querySelector(".send-button");
  var streamMessage = null;

  function getTime() {
    var now = new Date();
    return String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  }

  function activateMessages() {
    messages.classList.remove("empty");
    var empty = messages.querySelector(".chat-empty-state");
    if (empty) empty.remove();
  }

  function scrollMessages() {
    messages.scrollTop = messages.scrollHeight;
  }

  function appendText(parent, className, text) {
    var node = document.createElement("div");
    node.className = className;
    node.textContent = text || "";
    parent.appendChild(node);
    return node;
  }

  function renderImages(parent, images) {
    if (!images || !images.length) return;
    var wrap = document.createElement("div");
    wrap.className = "message-images";
    images.forEach(function (src) {
      if (!src) return;
      var img = document.createElement("img");
      img.alt = "AI回复图片";
      img.src = src.startsWith("/") && !src.startsWith("//") ? basePath + src : src;
      wrap.appendChild(img);
    });
    if (wrap.childNodes.length) parent.appendChild(wrap);
  }

  function createMessage(message) {
    activateMessages();
    var item = document.createElement("div");
    item.className = "message " + (message.from || "system");
    var meta = document.createElement("div");
    meta.className = "message-meta";
    appendText(meta, "", message.name || "");
    appendText(meta, "", message.time || getTime());
    item.appendChild(meta);
    appendText(item, "message-text", message.text || "");
    renderImages(item, message.images || []);
    messages.appendChild(item);
    scrollMessages();
    return item;
  }

  function ensureStreamMessage() {
    if (streamMessage && streamMessage.isConnected) return streamMessage;
    streamMessage = createMessage({
      from: "bot",
      name: "aichatbot",
      text: "",
      time: getTime(),
    });
    streamMessage.setAttribute("data-streaming", "1");
    return streamMessage;
  }

  function appendDelta(text) {
    if (!text) return;
    var item = ensureStreamMessage();
    var textNode = item.querySelector(".message-text");
    if (!textNode) textNode = appendText(item, "message-text", "");
    textNode.textContent += text;
    scrollMessages();
  }

  function replaceStreamMessage(message) {
    if (!streamMessage || !streamMessage.isConnected) {
      createMessage(message);
      return;
    }
    var next = createMessage(message);
    messages.insertBefore(next, streamMessage);
    streamMessage.remove();
    streamMessage = null;
    scrollMessages();
  }

  function clearStreamMessage() {
    if (streamMessage && streamMessage.isConnected) {
      streamMessage.remove();
    }
    streamMessage = null;
    scrollMessages();
  }

  function handleStreamEvent(event) {
    if (!event || !event.type) return;
    if (event.type === "delta") {
      appendDelta(event.text || "");
      return;
    }
    if (event.type === "replace") {
      replaceStreamMessage(event.message || {});
      return;
    }
    if (event.type === "clear") {
      clearStreamMessage();
      return;
    }
    if (event.type === "message") {
      createMessage(event.message || {});
      return;
    }
    if (event.type === "error") {
      createMessage({
        from: "system",
        name: "系统",
        text: event.message || "发送失败",
        time: getTime(),
      });
    }
  }

  async function readEventStream(response) {
    if (!response.body) return;
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";

    while (true) {
      var result = await reader.read();
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      var lines = buffer.split("\\n");
      buffer = lines.pop() || "";
      lines.forEach(function (line) {
        if (!line.trim()) return;
        try {
          handleStreamEvent(JSON.parse(line));
        } catch {}
      });
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      try {
        handleStreamEvent(JSON.parse(buffer));
      } catch {}
    }
  }

  function resizeTextarea() {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 150) + "px";
  }

  if (textarea) {
    textarea.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit();
      } else {
        form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });
    textarea.addEventListener("input", resizeTextarea);
    resizeTextarea();
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!textarea || (sendButton && sendButton.disabled)) return;
    var text = textarea.value.trim();
    if (!text) return;

    var formData = new FormData(form);
    var body = new URLSearchParams();
    body.set("guid", String(formData.get("guid") || ""));
    body.set("userId", String(formData.get("userId") || ""));
    body.set("nickname", String(formData.get("nickname") || ""));
    body.set("message", text);
    createMessage({
      from: "user",
      name: String(formData.get("nickname") || formData.get("userId") || "webuser"),
      text: text,
      time: getTime(),
    });
    textarea.value = "";
    resizeTextarea();
    if (sendButton) sendButton.disabled = true;

    try {
      var response = await fetch(basePath + "/panel/action/chat/stream", {
        method: "POST",
        body: body,
        headers: {
          Accept: "application/x-ndjson",
        },
      });
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      await readEventStream(response);
    } catch (error) {
      if (!textarea.value) {
        textarea.value = text;
        resizeTextarea();
      }
      createMessage({
        from: "system",
        name: "系统",
        text: "发送失败：" + (error && error.message ? error.message : String(error)),
        time: getTime(),
      });
    } finally {
      if (sendButton) sendButton.disabled = false;
      if (textarea) textarea.focus();
    }
  });
})();
`
    }}
  />
);

export default function PanelPreview({
  page = 'config',
  aiConfigs = [],
  groupConfigs = [],
  currentAI = '',
  currentGuid = 'global',
  redisError = '',
  panelStatus = '',
  panelMessage = '',
  restoreGroupListOpen = true,
  restoreOpenGroups = [],
  restoreAiListOpen = false,
  restoreOpenRows = [],
  restoreScrollY,
  chatGuid = currentGuid,
  chatUserId = 'webuser',
  chatNickname = chatUserId,
  chatModel = '',
  groupGuidOptions = [],
  workspaceNames = [],
  promptOptions = [],
  currentPrompt = '',
  chatMessages = [],
  currentGroupConfig = null,
  chatConfigOpen = false
}: PanelPreviewProps) {
  return (
    <html>
      <head>
        <meta name='viewport' content='width=device-width, initial-scale=1' />
        <title>AlemonJS AI 面板</title>
        <AppStyle />
      </head>
      <body>
        <main className={`shell ${page === 'chat' ? 'chat-shell' : ''}`}>
          <header className={`header ${page === 'chat' ? 'chat-page-header' : ''}`}>
            <div className='brand'>
              <div className='logo'>AI</div>
              <div>
                <h1>AI Chat</h1>
                <div className='meta'>对话工作台</div>
              </div>
            </div>
            {renderNav(page)}
          </header>

          {page === 'chat' ? (
            <ChatPage
              aiConfigs={aiConfigs}
              currentAI={currentAI}
              chatGuid={chatGuid}
              chatUserId={chatUserId}
              chatNickname={chatNickname}
              chatModel={chatModel}
              groupGuidOptions={groupGuidOptions}
              workspaceNames={workspaceNames}
              promptOptions={promptOptions}
              currentPrompt={currentPrompt}
              chatMessages={chatMessages}
              currentGroupConfig={currentGroupConfig}
              panelStatus={panelStatus}
              panelMessage={panelMessage}
              chatConfigOpen={chatConfigOpen}
            />
          ) : (
            <ConfigPage
              aiConfigs={aiConfigs}
              groupConfigs={groupConfigs}
              currentAI={currentAI}
              currentGuid={currentGuid}
              redisError={redisError}
              panelStatus={panelStatus}
              panelMessage={panelMessage}
              restoreGroupListOpen={restoreGroupListOpen}
              restoreOpenGroups={restoreOpenGroups}
              restoreAiListOpen={restoreAiListOpen}
              restoreOpenRows={restoreOpenRows}
            />
          )}
        </main>
        <PanelStateScript restoreScrollY={restoreScrollY} />
        <PanelNoticeScript />
        {page === 'chat' ? <PanelChatScript /> : null}
      </body>
    </html>
  );
}
