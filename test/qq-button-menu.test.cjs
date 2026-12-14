'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const qqButtonMenu = require('../index.cjs');
const { createQQButtonMenuTransport, isBareGroupMention } = require('../lib/qq.cjs');
const { createBannerCache } = require('../lib/banner.cjs');
const { PanelController } = require('../lib/controller.cjs');
const { PanelStore } = require('../lib/store.cjs');

test('qq-button-menu runs standalone without chatgpt-bridge, discovers sibling commands, handles bare @ mention and passive callbacks', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-button-menu-standalone-'));
  const app = new App({ prefix: ['/', ''] });
  app.baseDir = root;
  const rich = [];
  const passiveSends = [];
  const consoleListeners = new Map();
  const acknowledgements = [];

  class MockQQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { passiveSends.push(content); return ['sent-passive']; }
  }

  let bot;
  const botFork = app.plugin(ctx => {
    bot = new MockQQ(ctx, { intents: 1 << 26, manualAcknowledge: true }, 'qq');
    bot.user = { id: 'bot-1' };
    bot.internal = {
      acknowledgeInteraction: async (id, { code }) => { acknowledgements.push([id, code]); },
      sendMessage: async (channel, data) => { rich.push({ kind: 'group', channel, data }); return { id: 'g-msg' }; },
      sendPrivateMessage: async (channel, data) => { rich.push({ kind: 'direct', channel, data }); return { id: 'd-msg' }; },
    };
  });
  const consoleFork = app.plugin(ctx => {
    ctx.set('console', {
      addEntry() {},
      addListener(name, callback, access) { consoleListeners.set(name, { callback, access }); },
    });
  });

  t.after(async () => {
    await consoleFork.dispose();
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  let animeCalls = 0;
  const danbooruLike = app.plugin({
    name: 'danbooru',
    apply(ctx) {
      const cmd = ctx.command('danbooru [tags:text]', 'Danbooru 随机抽图')
        .alias('anime', '/anime', '/danbooru')
        .action(async (argv, tags = '') => {
          animeCalls++;
          await argv.session.send(h.image(Buffer.from('fake-png'), 'image/png'));
          return `插画结果：${tags || '随机'}`;
        });
      cmd.subcommand('.search [kw:text]', '按关键词查标签')
        .alias('/danbooru.search')
        .action((_argv, kw = '') => '搜索标签：' + kw);
    },
  });

  app.plugin({
    name: 'secret-plugin',
    apply(ctx) {
      ctx.intersect(s => s.userId === 'manager')
        .command('secret', '仅管理员可用')
        .alias('/secret')
        .action(() => 'secret-ok');
    },
  });

  app.plugin({
    name: 'appel-gated',
    apply(ctx) {
      let called = 0;
      ctx.intersect(s => !s.event?.user?.isBot && (s.isDirect || s.stripped?.appel))
        .command('gated [arg:text]', '需要群内 @ 机器人触发')
        .alias('/gated')
        .action(({ session }, arg = '') => {
          called++;
          return h.escape(`gated:${called}:${Boolean(session.stripped?.appel)}:${arg} &lt;literal&gt;`);
        });
    },
  });

  app.plugin(qqButtonMenu, {
    title: '我的通用菜单',
    subtitle: '独立运行中',
    adminUsers: ['manager'],
    dataDir: path.join(root, 'panel-data'),
    buttons: [
      { command: '/anime', label: '二次元抽图' },
      { command: '/danbooru.search', label: '搜标签', mode: 'input' },
      { command: '/gated 1 < 2', label: '带转义指令' },
      { command: '/secret', label: '秘密工具', adminOnly: true },
      { command: '/not-installed', label: '未装命令' },
      { command: '/anime miku', label: '私聊初音', scope: 'direct' },
    ],
  });

  await app.start();
  await nextTurn(); // The plugin coalesces command changes with setImmediate().

  // Register an optional section provider dynamically.
  let sectionCalls = 0;
  const removeProvider = app.qqButtonMenu.registerProvider({
    id: 'demo',
    allSections: () => [{ id: 'chat', label: '会话' }, { id: 'admin', label: '管理' }],
    sections: session => session.userId === 'manager'
      ? [{ id: 'chat', label: '会话' }, { id: 'admin', label: '管理' }]
      : [{ id: 'chat', label: '会话' }],
    handleSection: (_session, id) => {
      sectionCalls++;
      return `分组帮助：${id} &lt;help&gt;`;
    },
  });

  const dynamicSchema = app.schema._data['qq-button-menu.command'];
  assert.ok(dynamicSchema);
  assert.match(JSON.stringify(dynamicSchema.toJSON()), /"\/anime"/);

  let seq = 0;
  async function sendMsg(text, { userId = 'alice', isDirect = false, group = 'room-1' } = {}) {
    const id = String(++seq);
    const elements = isDirect ? h.parse(text) : [h.at('bot-1'), ...(text ? h.parse(' ' + text) : [])];
    const session = bot.session({
      type: 'message',
      timestamp: Date.now(),
      user: { id: userId },
      channel: { id: isDirect ? userId : group, type: isDirect ? 1 : 0 },
      guild: isDirect ? undefined : { id: group },
      message: { id, elements },
    });
    session.isDirect = isDirect;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(Error('middleware timed out: ' + text)); }, 3000);
      const off = app.on('middleware', s => { if (s.messageId !== id) return; clearTimeout(timer); off(); resolve(); });
      bot.dispatch(session);
    });
  }

  // Bare @ mention opens panel automatically!
  await sendMsg('', { userId: 'alice', isDirect: false });
  const card = rich.at(-1).data;
  assert.match(card.markdown.content, /\*\*我的通用菜单\*\*/);
  assert.match(card.markdown.content, /独立运行中/);
  const rows = card.keyboard.content.rows.map(r => r.buttons);
  assert.deepEqual(rows.map(r => r.map(b => b.render_data.label)), [
    ['会话'],
    ['二次元抽图'],
    ['搜标签'],
    ['带转义指令'],
  ]);
  const sectionBtn = rows[0][0];
  const animeBtn = rows[1][0];
  const searchBtn = rows[2][0];
  const gatedBtn = rows[3][0];
  assert.equal(animeBtn.action.type, 1);
  assert.deepEqual(searchBtn.action, { type: 2, permission: { type: 2 }, data: '/danbooru.search', enter: false });

  async function clickButton(buttonId, { interactionId, envelopeId, userId = 'alice', group = 'room-1', memberId = userId }) {
    const clickSession = bot.session({
      type: 'interaction/button',
      timestamp: Date.now(),
      user: { id: userId },
      channel: { id: group, type: 0 },
      guild: { id: group },
      button: { id: buttonId, data: buttonId },
    });
    clickSession.isDirect = false;
    clickSession.qq = {
      t: 'INTERACTION_CREATE',
      id: envelopeId,
      d: { id: interactionId, type: 11, group_openid: group, group_member_openid: memberId },
    };
    await app.parallel('interaction/button', clickSession);
    return clickSession;
  }

  // Clicking section callback invokes registered provider, unescapes provider markup once, and deduplicates retries.
  await clickButton(sectionBtn.id, { interactionId: 'ix-sec', envelopeId: 'env-sec' });
  assert.equal(rich.at(-1).data.content, '分组帮助：chat <help>');
  await clickButton(sectionBtn.id, { interactionId: 'ix-sec', envelopeId: 'env-sec-retry' });
  assert.equal(sectionCalls, 1);

  // Non-admin clicking an admin-only section or mismatched group_member_openid is blocked.
  await clickButton('qq_panel_sec_demo:admin', { interactionId: 'ix-sec-admin', envelopeId: 'env-sec-admin', userId: 'alice' });
  await clickButton(sectionBtn.id, { interactionId: 'ix-sec-spoof', envelopeId: 'env-sec-spoof', userId: 'alice', memberId: 'other' });
  assert.equal(sectionCalls, 1);
  assert.deepEqual(acknowledgements, [['ix-sec', 0], ['ix-sec', 0], ['ix-sec-admin', 4]]);

  // Group click on an appel-gated command passes Cordis _stripped filter and avoids double-unescaping.
  const gatedSession = await clickButton(gatedBtn.id, { interactionId: 'ix-gated', envelopeId: 'env-gated' });
  assert.equal(rich.at(-1).data.content, 'gated:1:true:1 < 2 &lt;literal&gt;');
  assert.equal(Object.hasOwn(gatedSession, '_stripped'), false);

  // Clicking external button wraps session.send with <passive> and replies caption on next seq.
  await clickButton(animeBtn.id, { interactionId: 'ix-1', envelopeId: 'env-1' });
  assert.equal(animeCalls, 1);
  assert.deepEqual(acknowledgements.slice(3), [['ix-gated', 0], ['ix-1', 0]]);
  assert.equal(passiveSends[0][0].type, 'passive');
  assert.deepEqual(passiveSends[0][0].attrs, { eventId: 'env-1', seq: 1 });
  assert.equal(rich.at(-1).data.event_id, 'env-1');
  assert.equal(rich.at(-1).data.msg_seq, 2);
  assert.equal(rich.at(-1).data.content, '插画结果：随机');

  // Redelivered interaction is deduplicated cleanly.
  await clickButton(animeBtn.id, { interactionId: 'ix-1', envelopeId: 'env-1-retry' });
  assert.equal(animeCalls, 1);

  // Console RPCs enforce authority 4 and hot-update layout.
  for (const name of ['qq-button-menu/state', 'qq-button-menu/save', 'qq-button-menu/reset']) {
    assert.equal(consoleListeners.get(name)?.access?.authority, 4);
  }
  const saved = await consoleListeners.get('qq-button-menu/save').callback({
    sections: [],
    buttons: [{ command: '/anime hatsune_miku', label: '抽初音', mode: 'execute', scope: 'both', adminOnly: false, enabled: true }],
  });
  assert.equal(saved.overridden, true);

  await sendMsg('/panel', { userId: 'alice', isDirect: false });
  const updatedRows = rich.at(-1).data.keyboard.content.rows.map(r => r.buttons);
  assert.deepEqual(updatedRows.map(r => r.map(b => b.render_data.label)), [['抽初音']]);

  await clickButton(updatedRows[0][0].id, { interactionId: 'ix-2', envelopeId: 'env-2' });
  assert.equal(animeCalls, 2);
  assert.equal(rich.at(-1).data.content, '插画结果：hatsune_miku');

  // Omitting sections in save preserves existing section override (e.g. showSections: false / []).
  const keptSections = await consoleListeners.get('qq-button-menu/save').callback({
    buttons: [{ command: '/anime hatsune_miku', label: '抽初音', mode: 'execute', scope: 'both', adminOnly: false, enabled: true }],
  });
  assert.equal(keptSections.sections[0].enabled, false);

  // Disposing sibling plugin removes its button dynamically.
  await danbooruLike.dispose();
  await nextTurn();
  await sendMsg('/panel', { userId: 'alice', isDirect: false });
  assert.equal(rich.at(-1).data.keyboard, undefined);

  removeProvider();
  const reset = await consoleListeners.get('qq-button-menu/reset').callback();
  assert.equal(reset.overridden, false);
});

