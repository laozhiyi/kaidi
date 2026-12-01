'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const mini = path.resolve(__dirname, '../../miniprogram');
  let component, host;
  const ticks = [], page = { selectComponent: selector => selector === '#app-dialog' ? host : null };
  const pages = [page], module = { exports: {} };
  const wx = { nextTick: callback => ticks.push(callback) };
  vm.runInNewContext(fs.readFileSync(path.join(mini, 'helper/dialog_helper.js'), 'utf8'), {
    module, wx, getCurrentPages: () => pages,
  });
  const dialog = module.exports;
  vm.runInNewContext(fs.readFileSync(path.join(mini, 'cmpts/public/dialog/dialog_cmpt.js'), 'utf8'), {
    require: () => dialog, Component: definition => { component = definition; },
  });
  const init = () => {
    host = { ...component.methods, data: { ...component.data }, setData(patch) { Object.assign(this.data, patch); } };
    component.lifetimes.attached.call(host);
    return host;
  };
  return { page, pages, ticks, init, dialog, hide: () => component.pageLifetimes.hide.call(host) };
}

function event(id, index) {
  return { currentTarget: { dataset: { id, index } } };
}

test('custom dialogs support callbacks and promises, keeping old taps out of the next dialog', async () => {
  const h = setup();
  const callbacks = [];
  const confirmation = h.dialog.showModal({ title: '核对资料', success: result => callbacks.push(result.confirm) }, h.page);
  const host = h.init();
  h.ticks.shift()();
  const firstId = host.data.dialog.id;
  const menu = h.dialog.showActionSheet({ itemList: ['更换照片', '删除照片'] }, h.page);
  assert.equal(host.data.dialog.title, '核对资料');
  host.bindConfirm(event(firstId));
  assert.equal((await confirmation).confirm, true);
  assert.deepEqual(callbacks, [true]);
  const nextId = host.data.dialog.id;
  host.bindConfirm(event(firstId));
  assert.equal(host.data.dialog.id, nextId);
  host.bindSelect(event(nextId, 1));
  assert.equal((await menu).tapIndex, 1);
  assert.equal(host.data.dialog, null);
});

test('page hide cancels displayed and queued dialogs without running their success callbacks', async () => {
  const h = setup(), host = h.init();
  const events = [];
  const modal = h.dialog.showModal({ success: () => events.push('confirm'), fail: () => events.push('dismiss') }, h.page);
  const menu = h.dialog.showActionSheet({ itemList: ['删除'], success: () => events.push('select') }, h.page);
  h.hide();
  assert.equal((await modal).cancel, true);
  assert.equal((await menu).tapIndex, -1);
  assert.equal(host.data.dialog, null);
  h.pages.push({ selectComponent: () => { throw Error('Unexpected dialog on another page'); } });
  const background = h.dialog.showModal({ title: '后台请求失败' }, h.page);
  h.ticks.shift()();
  assert.equal((await background).confirm, false);
  assert.deepEqual(events, ['dismiss']);
});
