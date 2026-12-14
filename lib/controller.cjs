'use strict';
const {
  DEFAULT_TITLE,
  MAX_KEYBOARD_ROWS,
  MAX_BUTTONS_PER_ROW,
  MAX_PANEL_BUTTONS,
  defaultButtonLabel,
} = require('./store.cjs');

const validText = value => typeof value === 'string' && /\S/.test(value) && !/[\x00-\x1f\x7f]/.test(value);

const validSection = item => validText(item?.id) && validText(item.label)
  && (!item.fallbackCommand || validText(item.fallbackCommand));
const isSelected = (set, id, rawId) => !set || set.has(id) || set.has(rawId);

class PanelController {
  constructor({
    store,
    config = {},
    listCommands = () => [],
    resolveCommand = () => undefined,
    findCommand = text => resolveCommand(text)?.command,
    createFilterSession = session => session,
    canUseCommand = () => false,
    isAdmin = () => false,
    warn = () => {},
  }) {
    Object.assign(this, {
      store, config, warn, listCommands, findCommand, resolveCommand,
      createFilterSession, canUseCommand, isAdmin,
    });
    this.providers = [];
  }

  registerProvider(provider) {
    if (!provider || !validText(provider.id)
      || typeof provider.sections !== 'function' || typeof provider.handleSection !== 'function') {
      throw Error('无效的菜单分组 Provider');
    }
    this.providers = [...this.providers.filter(item => item.id !== provider.id), provider]
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.id.localeCompare(b.id));
    return () => {
      this.providers = this.providers.filter(item => item !== provider);
    };
  }

  #readProvider(provider, method, ...args) {
    const source = `菜单 Provider ${provider.id}.${method}()`;
    try {
      const read = provider[method];
      if (read == null) return;
      const value = read.call(provider, ...args);
      if (typeof value?.then === 'function') {
        Promise.resolve(value).catch(() => {});
        this.warn(source + ' 需要同步返回，已忽略异步结果。');
      } else if (method === 'status') {
        if (value == null) return;
        if (typeof value !== 'object' || Array.isArray(value)) {
          this.warn(source + ' 返回的状态格式无效，已忽略。');
          return;
        }
        if (['subtitle', 'quickCommand', 'quickLabel'].some(key =>
          value[key] != null && typeof value[key] !== 'string')) {
          this.warn(source + ' 含无效字段，已忽略异常值。');
        }
        return value;
      } else if (Array.isArray(value)) {
        const valid = value.filter(validSection);
        if (valid.length !== value.length) this.warn(source + ' 含无效分类，已跳过异常项。');
        return valid;
      } else {
        this.warn(source + ' 需要返回分类数组。');
      }
    } catch {
      this.warn(source + ' 调用失败，已跳过本次结果。');
    }
  }

  // The editor lists all known sections. A live menu lists only those
  // offered to this session, including providers without allSections().
  #sections(session) {
    const sections = new Map();
    for (const provider of this.providers) {
      const items = session
        ? this.#readProvider(provider, 'sections', session)
        : this.#readProvider(provider, 'allSections');
      for (const { id: rawId, label, fallbackCommand } of items || []) {
        const id = `${provider.id}:${rawId}`;
        if (!sections.has(id)) sections.set(id, { id, rawId, providerId: provider.id, label, fallbackCommand });
      }
    }
    return [...sections.values()];
  }

  #allowsButton(button, session) {
    if (!button.enabled) return false;
    if (button.scope === 'direct' && session.isDirect !== true) return false;
    if (button.scope === 'group' && session.isDirect !== false) return false;
    return !button.adminOnly || this.isAdmin(session);
  }

  #actions(session, buttonsWithIds) {
    const filterSession = this.createFilterSession(session);
    const actions = [];

    for (const button of buttonsWithIds) {
      if (!this.#allowsButton(button, session)) continue;
      const command = this.findCommand(button.command);
      if (!command || !this.canUseCommand(filterSession, command)) continue;
      actions.push({
        name: button.command,
        label: defaultButtonLabel(button.label, button.command),
        buttonId: button.buttonId,
        mode: button.mode,
        adminOnly: button.adminOnly,
      });
    }
    return actions;
  }

  buildPanel(session) {
    let subtitle = this.config.subtitle || '';
    let quickCommand = this.config.quickCommand || '';
    let quickLabel = this.config.quickLabel || '';
    for (const provider of this.providers) {
      const meta = this.#readProvider(provider, 'status', session);
      if (!meta) continue;
      if (!subtitle && typeof meta.subtitle === 'string') subtitle = meta.subtitle;
      if (!quickCommand && validText(meta.quickCommand)) {
        quickCommand = meta.quickCommand;
        quickLabel = validText(meta.quickLabel) ? meta.quickLabel : meta.quickCommand;
      }
    }
    const { sectionSet, buttonsWithIds } = this.store.snapshot();
    return {
      title: this.config.title || DEFAULT_TITLE,
      subtitle,
      quickCommand,
      quickLabel,
      sections: this.#sections(session).filter(s => isSelected(sectionSet, s.id, s.rawId)),
      actions: this.#actions(session, buttonsWithIds),
    };
  }

  resolveSection(session, data) {
    const { sectionSet } = this.store.snapshot();
    const id = data.slice('qq_panel_sec_'.length);
    for (const provider of this.providers) {
      const prefix = provider.id + ':';
      if (!id.startsWith(prefix)) continue;
      const rawId = id.slice(prefix.length);
      if (!isSelected(sectionSet, id, rawId)) continue;
      const list = this.#readProvider(provider, 'sections', session);
      if (list?.some(item => item.id === rawId)) {
        return () => provider.handleSection(session, rawId);
      }
    }
  }

  // Check the layout and clicker first. The target command's context filter
  // can require observed fields, so it runs after Koishi data attachment.
  callbackCommand(session, data) {
    const button = this.store.snapshot().buttonById.get(data);
    if (!button || button.mode === 'input') return;
    if (this.#allowsButton(button, session)) return button.command;
  }

  panelState() {
    const snapshot = this.store.snapshot();

    return {
      title: this.config.title || DEFAULT_TITLE,
      subtitle: this.config.subtitle || '',
      quickCommand: this.config.quickCommand || '',
      quickLabel: this.config.quickLabel || '',
      hasBanner: Boolean(String(this.config.bannerUrl || '').trim()),
      overridden: snapshot.overridden,
      sectionSelection: snapshot.sections,
      sections: this.#sections().map(section => ({
        id: section.id,
        label: section.label,
        providerId: section.providerId,
        enabled: isSelected(snapshot.sectionSet, section.id, section.rawId),
      })),
      buttons: snapshot.buttonsWithIds.map(button => {
        const resolved = this.resolveCommand(button.command);
        return {
          ...button,
          available: Boolean(resolved),
          plugin: resolved?.plugin || '',
          resolvedDescription: resolved?.description || '',
          effectiveLabel: defaultButtonLabel(button.label, button.command),
        };
      }),
      discovered: this.listCommands(),
      limits: {
        maxRows: MAX_KEYBOARD_ROWS,
        maxPerRow: MAX_BUTTONS_PER_ROW,
        maxButtons: MAX_PANEL_BUTTONS,
      },
    };
  }

  savePanel(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw Error('菜单配置载荷无效');
    }
    this.store.save(payload);
    return this.panelState();
  }

  resetPanel() {
    this.store.reset();
    return this.panelState();
  }
}

module.exports = { PanelController };