for (const buttonId of ['qq_panel_sec_demo:chat', 'qq_panel_btn_ping']) {
  test(`QQ retries a failed acknowledgement and executes concurrent deliveries once for ${buttonId}`, async t => {
    const transport = createQQButtonMenuTransport();
    const acknowledge = t.mock.fn(async () => {});
    acknowledge.mock.mockImplementationOnce(async () => { throw Error('temporary ACK failure'); });
    const sendMessage = t.mock.fn(async () => {});
    const handler = t.mock.fn(async () => 'reply');
    const bot = { config: { manualAcknowledge: true }, internal: { acknowledgeInteraction: acknowledge, sendMessage } };
    const deliver = envelopeId => transport.handleButton({
      platform: 'qq', isDirect: false, channelId: 'group', userId: 'user', bot, timestamp: Date.now(),
      event: { button: { id: buttonId, data: buttonId } },
      qq: { t: 'INTERACTION_CREATE', id: envelopeId, d: { id: 'click', type: 11, group_openid: 'group' } },
    }, (_actor, _payload, dispatch) => dispatch(handler));

    await deliver('first');
    assert.equal(handler.mock.callCount(), 0);
    await Promise.all([deliver('retry-1'), deliver('retry-2')]);
    assert.equal(handler.mock.callCount(), 1);
    await deliver('after-completion');
    assert.equal(handler.mock.callCount(), 1);
    assert.equal(sendMessage.mock.callCount(), 1);
    assert.equal(acknowledge.mock.callCount(), 4);
  });
}

