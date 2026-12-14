'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PanelStore, assignButtonIds, normalizePanelButtons } = require('../lib/store.cjs');

test('PanelStore persists console overrides and resets automatically when koishi.yml base config changes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-button-menu-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'panel.json');

  const initial = new PanelStore(file, {
    sections: null,
    buttons: [{ command: '/anime', label: '抽图' }],
  });
  assert.equal(initial.current().overridden, false);
  assert.equal(initial.current().buttons.length, 1);

  fs.writeFileSync(file, JSON.stringify({ baseConfigHash: initial.baseConfigHash, sections: [] }));
  const partial = new PanelStore(file, { buttons: [{ command: '/anime', label: '抽图' }] });
  assert.deepEqual(partial.current().sections, []);
  assert.equal(partial.current().buttons[0].command, '/anime');

  initial.save({
    sections: ['bridge:chat'],
    buttons: [{ command: '/coser', label: '盲盒', mode: 'execute', scope: 'group', adminOnly: false, enabled: true }],
  });
  assert.equal(initial.current().overridden, true);

  const reloaded = new PanelStore(file, {
    sections: null,
    buttons: [{ command: '/anime', label: '抽图' }],
  });
  assert.equal(reloaded.current().overridden, true);
  assert.deepEqual(reloaded.current().sections, ['bridge:chat']);
  assert.equal(reloaded.current().buttons[0].command, '/coser');

  const snapshotBefore = reloaded.snapshot();
  assert.equal(snapshotBefore.buttonsWithIds.length, 1);
  assert.match(snapshotBefore.buttonsWithIds[0].buttonId, /^qq_panel_btn_[a-f0-9]{12}$/);
  assert.equal(Object.hasOwn(reloaded.current().buttons[0], 'buttonId'), false);

  // Changing base config invalidates stale override cleanly.
  const changedBase = new PanelStore(file, {
    sections: null,
    buttons: [{ command: '/anime', label: '新版抽图' }],
  });
  assert.equal(changedBase.current().overridden, false);
  assert.equal(changedBase.current().buttons[0].label, '新版抽图');

  reloaded.reset();
  assert.equal(reloaded.current().overridden, false);
  assert.equal(fs.existsSync(file), false);
});

test('assignButtonIds produces deterministic collision-free IDs and rejects invalid button payloads', () => {
  const ids = assignButtonIds(normalizePanelButtons([
    { command: '/anime' },
    { command: '/anime', label: '重复' },
  ]));
  assert.notEqual(ids[0].buttonId, ids[1].buttonId);
  assert.match(ids[0].buttonId, /^qq_panel_btn_[a-f0-9]{12}$/);
  assert.throws(() => normalizePanelButtons([{ command: '' }]), /单行命令/);
  assert.throws(() => normalizePanelButtons([{ command: '/anime', mode: 'bad' }]), /mode/);
  assert.throws(() => normalizePanelButtons([{ command: '/anime', scope: 'bad' }]), /scope/);
});

test('无参命令兼容旧按钮，带参命令保留参数大小写并拒绝旧 ID', () => {
  const buttons = [{ command: '/anime' }, { command: '/count abc' }, { command: '/count AbC' }];
  const store = new PanelStore(null, { buttons });
  const { buttonsWithIds, buttonById } = store.snapshot();
  assert.equal(buttonsWithIds[0].buttonId, 'qq_panel_btn_e1f9ef3b1cc2');
  assert.equal(buttonById.has('qq_panel_btn_2743e9e0f672'), false, '旧版 /count abc 和 /count AbC 的首个 ID 相同');
  store.save({ buttons: [...buttons].reverse() });
  for (const { command, buttonId } of buttonsWithIds) {
    assert.equal(store.snapshot().buttonById.get(buttonId).command, command);
  }
});

test('只保存分类或按钮时保留另一部分，空载荷不能清空布局', () => {
  const store = new PanelStore(null, { buttons: [{ command: '/anime' }] });
  assert.throws(() => store.save({}), /缺少/);
  assert.equal(store.current().overridden, false);
  assert.equal(store.save({ sections: [] }).buttons[0].command, '/anime');
  assert.deepEqual(store.save({ buttons: [{ command: '/coser' }] }).sections, []);
  assert.equal(store.save({ sections: null }).buttons[0].command, '/coser');
  assert.deepEqual(store.save({ buttons: [] }).buttons, []);
  assert.equal(store.current().sections, null);
});

test('首次运行和基础配置变化时不报警，损坏布局回退并提示原因', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'panel.json');
  const warnings = [];
  const load = () => new PanelStore(file, {}, message => warnings.push(message));
  const { baseConfigHash } = load();
  fs.writeFileSync(file, JSON.stringify({ baseConfigHash: 'old', buttons: [] }));
  assert.equal(load().current().overridden, false);
  assert.deepEqual(warnings, []);
  for (const data of ['{', JSON.stringify({ baseConfigHash, buttons: 'invalid' })]) {
    fs.writeFileSync(file, data);
    assert.equal(load().current().overridden, false);
    assert.equal(fs.readFileSync(file, 'utf8'), data);
  }
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /panel\.json.*JSON 格式错误/);
  assert.match(warnings[1], /布局数据无效/);
});
