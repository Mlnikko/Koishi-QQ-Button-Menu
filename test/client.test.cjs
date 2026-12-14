'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PanelStore } = require('../lib/store.cjs');
const { PanelController } = require('../lib/controller.cjs');
const { createQQButtonMenuTransport } = require('../lib/qq.cjs');

const source = fs.readFileSync(path.join(__dirname, '../client/index.js'), 'utf8')
  .replace(/^import \{([^}]+)\} from '([^']+)';$/gm, (_, names, module) => `const {${names}} = imports[${JSON.stringify(module)}];`)
  .replace(/^export default /m, 'globalThis.activate = ');
const textOf = node => !node ? '' : typeof node === 'string' ? node : Array.isArray(node)
  ? node.map(textOf).join(' ') : textOf(node.children);
const nodesOf = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
  ? node.flatMap(nodesOf) : [node, ...nodesOf(node.children)];

async function mountEditor(overrides = {}, save) {
  let savedPayload;
  const initialState = {
    title: '通用机器人菜单',
    subtitle: '运行中',
    hasBanner: false,
    overridden: false,
    sectionSelection: null,
    sections: [{ id: 'bridge:chat', providerId: 'bridge', label: '会话', enabled: true }],
    buttons: [],
    discovered: [
      { command: '/anime', canonical: 'danbooru', aliasOf: '/danbooru', plugin: 'danbooru', description: '随机抽图' },
      { command: '/coser', canonical: 'coser', aliasOf: '', plugin: 'coser', description: 'Coser 盲盒' },
    ],
    limits: { maxRows: 5, maxPerRow: 5, maxButtons: 20 },
    ...overrides,
  };
  let current = initialState;
  const pages = new Map();
  const mounted = [];
  const activated = [];
  let stateRequests = 0;
  let responseGate;
  const h = (type, props, children) => {
    if (children === undefined && (typeof props !== 'object' || Array.isArray(props))) {
      children = props;
      props = {};
    }
    if (typeof children?.default === 'function') children = children.default();
    return { type, props, children };
  };
  const sandbox = {
    imports: {
      vue: {
        h,
        ref: value => ({ value }),
        computed: fn => ({ get value() { return fn(); } }),
        resolveComponent: name => name,
        onMounted: cb => mounted.push(cb),
        onActivated: cb => activated.push(cb),
        onUnmounted() {},
      },
      '@koishijs/client': {
        send: async (type, payload) => {
          if (responseGate) await responseGate;
          if (type === 'qq-button-menu/state') { stateRequests++; return current; }
          if (type === 'qq-button-menu/save') {
            savedPayload = payload;
            if (save) return current = save(payload);
            const selection = 'sections' in payload ? payload.sections : current.sectionSelection;
            return current = {
              ...current, overridden: true, buttons: payload.buttons ?? current.buttons, sectionSelection: selection,
              sections: current.sections.map(s => ({
                ...s, enabled: !selection || selection.includes(s.id) || selection.includes(s.id.slice(s.providerId.length + 1)),
              })),
            };
          }
          if (type === 'qq-button-menu/reset') return current = initialState;
        },
      },
    },
  };
  vm.runInNewContext(source, sandbox, { filename: 'client/index.js' });
  sandbox.activate({ page: value => pages.set(value.path, value) });
  const options = pages.get('/qq-button-menu');
  assert.ok(options);
  assert.equal(options.authority, 4);
  const render = options.component.setup();
  for (const fn of mounted) fn();
  await new Promise(resolve => setImmediate(resolve));
  const button = label => nodesOf(render()).find(n => n.type === 'button' && textOf(n).includes(label));
  const exactButton = label => nodesOf(render()).find(n => n.type === 'button' && textOf(n).trim() === label);
  const buttonByAria = label => nodesOf(render()).find(n => n.type === 'button' && n.props?.['aria-label'] === label);
  const editor = () => nodesOf(render()).find(n => n.props?.class === 'qqbm-main-col');
  const clickWithDelayedResponse = async label => {
    let release;
    responseGate = new Promise(resolve => { release = resolve; });
    const request = button(label).props.onClick();
    assert.equal(editor().props.inert, '', `${label} must lock edits while pending`);
    release();
    await request;
    responseGate = undefined;
    assert.equal(editor().props.inert, undefined, `${label} must unlock edits after completion`);
  };
  return {
    initialState, render, button, exactButton, buttonByAria, activated, clickWithDelayedResponse,
    get savedPayload() { return savedPayload; },
    get stateRequests() { return stateRequests; },
  };
}