test('QQ button menu enforces the 5x5 keyboard limit, caches banner failures, and guards bare mention detection', async t => {
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetches++; return new Response(null, { status: 500 }); });
  const transport = createQQButtonMenuTransport({ bannerUrl: 'https://banner.invalid/img.jpg' }, { warn() {} });
  let captured;
  const bot = {
    config: { intents: 1 << 26 },
    http: { get: async () => ({ images: [] }) },
    internal: { sendMessage: async (_ch, body) => { captured = body; return { id: 'ok' }; } },
  };
  const session = { platform: 'qq', isDirect: false, channelId: 'room', messageId: 'm1', timestamp: Date.now(), bot };
  const sections = Array.from({ length: 18 }, (_, i) => ({ id: 's' + i, label: '组' + i }));
  const actions = Array.from({ length: 18 }, (_, i) => ({ name: '/c' + i, label: '按钮' + i, buttonId: 'qq_panel_btn_' + i, mode: 'auto' }));

  assert.equal(await transport.sendPanel(session, { title: '测试', sections: sections.slice(0, 6), actions }), true);
  assert.equal(fetches, 1);
  assert.equal(captured.keyboard.content.rows.length, 5);
  assert.ok(captured.keyboard.content.rows.every(r => r.buttons.length <= 5));
  assert.equal(captured.keyboard.content.rows.flatMap(r => r.buttons).length, 6 + 15);

  // Sections exceeding 15 (5 rows) are also capped cleanly to 5 rows.
  assert.equal(await transport.sendPanel({ ...session, messageId: 'm1b' }, { title: '测试', sections, actions }), true);
  assert.equal(captured.keyboard.content.rows.length, 5);
  assert.equal(captured.keyboard.content.rows.flatMap(r => r.buttons).length, 15);

  // Second call within cooldown skips repeated failed banner fetch.
  assert.equal(await transport.sendPanel({ ...session, messageId: 'm2' }, { title: '测试', sections: [], actions: [] }), true);
  assert.equal(fetches, 1);

  // Bare group mention rejects quotes, attachments, and non-mention content.
  const base = { platform: 'qq', isDirect: false, selfId: 'bot-1', userId: 'u1', elements: [{ type: 'at', attrs: { id: 'bot-1' } }], stripped: { content: '' } };
  assert.equal(isBareGroupMention(base), true);
  assert.equal(isBareGroupMention({ ...base, stripped: { content: 'hi' } }), false);
  assert.equal(isBareGroupMention({ ...base, quote: { id: 'q1' } }), false);
  assert.equal(isBareGroupMention({ ...base, isDirect: true }), false);
});

