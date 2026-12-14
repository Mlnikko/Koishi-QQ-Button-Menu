'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PanelController } = require('../lib/controller.cjs');
const { PanelStore } = require('../lib/store.cjs');

test('分类列表、实际菜单和点击回调一致隔离异常 Provider 和非法项', () => {
  const controller = new PanelController({ store: new PanelStore(null) });
  const mixed = () => [null, { id: 'bad', label: 1 }, { id: 'good', label: '正常' }];
  controller.registerProvider({
    id: 'mixed', allSections: mixed, sections: mixed, handleSection: (_, id) => id,
  });
  controller.registerProvider({
    id: 'broken', allSections: () => ({}), sections: () => 'invalid',
    status: () => ({ quickCommand: {}, subtitle: 123 }), handleSection() {},
  });
  controller.registerProvider({
    id: 'async', sections: async () => { throw Error('不支持异步枚举'); }, handleSection() {},
  });
  const session = { isDirect: false };
  const panel = controller.buildPanel(session);
  assert.equal(panel.quickCommand, '');
  assert.equal(panel.subtitle, '');
  assert.deepEqual(panel.sections.map(s => s.id), ['mixed:good']);
  assert.deepEqual(controller.panelState().sections.map(s => s.id), ['mixed:good']);
  const resolve = id => controller.resolveSection(session, 'qq_panel_sec_' + id);
  assert.equal(resolve('mixed:good')(), 'good');
  assert.equal(resolve('mixed:bad'), undefined);
  assert.equal(resolve('broken:bad'), undefined);
});
