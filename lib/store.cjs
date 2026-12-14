'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const DEFAULT_TITLE = 'Koishi 快捷菜单';
const MAX_KEYBOARD_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const BUTTON_MODES = Object.freeze(['auto', 'execute', 'input']);
const BUTTON_SCOPES = Object.freeze(['both', 'group', 'direct']);
const MAX_PANEL_BUTTONS = 20;
const MAX_COMMAND_LENGTH = 200;
const MAX_LABEL_LENGTH = 32;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const sha256 = value => createHash('sha256').update(value).digest('hex');

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2), 'utf8');
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch {}
  }
}

function normalizeSectionIds(value) {
  if (value == null) return null; // null => show all available provider sections
  if (!Array.isArray(value)) throw Error('enabledSections 必须是分类编号数组');
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim() || CONTROL_CHAR_RE.test(item)) {
      throw Error('无效的分类编号：' + String(item));
    }
    seen.add(item.trim());
  }
  return [...seen];
}

function normalizePanelButton(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw Error(`buttons[${index}] 必须是按钮配置对象`);
  }
  if (typeof entry.command !== 'string') {
    throw Error(`buttons[${index}].command 必须是非空命令字符串`);
  }
  const command = entry.command.trim();
  if (!command || command.length > MAX_COMMAND_LENGTH || CONTROL_CHAR_RE.test(command)) {
    throw Error(`buttons[${index}].command 必须为 1–${MAX_COMMAND_LENGTH} 字的单行命令`);
  }
  const rawLabel = entry.label ?? '';
  if (typeof rawLabel !== 'string') {
    throw Error(`buttons[${index}].label 必须是字符串`);
  }
  const label = rawLabel.trim();
  if (label.length > MAX_LABEL_LENGTH || CONTROL_CHAR_RE.test(label)) {
    throw Error(`buttons[${index}].label 最多 ${MAX_LABEL_LENGTH} 字且不能包含换行或控制字符`);
  }
  const mode = entry.mode ?? 'auto';
  if (!BUTTON_MODES.includes(mode)) {
    throw Error(`buttons[${index}].mode 必须是 auto、execute 或 input`);
  }
  const scope = entry.scope ?? 'both';
  if (!BUTTON_SCOPES.includes(scope)) {
    throw Error(`buttons[${index}].scope 必须是 both、group 或 direct`);
  }
  if (entry.adminOnly != null && typeof entry.adminOnly !== 'boolean') {
    throw Error(`buttons[${index}].adminOnly 必须是布尔值`);
  }
  if (entry.enabled != null && typeof entry.enabled !== 'boolean') {
    throw Error(`buttons[${index}].enabled 必须是布尔值`);
  }
  return {
    command,
    label,
    mode,
    scope,
    adminOnly: entry.adminOnly === true,
    enabled: entry.enabled !== false,
  };
}

function normalizePanelButtons(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error('buttons 必须是按钮配置数组');
  if (value.length > MAX_PANEL_BUTTONS) {
    throw Error(`buttons 最多配置 ${MAX_PANEL_BUTTONS} 个扩展按钮`);
  }
  return value.map((entry, index) => normalizePanelButton(entry, index));
}

function assignButtonIds(buttons) {
  const occurrences = new Map();
  return buttons.map(button => {
    // v1 folded the arguments as well as the command name. Never reuse an
    // ambiguous v1 ID for a parameterized action, even if it is lowercase now.
    const hasArgs = /\s/.test(button.command);
    const key = hasArgs ? button.command : button.command.toLowerCase();
    const count = occurrences.get(key) || 0;
    occurrences.set(key, count + 1);
    const digest = sha256(key + '\0' + count).slice(0, 12);
    return { ...button, buttonId: (hasArgs ? 'qq_panel_btn_v2_' : 'qq_panel_btn_') + digest };
  });
}

function defaultButtonLabel(label, fallback = '') {
  if (typeof label === 'string' && label.trim()) {
    return label.trim().slice(0, MAX_LABEL_LENGTH);
  }
  return String(fallback || '').trim().slice(0, MAX_LABEL_LENGTH);
}

function buildSnapshot(sections, buttons) {
  const normalizedButtons = buttons.map(button => Object.freeze({ ...button }));
  const buttonsWithIds = Object.freeze(assignButtonIds(normalizedButtons).map(button => Object.freeze(button)));
  const buttonById = new Map(buttonsWithIds.map(button => [button.buttonId, button]));
  return Object.freeze({
    sections: sections ? Object.freeze([...sections]) : null,
    sectionSet: sections ? new Set(sections) : null,
    buttons: Object.freeze(normalizedButtons),
    buttonsWithIds,
    buttonById,
  });
}

function updateSnapshot(active, { sections, buttons }) {
  if (sections === undefined && buttons === undefined) throw Error('缺少要保存的分类或按钮');
  return buildSnapshot(
    sections === undefined ? active.sections : normalizeSectionIds(sections),
    buttons === undefined ? active.buttons : normalizePanelButtons(buttons),
  );
}

class PanelStore {
  constructor(file, baseConfig = {}, warn) {
    this.file = file;
    const baseSections = baseConfig.showSections === false
      ? []
      : (Array.isArray(baseConfig.sections) && baseConfig.sections.length
        ? normalizeSectionIds(baseConfig.sections)
        : null);
    this.base = buildSnapshot(baseSections, normalizePanelButtons(baseConfig.buttons));
    this.baseConfigHash = sha256(JSON.stringify({
      sections: this.base.sections,
      buttons: this.base.buttons,
    }));
    this.override = this.#readOverride(warn);
  }

  #readOverride(warn) {
    if (!this.file) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (typeof raw?.baseConfigHash !== 'string') throw Error('缺少布局哈希');
      if (raw.baseConfigHash !== this.baseConfigHash) return null;
      return updateSnapshot(this.base, raw);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        const reason = error.code || (error instanceof SyntaxError ? 'JSON 格式错误' : '布局数据无效');
        warn?.(`读取 ${this.file} 失败（${reason}），已使用基础配置。`);
      }
      return null;
    }
  }

  snapshot() {
    const active = this.override || this.base;
    return { ...active, overridden: this.override !== null };
  }

  current() {
    const active = this.override || this.base;
    return {
      sections: active.sections ? [...active.sections] : null,
      buttons: active.buttons.map(button => ({ ...button })),
      overridden: this.override !== null,
    };
  }

  save(payload) {
    const next = updateSnapshot(this.override || this.base, payload);
    if (this.file) {
      writeJsonAtomic(this.file, {
        sections: next.sections,
        buttons: next.buttons,
        baseConfigHash: this.baseConfigHash,
      });
    }
    this.override = next;
    return this.current();
  }

  reset() {
    if (this.file) {
      try { fs.unlinkSync(this.file); }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    this.override = null;
    return this.current();
  }
}

module.exports = {
  DEFAULT_TITLE,
  MAX_KEYBOARD_ROWS,
  MAX_BUTTONS_PER_ROW,
  BUTTON_MODES,
  BUTTON_SCOPES,
  MAX_PANEL_BUTTONS,
  MAX_COMMAND_LENGTH,
  MAX_LABEL_LENGTH,
  normalizeSectionIds,
  normalizePanelButtons,
  assignButtonIds,
  defaultButtonLabel,
  PanelStore,
};
