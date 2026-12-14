import { h, ref, computed, onMounted, onUnmounted, onActivated, resolveComponent } from 'vue';
import { send } from '@koishijs/client';

const MAX_COMMAND_LENGTH = 200;
const MAX_LABEL_LENGTH = 32;
const STYLE_ELEMENT_ID = 'qq-button-menu-styles';
const DATALIST_ID = 'qqbm-discovered-commands';

const REASON_MESSAGES = {
  unauthorized: '需要管理员权限，请重新登录控制台后重试。',
  'not implemented': '菜单配置接口未就绪，请确认 koishi-plugin-qq-button-menu 已启用并刷新页面。',
  timeout: '控制台请求超时，请检查 Koishi 连接后重试。',
};

const MODE_OPTIONS = [
  ['auto', '自动', '群聊优先回调，未订阅回调时预填，私聊直接发送指令'],
  ['execute', '直接执行', '群聊优先回调，未订阅回调或私聊时直接发送指令'],
  ['input', '仅预填', '仅将命令填入输入框，便于补充参数'],
];

const SCOPE_OPTIONS = [
  ['both', '私聊与群聊'],
  ['group', '仅群聊'],
  ['direct', '仅私聊'],
];

const CHAT_PERSPECTIVES = [
  ['group', '群聊'],
  ['direct', '私聊'],
];

const ROLE_PERSPECTIVES = [
  ['user', '普通用户'],
  ['admin', '管理员'],
];

const CALLBACK_PERSPECTIVES = [
  ['on', '有回调'],
  ['off', '无回调'],
];

const MODE_LABELS = Object.fromEntries(MODE_OPTIONS.map(([v, label]) => [v, label]));
const SCOPE_LABELS = Object.fromEntries(SCOPE_OPTIONS);
const MODE_HINTS = Object.fromEntries(MODE_OPTIONS.map(([v, , hint]) => [v, hint]));

