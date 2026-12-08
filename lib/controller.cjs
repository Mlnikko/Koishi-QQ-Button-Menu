'use strict';
const {
  MAX_PANEL_BUTTONS,
  assignButtonIds,
  defaultButtonLabel,
} = require('./store.cjs');

class PanelController {
  constructor({
    store,
    config = {},
    listCommands = () => [],
    resolveCommand = () => undefined,
    canUseCommand = () => false,
    executeCommand = () => undefined,
    isAdmin = () => false,
    onSchemaChange = () => {},
  }) {
    Object.assign(this, {
      store,
      config,
      listCommands,
      resolveCommand,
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

  discoverCommands() {
    return this.listCommands();
  }

  refreshSchema() {
    const discovered = this.discoverCommands();
    try { this.onSchemaChange(discovered); } catch {}
    return discovered;
  }

  #allProviderSections() {
    const sections = [];
    const seen = new Set();
    for (const provider of this.providers) {
      const list = typeof provider.allSections === 'function' ? provider.allSections() : [];
      for (const item of list || []) {
        const key = `${provider.id}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sections.push({ id: key, rawId: item.id, providerId: provider.id, label: item.label });
      }
    }
    return sections;
  }

  visibleSections(session) {
    const allowed = this.store.current().sections;
    const allowedSet = allowed ? new Set(allowed) : null;
    const out = [];
    const seen = new Set();
    for (const provider of this.providers) {
      let list = [];
      try { list = provider.sections(session) || []; } catch { continue; }
      for (const item of list) {
        const key = `${provider.id}:${item.id}`;
        if (seen.has(key)) continue;
        if (allowedSet && !allowedSet.has(key) && !allowedSet.has(item.id)) continue;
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

  #resolveTarget(commandText) {
    const trimmed = String(commandText || '').trim();
    const resolved = this.resolveCommand(trimmed);
    if (resolved) {
      return {
        available: true,
        plugin: resolved.plugin || 'koishi',
        defaultLabel: trimmed,
        description: resolved.description || '',
      };
    }
    return {
      available: false,
      plugin: '',
      defaultLabel: trimmed,
      description: '',
    };
  }

  visibleActions(session) {
    const { buttons } = this.store.current();
    const withIds = assignButtonIds(buttons);
    const actions = [];

    for (const button of withIds) {
      if (!button.enabled) continue;
      if (button.scope === 'direct' && session.isDirect !== true) continue;
      if (button.scope === 'group' && session.isDirect !== false) continue;
      if (button.adminOnly && !this.isAdmin(session)) continue;

      const target = this.#resolveTarget(button.command);
      if (!target.available) continue;
      if (!this.canUseCommand(session, button.command)) continue;

      actions.push({
        name: button.command,
        label: defaultButtonLabel(button.label, target.defaultLabel),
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
      const meta = provider.status?.(session);
      if (!meta) continue;
      if (!subtitle && meta.subtitle) subtitle = meta.subtitle;
      if (!quickCommand && meta.quickCommand) {
        quickCommand = meta.quickCommand;
        quickLabel = meta.quickLabel || meta.quickCommand;
      }
    }
    return {
      title: this.config.title || 'Koishi 快捷菜单',
      subtitle,
      quickCommand,
      quickLabel,
      sections: this.visibleSections(session),
      actions: this.visibleActions(session),
    };
  }

  resolveCallback(session, { kind, data }) {
    if (kind === 'section') {
      const composite = data.slice('qq_panel_sec_'.length);
      const colon = composite.indexOf(':');
      if (colon <= 0) return;
      const providerId = composite.slice(0, colon);
      const rawId = composite.slice(colon + 1);
      const provider = this.providers.find(item => item.id === providerId);
      if (!provider) return;
      return actor => provider.handleSection(actor, rawId);
    }
    const action = this.visibleActions(session).find(item => item.buttonId === data);
    if (!action || action.mode === 'input') return;
    return actor => this.executeCommand(actor, action.name);
  }

  panelState() {
    const current = this.store.current();
    const discovered = this.discoverCommands();
    const allSections = this.#allProviderSections();
    const enabledSet = current.sections ? new Set(current.sections) : null;

    return {
      title: this.config.title || 'Koishi 快捷菜单',
      subtitle: this.config.subtitle || '',
      hasBanner: Boolean(String(this.config.bannerUrl || '').trim()),
      overridden: current.overridden,
      sections: allSections.map(section => ({
        id: section.id,
        label: section.label,
        providerId: section.providerId,
        enabled: !enabledSet || enabledSet.has(section.id) || enabledSet.has(section.rawId),
      })),
      buttons: assignButtonIds(current.buttons).map(button => {
        const target = this.#resolveTarget(button.command);
        return {
          ...button,
          available: target.available,
          plugin: target.plugin,
          resolvedDescription: target.description,
          effectiveLabel: defaultButtonLabel(button.label, target.defaultLabel),
        };
      }),
      discovered,
      limits: {
        maxRows: 5,
        maxPerRow: 5,
        maxButtons: MAX_PANEL_BUTTONS,
      },
    };
  }

  savePanel(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw Error('菜单配置载荷无效');
    }
    this.store.save({ sections: payload.sections, buttons: payload.buttons });
    return this.panelState();
  }

  resetPanel() {
    this.store.reset();
    return this.panelState();
  }
}

module.exports = { PanelController };