test('qqButtonMenu service exposes non-enumerable Context.current so Koishi Console recognizes it as loaded', async t => {
  const { Context } = require('koishi');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-btn-svc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = new App();
  app.baseDir = root;
  const fork = app.plugin(qqButtonMenu, { dataDir: path.join(root, 'panel') });
  await app.start();
  try {
    const instance = app.get('qqButtonMenu');
    assert.ok(instance);
    const owner = Reflect.getOwnPropertyDescriptor(instance, Context.current)?.value;
    assert.equal(owner?.scope?.uid, fork.runtime.uid);
    assert.equal(Object.keys(instance).includes(Context.current), false);
  } finally {
    await app.stop();
  }
});

test('PanelController isolates throwing providers and banner cache handles forget races and oversized streams', async t => {
  const store = new PanelStore(null, { buttons: [{ command: '/ping' }] });
  const controller = new PanelController({
    store,
    findCommand: text => (text === '/ping' ? { name: 'ping' } : undefined),
    resolveCommand: text => (text === '/ping' ? { command: { name: 'ping' }, plugin: 'core', description: 'pong' } : undefined),
    canUseCommand: () => true,
  });
  let sectionLookups = 0;
  controller.registerProvider({
    id: 'broken',
    allSections() { throw Error('boom-all'); },
    sections() { throw Error('boom-sections'); },
    handleSection() {},
    status() { throw Error('boom-status'); },
  });
  controller.registerProvider({
    id: 'good',
    allSections: () => [{ id: 's1', label: 'Good' }],
    sections: () => { sectionLookups++; return [{ id: 's1', label: 'Good' }]; },
    handleSection: (_s, id) => 'sec:' + id,
  });

  const state = controller.panelState();
  assert.deepEqual(state.sections.map(s => s.id), ['good:s1']);
  const panel = controller.buildPanel({ isDirect: false });
  assert.equal(panel.sections.length, 1);
  assert.equal(panel.actions.length, 1);
  const command = controller.callbackCommand({ isDirect: false }, panel.actions[0].buttonId);
  assert.equal(sectionLookups, 1, 'button callback resolution must not invoke section providers');
  assert.equal(command, '/ping');

  // Calling forget() while an upload is in flight must prevent a stale failure from poisoning future calls.
  const cache = createBannerCache();
  let rejectDownload;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => {
    calls++;
    if (calls === 1) {
      return new Promise((_, reject) => { rejectDownload = reject; });
    }
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(6 * 1024 * 1024));
        c.enqueue(new Uint8Array(6 * 1024 * 1024));
        c.close();
      },
    });
    return Promise.resolve(new Response(stream, { status: 200 }));
  });
  const bot = { http: { get: async () => ({ images: [] }) } };
  const first = cache.get(bot, 'https://banner.example/a.png');
  await new Promise(resolve => setImmediate(resolve));
  cache.forget(bot, 'https://banner.example/a.png');
  rejectDownload(Error('network-glitch'));
  await assert.rejects(first, /network-glitch/);
  await assert.rejects(cache.get(bot, 'https://banner.example/a.png'), /体积超过上限/);
  assert.equal(calls, 2);
});