test('QQ button menu console page discovers installed commands, edits, previews, confirms reset and saves', async () => {
  const page = await mountEditor();
  const { initialState, render, button, exactButton, buttonByAria, activated, clickWithDelayedResponse } = page;
  assert.match(textOf(render()), /通用机器人菜单/);
  assert.match(textOf(render()), /\/anime/);
  assert.equal(button('保存更改').props.disabled, true);
  await button('加入菜单').props.onClick();
  assert.match(textOf(render()), /扩展按钮 1 \/ 20/);
  assert.match(textOf(render()), /未保存/);
  for (const fn of activated) fn();
  assert.equal(page.stateRequests, 1, 'onActivated must not discard unsaved dirty edits');

  // Refresh while dirty opens inline confirmation instead of discarding edits silently.
  await button('刷新命令').props.onClick();
  assert.match(textOf(render()), /确认刷新/);
  await button('取消').props.onClick();
  assert.equal(page.stateRequests, 1);

  await clickWithDelayedResponse('保存更改');
  assert.deepEqual(page.savedPayload.buttons.map(b => b.command), ['/anime']);
  assert.equal(Object.hasOwn(page.savedPayload, 'sections'), false);
  assert.match(textOf(render()), /已保存并立即生效/);

  // Reset prompts inline confirmation before wiping saved override.
  await button('恢复默认').props.onClick();
  assert.match(textOf(render()), /确认恢复/);
  await clickWithDelayedResponse('确认恢复');
  assert.match(textOf(render()), /已恢复跟随插件配置/);

  // When no sections are registered, saving omits sections and manual additions auto-expand with unique keys.
  initialState.sections = [];
  initialState.quickCommand = '/help all';
  initialState.quickLabel = '全部命令';
  for (const fn of activated) fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.stateRequests, 2);
  assert.match(textOf(render()), /全部命令/);

  await button('加入菜单').props.onClick();
  await button('手动新增').props.onClick();
  // Expand the first (catalog-added) button as well so both editors are open.
  await buttonByAria('编辑按钮 1').props.onClick();
  const renderedKeys = nodesOf(render())
    .filter(n => n.type === 'div' && n.props?.key != null && textOf(n).includes('触发命令'))
    .map(n => n.props.key);
  assert.equal(renderedKeys.length, 2);
  assert.notEqual(renderedKeys[0], renderedKeys[1]);

  // Switch preview perspective to private chat + admin, and hide-added catalog filter.
  await exactButton('私聊').props.onClick();
  await exactButton('管理员').props.onClick();
  assert.match(textOf(render()), /直发/);
  assert.match(textOf(render()), /1 个未填命令/);
  await exactButton('隐藏已添加').props.onClick();
  assert.doesNotMatch(textOf(render()), /再加一条/);
  assert.match(textOf(render()), /Coser 盲盒/);

  const manualCommand = nodesOf(render()).find(n => n.type === 'input' && n.props?.['data-btn-cmd'] === renderedKeys[1]);
  manualCommand.props.onInput({ target: { value: '/coser' } });
  await button('保存更改').props.onClick();
  assert.deepEqual(page.savedPayload.buttons.map(b => b.command), ['/anime', '/coser']);
  assert.equal(Object.hasOwn(page.savedPayload, 'sections'), false);
  assert.equal(Object.hasOwn(page.savedPayload.buttons[0], '_uid'), false);
  await clickWithDelayedResponse('刷新命令');
});

