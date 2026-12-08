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

test('QQ button menu console page discovers installed commands, previews layout, saves and resets', async () => {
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
  const h = (type, props, children) => {
    if (children === undefined) { children = props; props = {}; }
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
        onActivated() {},
        onUnmounted() {},
      },
      '@koishijs/client': {
        send: async (type, payload) => {
          if (type === 'qq-button-menu/state') return initialState;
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

  assert.match(textOf(render()), /通用机器人菜单/);
  assert.match(textOf(render()), /\/anime/);
  await button('+ 加入菜单').props.onClick();
  assert.match(textOf(render()), /已配置的扩展按钮（1 \/ 20）/);
  await button('保存并立即生效').props.onClick();
  assert.deepEqual(savedPayload.buttons.map(b => b.command), ['/anime']);
  assert.match(textOf(render()), /已保存并立即生效/);
  await button('恢复跟随插件配置').props.onClick();
  assert.match(textOf(render()), /已恢复跟随插件配置/);
});
