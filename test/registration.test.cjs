'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { App } = require('koishi');
const plugin = require('../index.cjs');

function createApp(t) {
  const app = new App();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-registration-'));
  app.baseDir = dir;
  t.after(async () => {
    try { await app.stop(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  return app;
}

test('normalized dotted slash alias conflict leaves existing aliases intact without creating a parent command', async t => {
  const app = createApp(t);
  app.command('existing').alias('/my-menu.open');
  const fork = app.plugin(plugin, { commandName: 'My_Menu.Open' });
  await app.start();
  assert.ok(fork.isActive);
  assert.ok(app.qqButtonMenu);
  assert.equal(app.$commander.get('my-menu'), undefined);
  assert.equal(app.$commander.get('my-menu.open'), undefined);
  await fork.dispose();
  assert.equal(app.$commander.get('/my-menu.open').name, 'existing');
});

test('command changes update a single dynamic schema and dispose it once', async t => {
  const app = createApp(t);
  const key = 'qq-button-menu.command';
  let changes = 0;
  app.on('internal/schema', name => { if (name === key) changes++; });
  const fork = app.plugin(plugin, {});
  await app.start();
  await nextTurn();
  const initial = app.schema.get(key);
  const cmd = app.command('hello');
  await nextTurn();
  cmd.alias('new-name');
  await nextTurn();
  assert.equal(app.schema.get(key), initial);
  assert.match(JSON.stringify(initial), /"\/new-name"/);
  const before = changes;
  app.emit('command-updated', cmd);
  await nextTurn();
  assert.equal(changes, before);
  await fork.dispose();
  await nextTurn();
  assert.equal(changes, before + 1);
  assert.equal(app.schema._data[key], undefined);
});

test('console cleanup uses the supplied disposer and keeps replacement listeners', async t => {
  const app = createApp(t);
  const listeners = Object.create(null);
  let disposed = 0;
  app.plugin(ctx => {
    ctx.set('console', {
      listeners,
      addEntry() {},
      addListener(name, callback) {
        listeners[name] = { callback };
        if (name === 'qq-button-menu/state') return () => { disposed++; delete listeners[name]; };
      },
    });
  });
  const fork = app.plugin(plugin, {});
  await app.start();
  assert.equal(Object.keys(listeners).length, 3);
  const replacement = { callback() {} };
  listeners['qq-button-menu/save'] = replacement;
  await fork.dispose();
  await app.lifecycle.flush();
  assert.equal(disposed, 1);
  assert.deepEqual(Object.keys(listeners), ['qq-button-menu/save']);
  assert.equal(listeners['qq-button-menu/save'], replacement);
});

test('重复异常只提示一次，动态配置注册失败后可以重试', async t => {
  const app = createApp(t);
  const { Logger } = require('koishi');
  const warnings = [];
  const target = { record: r => {
    if (r.name === plugin.name && r.type === 'warn') warnings.push(r.content);
  } };
  Logger.targets.push(target);
  t.after(() => Logger.targets.splice(Logger.targets.indexOf(target), 1));

  const set = app.schema.set;
  let fail = true;
  app.schema.set = function (name, value) {
    if (fail && name === 'qq-button-menu.command') throw Error('simulated failure');
    return set.call(this, name, value);
  };
  app.plugin(plugin, {});
  await app.start();
  await nextTurn();
  app.qqButtonMenu.registerProvider({
    id: 'broken', sections: () => [], allSections: () => [null], handleSection() {},
  });
  app.qqButtonMenu.panelState();
  app.qqButtonMenu.panelState();
  app.command('again');
  await nextTurn();
  assert.equal(warnings.filter(s => s.includes('下拉列表')).length, 1);
  assert.equal(warnings.filter(s => s.includes('broken.allSections')).length, 1);
  fail = false;
  app.command('recovered');
  await nextTurn();
  assert.match(JSON.stringify(app.schema.get('qq-button-menu.command')), /"\/recovered"/);
});
