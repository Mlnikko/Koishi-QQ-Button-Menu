import { h, ref, computed, onMounted, onUnmounted, onActivated, resolveComponent } from 'vue';
import { send } from '@koishijs/client';

const QQButtonMenuPage = {
  setup() {
    const state = ref(null);
    const sections = ref([]);
    const buttons = ref([]);
    const loading = ref(false);
    const saving = ref(false);
    const dirty = ref(false);
    const notice = ref('');
    const error = ref('');
    const search = ref('');
    const pluginFilter = ref('all');
    const previewMode = ref('group-user');
    let disposed = false;

    const reason = cause => {
      const detail = String(cause?.message || cause || '').split(/\r?\n/)[0].trim();
      return ({
        unauthorized: '需要管理员权限，请重新登录控制台后重试。',
        'not implemented': '菜单配置接口未就绪，请确认 koishi-plugin-qq-button-menu 已启用并刷新页面。',
        timeout: '控制台请求超时，请检查 Koishi 连接后重试。',
      })[detail] || detail || '发生未知错误，请重试。';
    };

    const hydrate = data => {
      state.value = data;
      sections.value = (data.sections || []).map(item => ({ ...item }));
      buttons.value = (data.buttons || []).map(item => ({
        command: item.command || '',
        label: item.label || '',
        mode: item.mode || 'auto',
        scope: item.scope || 'both',
        adminOnly: Boolean(item.adminOnly),
        enabled: item.enabled !== false,
        available: item.available !== false,
        plugin: item.plugin || '',
        resolvedDescription: item.resolvedDescription || '',
      }));
      dirty.value = false;
    };

    const refresh = async () => {
      if (disposed || loading.value) return;
      loading.value = true;
      error.value = '';
      try {
        const data = await send('qq-button-menu/state');
        if (!disposed) hydrate(data);
      } catch (cause) {
        if (!disposed) error.value = '无法读取菜单配置。' + reason(cause);
      } finally {
        loading.value = false;
      }
    };

    onMounted(refresh);
    onActivated(refresh);
    onUnmounted(() => { disposed = true; });

    const discoveredMap = computed(() => {
      const map = new Map();
      for (const item of state.value?.discovered || []) {
        map.set(String(item.command || '').toLowerCase(), item);
      }
      return map;
    });

    const pluginNames = computed(() => [...new Set(
      (state.value?.discovered || []).map(item => item.plugin || 'koishi'),
    )].sort());

    const configuredHeads = computed(() => new Set(
      buttons.value.map(item => String(item.command || '').trim().split(/\s+/, 1)[0].toLowerCase()).filter(Boolean),
    ));

    const filteredDiscovered = computed(() => {
      const list = state.value?.discovered || [];
      const q = search.value.trim().toLowerCase();
      return list.filter(item => {
        if (pluginFilter.value !== 'all' && (item.plugin || 'koishi') !== pluginFilter.value) return false;
        if (!q) return true;
        return [item.command, item.plugin, item.description, item.aliasOf]
          .some(field => String(field || '').toLowerCase().includes(q));
      });
    });

    const maxButtons = computed(() => state.value?.limits?.maxButtons || 20);

    const resolveLiveInfo = commandText => {
      const trimmed = String(commandText || '').trim();
      const head = trimmed.split(/\s+/, 1)[0].toLowerCase();
      const hit = discoveredMap.value.get(trimmed.toLowerCase())
        || discoveredMap.value.get(head)
        || (head && !head.startsWith('/') ? discoveredMap.value.get('/' + head) : undefined);
      return hit
        ? { available: true, plugin: hit.plugin || '', description: hit.description || '', defaultLabel: trimmed }
        : { available: false, plugin: '', description: '', defaultLabel: trimmed };
    };

    const addCommand = item => {
      if (buttons.value.length >= maxButtons.value) {
        error.value = `最多配置 ${maxButtons.value} 个扩展按钮。`;
        return;
      }
      error.value = '';
      notice.value = '';
      buttons.value.push({
        command: item.command,
        label: '',
        mode: 'auto',
        scope: 'both',
        adminOnly: false,
        enabled: true,
        available: true,
        plugin: item.plugin || '',
        resolvedDescription: item.description || '',
      });
      dirty.value = true;
    };

    const addCustomButton = () => {
      if (buttons.value.length >= maxButtons.value) {
        error.value = `最多配置 ${maxButtons.value} 个扩展按钮。`;
        return;
      }
      error.value = '';
      notice.value = '';
      buttons.value.push({
        command: '',
        label: '',
        mode: 'auto',
        scope: 'both',
        adminOnly: false,
        enabled: true,
        available: false,
        plugin: '',
        resolvedDescription: '',
      });
      dirty.value = true;
    };

    const moveButton = (index, delta) => {
      const target = index + delta;
      if (target < 0 || target >= buttons.value.length) return;
      const next = buttons.value.slice();
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      buttons.value = next;
      dirty.value = true;
    };

    const removeButton = index => {
      buttons.value = buttons.value.filter((_, idx) => idx !== index);
      dirty.value = true;
    };

    const setAllSections = enabled => {
      sections.value = sections.value.map(item => ({ ...item, enabled }));
      dirty.value = true;
    };

    const save = async () => {
      if (disposed || saving.value) return;
      saving.value = true;
      error.value = '';
      notice.value = '';
      try {
        const payload = {
          sections: sections.value.length ? sections.value.filter(item => item.enabled).map(item => item.id) : null,
          buttons: buttons.value.map(item => ({
            command: item.command,
            label: item.label,
            mode: item.mode,
            scope: item.scope,
            adminOnly: item.adminOnly,
            enabled: item.enabled,
          })),
        };
        const updated = await send('qq-button-menu/save', payload);
        if (!disposed) {
          hydrate(updated);
          notice.value = '已保存并立即生效，下次在 QQ 中打开菜单即可看到最新按钮布局。';
        }
      } catch (cause) {
        if (!disposed) error.value = '保存失败：' + reason(cause);
      } finally {
        saving.value = false;
      }
    };

    const reset = async () => {
      if (disposed || saving.value) return;
      saving.value = true;
      error.value = '';
      notice.value = '';
      try {
        const updated = await send('qq-button-menu/reset');
        if (!disposed) {
          hydrate(updated);
          notice.value = '已恢复跟随插件配置（koishi.yml）。';
        }
      } catch (cause) {
        if (!disposed) error.value = '恢复失败：' + reason(cause);
      } finally {
        saving.value = false;
      }
    };

    const preview = computed(() => {
      const isDirect = previewMode.value.startsWith('direct-');
      const isAdmin = previewMode.value.endsWith('-admin');
      const visibleSections = sections.value.filter(item => item.enabled);
      const rows = [];
      for (let i = 0; i < visibleSections.length; i += 3) {
        rows.push({
          kind: 'section',
          buttons: visibleSections.slice(i, i + 3).map(item => ({
            label: item.label,
            tag: isDirect ? '直发' : '回调',
          })),
        });
      }
      const eligible = [];
      for (const item of buttons.value) {
        if (!item.enabled) continue;
        if (item.scope === 'direct' && !isDirect) continue;
        if (item.scope === 'group' && isDirect) continue;
        if (item.adminOnly && !isAdmin) continue;
        const cmd = String(item.command || '').trim();
        if (!cmd) continue;
        const info = resolveLiveInfo(cmd);
        if (!info.available) continue;
        const label = String(item.label || '').trim() || info.defaultLabel || cmd;
        const tag = item.mode === 'input' ? '预填' : isDirect ? '直发' : '回调';
        eligible.push({ label, tag, command: cmd });
      }
      const remainingRows = Math.max(0, 5 - rows.length);
      const maxSlots = remainingRows * 5;
      const truncated = eligible.length > maxSlots;
      const visibleActions = remainingRows > 0 ? eligible.slice(0, maxSlots) : [];
      const perRow = visibleActions.length <= remainingRows
        ? 1
        : Math.min(5, Math.ceil(visibleActions.length / remainingRows));
      for (let i = 0; i < visibleActions.length; i += perRow) {
        rows.push({ kind: 'action', buttons: visibleActions.slice(i, i + perRow) });
      }
      const totalButtons = rows.reduce((sum, row) => sum + row.buttons.length, 0);
      return {
        isDirect,
        roleLabel: isAdmin ? '管理员' : '普通用户',
        rows,
        totalRows: rows.length,
        totalButtons,
        truncated,
        overflowCount: Math.max(0, eligible.length - maxSlots),
      };
    });

    const btn = (text, onClick, { disabled = false, primary = false, danger = false, small = false } = {}) => h('button', {
      type: 'button',
      class: ['el-button', primary && 'el-button--primary', danger && 'el-button--danger', small && 'el-button--small'],
      disabled,
      onClick,
      style: (primary || danger) ? 'font: inherit; color: #fff;' : 'font: inherit;',
    }, text);

    const cardStyle = 'padding: 18px 20px; border: 1px solid var(--k-color-divider, rgba(128,128,128,.25)); border-radius: 10px; background: var(--k-card-bg, rgba(128,128,128,.04)); margin-bottom: 18px;';
    const inputStyle = 'width: 100%; box-sizing: border-box; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--k-color-divider, rgba(128,128,128,.35)); background: transparent; color: inherit; font: inherit;';

    return () => h(resolveComponent('k-layout'), {}, {
      default: () => h(resolveComponent('el-scrollbar'), { height: '100%', always: true }, {
        default: () => h('main', { style: 'max-width: 1160px; padding: 24px 28px 40px; margin: 0 auto; line-height: 1.6;' }, [
          h('header', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 18px;' }, [
            h('div', [
              h('h1', { style: 'font-size: 24px; margin: 0 0 4px;' }, 'QQ 消息按钮菜单'),
              h('p', { style: 'margin: 0; font-size: 13px; opacity: .78;' },
                '自定义 QQ 官方机器人卡片的分组与扩展按钮，自动发现当前 Koishi 实例中所有已安装插件命令（如 /anime、/coser、/lm.models）。'),
            ]),
            h('div', { style: 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center;' }, [
              btn(loading.value ? '刷新中…' : '刷新已装命令', refresh, { disabled: loading.value || saving.value }),
              btn('恢复跟随插件配置', reset, { disabled: saving.value || !state.value?.overridden }),
              btn(saving.value ? '保存中…' : dirty.value ? '保存并立即生效 *' : '保存并立即生效', save, { primary: true, disabled: saving.value || !state.value }),
            ]),
          ]),
          state.value && h('p', { role: 'status', style: 'font-size: 13px; opacity: .82; margin: 0 0 14px;' },
            `当前配置来源：${state.value.overridden ? '控制台已保存（实时生效）' : '跟随插件配置（koishi.yml）'} · 已发现 ${state.value.discovered.length} 个可用命令`),
          notice.value && h('p', { role: 'status', style: 'padding: 10px 14px; border-radius: 8px; background: rgba(64,158,255,.12); color: var(--el-color-primary, #409eff); margin: 0 0 14px;' }, notice.value),
          error.value && h('p', { role: 'alert', style: 'padding: 10px 14px; border-radius: 8px; background: rgba(245,108,108,.12); color: var(--el-color-danger, #f56c6c); margin: 0 0 14px;' }, error.value),
          state.value && h('div', { style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 20px; align-items: start;' }, [
            h('div', [
              sections.value.length > 0 && h('section', { style: cardStyle }, [
                h('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px;' }, [
                  h('h2', { style: 'font-size: 16px; margin: 0;' }, '1. 插件注册的帮助分类'),
                  h('div', { style: 'display: flex; gap: 6px;' }, [
                    btn('全选', () => setAllSections(true), { small: true }),
                    btn('全隐藏', () => setAllSections(false), { small: true }),
                  ]),
                ]),
                h('div', { style: 'display: flex; flex-wrap: wrap; gap: 10px;' }, sections.value.map(item =>
                  h('label', {
                    key: item.id,
                    style: `display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 8px; cursor: pointer; border: 1px solid ${item.enabled ? 'var(--el-color-primary, #409eff)' : 'var(--k-color-divider, rgba(128,128,128,.35))'};`,
                  }, [
                    h('input', {
                      type: 'checkbox',
                      checked: item.enabled,
                      onChange: event => { item.enabled = event.target.checked; dirty.value = true; },
                    }),
                    h('span', item.label),
                  ]))),
              ]),
              h('section', { style: cardStyle }, [
                h('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px;' }, [
                  h('h2', { style: 'font-size: 16px; margin: 0;' }, `已配置的扩展按钮（${buttons.value.length} / ${maxButtons.value}）`),
                  btn('+ 手动新增按钮', addCustomButton, { small: true, disabled: buttons.value.length >= maxButtons.value }),
                ]),
                !buttons.value.length
                  ? h('p', { style: 'margin: 8px 0 0; font-size: 13px; opacity: .72;' }, '暂未配置扩展按钮。可从下方「已安装命令目录」一键添加。')
                  : h('div', { style: 'display: flex; flex-direction: column; gap: 12px;' }, buttons.value.map((item, index) => {
                    const live = resolveLiveInfo(item.command);
                    return h('div', {
                      key: index,
                      style: 'padding: 12px 14px; border-radius: 8px; border: 1px solid var(--k-color-divider, rgba(128,128,128,.3));',
                    }, [
                      h('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px;' }, [
                        h('div', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
                          h('strong', `#${index + 1}`),
                          h('span', {
                            style: `font-size: 12px; padding: 2px 8px; border-radius: 999px; ${live.available ? 'background: rgba(103,194,58,.15); color: #67c23a;' : 'background: rgba(230,162,60,.16); color: #e6a23c;'}`,
                          }, live.available ? `可用 · ${live.plugin || 'koishi'}` : '命令未加载（运行时自动隐藏）'),
                          h('label', { style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 12px; cursor: pointer;' }, [
                            h('input', { type: 'checkbox', checked: item.enabled, onChange: event => { item.enabled = event.target.checked; dirty.value = true; } }),
                            '启用',
                          ]),
                          h('label', { style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 12px; cursor: pointer;' }, [
                            h('input', { type: 'checkbox', checked: item.adminOnly, onChange: event => { item.adminOnly = event.target.checked; dirty.value = true; } }),
                            '仅管理员',
                          ]),
                        ]),
                        h('div', { style: 'display: flex; gap: 6px;' }, [
                          btn('↑', () => moveButton(index, -1), { small: true, disabled: index === 0 }),
                          btn('↓', () => moveButton(index, 1), { small: true, disabled: index === buttons.value.length - 1 }),
                          btn('删除', () => removeButton(index), { small: true, danger: true }),
                        ]),
                      ]),
                      h('div', { style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px;' }, [
                        h('label', { style: 'font-size: 12px;' }, [
                          h('div', { style: 'margin-bottom: 4px; opacity: .78;' }, '触发命令（可带参数）'),
                          h('input', { type: 'text', value: item.command, placeholder: '如 /anime 或 /coser', style: inputStyle, onInput: event => { item.command = event.target.value; dirty.value = true; } }),
                        ]),
                        h('label', { style: 'font-size: 12px;' }, [
                          h('div', { style: 'margin-bottom: 4px; opacity: .78;' }, '按钮显示文字'),
                          h('input', { type: 'text', value: item.label, placeholder: live.defaultLabel || '留空跟随命令名', style: inputStyle, onInput: event => { item.label = event.target.value; dirty.value = true; } }),
                        ]),
                        h('label', { style: 'font-size: 12px;' }, [
                          h('div', { style: 'margin-bottom: 4px; opacity: .78;' }, '点击行为'),
                          h('select', { value: item.mode, style: inputStyle, onChange: event => { item.mode = event.target.value; dirty.value = true; } }, [
                            h('option', { value: 'auto' }, '自动（群回调 / 预填）'),
                            h('option', { value: 'execute' }, '直接执行'),
                            h('option', { value: 'input' }, '仅预填输入框'),
                          ]),
                        ]),
                        h('label', { style: 'font-size: 12px;' }, [
                          h('div', { style: 'margin-bottom: 4px; opacity: .78;' }, '显示范围'),
                          h('select', { value: item.scope, style: inputStyle, onChange: event => { item.scope = event.target.value; dirty.value = true; } }, [
                            h('option', { value: 'both' }, '私聊与群聊'),
                            h('option', { value: 'group' }, '仅群聊'),
                            h('option', { value: 'direct' }, '仅私聊'),
                          ]),
                        ]),
                      ]),
                    ]);
                  })),
              ]),
              h('section', { style: cardStyle }, [
                h('h2', { style: 'font-size: 16px; margin: 0 0 10px;' }, '已安装命令目录（动态发现）'),
                h('div', { style: 'display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px;' }, [
                  h('input', { type: 'search', value: search.value, placeholder: '搜索命令、别名、插件名或说明', style: `${inputStyle} flex: 1; min-width: 220px;`, onInput: event => { search.value = event.target.value; } }),
                  h('select', { value: pluginFilter.value, style: `${inputStyle} width: auto; min-width: 130px;`, onChange: event => { pluginFilter.value = event.target.value; } }, [
                    h('option', { value: 'all' }, '全部插件'),
                    ...pluginNames.value.map(name => h('option', { value: name }, name)),
                  ]),
                ]),
                !filteredDiscovered.value.length
                  ? h('p', { style: 'margin: 0; font-size: 13px; opacity: .72;' }, '没有匹配的命令。')
                  : h('div', { style: 'display: flex; flex-direction: column; gap: 8px; max-height: 360px; overflow-y: auto; padding-right: 4px;' },
                    filteredDiscovered.value.map(item => {
                      const added = configuredHeads.value.has(item.command.toLowerCase());
                      return h('div', {
                        key: item.command,
                        style: 'display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--k-color-divider, rgba(128,128,128,.22));',
                      }, [
                        h('div', { style: 'min-width: 0;' }, [
                          h('div', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }, [
                            h('code', { style: 'font-weight: 600;' }, item.command),
                            h('span', { style: 'font-size: 11px; padding: 1px 6px; border-radius: 4px; background: rgba(128,128,128,.16);' }, item.plugin || 'koishi'),
                            added && h('span', { style: 'font-size: 11px; color: #67c23a;' }, '已在菜单'),
                          ]),
                          item.description && h('div', { style: 'font-size: 12px; opacity: .76; margin-top: 2px;' }, item.description),
                        ]),
                        btn('+ 加入菜单', () => addCommand(item), { small: true, disabled: buttons.value.length >= maxButtons.value }),
                      ]);
                    })),
              ]),
            ].filter(Boolean)),
            h('aside', { style: `${cardStyle} position: sticky; top: 16px;` }, [
              h('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 12px;' }, [
                h('h2', { style: 'font-size: 16px; margin: 0;' }, 'QQ 菜单实时预览'),
                h('select', { value: previewMode.value, style: `${inputStyle} width: auto;`, onChange: event => { previewMode.value = event.target.value; } }, [
                  h('option', { value: 'group-user' }, '群聊 · 普通用户'),
                  h('option', { value: 'group-admin' }, '群聊 · 管理员'),
                  h('option', { value: 'direct-user' }, '私聊 · 普通用户'),
                  h('option', { value: 'direct-admin' }, '私聊 · 管理员'),
                ]),
              ]),
              h('div', { style: 'background: #232428; color: #f2f3f5; border-radius: 12px; padding: 14px; font-family: -apple-system, BlinkMacSystemFont, sans-serif;' }, [
                state.value.hasBanner && h('div', {
                  style: 'height: 84px; border-radius: 8px; margin-bottom: 12px; background: linear-gradient(135deg, #2d3859, #51355a); display: flex; align-items: center; justify-content: center; font-size: 12px; color: rgba(255,255,255,.78);',
                }, '自定义横幅图片（已配置）'),
                h('div', { style: 'font-size: 16px; font-weight: 700; margin-bottom: 6px;' }, state.value.title),
                state.value.subtitle && h('div', { style: 'font-size: 13px; color: #c9cdd4; margin-bottom: 12px;' }, state.value.subtitle),
                !preview.value.rows.length
                  ? h('div', { style: 'padding: 16px; text-align: center; font-size: 12px; color: #909399; border: 1px dashed #444; border-radius: 8px;' }, '当前视角下无展示按钮')
                  : h('div', { style: 'display: flex; flex-direction: column; gap: 8px;' }, preview.value.rows.map((row, rowIndex) =>
                    h('div', {
                      key: rowIndex,
                      style: `display: grid; grid-template-columns: repeat(${row.buttons.length}, minmax(0, 1fr)); gap: 8px;`,
                    }, row.buttons.map((buttonItem, buttonIndex) =>
                      h('div', {
                        key: buttonIndex,
                        title: buttonItem.command || buttonItem.label,
                        style: 'border: 1px solid #3578d4; border-radius: 6px; padding: 7px 6px; text-align: center; color: #4ba3ff; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
                      }, [
                        h('span', buttonItem.label),
                        h('span', { style: 'margin-left: 4px; font-size: 10px; opacity: .7;' }, buttonItem.tag),
                      ]))))),
              ]),
              h('div', { style: 'margin-top: 12px; font-size: 12px; opacity: .8;' },
                `键盘布局：${preview.value.totalRows} / 5 行 · 共 ${preview.value.totalButtons} / 25 个按钮`),
              preview.value.truncated && h('p', { role: 'alert', style: 'margin: 8px 0 0; font-size: 12px; color: #e6a23c;' },
                `超出 QQ 键盘 5 行上限，当前视角下末尾 ${preview.value.overflowCount} 个按钮将被截断。`),
            ]),
          ]),
        ]),
      }),
    });
  },
};

export default ctx => {
  ctx.page({ name: 'QQ 消息按钮菜单', path: '/qq-button-menu', authority: 4, component: QQButtonMenuPage });
};