const ICON_PATHS = {
  refresh: ['M2.5 8a5.5 5.5 0 0 1 9.4-3.9L13.5 5.5', 'M13.5 2.5v3h-3', 'M13.5 8a5.5 5.5 0 0 1-9.4 3.9L2.5 10.5', 'M2.5 13.5v-3h3'],
  check: ['M3.5 8.5l3 3 6-6.5'],
  warning: ['M8 2.3L14.2 13.2H1.8L8 2.3z', 'M8 6.2v3.6', 'M8 11.6h.01'],
  search: ['M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M14 14l-3.2-3.2'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  plus: ['M8 3v10', 'M3 8h10'],
  chevronUp: ['M4 10l4-4 4 4'],
  chevronDown: ['M4 6l4 4 4-4'],
  chevronRight: ['M6 4l4 4-4 4'],
  arrowUp: ['M8 12.5V3.5', 'M4.5 7L8 3.5 11.5 7'],
  arrowDown: ['M8 3.5v9', 'M4.5 9L8 12.5 11.5 9'],
  trash: ['M3 4.5h10', 'M6 4.5V3h4v1.5', 'M4.5 4.5l.6 8.5h5.8l.6-8.5'],
  grip: ['M6 4.5h.01', 'M10 4.5h.01', 'M6 8h.01', 'M10 8h.01', 'M6 11.5h.01', 'M10 11.5h.01'],
  image: ['M2.5 3.5h11v9h-11z', 'M5.5 6.8a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6z', 'M3.5 11.5l3-3 2.2 2.2 2-2 2.8 2.8'],
  link: ['M6.5 4.5h-2a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2v-2', 'M9.5 2.5h4v4', 'M7.5 8.5l6-6'],
};

const CSS_TEXT = `
.qqbm-page {
  --qqbm-surface: var(--k-card-bg, rgba(128, 128, 128, 0.04));
  --qqbm-surface-inset: var(--el-fill-color-light, rgba(128, 128, 128, 0.08));
  --qqbm-surface-hover: var(--el-fill-color, rgba(128, 128, 128, 0.13));
  --qqbm-border: var(--k-color-divider, rgba(128, 128, 128, 0.22));
  --qqbm-border-strong: var(--el-border-color, rgba(128, 128, 128, 0.36));
  --qqbm-divider: var(--k-color-divider, rgba(128, 128, 128, 0.16));
  --qqbm-accent: var(--el-color-primary, #6366f1);
  --qqbm-accent-soft: color-mix(in srgb, var(--qqbm-accent) 14%, transparent);
  --qqbm-accent-border: color-mix(in srgb, var(--qqbm-accent) 48%, transparent);
  --qqbm-success: var(--el-color-success, #52c41a);
  --qqbm-warning: var(--el-color-warning, #e6a23c);
  --qqbm-danger: var(--el-color-danger, #f56c6c);
  --qqbm-muted: var(--el-text-color-secondary, rgba(154, 160, 172, 0.92));
  max-width: 1180px;
  margin: 0 auto;
  padding: 20px 24px 44px;
  line-height: 1.5;
  font-size: 13px;
  box-sizing: border-box;
}
.qqbm-page *, .qqbm-page *::before, .qqbm-page *::after { box-sizing: border-box; }
.qqbm-page ::selection { background: var(--qqbm-accent-soft); }
.qqbm-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.qqbm-num { font-variant-numeric: tabular-nums; }

.qqbm-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px 20px;
  margin-bottom: 16px;
}
.qqbm-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.qqbm-title {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.015em;
  margin: 0;
}
.qqbm-subtitle {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--qqbm-muted);
}
.qqbm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.qqbm-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.5;
  border: 1px solid var(--qqbm-border);
  background: var(--qqbm-surface-inset);
  color: var(--qqbm-muted);
  white-space: nowrap;
}
.qqbm-pill--accent {
  border-color: var(--qqbm-accent-border);
  background: var(--qqbm-accent-soft);
  color: inherit;
}
.qqbm-pill--warning {
  border-color: color-mix(in srgb, var(--qqbm-warning) 42%, transparent);
  background: color-mix(in srgb, var(--qqbm-warning) 14%, transparent);
  color: var(--qqbm-warning);
}
.qqbm-pill--success {
  border-color: color-mix(in srgb, var(--qqbm-success) 38%, transparent);
  background: color-mix(in srgb, var(--qqbm-success) 13%, transparent);
  color: var(--qqbm-success);
}
.qqbm-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.qqbm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--qqbm-border-strong);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease;
}
.qqbm-btn:hover:not(:disabled) {
  background: var(--qqbm-surface-hover);
  border-color: var(--qqbm-muted);
}
.qqbm-btn:active:not(:disabled) { transform: translateY(0.5px); }
.qqbm-btn:focus-visible,
.qqbm-input:focus-visible,
.qqbm-select:focus-visible,
.qqbm-switch:focus-visible,
.qqbm-section-pill:focus-visible,
.qqbm-seg-btn:focus-visible {
  outline: 2px solid var(--qqbm-accent);
  outline-offset: 2px;
}
.qqbm-btn:disabled { opacity: 0.42; cursor: not-allowed; }
.qqbm-btn--primary {
  background: color-mix(in srgb, var(--qqbm-accent) 86%, #000);
  border-color: color-mix(in srgb, var(--qqbm-accent) 86%, #000);
  color: #fff;
}
.qqbm-btn--primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--qqbm-accent) 76%, #000);
  border-color: color-mix(in srgb, var(--qqbm-accent) 76%, #000);
}
.qqbm-btn--soft {
  background: var(--qqbm-accent-soft);
  border-color: var(--qqbm-accent-border);
  color: inherit;
}
.qqbm-btn--soft:hover:not(:disabled) {
  background: color-mix(in srgb, var(--qqbm-accent) 22%, transparent);
  border-color: var(--qqbm-accent);
}
.qqbm-btn--danger {
  background: var(--qqbm-danger);
  border-color: var(--qqbm-danger);
  color: #fff;
}
.qqbm-btn--danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--qqbm-danger) 88%, #000);
}
.qqbm-btn--ghost {
  border-color: transparent;
  color: var(--qqbm-muted);
  height: 28px;
  padding: 0 8px;
  font-size: 12px;
}
.qqbm-btn--ghost:hover:not(:disabled) {
  color: inherit;
  background: var(--qqbm-surface-hover);
  border-color: transparent;
}
.qqbm-btn--icon,
.qqbm-btn--icon-danger {
  width: 28px;
  height: 28px;
  padding: 0;
  border-color: transparent;
  color: var(--qqbm-muted);
}
.qqbm-btn--icon:hover:not(:disabled) {
  color: inherit;
  background: var(--qqbm-surface-hover);
  border-color: transparent;
}
.qqbm-btn--icon-danger:hover:not(:disabled) {
  color: var(--qqbm-danger);
  background: color-mix(in srgb, var(--qqbm-danger) 14%, transparent);
  border-color: transparent;
}
.qqbm-btn--sm { height: 28px; padding: 0 10px; font-size: 12px; }

.qqbm-alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 10px;
  margin-bottom: 14px;
  font-size: 12.5px;
  border: 1px solid transparent;
}
.qqbm-alert-body {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.qqbm-alert--info {
  background: var(--qqbm-accent-soft);
  border-color: var(--qqbm-accent-border);
  color: var(--qqbm-accent);
}
.qqbm-alert--danger {
  background: color-mix(in srgb, var(--qqbm-danger) 13%, transparent);
  border-color: color-mix(in srgb, var(--qqbm-danger) 38%, transparent);
  color: var(--qqbm-danger);
}
.qqbm-alert--warning {
  background: color-mix(in srgb, var(--qqbm-warning) 13%, transparent);
  border-color: color-mix(in srgb, var(--qqbm-warning) 42%, transparent);
  color: var(--qqbm-warning);
}

.qqbm-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  gap: 18px;
  align-items: start;
}
.qqbm-main-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.qqbm-panel {
  border: 1px solid var(--qqbm-border);
  border-radius: 12px;
  background: var(--qqbm-surface);
  overflow: hidden;
  transition: box-shadow 220ms ease, border-color 220ms ease;
}
.qqbm-panel.is-highlighted {
  border-color: var(--qqbm-accent);
  box-shadow: 0 0 0 2px var(--qqbm-accent-soft);
}
.qqbm-panel-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--qqbm-divider);
}
.qqbm-panel-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.qqbm-panel-title {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
}
.qqbm-panel-meta {
  font-size: 12px;
  color: var(--qqbm-muted);
}

.qqbm-section-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 14px 16px;
}
.qqbm-section-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--qqbm-border-strong);
  background: transparent;
  color: var(--qqbm-muted);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: all 150ms ease;
}
.qqbm-section-pill:hover {
  border-color: var(--qqbm-accent-border);
  color: inherit;
}
.qqbm-section-pill.is-active {
  border-color: var(--qqbm-accent-border);
  background: var(--qqbm-accent-soft);
  color: inherit;
}
.qqbm-section-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1px solid var(--qqbm-border-strong);
  color: transparent;
  transition: all 150ms ease;
}
.qqbm-section-pill.is-active .qqbm-section-check {
  background: var(--qqbm-accent);
  border-color: var(--qqbm-accent);
  color: #fff;
}

.qqbm-btn-list {
  display: flex;
  flex-direction: column;
}
.qqbm-btn-row {
  border-bottom: 1px solid var(--qqbm-divider);
  transition: background-color 150ms ease, opacity 150ms ease, box-shadow 200ms ease;
}
.qqbm-btn-row:last-child { border-bottom: none; }
.qqbm-btn-row.is-disabled .qqbm-row-label,
.qqbm-btn-row.is-disabled .qqbm-row-cmd { opacity: 0.52; }
.qqbm-btn-row.is-drag-over {
  box-shadow: inset 0 2px 0 var(--qqbm-accent);
  background: var(--qqbm-accent-soft);
}
.qqbm-btn-row.is-highlighted {
  background: var(--qqbm-accent-soft);
}
.qqbm-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  cursor: pointer;
}
.qqbm-row-head:hover { background: var(--qqbm-surface-inset); }
.qqbm-row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.qqbm-drag-grip {
  display: inline-flex;
  align-items: center;
  color: var(--qqbm-muted);
  opacity: 0.55;
  cursor: grab;
  flex-shrink: 0;
}
.qqbm-row-head:hover .qqbm-drag-grip { opacity: 0.95; }
.qqbm-row-index {
  font-size: 11.5px;
  color: var(--qqbm-muted);
  min-width: 18px;
  flex-shrink: 0;
}
.qqbm-row-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.qqbm-row-label {
  font-weight: 600;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
.qqbm-row-label.is-placeholder {
  font-weight: 400;
  font-style: italic;
  color: var(--qqbm-muted);
}
.qqbm-row-cmd {
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--qqbm-surface-inset);
  color: var(--qqbm-muted);
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qqbm-row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.qqbm-row-divider {
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--qqbm-divider);
}
.qqbm-chevron {
  transition: transform 160ms ease;
}
.qqbm-chevron.is-open { transform: rotate(90deg); }

.qqbm-row-detail {
  padding: 14px 16px 16px;
  background: var(--qqbm-surface-inset);
  border-top: 1px solid var(--qqbm-divider);
}
.qqbm-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
}
.qqbm-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.qqbm-field-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.qqbm-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--qqbm-muted);
}
.qqbm-field-hint {
  font-size: 11.5px;
  color: var(--qqbm-muted);
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 17px;
}
.qqbm-field-hint--ok { color: var(--qqbm-success); }
.qqbm-field-hint--warn { color: var(--qqbm-warning); }

.qqbm-input,
.qqbm-select {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--qqbm-border-strong);
  background: var(--qqbm-surface);
  color: inherit;
  font: inherit;
  font-size: 12.5px;
  transition: border-color 150ms ease, background-color 150ms ease;
}
.qqbm-input:hover, .qqbm-select:hover { border-color: var(--qqbm-muted); }
.qqbm-select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.qqbm-select {
  appearance: none;
  padding-right: 28px;
  cursor: pointer;
}
.qqbm-select option {
  background: var(--el-bg-color-overlay, #232428);
  color: var(--el-text-color-primary, #f2f3f5);
}
.qqbm-select-arrow {
  position: absolute;
  right: 9px;
  pointer-events: none;
  color: var(--qqbm-muted);
  display: inline-flex;
}

.qqbm-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--qqbm-border);
  background: var(--qqbm-surface);
  gap: 2px;
}
.qqbm-seg--full { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; width: 100%; }
.qqbm-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--qqbm-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease;
}
.qqbm-seg-btn:hover:not(.is-active) { color: inherit; }
.qqbm-seg-btn.is-active {
  background: color-mix(in srgb, var(--qqbm-accent) 22%, var(--qqbm-surface));
  color: inherit;
  box-shadow: inset 0 0 0 1px var(--qqbm-accent-border);
}

.qqbm-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 32px;
  height: 18px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--qqbm-border-strong);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 150ms ease;
}
.qqbm-switch.is-checked { background: var(--qqbm-accent); }
.qqbm-switch-thumb {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: transform 150ms ease;
}
.qqbm-switch.is-checked .qqbm-switch-thumb { transform: translateX(14px); }

.qqbm-perm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  margin-top: 10px;
  border-radius: 8px;
  border: 1px solid var(--qqbm-border);
  background: var(--qqbm-surface);
}
.qqbm-perm-label { font-size: 12.5px; font-weight: 500; }
.qqbm-perm-sub { font-size: 11.5px; color: var(--qqbm-muted); }

.qqbm-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--qqbm-divider);
}
.qqbm-search-wrap {
  position: relative;
  flex: 1;
  min-width: 190px;
  display: flex;
  align-items: center;
}
.qqbm-search-icon {
  position: absolute;
  left: 10px;
  color: var(--qqbm-muted);
  pointer-events: none;
  display: inline-flex;
}
.qqbm-search-input { padding-left: 30px; padding-right: 28px; }
.qqbm-search-clear {
  position: absolute;
  right: 4px;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--qqbm-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.qqbm-search-clear:hover { color: inherit; background: var(--qqbm-surface-hover); }

.qqbm-catalog-list {
  max-height: 340px;
  overflow-y: auto;
  scrollbar-width: thin;
}
.qqbm-catalog-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--qqbm-divider);
  transition: background-color 140ms ease;
}
.qqbm-catalog-row:last-child { border-bottom: none; }
.qqbm-catalog-row:hover { background: var(--qqbm-surface-inset); }
.qqbm-catalog-info { min-width: 0; flex: 1; }
.qqbm-catalog-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.qqbm-catalog-cmd { font-weight: 600; font-size: 12.5px; }
.qqbm-catalog-desc {
  font-size: 12px;
  color: var(--qqbm-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qqbm-empty {
  padding: 26px 16px;
  text-align: center;
  color: var(--qqbm-muted);
  font-size: 12.5px;
}
.qqbm-empty-actions { margin-top: 10px; display: flex; justify-content: center; gap: 8px; }

.qqbm-preview-aside {
  position: sticky;
  top: 16px;
}
.qqbm-perspective-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--qqbm-divider);
  background: var(--qqbm-surface-inset);
}
.qqbm-preview-body { padding: 14px 16px 16px; }
.qqbm-qq-card {
  background: #1c2028;
  color: #f0f3f7;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  padding: 12px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.qqbm-qq-banner {
  height: 56px;
  border-radius: 8px;
  margin-bottom: 10px;
  background: linear-gradient(135deg, #27324d, #442f54);
  border: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  color: rgba(240, 243, 247, 0.86);
}
.qqbm-qq-title {
  font-size: 15px;
  font-weight: 700;
  color: #f4f6fa;
  margin: 0 0 4px;
}
.qqbm-qq-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: #b8c0cc;
  margin-bottom: 10px;
}
.qqbm-qq-quick {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #74b9ff;
}
.qqbm-qq-rows { display: flex; flex-direction: column; gap: 7px; }
.qqbm-qq-row { display: grid; gap: 7px; }
.qqbm-qq-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  height: 34px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(88, 166, 255, 0.4);
  background: rgba(88, 166, 255, 0.07);
  color: #76baff;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
}
.qqbm-qq-btn:hover,
.qqbm-qq-btn.is-highlighted {
  background: rgba(88, 166, 255, 0.2);
  border-color: #76baff;
}
.qqbm-qq-btn-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qqbm-qq-btn-tag {
  font-size: 10px;
  line-height: 1.4;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(118, 186, 255, 0.16);
  color: #b3d8ff;
  flex-shrink: 0;
}
.qqbm-qq-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 12px;
  color: #9ba3b0;
  border: 1px dashed rgba(255, 255, 255, 0.16);
  border-radius: 8px;
}

.qqbm-capacity {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qqbm-capacity-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--qqbm-muted);
}
.qqbm-pips {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
}
.qqbm-pip {
  height: 4px;
  border-radius: 999px;
  background: var(--qqbm-surface-inset);
}
.qqbm-pip.is-used { background: var(--qqbm-accent); }
.qqbm-pip.is-overflow { background: var(--qqbm-warning); }
.qqbm-preview-note {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--qqbm-muted);
}
.qqbm-preview-warn {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--qqbm-warning);
  display: flex;
  align-items: center;
  gap: 5px;
}

@media (max-width: 980px) {
  .qqbm-page { padding: 16px 16px 36px; }
  .qqbm-workspace { grid-template-columns: 1fr; }
  .qqbm-main-col { display: contents; }
  .qqbm-order-sections { order: 1; }
  .qqbm-order-buttons { order: 2; }
  .qqbm-preview-aside { position: static; order: 3; }
  .qqbm-order-catalog { order: 4; }
}
@media (max-width: 600px) {
  .qqbm-form-grid { grid-template-columns: 1fr; }
  .qqbm-drag-grip { display: none; }
  .qqbm-select-wrap { width: 100%; }
  .qqbm-row-head { align-items: flex-start; }
  .qqbm-row-label { max-width: 150px; }
  .qqbm-row-cmd { max-width: 150px; }
}
`;

function ensureStyles() {
  if (typeof document === 'undefined') return;
  let styleEl = document.getElementById(STYLE_ELEMENT_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ELEMENT_ID;
    document.head.appendChild(styleEl);
  }
  if (styleEl.textContent !== CSS_TEXT) styleEl.textContent = CSS_TEXT;
}

const icon = (name, size = 14) => h('svg', {
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': 1.6,
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true',
  style: 'flex-shrink: 0; display: block;',
}, (ICON_PATHS[name] || []).map(d => h('path', { d })));

const normalizeCommandHead = commandText => {
  const head = String(commandText || '').trim().split(/\s+/, 1)[0].toLowerCase();
  return head ? (head.startsWith('/') ? head : '/' + head) : '';
};

const reasonText = cause => {
  const detail = String(cause?.message || cause || '').split(/\r?\n/)[0].trim();
  return REASON_MESSAGES[detail] || detail || '发生未知错误，请重试。';
};

const actionBtn = (content, onClick, {
  disabled = false,
  variant = 'default',
  size = 'md',
  title = undefined,
  ariaLabel = undefined,
  iconName = undefined,
} = {}) => h('button', {
  type: 'button',
  class: [
    'qqbm-btn',
    variant !== 'default' && `qqbm-btn--${variant}`,
    size === 'sm' && 'qqbm-btn--sm',
  ],
  disabled,
  title,
  'aria-label': ariaLabel,
  onClick,
}, [
  iconName && icon(iconName, size === 'sm' ? 13 : 14),
  content,
].filter(Boolean));

const switchControl = (checked, ariaLabel, onChange) => h('button', {
  type: 'button',
  role: 'switch',
  'aria-checked': checked,
  'aria-label': ariaLabel,
  class: ['qqbm-switch', checked && 'is-checked'],
  onClick: event => {
    event.stopPropagation();
    onChange(!checked);
  },
}, [h('span', { class: 'qqbm-switch-thumb' })]);

const segmentedControl = (value, options, onChange, { full = false, ariaLabel = undefined } = {}) => h('div', {
  role: 'radiogroup',
  'aria-label': ariaLabel,
  class: ['qqbm-seg', full && 'qqbm-seg--full'],
}, options.map(([optionValue, label]) => {
  const active = value === optionValue;
  return h('button', {
    key: optionValue,
    type: 'button',
    role: 'radio',
    'aria-checked': active,
    class: ['qqbm-seg-btn', active && 'is-active'],
    onClick: () => { if (!active) onChange(optionValue); },
  }, label);
}));

const selectControl = (value, options, onChange, ariaLabel) => h('div', { class: 'qqbm-select-wrap' }, [
  h('select', {
    value,
    'aria-label': ariaLabel,
    class: 'qqbm-select',
    onChange: event => onChange(event.target.value),
  }, options.map(([optionValue, text]) => h('option', { key: optionValue, value: optionValue }, text))),
  h('span', { class: 'qqbm-select-arrow' }, [icon('chevronDown', 13)]),
]);

// Keep the editable fields in a stable order for comparisons and RPC saves.
const buttonConfig = ({ command = '', label = '', mode = 'auto', scope = 'both', adminOnly = false, enabled = true }) =>
  ({ command, label, mode, scope, adminOnly, enabled });

const QQButtonMenuPage = {
  setup() {
    const state = ref(null);
    const sections = ref([]);
    const sectionBase = ref(null);
    const buttons = ref([]);
    const pendingRequest = ref(null);
    const busy = () => pendingRequest.value !== null;

    const sectionSelection = computed(() => {
      const items = sections.value;
      const saved = state.value?.sectionSelection;
      if ((sectionBase.value === null || saved === null) && items.every(s => s.enabled)) return null;
      // Preserve offline IDs and raw selectors. Split a raw selector only if
      // one of the providers sharing that ID has been deselected.
      const selected = new Set(sectionBase.value);
      const rawId = s => s.id.slice(s.providerId.length + 1);
      for (const s of items) {
        if (s.enabled) continue;
        selected.delete(s.id);
        selected.delete(rawId(s));
      }
      for (const s of items) if (s.enabled && !selected.has(rawId(s))) selected.add(s.id);
      // Section order is defined by providers, not the order of toggles.
      return saved?.length === selected.size && saved.every(id => selected.has(id)) ? saved : [...selected];
    });

    const changes = computed(() => {
      const saved = state.value;
      const patch = {};
      if (!saved) return patch;
      const draft = buttons.value.map(buttonConfig);
      if (JSON.stringify(draft) !== JSON.stringify(saved.buttons)) patch.buttons = draft;
      if (sectionSelection.value !== saved.sectionSelection) patch.sections = sectionSelection.value;
      return patch;
    });
    const dirty = computed(() => Object.keys(changes.value).length > 0);
    const notice = ref('');
    const error = ref('');
    const pendingConfirm = ref(null); // 'reset' | 'refresh' | null
    const search = ref('');
    const pluginFilter = ref('all');
    const hideAdded = ref(false);
    const previewChat = ref('group');
    const previewRole = ref('user');
    const previewCallbacks = ref('on');
    const expandedUids = ref(new Set());
    const hoveredUid = ref(null);
    const highlightedTarget = ref(null); // number (_uid) | 'sections' | null
    const dragIndex = ref(null);
    const dragOverIndex = ref(null);

    let disposed = false;
    let nextButtonUid = 0;
    let highlightTimer;

    const flashHighlight = (target, selector) => {
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightedTarget.value = target;
      if (typeof document !== 'undefined' && selector) {
        document.querySelector(selector)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
      highlightTimer = setTimeout(() => { highlightedTarget.value = null; }, 1400);
    };

    const hydrate = data => {
      sections.value = (data.sections || []).map(item => ({ ...item }));
      sectionBase.value = data.sectionSelection === undefined
        ? sections.value.filter(s => s.enabled).map(s => s.id) : data.sectionSelection;
      const saved = (data.buttons || []).map(buttonConfig);
      state.value = { ...data, buttons: saved, sectionSelection: sectionBase.value };
      buttons.value = saved.map(item => ({ ...item, _uid: ++nextButtonUid }));
      expandedUids.value = new Set();
      pendingConfirm.value = null;
    };

    // All three RPCs return the same complete panel state. Only one can be in flight.
    const request = async (method, failPrefix, successMessage = '', ...args) => {
      if (disposed || busy()) return;
      pendingRequest.value = method;
      pendingConfirm.value = null;
      error.value = notice.value = '';
      try {
        const data = await send('qq-button-menu/' + method, ...args);
        if (disposed) return;
        hydrate(data);
        notice.value = successMessage;
      } catch (cause) {
        if (!disposed) error.value = failPrefix + reasonText(cause);
      } finally {
        pendingRequest.value = null;
      }
    };

    const executeRefresh = () => request('state', '无法读取菜单配置。');
    const executeReset = () => request('reset', '恢复失败：', '已恢复跟随插件配置（koishi.yml）。');
    const save = () => request('save', '保存失败：', '已保存并立即生效，下次在 QQ 打开菜单即可看到最新布局。', changes.value);

    const requestRefresh = () => {
      if (dirty.value) {
        pendingConfirm.value = 'refresh';
        return;
      }
      return executeRefresh();
    };

    onMounted(() => {
      ensureStyles();
      executeRefresh();
    });
    onActivated(() => {
      ensureStyles();
      if (!dirty.value) executeRefresh();
    });
    onUnmounted(() => {
      disposed = true;
      if (highlightTimer) clearTimeout(highlightTimer);
    });

    const discoveredList = computed(() => state.value?.discovered || []);

    const discoveredMap = computed(() => {
      const map = new Map();
      for (const item of discoveredList.value) {
        map.set(String(item.command || '').toLowerCase(), item);
      }
      return map;
    });

    const pluginCounts = computed(() => {
      const counts = new Map();
      for (const item of discoveredList.value) {
        const name = item.plugin || 'koishi';
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
    });

    const configuredHeads = computed(() => new Set(
      buttons.value.map(item => normalizeCommandHead(item.command)).filter(Boolean),
    ));

    const filteredDiscovered = computed(() => {
      const q = search.value.trim().toLowerCase();
      return discoveredList.value.filter(item => {
        if (pluginFilter.value !== 'all' && (item.plugin || 'koishi') !== pluginFilter.value) return false;
        if (hideAdded.value && configuredHeads.value.has(item.command.toLowerCase())) return false;
        if (!q) return true;
        return [item.command, item.plugin, item.description, item.aliasOf]
          .some(field => String(field || '').toLowerCase().includes(q));
      });
    });

    const maxButtons = computed(() => state.value?.limits?.maxButtons || 20);

    const resolveLiveInfo = commandText => {
      const trimmed = String(commandText || '').trim();
      const head = normalizeCommandHead(trimmed);
      const hit = discoveredMap.value.get(trimmed.toLowerCase()) || discoveredMap.value.get(head);
      return hit
        ? { available: true, plugin: hit.plugin || 'koishi', description: hit.description || '', defaultLabel: trimmed }
        : { available: false, plugin: '', description: '', defaultLabel: trimmed };
    };

    const buttonLiveInfos = computed(() => buttons.value.map(item => resolveLiveInfo(item.command)));

    const onEdit = () => {
      notice.value = '';
      pendingConfirm.value = null;
    };

    const toggleExpand = uid => {
      const expanded = expandedUids.value;
      if (expanded.has(uid)) expanded.delete(uid);
      else expanded.add(uid);
    };

    const appendButton = (overrides = {}, { expand = false } = {}) => {
      if (buttons.value.length >= maxButtons.value) {
        error.value = `最多配置 ${maxButtons.value} 个扩展按钮。`;
        return;
      }
      error.value = '';
      const uid = ++nextButtonUid;
      buttons.value.push({ _uid: uid, ...buttonConfig(overrides) });
      if (expand) {
        expandedUids.value.add(uid);
        if (typeof document !== 'undefined') {
          setTimeout(() => {
            document.querySelector(`[data-btn-cmd="${uid}"]`)?.focus?.();
          }, 0);
        }
      }
      onEdit();
    };

    const reorderButton = (fromIndex, toIndex) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0
        || fromIndex >= buttons.value.length || toIndex >= buttons.value.length) return;
      const [item] = buttons.value.splice(fromIndex, 1);
      buttons.value.splice(toIndex, 0, item);
      onEdit();
    };

    const removeButton = index => {
      const [removed] = buttons.value.splice(index, 1);
      if (removed) expandedUids.value.delete(removed._uid);
      onEdit();
    };

    const setAllSections = enabled => {
      for (const item of sections.value) item.enabled = enabled;
      sectionBase.value = enabled ? null : [];
      onEdit();
    };

    const requestReset = () => {
      if (!state.value?.overridden && dirty.value) {
        hydrate(state.value);
        notice.value = '已放弃未保存的本地修改。';
        return;
      }
      if (state.value?.overridden) {
        pendingConfirm.value = 'reset';
      }
    };

    const preview = computed(() => {
      const maxRows = state.value?.limits?.maxRows || 5;
      const maxPerRow = state.value?.limits?.maxPerRow || 5;
      const isDirect = previewChat.value === 'direct';
      const isAdmin = previewRole.value === 'admin';
      const useCallback = !isDirect && previewCallbacks.value === 'on';
      const visibleSections = sections.value.filter(item => item.enabled);
      const rows = [];
      for (let i = 0; i < visibleSections.length && rows.length < maxRows; i += 3) {
        rows.push({
          kind: 'section',
          buttons: visibleSections.slice(i, i + 3).map(item => ({
            id: item.id,
            label: item.label,
            tag: isDirect ? '直发' : useCallback ? '回调' : '预填',
          })),
        });
      }

      const eligible = [];
      const hiddenReasons = { disabled: 0, scope: 0, admin: 0, callback: 0, empty: 0, unavailable: 0 };
      buttons.value.forEach((item, index) => {
        if (!item.enabled) { hiddenReasons.disabled++; return; }
        if ((item.scope === 'direct' && !isDirect) || (item.scope === 'group' && isDirect)) {
          hiddenReasons.scope++;
          return;
        }
        if (item.adminOnly && !isAdmin) { hiddenReasons.admin++; return; }
        if (item.adminOnly && !isDirect && (!useCallback || item.mode === 'input')) {
          hiddenReasons.callback++;
          return;
        }
        const cmd = String(item.command || '').trim();
        if (!cmd) { hiddenReasons.empty++; return; }
        const info = buttonLiveInfos.value[index];
        if (!info?.available) { hiddenReasons.unavailable++; return; }
        const label = (String(item.label || '').trim() || info.defaultLabel || cmd).slice(0, MAX_LABEL_LENGTH);
        const tag = item.mode === 'input' ? '预填' : useCallback ? '回调'
          : isDirect || item.mode === 'execute' ? '直发' : '预填';
        eligible.push({ uid: item._uid, label, tag, command: cmd });
      });

      const remainingRows = maxRows - rows.length;
      const maxSlots = remainingRows * maxPerRow;
      const overflowCount = Math.max(0, visibleSections.length - maxRows * 3) + Math.max(0, eligible.length - maxSlots);
      const visibleActions = eligible.slice(0, maxSlots);
      const perRow = visibleActions.length ? Math.ceil(visibleActions.length / remainingRows) : 1;
      for (let i = 0; i < visibleActions.length; i += perRow) {
        rows.push({ kind: 'action', buttons: visibleActions.slice(i, i + perRow) });
      }
      const totalButtons = rows.reduce((sum, row) => sum + row.buttons.length, 0);
      const hiddenSummary = [
        hiddenReasons.disabled && `${hiddenReasons.disabled} 个已停用`,
        hiddenReasons.scope && `${hiddenReasons.scope} 个限${isDirect ? '群聊' : '私聊'}`,
        hiddenReasons.admin && `${hiddenReasons.admin} 个仅管理员`,
        hiddenReasons.callback && `${hiddenReasons.callback} 个管理员按钮需要群回调`,
        hiddenReasons.empty && `${hiddenReasons.empty} 个未填命令`,
        hiddenReasons.unavailable && `${hiddenReasons.unavailable} 个命令未加载`,
      ].filter(Boolean);

      return {
        rows,
        maxRows,
        maxTotalButtons: maxRows * maxPerRow,
        totalRows: rows.length,
        totalButtons,
        truncated: overflowCount > 0,
        overflowCount,
        hiddenCount: Object.values(hiddenReasons).reduce((a, b) => a + b, 0),
        hiddenSummary,
      };
    });

    const renderSectionCard = () => {
      if (!sections.value.length) return null;
      const enabledCount = sections.value.filter(item => item.enabled).length;
      return h('section', {
        'data-section-panel': 'true',
        class: ['qqbm-panel qqbm-order-sections', highlightedTarget.value === 'sections' && 'is-highlighted'],
      }, [
        h('div', { class: 'qqbm-panel-head' }, [
          h('div', { class: 'qqbm-panel-title-wrap' }, [
            h('h2', { class: 'qqbm-panel-title' }, '帮助分类'),
            h('span', { class: 'qqbm-panel-meta qqbm-num' }, sectionSelection.value === null
              ? '自动启用全部分类' : `${enabledCount} / ${sections.value.length} 已启用`),
          ]),
          h('div', { style: 'display: flex; gap: 4px;' }, [
            actionBtn('全选', () => setAllSections(true), {
              variant: 'ghost', size: 'sm', disabled: sectionSelection.value === null, title: '包含将来注册的分类',
            }),
            actionBtn('全隐藏', () => setAllSections(false), {
              variant: 'ghost', size: 'sm', disabled: sectionSelection.value?.length === 0, title: '隐藏所有分类，包括当前离线的分类',
            }),
          ]),
        ]),
        h('div', { class: 'qqbm-section-pills' }, sections.value.map(item => h('button', {
          key: item.id,
          type: 'button',
          'aria-pressed': item.enabled,
          class: ['qqbm-section-pill', item.enabled && 'is-active'],
          onClick: () => { item.enabled = !item.enabled; onEdit(); },
        }, [
          h('span', { class: 'qqbm-section-check' }, [icon('check', 10)]),
          h('span', item.label),
        ]))),
      ]);
    };

    const renderButtonItem = (item, index) => {
      const live = buttonLiveInfos.value[index];
      const expanded = expandedUids.value.has(item._uid);
      const customLabel = String(item.label || '').trim();
      const cmdText = String(item.command || '').trim();
      const displayTitle = customLabel || live.defaultLabel || '未设置触发命令';
      const showSubCmd = Boolean(cmdText && customLabel && customLabel !== cmdText);
      const isMissingCmd = Boolean(cmdText && !live.available);

      return h('div', {
        key: item._uid,
        'data-btn-uid': item._uid,
        class: [
          'qqbm-btn-row',
          !item.enabled && 'is-disabled',
          dragOverIndex.value === index && 'is-drag-over',
          highlightedTarget.value === item._uid && 'is-highlighted',
        ],
        onMouseenter: () => { hoveredUid.value = item._uid; },
        onMouseleave: () => { if (hoveredUid.value === item._uid) hoveredUid.value = null; },
        onDragover: event => {
          if (dragIndex.value === null) return;
          event.preventDefault();
          dragOverIndex.value = index;
        },
        onDrop: event => {
          if (dragIndex.value === null) return;
          event.preventDefault();
          reorderButton(dragIndex.value, index);
          dragIndex.value = null;
          dragOverIndex.value = null;
        },
      }, [
        h('div', {
          class: 'qqbm-row-head',
          draggable: true,
          onClick: () => toggleExpand(item._uid),
          onDragstart: event => {
            dragIndex.value = index;
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', String(index));
            }
          },
          onDragend: () => { dragIndex.value = null; dragOverIndex.value = null; },
        }, [
          h('div', { class: 'qqbm-row-left' }, [
            h('span', { class: 'qqbm-drag-grip', title: '拖拽调整顺序' }, [icon('grip', 13)]),
            h('span', { class: 'qqbm-row-index qqbm-num' }, `#${index + 1}`),
            h('div', { class: 'qqbm-row-main' }, [
              h('span', {
                class: ['qqbm-row-label', (!customLabel && !cmdText) && 'is-placeholder', !customLabel && cmdText && 'qqbm-mono'],
              }, displayTitle),
              showSubCmd && h('code', { class: 'qqbm-row-cmd qqbm-mono' }, cmdText),
              isMissingCmd && h('span', {
                class: 'qqbm-pill qqbm-pill--warning',
                title: '该命令未在当前 Koishi 实例加载，发送菜单时会自动隐藏',
              }, [icon('warning', 11), '未加载']),
              !item.enabled && h('span', { class: 'qqbm-pill' }, '已停用'),
              item.adminOnly && h('span', { class: 'qqbm-pill qqbm-pill--accent' }, '仅管理'),
              item.scope !== 'both' && h('span', { class: 'qqbm-pill' }, SCOPE_LABELS[item.scope]),
              item.mode !== 'auto' && h('span', { class: 'qqbm-pill' }, MODE_LABELS[item.mode]),
            ]),
          ]),
          h('div', { class: 'qqbm-row-actions', onClick: event => event.stopPropagation() }, [
            switchControl(item.enabled, `启用按钮 ${index + 1}`, value => {
              item.enabled = value;
              onEdit();
            }),
            h('span', { class: 'qqbm-row-divider', 'aria-hidden': 'true' }),
            actionBtn(null, () => reorderButton(index, index - 1), {
              variant: 'icon',
              size: 'sm',
              disabled: index === 0,
              title: '上移',
              ariaLabel: `上移按钮 ${index + 1}`,
              iconName: 'arrowUp',
            }),
            actionBtn(null, () => reorderButton(index, index + 1), {
              variant: 'icon',
              size: 'sm',
              disabled: index === buttons.value.length - 1,
              title: '下移',
              ariaLabel: `下移按钮 ${index + 1}`,
              iconName: 'arrowDown',
            }),
            h('span', { class: 'qqbm-row-divider', 'aria-hidden': 'true' }),
            h('button', {
              type: 'button',
              class: 'qqbm-btn qqbm-btn--icon qqbm-btn--sm',
              'aria-expanded': expanded,
              'aria-label': expanded ? `收起按钮 ${index + 1}` : `编辑按钮 ${index + 1}`,
              title: expanded ? '收起' : '展开编辑',
              onClick: () => toggleExpand(item._uid),
            }, [h('span', { class: ['qqbm-chevron', expanded && 'is-open'], style: 'display: inline-flex;' }, [icon('chevronRight', 14)])]),
            actionBtn(null, () => removeButton(index), {
              variant: 'icon-danger',
              size: 'sm',
              title: '删除按钮',
              ariaLabel: `删除按钮 ${index + 1}`,
              iconName: 'trash',
            }),
          ]),
        ]),
        expanded && h('div', { class: 'qqbm-row-detail' }, [
          h('div', { class: 'qqbm-form-grid' }, [
            h('label', { class: 'qqbm-field' }, [
              h('span', { class: 'qqbm-field-label' }, '触发命令（可带参数）'),
              h('input', {
                type: 'text',
                list: DATALIST_ID,
                'data-btn-cmd': item._uid,
                value: item.command,
                maxlength: MAX_COMMAND_LENGTH,
                placeholder: '如 /anime 或 /coser',
                class: 'qqbm-input qqbm-mono',
                onInput: event => { item.command = event.target.value; onEdit(); },
              }),
              h('span', {
                class: [
                  'qqbm-field-hint',
                  cmdText && (live.available ? 'qqbm-field-hint--ok' : 'qqbm-field-hint--warn'),
                ],
              }, !cmdText
                ? '可输入或从下方目录添加命令'
                : live.available
                  ? `可用 · ${live.plugin}${live.description ? ' · ' + live.description : ''}`
                  : '当前实例未加载此命令，运行时将自动隐藏'),
            ]),
            h('label', { class: 'qqbm-field' }, [
              h('div', { class: 'qqbm-field-head' }, [
                h('span', { class: 'qqbm-field-label' }, '按钮显示文字'),
                customLabel.length > 20 && h('span', { class: 'qqbm-field-hint qqbm-num' }, `${customLabel.length}/${MAX_LABEL_LENGTH}`),
              ]),
              h('input', {
                type: 'text',
                value: item.label,
                maxlength: MAX_LABEL_LENGTH,
                placeholder: live.defaultLabel ? `留空则显示 ${live.defaultLabel}` : '留空跟随命令名',
                class: 'qqbm-input',
                onInput: event => { item.label = event.target.value; onEdit(); },
              }),
            ]),
            h('div', { class: 'qqbm-field' }, [
              h('span', { class: 'qqbm-field-label' }, '点击行为'),
              segmentedControl(
                item.mode,
                MODE_OPTIONS.map(([v, label]) => [v, label]),
                value => { item.mode = value; onEdit(); },
                { full: true, ariaLabel: '点击行为' },
              ),
              h('span', { class: 'qqbm-field-hint' }, MODE_HINTS[item.mode]),
            ]),
            h('div', { class: 'qqbm-field' }, [
              h('span', { class: 'qqbm-field-label' }, '显示范围'),
              segmentedControl(
                item.scope,
                SCOPE_OPTIONS,
                value => { item.scope = value; onEdit(); },
                { full: true, ariaLabel: '显示范围' },
              ),
            ]),
          ]),
          h('div', { class: 'qqbm-perm-row' }, [
            h('div', [
              h('div', { class: 'qqbm-perm-label' }, '仅管理员可用'),
              h('div', { class: 'qqbm-perm-sub' }, '按 adminUsers 校验。群内按钮文字公开，点击时复核身份。未订阅群回调或选择仅预填时，群内隐藏此按钮。'),
            ]),
            switchControl(item.adminOnly, '仅管理员可用', value => {
              item.adminOnly = value;
              onEdit();
            }),
          ]),
        ]),
      ]);
    };

    const renderButtonsCard = () => h('section', { class: 'qqbm-panel qqbm-order-buttons' }, [
      h('div', { class: 'qqbm-panel-head' }, [
        h('div', { class: 'qqbm-panel-title-wrap' }, [
          h('h2', { class: 'qqbm-panel-title' }, '扩展按钮'),
          h('span', { class: 'qqbm-pill qqbm-num' }, `${buttons.value.length} / ${maxButtons.value}`),
        ]),
        actionBtn('手动新增', () => appendButton({}, { expand: true }), {
          variant: 'soft',
          size: 'sm',
          iconName: 'plus',
          disabled: buttons.value.length >= maxButtons.value,
        }),
      ]),
      !buttons.value.length
        ? h('div', { class: 'qqbm-empty' }, [
          h('div', '暂未配置扩展按钮，可从下方命令目录一键添加或手动创建。'),
          h('div', { class: 'qqbm-empty-actions' }, [
            actionBtn('手动新增按钮', () => appendButton({}, { expand: true }), { variant: 'soft', size: 'sm', iconName: 'plus' }),
          ]),
        ])
        : h('div', { class: 'qqbm-btn-list' }, buttons.value.map(renderButtonItem)),
    ]);

    const renderDiscoveredCard = () => {
      const total = discoveredList.value.length;
      const shown = filteredDiscovered.value.length;
      const hasFilter = Boolean(search.value.trim() || pluginFilter.value !== 'all' || hideAdded.value);
      return h('section', { class: 'qqbm-panel qqbm-order-catalog' }, [
        h('div', { class: 'qqbm-panel-head' }, [
          h('div', { class: 'qqbm-panel-title-wrap' }, [
            h('h2', { class: 'qqbm-panel-title' }, '可用命令目录'),
            h('span', { class: 'qqbm-pill qqbm-num' }, hasFilter ? `${shown} / ${total}` : `${total}`),
          ]),
          h('button', {
            type: 'button',
            'aria-pressed': hideAdded.value,
            class: ['qqbm-section-pill', hideAdded.value && 'is-active'],
            style: 'height: 26px; padding: 0 10px; font-size: 12px;',
            onClick: () => { hideAdded.value = !hideAdded.value; },
          }, [
            h('span', { class: 'qqbm-section-check' }, [icon('check', 10)]),
            '隐藏已添加',
          ]),
        ]),
        h('div', { class: 'qqbm-filter-bar' }, [
          h('div', { class: 'qqbm-search-wrap' }, [
            h('span', { class: 'qqbm-search-icon' }, [icon('search', 14)]),
            h('input', {
              type: 'search',
              value: search.value,
              'aria-label': '搜索可用命令',
              placeholder: '搜索命令、别名、插件或说明',
              class: 'qqbm-input qqbm-search-input',
              onInput: event => { search.value = event.target.value; },
            }),
            search.value && h('button', {
              type: 'button',
              class: 'qqbm-search-clear',
              'aria-label': '清空搜索',
              onClick: () => { search.value = ''; },
            }, [icon('close', 12)]),
          ]),
          selectControl(
            pluginFilter.value,
            [['all', `全部插件 (${total})`], ...pluginCounts.value.map(([name, count]) => [name, `${name} (${count})`])],
            value => { pluginFilter.value = value; },
            '按插件筛选',
          ),
        ]),
        !shown
          ? h('div', { class: 'qqbm-empty' }, [
            h('div', hasFilter ? '没有符合筛选条件的命令。' : '当前 Koishi 实例暂未发现可用命令。'),
            h('div', { class: 'qqbm-empty-actions' }, [
              hasFilter
                ? actionBtn('清空筛选', () => { search.value = ''; pluginFilter.value = 'all'; hideAdded.value = false; }, { size: 'sm' })
                : actionBtn('刷新命令', requestRefresh, { size: 'sm', iconName: 'refresh' }),
            ]),
          ])
          : h('div', { class: 'qqbm-catalog-list' }, filteredDiscovered.value.map(item => {
            const added = configuredHeads.value.has(item.command.toLowerCase());
            return h('div', { key: item.command, class: 'qqbm-catalog-row' }, [
              h('div', { class: 'qqbm-catalog-info' }, [
                h('div', { class: 'qqbm-catalog-top' }, [
                  h('code', { class: 'qqbm-catalog-cmd qqbm-mono' }, item.command),
                  h('span', { class: 'qqbm-pill' }, item.plugin || 'koishi'),
                  added && h('span', { class: 'qqbm-pill qqbm-pill--success' }, [icon('check', 10), '已在菜单']),
                ]),
                item.description && h('div', { class: 'qqbm-catalog-desc', title: item.description }, item.description),
              ]),
              actionBtn(added ? '再加一条' : '加入菜单', () => appendButton({ command: item.command }), {
                variant: added ? 'default' : 'soft',
                size: 'sm',
                iconName: 'plus',
                disabled: buttons.value.length >= maxButtons.value,
              }),
            ]);
          })),
      ]);
    };

    const renderPreviewAside = () => {
      const sublineItems = [
        state.value.subtitle && h('span', state.value.subtitle),
        state.value.quickCommand && h('span', { class: 'qqbm-qq-quick' }, [
          icon('link', 12),
          state.value.quickLabel || state.value.quickCommand,
        ]),
      ].filter(Boolean);

      return h('aside', { class: 'qqbm-panel qqbm-preview-aside' }, [
        h('div', { class: 'qqbm-panel-head' }, [
          h('h2', { class: 'qqbm-panel-title' }, '实时预览'),
          h('span', { class: 'qqbm-panel-meta' }, '点击按钮可定位编辑'),
        ]),
        h('div', { class: 'qqbm-perspective-bar' }, [
          segmentedControl(previewChat.value, CHAT_PERSPECTIVES, value => { previewChat.value = value; }, { ariaLabel: '预览会话类型' }),
          segmentedControl(previewRole.value, ROLE_PERSPECTIVES, value => { previewRole.value = value; }, { ariaLabel: '预览用户身份' }),
          previewChat.value === 'group' && segmentedControl(previewCallbacks.value, CALLBACK_PERSPECTIVES,
            value => { previewCallbacks.value = value; }, { ariaLabel: '模拟群回调订阅' }),
        ]),
        h('div', { class: 'qqbm-preview-body' }, [
          h('div', { class: 'qqbm-qq-card' }, [
            state.value.hasBanner && h('div', { class: 'qqbm-qq-banner' }, [
              icon('image', 15),
              h('span', '自定义顶部横幅已配置'),
            ]),
            h('div', { class: 'qqbm-qq-title' }, state.value.title),
            sublineItems.length > 0 && h('div', { class: 'qqbm-qq-sub' }, sublineItems),
            !preview.value.rows.length
              ? h('div', { class: 'qqbm-qq-empty' }, '当前视角下暂无可展示的按钮')
              : h('div', { class: 'qqbm-qq-rows' }, preview.value.rows.map((row, rowIndex) =>
                h('div', {
                  key: rowIndex,
                  class: 'qqbm-qq-row',
                  style: `grid-template-columns: repeat(${row.buttons.length}, minmax(0, 1fr));`,
                }, row.buttons.map((buttonItem, buttonIndex) => {
                  const isHighlighted = row.kind === 'action'
                    ? hoveredUid.value === buttonItem.uid || highlightedTarget.value === buttonItem.uid
                    : highlightedTarget.value === 'sections';
                  return h('button', {
                    key: buttonIndex,
                    type: 'button',
                    class: ['qqbm-qq-btn', isHighlighted && 'is-highlighted'],
                    title: row.kind === 'action'
                      ? `${buttonItem.command} · 点击定位到配置项`
                      : '帮助分类 · 点击定位到分类设置',
                    onClick: () => {
                      if (row.kind === 'action' && buttonItem.uid != null) {
                        expandedUids.value.add(buttonItem.uid);
                        flashHighlight(buttonItem.uid, `[data-btn-uid="${buttonItem.uid}"]`);
                      } else if (row.kind === 'section') {
                        flashHighlight('sections', '[data-section-panel="true"]');
                      }
                    },
                  }, [
                    h('span', { class: 'qqbm-qq-btn-label' }, buttonItem.label),
                    h('span', { class: 'qqbm-qq-btn-tag' }, buttonItem.tag),
                  ]);
                })))),
          ]),
          h('div', { class: 'qqbm-capacity' }, [
            h('div', { class: 'qqbm-capacity-top qqbm-num' }, [
              h('span', `键盘占用：${preview.value.totalRows} / ${preview.value.maxRows} 行`),
              h('span', `${preview.value.totalButtons} / ${preview.value.maxTotalButtons} 按钮`),
            ]),
            h('div', { class: 'qqbm-pips', 'aria-hidden': 'true' },
              Array.from({ length: preview.value.maxRows }, (_, i) => h('span', {
                key: i,
                class: [
                  'qqbm-pip',
                  i < preview.value.totalRows && (preview.value.truncated && i === preview.value.maxRows - 1 ? 'is-overflow' : 'is-used'),
                ],
              }))),
            preview.value.hiddenCount > 0 && h('p', { class: 'qqbm-preview-note' },
              `当前视角另有 ${preview.value.hiddenCount} 个按钮未展示（${preview.value.hiddenSummary.join('、')}）`),
            preview.value.truncated && h('p', { role: 'alert', class: 'qqbm-preview-warn' }, [
              icon('warning', 13),
              `超出 ${preview.value.maxRows} 行上限，末尾 ${preview.value.overflowCount} 个按钮将被截断`,
            ]),
          ]),
        ]),
      ]);
    };

    const renderConfirmBar = () => {
      if (!pendingConfirm.value) return null;
      const isReset = pendingConfirm.value === 'reset';
      return h('div', { role: 'alert', class: 'qqbm-alert qqbm-alert--warning' }, [
        h('div', { class: 'qqbm-alert-body' }, [
          icon('warning', 15),
          h('span', isReset
            ? '确认恢复为插件配置（koishi.yml）？当前控制台保存的菜单配置将被清除。'
            : '当前有未保存的编辑内容，重新加载将丢失这些更改。'),
        ]),
        h('div', { style: 'display: flex; gap: 6px;' }, [
          actionBtn(isReset ? '确认恢复' : '确认刷新', isReset ? executeReset : executeRefresh, {
            variant: 'danger',
            size: 'sm',
            disabled: busy(),
          }),
          actionBtn('取消', () => { pendingConfirm.value = null; }, { size: 'sm' }),
        ]),
      ]);
    };

    return () => h(resolveComponent('k-layout'), {}, {
      default: () => h(resolveComponent('el-scrollbar'), { height: '100%', always: true }, {
        default: () => h('main', { class: 'qqbm-page' }, [
          h('datalist', { id: DATALIST_ID }, discoveredList.value.map(item =>
            h('option', { key: item.command, value: item.command }, item.description || item.plugin || ''))),
          h('header', { class: 'qqbm-header' }, [
            h('div', [
              h('div', { class: 'qqbm-title-row' }, [
                h('h1', { class: 'qqbm-title' }, 'QQ 消息按钮菜单'),
                state.value && h('span', {
                  class: ['qqbm-pill', state.value.overridden && 'qqbm-pill--accent'],
                }, state.value.overridden ? '控制台托管' : '跟随 koishi.yml'),
                dirty.value && h('span', { class: 'qqbm-pill qqbm-pill--warning' }, [
                  h('span', { class: 'qqbm-dot' }),
                  '未保存',
                ]),
              ]),
              state.value && h('p', { class: 'qqbm-subtitle' },
                `已自动发现 ${state.value.discovered.length} 个可用命令 · 保存后立即生效`),
            ]),
            h('div', { class: 'qqbm-actions' }, [
              actionBtn(pendingRequest.value === 'state' ? '刷新中…' : '刷新命令', requestRefresh, {
                disabled: busy(),
                iconName: 'refresh',
              }),
              actionBtn(
                !state.value?.overridden && dirty.value ? '放弃修改' : '恢复默认',
                requestReset,
                { disabled: busy() || (!state.value?.overridden && !dirty.value) },
              ),
              actionBtn(pendingRequest.value === 'save' ? '保存中…' : '保存更改', save, {
                variant: dirty.value ? 'primary' : 'default',
                disabled: busy() || !state.value || !dirty.value,
                iconName: 'check',
              }),
            ]),
          ]),
          renderConfirmBar(),
          notice.value && h('div', { role: 'status', class: 'qqbm-alert qqbm-alert--info' }, [
            h('div', { class: 'qqbm-alert-body' }, [icon('check', 15), h('span', notice.value)]),
            actionBtn(null, () => { notice.value = ''; }, { variant: 'icon', size: 'sm', ariaLabel: '关闭提示', iconName: 'close' }),
          ]),
          error.value && h('div', { role: 'alert', class: 'qqbm-alert qqbm-alert--danger' }, [
            h('div', { class: 'qqbm-alert-body' }, [icon('warning', 15), h('span', error.value)]),
            actionBtn(null, () => { error.value = ''; }, { variant: 'icon', size: 'sm', ariaLabel: '关闭错误', iconName: 'close' }),
          ]),
          state.value && h('div', { class: 'qqbm-workspace' }, [
            h('div', { class: 'qqbm-main-col', inert: busy() ? '' : undefined }, [
              renderSectionCard(),
              renderButtonsCard(),
              renderDiscoveredCard(),
            ].filter(Boolean)),
            renderPreviewAside(),
          ]),
        ]),
      }),
    });
  },
};

export default ctx => {
  ctx.page({ name: 'QQ 消息按钮菜单', path: '/qq-button-menu', authority: 4, component: QQButtonMenuPage });
};
