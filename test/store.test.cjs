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
