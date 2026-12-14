'use strict';
// 真实 Koishi 内存数据库与 QQ 编解码器。所有消息及账号为本地样例，QQ 发送和 ACK 均由替身接收。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { App, Bot, User, Channel, h } = require('koishi');
const { Console } = require('@koishijs/console');
const memory = require('@koishijs/plugin-database-memory').default;
const { adaptSession, QQMessageEncoder, QQ } = require('@satorijs/adapter-qq');
const plugin = require('../index.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

class TestConsole extends Console {
  resolveEntry(files) { return [files]; }
}

function createApp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-test-'));
  const app = new App({ prefix: ['/', ''] });
  app.baseDir = root;
  t.after(async () => {
    try { await app.stop(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  return app;
}

async function fixture(t, { database = true, intents = QQ.Intents.INTERACTIONS, buttons, action, withConsole, managerOnly, allowedUsers } = {}) {
  const app = createApp(t);
  if (withConsole) app.plugin(TestConsole);
  let bot, serial = 0;
  const sent = [], calls = [], acks = [];
  class LocalQQ extends Bot {
    static MessageEncoder = QQMessageEncoder;
    async start() { this.online(); }
    async stop() {}
  }
  if (database) app.plugin(memory, {});
  app.plugin(ctx => {
    bot = new LocalQQ(ctx, { id: 'demo', manualAcknowledge: true, intents, retryWhen: [] }, 'qq');
    bot.user = { id: 'bot' };
    bot.internal = {
      acknowledgeInteraction: async (id, data) => { acks.push([id, data]); },
      sendPrivateMessage: async (channel, body) => {
        sent.push({ ...body, directTo: channel });
        return { id: 'out-' + sent.length, timestamp: new Date().toISOString() };
      },
      sendMessage: async (channel, body) => {
        sent.push({ ...body });
        return { id: 'out-' + sent.length, timestamp: new Date().toISOString() };
      },
    };
    ctx.command('count [name:text]').userFields(['name']).action(async ({ session }, name) => {
      calls.push(name);
      if (action) return action(session, name);
      return 'ok';
    });
    ctx.command('checkrole', 'restricted', { authority: 4 }).action(() => { calls.push('restricted'); return 'ok'; });
  });
  const fork = (managerOnly ? app.user('manager') : app).plugin(plugin, {
    adminUsers: ['u'], allowedUsers, buttons: buttons || [{ command: '/count ONE' }, { command: '/checkrole' }],
  });
  await app.start();
  assert.ok(fork.isActive);
  const db = app.database;
  if (database) {
    await db.createUser('qq', 'u', { name: 'before', authority: 1 });
    await db.createChannel('qq', 'g', { assignee: 'bot', guildId: 'g' });
  }
  async function message(text) {
    const session = await adaptSession(bot, {
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: { id: 'msg-' + ++serial, timestamp: new Date().toISOString(), group_id: 'g', author: { id: 'u' }, content: ' ' + text },
    });
    await app.parallel(session, 'message', session);
    return session;
  }
  async function click(id, userId = 'u') {
    const session = await adaptSession(bot, {
      t: 'INTERACTION_CREATE', id: 'event-' + ++serial,
      d: { type: 11, id: 'click-' + serial, chat_type: QQ.ChatType.GROUP, group_openid: 'g', group_member_openid: userId,
        data: { resolved: { button_data: id, button_id: id } } },
    });
    await app.parallel(session, 'interaction/button', session);
    return session;
  }
  const ids = app.qqButtonMenu.panelState().buttons.map(b => b.buttonId);
  return { app, bot, calls, sent, acks, ids, message, click, db, fork };
}

for (const target of ['user', 'channel']) {
  test('普通消息与点击均遵守 ' + target + '.flag.ignore', async t => {
    const { db, calls, message, click, ids, acks } = await fixture(t);
    await message('/count ONE');
    assert.deepEqual(calls, ['ONE']);
    if (target === 'user') await db.setUser('qq', 'u', { flag: User.Flag.ignore });
    else await db.setChannel('qq', 'g', { flag: Channel.Flag.ignore });
    await message('/count ONE');
    assert.equal(calls.length, 1, '普通消息应被忽略');
    await click(ids[0]);
    assert.equal(calls.length, 1, '交互事件也应被忽略');
    assert.deepEqual(acks, [['click-3', { code: 4 }]]);
  });
}

test('按钮执行沿用目标命令的 authority 校验', async t => {
  const { calls, click, ids, sent } = await fixture(t);
  await click(ids[1]);
  assert.deepEqual(calls, []);
  assert.match(sent.at(-1)?.content ?? '', /权限不足|low authority|permission/i);
});

test('点击与手输指令都写回 session.user 的变更', async t => {
  const { db, calls, message, click, ids } = await fixture(t, {
    action: (s, name) => { s.user.name = name; return 'ok'; },
  });
  const read = async () => (await db.getUser('qq', 'u')).name;
  await message('/count typed');
  assert.equal(await read(), 'typed');
  await click(ids[0]);
  assert.deepEqual(calls, ['typed', 'ONE']);
  assert.equal(await read(), 'ONE');
});

for (const database of [false, true]) {
  test((database ? '有' : '无') + '数据库时，先 send 后 return 的两个 QQ 请求带连续序号', async t => {
    const { sent, click, ids } = await fixture(t, {
      database, action: async s => { await s.send('first'); return 'second'; },
    });
    await click(ids[0]);
    assert.deepEqual(sent.map(x => [x.content, x.event_id, x.msg_seq]),
      [['first', 'event-1', 1], ['second', 'event-1', 2]]);
  });
}

test('手动 ACK 时，管理员按钮拒绝其他群成员并给出失败回执', async t => {
  const { acks, calls, click, ids } = await fixture(t, {
    buttons: [{ command: '/count ONE', adminOnly: true }],
  });
  await click(ids[0], 'someone');
  assert.deepEqual(calls, []);
  assert.ok(acks.some(([, data]) => data.code !== 0), '拒绝时应有非成功 ACK');
});

test('没有交互订阅时，不把 adminOnly 按钮降级为任何群成员可操作的指令按钮', async t => {
  const { message, sent } = await fixture(t, {
    intents: 0, buttons: [{ command: '/count ONE', mode: 'execute', adminOnly: true }, { command: '/count TWO' }],
  });
  await message('/panel');
  const buttons = sent.at(-1).keyboard.content.rows.flatMap(row => row.buttons);
  assert.ok(buttons.some(b => b.action.data === '/count TWO'));
  assert.equal(buttons.some(b => b.action.data === '/count ONE' && b.action.permission.type === 2), false);
});

test('一次 send 中含两个 message 节点时，实际请求序号不重复', async t => {
  const { sent, click, ids } = await fixture(t, {
    database: false, action: async s => {
      await s.send([h('message', 'A'), h('message', 'B')]);
      return 'C';
    },
  });
  await click(ids[0]);
  assert.deepEqual(sent.map(x => [x.content, x.msg_seq]), [['A', 1], ['B', 2], ['C', 3]]);
});

test('公开服务 send 和 /panel 都尊重菜单实例的过滤器', async t => {
  const { app, message, sent } = await fixture(t, { managerOnly: true });
  const session = await message('/panel');
  assert.equal(sent.length, 0, '过滤器已限制普通入口');
  await app.qqButtonMenu.send(session);
  assert.equal(sent.length, 0, '过滤器也应限制服务代发');
});

test('已有同名全平台命令在菜单装卸后仍能执行', async t => {
  const app = createApp(t);
  let bot, count = 0;
  class LocalBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage() { return ['ok']; }
  }
  app.plugin(ctx => {
    bot = new LocalBot(ctx, {}, 'onebot');
    bot.user = { id: 'bot' };
    ctx.command('panel').action(() => { count++; return 'original'; });
  });
  await app.start();
  async function run() {
    const s = bot.session({ type: 'message', timestamp: Date.now(), channel: { id: 'u', type: 1 },
      user: { id: 'u' }, message: { id: 'm', elements: h.parse('/panel') } });
    s.isDirect = true;
    await app.parallel(s, 'message', s);
    return count;
  }
  const before = await run();
  const fork = app.plugin(plugin, {});
  await app.lifecycle.flush();
  const during = await run();
  await fork?.dispose();
  await app.lifecycle.flush();
  const after = await run();
  assert.deepEqual([before, during, after], [1, 2, 3]);
});

test('控制台卸载时清除旧实例的 RPC，重新加载后读写新实例', async t => {
  const { app, fork } = await fixture(t, { database: false, withConsole: true });
  const listeners = () => Object.keys(app.console.listeners).filter(k => k.startsWith('qq-button-menu/'));
  assert.equal(listeners().length, 3);
  assert.equal(Object.keys(app.console.entries).length, 1);
  const previous = app.console.listeners['qq-button-menu/save'];
  await fork.dispose();
  await app.lifecycle.flush();
  assert.deepEqual(listeners(), []);
  assert.equal(Object.keys(app.console.entries).length, 0);
  app.plugin(plugin, { title: '重载菜单' });
  await app.lifecycle.flush();
  assert.equal(listeners().length, 3);
  assert.equal(Object.keys(app.console.entries).length, 1);
  const current = app.console.listeners['qq-button-menu/save'];
  assert.notEqual(current, previous);
  const state = await current.callback({ buttons: [{ command: '/count reload' }] });
  assert.equal(state.title, '重载菜单');
  assert.equal(app.qqButtonMenu.panelState().buttons[0].command, '/count reload');
});

test('交换参数只有大小写差异的按钮后，旧卡片不会执行另一条命令', async t => {
  const buttons = [{ command: '/count AbC' }, { command: '/count abc' }];
  const { app, ids, calls, click } = await fixture(t, { database: false, withConsole: true, buttons });
  await click(ids[0]);
  assert.deepEqual(calls, ['AbC']);
  await app.console.listeners['qq-button-menu/save'].callback({ buttons: [...buttons].reverse() });
  await click(ids[0]);
  assert.ok(calls.length === 1 || (calls.length === 2 && calls[1] === 'AbC'), '旧卡片执行记录 ' + JSON.stringify(calls));
});

test('错误 Provider 返回异常项时仍能加载其它 Provider 的控制台状态', async t => {
  const { app } = await fixture(t, { database: false });
  const bad = () => [null];
  const good = () => [{ id: 'main', label: '正常' }];
  app.qqButtonMenu.registerProvider({ id: 'bad', sections: bad, allSections: bad, handleSection() {} });
  app.qqButtonMenu.registerProvider({ id: 'good', sections: good, allSections: good, handleSection() {} });
  assert.deepEqual(app.qqButtonMenu.panelState().sections.map(x => x.id), ['good:main']);
});

test('运行期新增别名后动态配置和服务返回同一批命令', async t => {
  const { app } = await fixture(t, { database: false });
  const nextFrame = () => new Promise(r => setImmediate(r));
  const command = app.command('hello');
  await nextFrame();
  command.alias('late-alias');
  await nextFrame();
  assert.ok(app.qqButtonMenu.panelState().discovered.some(c => c.command === '/late-alias'));
  assert.ok(JSON.stringify(app.schema._data['qq-button-menu.command']).includes('/late-alias'));
});

test('只改按钮后保留仅有 sections 的 Provider，且默认接纳后注册分组', async t => {
  const { app, message, sent } = await fixture(t, { database: false, withConsole: true, buttons: [] });
  const register = (id, enumerable) => {
    const list = () => [{ id: 'main', label: id }];
    app.qqButtonMenu.registerProvider({ id, sections: list, ...(enumerable && { allSections: list }), handleSection() {} });
  };
  const labels = async () => {
    await message('/panel');
    return sent.at(-1).keyboard.content.rows.flatMap(row => row.buttons).map(b => b.render_data.label)
      .filter(x => ['A', 'B', 'C'].includes(x)).sort();
  };
  register('A', true);
  register('B', false);
  assert.deepEqual(await labels(), ['A', 'B']);
  await app.console.listeners['qq-button-menu/save'].callback({ buttons: [{ command: '/count' }] });
  register('C', true);
  assert.deepEqual(await labels(), ['A', 'B', 'C']);
});

test('白名单仅放行指定私聊账号，私聊自动模式下发直发指令', async t => {
  const { app, bot, sent } = await fixture(t, { database: false, allowedUsers: ['u'] });
  for (const user of ['other', 'u']) {
    const s = await adaptSession(bot, {
      t: 'C2C_MESSAGE_CREATE',
      d: { id: 'm-' + user, timestamp: new Date().toISOString(), author: { id: user }, content: '/panel' },
    });
    await app.parallel(s, 'message', s);
  }
  assert.deepEqual(sent.map(m => m.directTo), ['u']);
  const action = sent[0].keyboard.content.rows[0].buttons[0].action;
  assert.deepEqual([action.data, action.type, action.enter], ['/count ONE', 2, true]);
});

test('启用回调时，按真正的点击者复核 adminOnly', async t => {
  const { calls, ids, click } = await fixture(t, { buttons: [{ command: '/count ONE', adminOnly: true }] });
  await click(ids[0], 'other');
  assert.deepEqual(calls, []);
  await click(ids[0], 'u');
  assert.deepEqual(calls, ['ONE']);
});

test('Provider 卸载后旧卡片不再调用其处理函数', async t => {
  const { app, message, sent, click } = await fixture(t, { database: false, buttons: [] });
  let calls = 0;
  const dispose = app.qqButtonMenu.registerProvider({
    id: 'demo', sections: () => [{ id: 'hello', label: '帮助' }], handleSection() { calls++; return 'ok'; },
  });
  await message('/panel');
  const id = sent.at(-1).keyboard.content.rows[0].buttons[0].id;
  await click(id);
  assert.equal(calls, 1);
  dispose();
  await click(id);
  assert.equal(calls, 1);
});

test('普通用户手动 ACK 并重收相同交互时，同一指令只执行一次', async t => {
  const { app, bot, ids, calls, acks } = await fixture(t, { database: false });
  const delivery = async id => {
    const s = await adaptSession(bot, {
      t: 'INTERACTION_CREATE', id,
      d: { type: 11, id: 'same-click', chat_type: QQ.ChatType.GROUP, group_openid: 'g', group_member_openid: 'other',
        data: { resolved: { button_data: ids[0], button_id: ids[0] } } },
    });
    await app.parallel(s, 'interaction/button', s);
  };
  await Promise.all([delivery('event-one'), delivery('event-two')]);
  assert.deepEqual(calls, ['ONE']);
  assert.equal(acks.length, 2);
});

test('点击时收集命令声明的字段，写回频道和用户并清理临时会话属性', async t => {
  let observed;
  const { ids, db, click } = await fixture(t, {
    action: session => {
      observed = [session.user.name, session.argv?.command?.name, session.channel === session.guild];
      session.user.name = 'after';
      session.channel.locales = ['zh-CN'];
      return 'done';
    },
  });
  const session = await click(ids[0]);
  assert.deepEqual(observed, ['before', 'count', true]);
  assert.equal((await db.getUser('qq', 'u')).name, 'after');
  assert.deepEqual((await db.getChannel('qq', 'g')).locales, ['zh-CN']);
  assert.equal(Object.hasOwn(session, 'argv'), false);
  assert.equal(Object.hasOwn(session, '_stripped'), false);
});

test('点击尊重 Koishi 的 attach-user 拦截，并保留钩子对数据的修改', async t => {
  const { app, db, click, calls, ids, sent } = await fixture(t);
  app.on('attach-user', session => {
    session.user.name = 'blocked';
    return true;
  });
  await click(ids[0]);
  assert.deepEqual(calls, []);
  assert.deepEqual(sent, []);
  assert.equal((await db.getUser('qq', 'u')).name, 'blocked');
});

test('Provider 根据点击者的数据库权限决定分组可用性，拒绝已忽略的用户', async t => {
  const { app, db, click, message, sent, acks } = await fixture(t, { buttons: [] });
  const calls = [];
  app.qqButtonMenu.registerProvider({
    id: 'demo',
    sections: s => s.user?.authority >= 1 ? [{ id: 'hello', label: '帮助' }] : [],
    handleSection: s => { calls.push(s.userId); s.user.name = 'via-provider'; return 'ok'; },
  });
  await message('/panel');
  const id = sent.at(-1).keyboard.content.rows[0].buttons[0].id;
  await click(id);
  assert.deepEqual(calls, ['u']);
  assert.equal((await db.getUser('qq', 'u')).name, 'via-provider');
  await db.setUser('qq', 'u', { authority: 0 });
  await click(id);
  await db.setUser('qq', 'u', { authority: 1, flag: User.Flag.ignore });
  await click(id);
  assert.deepEqual(acks.map(([, ack]) => ack.code), [0, 4, 4]);
  assert.deepEqual(calls, ['u']);
});

test('旧版带参卡片失效后不执行，外部插件的按钮不会被误回执', async t => {
  const { click, calls, acks } = await fixture(t, { buttons: [{ command: '/count abc' }] });
  await click('qq_panel_btn_2743e9e0f672');
  await click('other_plugin');
  assert.deepEqual(calls, []);
  assert.deepEqual(acks, [['click-1', { code: 4 }]]);
});

test('依赖用户资料的命令过滤器在挂载后判断，拒绝的点击返回失败回执', async t => {
  const { app, ids, click, acks, db } = await fixture(t, { buttons: [{ command: '/local' }] });
  const calls = [];
  app.intersect(s => s.user?.authority >= 1).command('local').action(({ session }) => {
    calls.push(session.userId);
    return 'ok';
  });
  await click(ids[0]);
  await db.setUser('qq', 'u', { authority: 0 });
  await click(ids[0]);
  assert.deepEqual(calls, ['u']);
  assert.deepEqual(acks.map(([, ack]) => ack.code), [0, 4]);
});

test('分组抛错后也会写回已观察的记录，错误不会重复触发处理函数', async t => {
  const { app, db, click, sent, acks } = await fixture(t, { buttons: [] });
  let calls = 0;
  app.qqButtonMenu.registerProvider({
    id: 'demo',
    sections: () => [{ id: 'fail', label: '测试' }],
    handleSection(s) {
      calls++;
      s.user.name = 'saved';
      s.channel.locales = ['en-US'];
      throw Error('simulated provider error');
    },
  });
  await click('qq_panel_sec_demo:fail');
  assert.equal(calls, 1);
  assert.equal((await db.getUser('qq', 'u')).name, 'saved');
  assert.deepEqual((await db.getChannel('qq', 'g')).locales, ['en-US']);
  assert.deepEqual(acks, [['click-1', { code: 0 }]]);
  assert.deepEqual(sent, []);
});

test('频道变更指派后，下一次点击重新读取频道并拒绝原机器人执行', async t => {
  const { db, calls, click, ids, acks } = await fixture(t);
  await click(ids[0]);
  for (const assignee of ['other', '']) {
    await db.setChannel('qq', 'g', { assignee });
    await click(ids[0]);
  }
  await db.setChannel('qq', 'g', { assignee: 'bot' });
  await click(ids[0]);
  assert.deepEqual(calls, ['ONE', 'ONE']);
  assert.deepEqual(acks.map(([, ack]) => ack.code), [0, 4, 4, 0]);
});

test('用空格调用子命令时，入口和子命令的会话过滤器都生效', async t => {
  const { app, ids, click, acks } = await fixture(t, {
    database: false, buttons: [{ command: '/parent open' }, { command: '/public closed' }],
  });
  const manager = app.user('u');
  const calls = [];
  manager.command('parent');
  app.command('parent.open').action(() => { calls.push('open'); });
  app.command('public');
  manager.command('public.closed').action(() => { calls.push('closed'); });
  for (const id of ids) {
    await click(id, 'other');
    await click(id, 'u');
  }
  assert.deepEqual(calls, ['open', 'closed']);
  assert.deepEqual(acks.map(([, ack]) => ack.code), [4, 0, 4, 0]);
});
