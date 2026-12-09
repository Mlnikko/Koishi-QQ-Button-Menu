'use strict';
const {
  DEFAULT_TITLE,
  MAX_KEYBOARD_ROWS,
  MAX_BUTTONS_PER_ROW,
  MAX_PANEL_BUTTONS,
  assignButtonIds,
  defaultButtonLabel,
} = require('./store.cjs');

class PanelController {
  constructor({
    store,
    config = {},
    listCommands = () => [],
    findCommand = undefined,
    resolveCommand = () => undefined,
    createFilterSession = session => session,
    canUseCommand = () => false,
    executeCommand = () => undefined,
    isAdmin = () => false,
    onSchemaChange = () => {},
  }) {
    Object.assign(this, {
      store,
      config,
      listCommands,
      findCommand: findCommand || (text => resolveCommand(text)?.command),
      resolveCommand,
      createFilterSession,
      canUseCommand,
      executeCommand,
      isAdmin,
      onSchemaChange,
    });
    this.providers = [];
  }

  registerProvider(provider) {
    if (!provider || typeof provider.id !== 'string' || !provider.id.trim()
      || typeof provider.sections !== 'function' || typeof provider.handleSection !== 'function') {
      throw Error('无效的菜单分组 Provider');
    }
    this.providers = [...this.providers.filter(item => item.id !== provider.id), provider]
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.id.localeCompare(b.id));
    return () => {
      this.providers = this.providers.filter(item => item !== provider);
    };
  }

  refreshSchema() {
    const discovered = this.listCommands();
    try { this.onSchemaChange(discovered); } catch {}
    return discovered;
  }

  #snapshot() {
    if (typeof this.store.snapshot === 'function') return this.store.snapshot();
    const current = this.store.current();
    return {
      sections: current.sections,
      sectionSet: current.sections ? new Set(current.sections) : null,
      buttonsWithIds: assignButtonIds(current.buttons),
      overridden: current.overridden,
    };
  }

  #allProviderSections() {
    const sections = [];
    const seen = new Set();
    for (const provider of this.providers) {
      if (typeof provider.allSections !== 'function') continue;
      let list = [];
      try { list = provider.allSections() || []; } catch { continue; }
      for (const item of list) {
        const key = `${provider.id}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sections.push({ id: key, rawId: item.id, providerId: provider.id, label: item.label });
      }
    }
    return sections;
  }

  visibleSections(session) {
    const { sectionSet } = this.#snapshot();
    const out = [];
    const seen = new Set();
    for (const provider of this.providers) {
      let list = [];
      try { list = provider.sections(session) || []; } catch { continue; }
      for (const item of list) {
        const key = `${provider.id}:${item.id}`;
        if (seen.has(key)) continue;
        if (sectionSet && !sectionSet.has(key) && !sectionSet.has(item.id)) continue;
        seen.add(key);
        out.push({
          id: key,
          rawId: item.id,
          providerId: provider.id,
          label: item.label,
          fallbackCommand: item.fallbackCommand,
        });
      }
    }
    return out;
  }

  #isButtonVisible(button, session, admin, filterSession) {
    if (!button.enabled) return false;
    if (button.scope === 'direct' && session.isDirect !== true) return false;
    if (button.scope === 'group' && session.isDirect !== false) return false;
    if (button.adminOnly && !admin) return false;

    const command = this.findCommand(button.command);
    if (!command) return false;
    return Boolean(this.canUseCommand(filterSession, button.command, command));
  }

  visibleActions(session) {
    const { buttonsWithIds } = this.#snapshot();
    const admin = this.isAdmin(session);
    const filterSession = this.createFilterSession(session);
    const actions = [];

    for (const button of buttonsWithIds) {
      if (!this.#isButtonVisible(button, session, admin, filterSession)) continue;
      actions.push({
        name: button.command,
        label: defaultButtonLabel(button.label, button.command),
        buttonId: button.buttonId,
        mode: button.mode,
      });
    }
    return actions;
  }

  buildPanel(session) {
    let subtitle = this.config.subtitle || '';
    let quickCommand = this.config.quickCommand || '';
    let quickLabel = this.config.quickLabel || '';
    for (const provider of this.providers) {
      let meta;
      try { meta = provider.status?.(session); } catch { continue; }
      if (!meta) continue;
      if (!subtitle && meta.subtitle) subtitle = meta.subtitle;
      if (!quickCommand && meta.quickCommand) {
        quickCommand = meta.quickCommand;
        quickLabel = meta.quickLabel || meta.quickCommand;
      }
    }
    return {
      title: this.config.title || DEFAULT_TITLE,
      subtitle,
      quickCommand,
      quickLabel,
      sections: this.visibleSections(session),
      actions: this.visibleActions(session),
    };
  }

  resolveCallback(session, { kind, data }) {
    const snapshot = this.#snapshot();
    if (kind === 'section') {
      const id = data.slice('qq_panel_sec_'.length);
      for (const provider of this.providers) {
        const prefix = provider.id + ':';
        if (!id.startsWith(prefix)) continue;
        const rawId = id.slice(prefix.length);
        if (snapshot.sectionSet && !snapshot.sectionSet.has(id) && !snapshot.sectionSet.has(rawId)) continue;
        let list = [];
        try { list = provider.sections(session) || []; } catch { continue; }
        if (list.some(item => item.id === rawId)) {
          return actor => provider.handleSection(actor, rawId);
        }
      }
      return;
    }

    const button = snapshot.buttonById
      ? snapshot.buttonById.get(data)
      : snapshot.buttonsWithIds.find(item => item.buttonId === data);
    if (!button || button.mode === 'input') return;
    const admin = button.adminOnly ? this.isAdmin(session) : false;
    const filterSession = this.createFilterSession(session);
    if (!this.#isButtonVisible(button, session, admin, filterSession)) return;
    return actor => this.executeCommand(actor, button.command);
  }

  panelState() {
    const snapshot = this.#snapshot();
    const discovered = this.listCommands();
    const allSections = this.#allProviderSections();
    const enabledSet = snapshot.sectionSet;

    return {
      title: this.config.title || DEFAULT_TITLE,
      subtitle: this.config.subtitle || '',
      quickCommand: this.config.quickCommand || '',
      quickLabel: this.config.quickLabel || '',
      hasBanner: Boolean(String(this.config.bannerUrl || '').trim()),
      overridden: snapshot.overridden,
      sections: allSections.map(section => ({
        id: section.id,
        label: section.label,
        providerId: section.providerId,
        enabled: !enabledSet || enabledSet.has(section.id) || enabledSet.has(section.rawId),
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
      discovered,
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
    const sections = payload.sections === undefined ? this.#snapshot().sections : payload.sections;
    this.store.save({ sections, buttons: payload.buttons });
    return this.panelState();
  }

  resetPanel() {
    this.store.reset();
    return this.panelState();
  }
}

module.exports = { PanelController };
