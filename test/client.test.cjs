'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../client/index.js'), 'utf8')
  .replace(/^import \{([^}]+)\} from '([^']+)';$/gm, (_, names, module) => `const {${names}} = imports[${JSON.stringify(module)}];`)
  .replace(/^export default /m, 'globalThis.activate = ');
const textOf = node => !node ? '' : typeof node === 'string' ? node : Array.isArray(node)
  ? node.map(textOf).join(' ') : textOf(node.children);
const nodesOf = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
  ? node.flatMap(nodesOf) : [node, ...nodesOf(node.children)];

test('QQ button menu console page discovers installed commands, edits, previews, confirms reset and saves', async () => {
  let savedPayload;
  const initialState = {
    title: '通用机器人菜单',
    subtitle: '运行中',
    hasBanner: false,
    overridden: false,
    sections: [{ id: 'bridge:chat', label: '会话', enabled: true }],
    buttons: [],
    discovered: [
      { command: '/anime', canonical: 'danbooru', aliasOf: '/danbooru', plugin: 'danbooru', description: '随机抽图' },
      { command: '/coser', canonical: 'coser', aliasOf: '', plugin: 'coser', description: 'Coser 盲盒' },
    ],
    limits: { maxRows: 5, maxPerRow: 5, maxButtons: 20 },
  };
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
          if (type === 'qq-button-menu/state') { stateRequests++; return initialState; }
          if (type === 'qq-button-menu/save') {
            savedPayload = payload;
            return { ...initialState, overridden: true, buttons: payload.buttons.map(b => ({ ...b, available: true, plugin: 'danbooru' })) };
          }
          if (type === 'qq-button-menu/reset') return initialState;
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

  assert.match(textOf(render()), /通用机器人菜单/);
  assert.match(textOf(render()), /\/anime/);
  await button('加入菜单').props.onClick();
  assert.match(textOf(render()), /扩展按钮 1 \/ 20/);
  assert.match(textOf(render()), /未保存/);
  for (const fn of activated) fn();
  assert.equal(stateRequests, 1, 'onActivated must not discard unsaved dirty edits');

  // Refresh while dirty opens inline confirmation instead of discarding edits silently.
  await button('刷新命令').props.onClick();
  assert.match(textOf(render()), /确认刷新/);
  await button('取消').props.onClick();
  assert.equal(stateRequests, 1);

  await clickWithDelayedResponse('保存更改');
  assert.deepEqual(savedPayload.buttons.map(b => b.command), ['/anime']);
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
  savedPayload = undefined;
  for (const fn of activated) fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stateRequests, 2);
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
  assert.deepEqual(savedPayload.buttons.map(b => b.command), ['/anime', '/coser']);
  assert.equal(Object.hasOwn(savedPayload, 'sections'), false);
  assert.equal(Object.hasOwn(savedPayload.buttons[0], '_uid'), false);
  await clickWithDelayedResponse('刷新命令');
});