test('旧页面只改分类时不会覆盖另一页刚保存的按钮', async () => {
  const store = new PanelStore(null, { buttons: [{ command: '/anime' }] });
  const controller = new PanelController({ store });
  const sections = () => [{ id: 'chat', label: '会话' }];
  controller.registerProvider({ id: 'bridge', sections, allSections: sections, handleSection() {} });
  const page = await mountEditor(controller.panelState(), payload => controller.savePanel(payload));
  controller.savePanel({ buttons: [{ command: '/coser' }] });
  await page.exactButton('全隐藏').props.onClick();
  await page.button('保存更改').props.onClick();
  assert.deepEqual(Object.keys(page.savedPayload), ['sections']);
  assert.equal(store.current().buttons[0].command, '/coser');
  assert.match(textOf(page.render()), /\/coser/);
  assert.equal(page.button('保存更改').props.disabled, true);
});

test('保存失败后保留草稿，可原样重试', async () => {
  let attempts = 0;
  const page = await mountEditor({}, payload => {
    if (!attempts++) throw Error('timeout');
    return { ...page.initialState, buttons: payload.buttons, overridden: true };
  });
  await page.button('加入菜单').props.onClick();
  await page.button('保存更改').props.onClick();
  const draft = page.savedPayload;
  assert.match(textOf(page.render()), /超时/);
  assert.equal(page.button('保存更改').props.disabled, false);
  await page.button('保存更改').props.onClick();
  assert.equal(attempts, 2);
  assert.deepEqual(page.savedPayload, draft);
  assert.equal(page.button('保存更改').props.disabled, true);
});

test('撤销按钮和分类修改后不再提示保存，动态全选与全隐藏保持区别', async () => {
  const page = await mountEditor({ buttons: [{ command: '/anime', plugin: 'demo', buttonId: 'old' }] });
  const press = label => page.exactButton(label).props.onClick();
  assert.equal(page.button('保存更改').props.disabled, true);
  await press('全隐藏');
  assert.match(textOf(page.render()), /未保存/);
  await press('全选');
  assert.equal(page.button('保存更改').props.disabled, true);
  await press('全隐藏');
  await press('会话');
  assert.equal(page.button('保存更改').props.disabled, true);
  const toggle = () => page.buttonByAria('启用按钮 1').props.onClick({ stopPropagation() {} });
  toggle();
  assert.match(textOf(page.render()), /未保存/);
  toggle();
  assert.doesNotMatch(textOf(page.render()), /未保存/);
  assert.equal(page.button('保存更改').props.disabled, true);
});

test('单独调整已知分类保留离线 ID，全选和全隐藏明确区分', async () => {
  const page = await mountEditor({
    sectionSelection: ['chat', 'offline:tasks', 'help'],
    sections: [
      { id: 'bridge:chat', providerId: 'bridge', label: '会话', enabled: true },
      { id: 'other:chat', providerId: 'other', label: '聊天', enabled: true },
      { id: 'bridge:help', providerId: 'bridge', label: '帮助', enabled: true },
    ],
  });
  const press = label => page.exactButton(label).props.onClick();
  await press('会话');
  await press('会话');
  assert.equal(page.button('保存更改').props.disabled, true);
  await press('会话');
  await press('保存更改');
  assert.deepEqual([...page.savedPayload.sections], ['offline:tasks', 'help', 'other:chat']);
  await press('全选');
  await press('保存更改');
  assert.equal(page.savedPayload.sections, null);
  await press('全隐藏');
  await press('保存更改');
  assert.deepEqual([...page.savedPayload.sections], []);
});

