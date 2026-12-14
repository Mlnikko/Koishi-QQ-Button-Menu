'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { App, h } = require('koishi');
const { QQBot } = require('@satorijs/adapter-qq');
const { createQQButtonMenuTransport } = require('../lib/qq.cjs');

function setup(t) {
  const app = new App();
  const transport = createQQButtonMenuTransport();
  const packets = [];
  let retried = false;
  const http = async (path, { data }) => {
    if (path.endsWith('/files')) return { data: { file_info: 'local-file' }, headers: new Headers() };
    packets.push({ ...data });
    if (data.content === 'retry' && !retried) {
      retried = true;
      throw Object.assign(Error('simulated retry'), { response: { data: { code: 1234 }, headers: new Headers() } });
    }
    return { data: { id: String(packets.length), timestamp: new Date().toISOString() }, headers: new Headers() };
  };
  http.isError = error => Boolean(error.response);
  app.set('http', { extend: () => http });
  // Use the real encoder and API bindings without starting any network adapter.
  let bot;
  const owner = app.plugin(ctx => {
    bot = new QQBot(ctx, { id: 'local', endpoint: 'https://example.invalid/', protocol: 'websocket', retryWhen: [1234] });
    bot.user = { id: 'bot' };
  });
  t.after(async () => { await owner.dispose(); await app.stop(); });
  function reply(eventId) {
    const session = app.reflect.trace(bot.session({
      type: 'interaction/button', user: { id: 'u' }, channel: { id: 'g', type: 0 }, guild: { id: 'g' },
    }));
    session.setInternal('qq', { t: 'INTERACTION_CREATE', id: eventId });
    return transport.wrapInteractionSession(session);
  }
  return { app, bot, packets, reply };
}

test('QQ 在 before-send 后拆分图文，两个并发事件分别计数且不改动共享机器人', async t => {
  const { app, bot, packets, reply } = setup(t);
  const original = bot.internal.sendMessage;
  const hooked = [];
  app.on('before-send', (session, options) => {
    if (!options.expand) return;
    hooked.push(session.bot.internal.sendMessage);
    session.elements.push(h.image(Buffer.from('png'), 'image/png'), h.text('caption'));
  });
  const a = reply('a'), b = reply('b');
  await Promise.all([a.send('one', { expand: true }), b.send('two', { expand: true })]);
  assert.deepEqual(hooked, [original, original]);
  assert.equal(bot.internal.sendMessage, original);
  for (const [id, text] of [['a', 'one'], ['b', 'two']]) {
    const sent = packets.filter(p => p.event_id === id);
    assert.deepEqual(sent.map(p => [p.msg_seq, p.content, p.media?.file_info]), [
      [1, text, undefined], [2, 'caption', 'local-file'],
    ]);
  }
  await a.send([h('passive', { eventId: 'external', seq: 7 }), 'explicit']);
  assert.deepEqual([packets.at(-1).event_id, packets.at(-1).msg_seq], ['external', 7]);
  assert.equal(a.seq, 2);
  await a.send([h('passive', { eventId: 'a', seq: 3 }), 'manual']);
  await a.send('automatic');
  assert.deepEqual(packets.slice(-2).map(p => p.msg_seq), [3, 4]);
});

test('QQ 编码器重试同一请求时复用序号', async t => {
  const { packets, reply } = setup(t);
  const session = reply('retry-event');
  // Koishi logs the simulated adapter error even when the retry succeeds.
  const log = t.mock.method(console, 'log', () => {});
  await session.send('retry');
  log.mock.restore();
  await session.send('next');
  assert.deepEqual(packets.map(p => [p.content, p.msg_seq]), [['retry', 1], ['retry', 1], ['next', 2]]);
});

test('管理员预填仅限私聊，群回调按钮不下发命令文本', async () => {
  const transport = createQQButtonMenuTransport();
  let rows;
  const capture = async (_, body) => { rows = body.keyboard.content.rows; return { id: 'ok' }; };
  const session = {
    platform: 'qq', timestamp: Date.now(), channelId: 'c', messageId: 'm', isDirect: false,
    bot: { config: { intents: 1 << 26 }, internal: { sendMessage: capture, sendPrivateMessage: capture } },
  };
  const panel = { actions: [
    { name: '/input', label: '输入', buttonId: 'in', adminOnly: true, mode: 'input' },
    { name: '/run', label: '运行', buttonId: 'go', adminOnly: true, mode: 'execute' },
  ] };
  await transport.sendPanel(session, panel);
  const actions = () => rows.flatMap(row => row.buttons.map(b => [b.action.type, b.action.data]));
  assert.deepEqual(actions(), [[1, 'go']]);
  await transport.sendPanel({ ...session, isDirect: true }, panel);
  assert.deepEqual(actions(), [[2, '/input'], [2, '/run']]);
});