test('群聊预览模拟回调与降级路径，管理员按钮仅在允许的模式下显示', async () => {
  const page = await mountEditor({ buttons: [
    { command: '/anime', mode: 'auto' },
    { command: '/coser', mode: 'execute' },
    { command: '/anime admin', mode: 'execute', adminOnly: true },
    { command: '/coser admin', mode: 'input', adminOnly: true },
  ] });
  const tags = () => nodesOf(page.render()).filter(n => n.props?.class === 'qqbm-qq-btn-tag').map(textOf);
  assert.deepEqual(tags(), ['回调', '回调', '回调']);
  await page.exactButton('管理员').props.onClick();
  assert.deepEqual(tags(), ['回调', '回调', '回调', '回调']);
  await page.exactButton('无回调').props.onClick();
  assert.deepEqual(tags(), ['预填', '预填', '直发']);
  await page.exactButton('私聊').props.onClick();
  assert.deepEqual(tags(), ['直发', '直发', '直发', '直发', '预填']);
});

for (const [name, options, widths] of [
  ['群聊普通成员', {}, [3, 1, 1, 1, 1]],
  ['群聊管理员', { admin: true }, [3, 1, 2, 2]],
  ['群聊管理员未订阅回调', { admin: true, callbacks: false }, [3, 1, 1, 1, 1]],
  ['管理员私聊', { admin: true, isDirect: true }, [3, 1, 2, 2, 1]],
  ['扩展按钮超限', { extra: 13, overflow: 1 }, [3, 1, 5, 5, 5]],
  ['分类超限', { count: 16, overflow: 4 }, [3, 3, 3, 3, 3]],
]) {
  test('控制台预览与 QQ 实际键盘一致，' + name, async () => {
    const { admin = false, isDirect = false, callbacks = true, count = 4, extra = 0, overflow = 0 } = options;
    const sections = () => Array.from({ length: count }, (_, i) => ({ id: String(i), label: '分类' + i }));
    const buttons = [
      {}, { mode: 'execute', scope: 'group' }, { mode: 'input' },
      { adminOnly: true }, { adminOnly: true, mode: 'input' }, { scope: 'direct' },
      ...Array.from({ length: extra }, () => ({})),
    ].map((config, i) => ({ command: '/demo ' + i, ...config }));
    const demo = { name: 'demo' };
    const controller = new PanelController({
      store: new PanelStore(null, { buttons }),
      listCommands: () => [{ command: '/demo' }],
      findCommand: () => demo,
      resolveCommand: () => ({ command: demo }),
      canUseCommand: () => true,
      isAdmin: () => admin,
    });
    controller.registerProvider({ id: 'demo', sections, allSections: sections, handleSection() {} });

    const page = await mountEditor(controller.panelState());
    if (admin) page.exactButton('管理员').props.onClick();
    if (isDirect) page.exactButton('私聊').props.onClick();
    if (!callbacks) page.exactButton('无回调').props.onClick();
    const nodes = nodesOf(page.render());
    const preview = nodes.filter(n => n.props?.class === 'qqbm-qq-row').map(row => Array.from(row.children, textOf));

    let rows;
    const send = async (_, body) => { rows = body.keyboard.content.rows; return { id: 'ok' }; };
    const session = {
      platform: 'qq', timestamp: Date.now(), channelId: 'c', messageId: 'm', isDirect,
      bot: { config: { intents: callbacks ? 1 << 26 : 0 }, internal: { sendMessage: send, sendPrivateMessage: send } },
    };
    const transport = createQQButtonMenuTransport();
    assert.ok(await transport.sendPanel(session, controller.buildPanel(session)));
    assert.deepEqual(rows.map(row => row.buttons.length), widths);
    assert.deepEqual(preview, rows.map(row => row.buttons.map(({ render_data, action }) =>
      render_data.label + ' ' + (action.type === 1 ? '回调' : action.enter ? '直发' : '预填'))));
    const warning = nodes.find(n => n.props?.class === 'qqbm-preview-warn');
    if (overflow) assert.ok(textOf(warning).includes('末尾 ' + overflow + ' 个按钮将被截断'));
    else assert.equal(warning, undefined);
  });
}
