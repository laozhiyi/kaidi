'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { runMiniProgram } = require('../test-support/miniprogram-module.cjs');
const path = require('node:path');
const UI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');
const { fixture } = require('../test-support/operations-fixture.cjs');
const root = path.resolve(__dirname, '../..');
const now = Date.parse('2026-09-07T10:00:00+08:00');
const base = { _id: 'order', MAIL_ID: 'KD20260907001', MAIL_STATUS: 0, MAIL_PAYMENT_MODE: 'offline', MAIL_END_TIME: now + 3600000,
 MAIL_ADD_TIME: now, MAIL_OBJ: { title: '快递代取', small: 2, medium: 1, large: 0, price: 6, code: '123-456', tel: '13800000000', poster: '小林' } };
function page(file, extraOps = {}, extraWx = {}, extraHelper = {}) {
 let result;
 runMiniProgram(path.join(root, 'miniprogram/projects/crun/pages/mail', file), { console, Page: p => result = p,
  wx: extraWx, require(request) {
   if (request.includes('mail_ui_biz')) return UI;
   if (request.includes('settlement_gate_biz')) return { ensureSettlement: async () => true };
   if (request.includes('content_check_helper')) return { imgTypeCheck: () => true, imgSizeCheck: () => true };
   if (request.includes('operations_biz')) return { get: async () => ({ paymentMode: 'offline' }), pendingCommand: () => null, ...extraOps };
   if (request.includes('cloud_helper')) return { callCloudSumbit: async () => ({ data: base }) };
   if (request.includes('passport_biz')) return { loginMustCancelWin: async () => true };
   if (request.includes('project_biz')) return { initPage() {} };
   if (request.includes('page_helper')) return { fmtURLByPID: p => p, ...extraHelper };
   return {};
  } });
 result.data = structuredClone(result.data);
 result.setData = patch => { for (const [key, val] of Object.entries(patch)) { const parts = key.split('.'); let target = result.data; for (const part of parts.slice(0, -1)) target = target[part] ||= {}; target[parts.at(-1)] = val; } };
 return result;
}
test('absent operations config opens the default service, but saved false or malformed settings stay paused', async () => {
 const f = fixture(), Service = f.load('operation_config_service.js'), service = new Service(), id = f.store.key('crun', 'config');
 f.table('operation_config').delete(id);
 let config = await service.getConfig(); assert.equal(config.enabled, true); assert.equal(config.configured, false); assert.equal(config.openHour, 8); assert.equal(config.closeHour, 22);
 assert.deepEqual([config.smallPrice, config.mediumPrice, config.largePrice], [2, 4, 8], '默认参考价为 2 / 4 / 8');
 for (const value of [{ enabled: false }, {}, null, { enabled: 'true' }, { enabled: 1 }]) {
  f.table('operation_config').set(id, { value }); config = await service.getConfig(); assert.equal(config.enabled, false); assert.equal(config.configured, true);
 }
 f.table('operation_config').set(id, { value: { enabled: true, smallPrice: 2 } }); config = await service.getConfig(); assert.equal(config.enabled, true); assert.equal(config.smallPrice, 2);
});
test('operations config read errors do not silently enable service or return local defaults', async () => {
 const f = fixture(), Service = f.load('operation_config_service.js'); f.store.get = async () => { throw Error('database unavailable'); };
 await assert.rejects(new Service().getConfig(), /database unavailable/);
});
test('saved pause continues to block both server publishing and accepting without stopping existing fulfillment', async () => {
 const f = fixture(), id = await f.publish(); f.config.enabled = false;
 await assert.rejects(f.service.acceptMail('rider', id, { requestId: f.req('accept') }), /暂停/);
 await assert.rejects(f.publish({ requestId: f.req('second') }), /暂停/);
 assert.equal(f.table('mail').get(id).MAIL_STATUS, 0);
 const g = fixture(), active = await g.publish(); await g.service.acceptMail('rider', active, { requestId: g.req('take') }); await g.service.pickupMail('rider', active, { requestId: g.req('pickup'), images: ['cloud://bucket/private-evidence/rider/pickup.png'] }); g.config.enabled = false;
 await g.service.deliverMail('rider', active, { requestId: g.req('deliver'), note: '已送达', images: ['cloud://proof'] }); assert.equal(g.table('mail').get(active).MAIL_STATUS, 2);
});
test('missing or disabled business hours enforcement allows publishing all day on the client and server', () => {
 const { requireOpen } = require('../../cloudfunctions/mcloud/project/crun/service/order_rules.js');
 for (const policy of [{}, { enforceBusinessHours: false }]) {
  const config = { enabled: true, openHour: 8, closeHour: 22, ...policy };
  for (const time of ['00:00:00', '07:59:59', '08:00:00', '22:00:00', '23:59:59']) {
   const at = Date.parse('2026-09-07T' + time + '+08:00');
   assert.equal(UI.service(config, at).canPublish, true, time);
   assert.doesNotThrow(() => requireOpen(config, at), time);
  }
  assert.equal(UI.service({ ...config, enabled: false }, now).canPublish, false);
  assert.throws(() => requireOpen({ ...config, enabled: false }, now), /暂停/);
 }
});

test('service badge and server agree on explicitly enabled opening boundaries in UTC+8', () => {
 const config = { enabled: true, enforceBusinessHours: true, openHour: 8, closeHour: 22 };
 const {requireOpen}=require('../../cloudfunctions/mcloud/project/crun/service/order_rules.js');
 assert.equal(UI.service(null, now).kind, 'loading');
 for (const [time,open] of [['07:59:59',false],['08:00:00',true],['21:59:59',true],['22:00:00',false]]) {
    const at=Date.parse('2026-09-07T' + time + '+08:00'),state=UI.service(config,at);
    assert.equal(state.kind,open?'open':'closed');assert.equal(state.canPublish,open);assert.equal(state.hours,'08:00–22:00');
    if(open)assert.doesNotThrow(()=>requireOpen(config,at));else assert.throws(()=>requireOpen(config,at),/营业时间/);
 }
 assert.equal(UI.service({ ...config, enabled: false }, now).kind, 'paused');
 assert.equal(UI.service({ ...config, openHour: 0, closeHour: 24 }, now).canPublish, true);
 for(const hours of [{openHour:-1,closeHour:25},{openHour:22,closeHour:8},{openHour:8}]){
  const invalid={enabled:true,enforceBusinessHours:true,...hours};assert.equal(UI.service(invalid,now).canPublish,false);assert.throws(()=>requireOpen(invalid,now),/营业时间/);
 }
});
test('detail presentation calculates fees, package tags and safe Beijing times', () => {
 const ui = UI.detail(base, now); assert.equal(ui.fee, '6.00'); assert.equal(ui.count, 3); assert.equal(ui.packages.length, 2); assert.equal(ui.createdAt, '2026-09-07 10:00');
 assert.equal(UI.detail({ ...base, MAIL_OBJ: {}, MAIL_TOTAL_FEE: 150 }, now).fee, '1.50');
 assert.equal(UI.detail({ ...base, MAIL_OBJ: { price: 'bad' } }, now).fee, '—');
 assert.equal(UI.time('invalid'), ''); assert.equal(UI.time(String(now)), '2026-09-07 10:00');
 assert.equal(UI.detail({ ...base, MAIL_STATUS: null }, now).step, -1);
 assert.equal(UI.detail({ ...base, MAIL_PAYMENT_MODE: 'wechat' }, now).legacyPayment, false);
 assert.equal(UI.detail({ ...base, MAIL_PAYMENT_MODE: 'wechat', MAIL_STATUS: -1, mypost: true }, now).primary, 'pay');
});
test('detail primary actions depend on actual order role and status, never on page entry', () => {
 const cases = [[0, 'poster', 'edit'], [1, 'rider', 'pickup'], [4, 'rider', 'deliver'], [4, 'poster', 'contact'], [2, 'poster', 'confirm'], [2, 'rider', 'remind'], [3, 'rider', 'contact'], [9, 'poster', 'done'], [9, 'rider', 'done'], [99, 'public', 'orders']];
 for (const [status, role, action] of cases) {
  const mail = { ...base, MAIL_STATUS: status, mypost: role === 'poster', myaccept: role === 'rider', acceptUser: { USER_NAME: '小陈', USER_MOBILE: '13900000000' } };
  const ui = UI.detail(mail, now); assert.equal(ui.primary, action); assert.equal(ui.canCancel, role === 'poster' && status === 0);
  if ([2, 4].includes(status) && role !== 'public') assert.equal(ui.canCancel, false);
  if (status === 9 && role !== 'public') assert.equal(ui.primaryLabel, role === 'poster' ? '已收货' : '已送达');
 }
 const expired = UI.detail({ ...base, mypost: true, MAIL_END_TIME: now - 1 }, now); assert.equal(expired.expired, true); assert.equal(expired.step, -1); assert.notEqual(expired.primary, 'edit');
});
test('exception applicant gets a primary action to resume or cancel the order', () => {
 const mail = { ...base, MAIL_STATUS: 3, myaccept: true, MAIL_EXCEPTION: { reason: '物品损坏' }, MAIL_EXCEPTION_CAN_RESOLVE: true };
 const ui = UI.detail(mail, now);
 assert.equal(ui.canResolveException, true); assert.equal(ui.primary, 'resolve_exception'); assert.equal(ui.primaryLabel, '处理异常订单');
 assert.match(ui.note, /恢复原订单流程/); assert.equal(ui.canCancel, false);
 const other = UI.detail({ ...mail, MAIL_EXCEPTION_CAN_RESOLVE: false }, now);
 assert.equal(other.canResolveException, false); assert.equal(other.primary, 'contact');
});

test('public presentation never projects contact or event history, even if a malformed DTO includes it', () => {
 const mail = { ...base, MAIL_HISTORY: [{ actor: 'poster', action: 'publish', note: 'private', at: now }] };
 const ui = UI.detail(mail, now); assert.equal(ui.phone, ''); assert.equal(ui.history.length, 0); assert.equal(ui.participant, false);
 const own = UI.detail({ ...mail, mypost: true, MAIL_HISTORY: [null, ...mail.MAIL_HISTORY, { action: 'accept', at: 'bad', actor: 'rider' }] }, now);
 assert.equal(own.history.length, 2); assert.equal(own.history[0].title, '骑手已接单'); assert.equal(own.history[0].time, '时间待确认');
});

test('order history is visible only to the publisher across order states', () => {
 for (const status of [0, 1, 2, 3, 4, 9, 99]) {
  for (const role of ['public', 'rider', 'poster']) {
   if (role === 'rider' && status === 0) continue;
   const mail = { ...base, MAIL_STATUS: status, mypost: role === 'poster', myaccept: role === 'rider',
    MAIL_HISTORY: [{ action: 'publish', note: 'PRIVATE_HISTORY', actor: 'poster', at: now }] };
   const ui = UI.detail(mail, now);
   assert.equal(ui.participant, role !== 'public', role + ':' + status);
   assert.equal(ui.history.length, role === 'poster' ? 1 : 0, role + ':' + status);
  }
 }
});
test('shared detail template handlers are implemented in both page controllers', () => {
 const template = fs.readFileSync(path.join(root, 'miniprogram/projects/crun/pages/mail/tpl/mail_detail_tpl.wxml'), 'utf8');
 for (const name of ['my_detail/mail_my_detail.js', 'detail/mail_detail.js']) {
  const p = page(name); for (const match of template.matchAll(/(?:bind|catch):?[\w-]+\s*=\s*"([\w]+)"/g)) assert.equal(typeof p[match[1]], 'function', name + ':' + match[1]);
 }
 assert.match(template, /ui.participant && mail.MAIL_DELIVERY_PROOF/); assert.match(template, /ui.participant && mail.MAIL_EXCEPTION/);
});
test('participant primary button confirms pickup and delivery before advancing, and honors busy/error', async () => {
 const p = page('my_detail/mail_my_detail.js'), calls = []; p.setData({ mail: base, loading: false });
 p.bindEditTap = () => calls.push('edit'); p.bindPanel = () => calls.push('unconfirmed-panel'); p.bindConfirm = e => calls.push(e.currentTarget.dataset.action); p.bindResolveExceptionTap = () => calls.push('resolve_exception'); p.bindCallTap = () => calls.push('contact'); p.bindBackOrders = () => calls.push('orders');
 for (const primary of ['edit', 'pickup', 'deliver', 'confirm', 'resolve_exception', 'contact', 'orders']) { p.setData({ detailUI: { primary } }); await p.bindPrimaryAction(); }
 assert.deepEqual(calls, ['edit', 'pickup', 'deliver', 'confirm', 'resolve_exception', 'contact', 'orders']);
 p.setData({ busy: true }); p.bindPrimaryAction(); p.setData({ busy: false, error: true }); p.bindPrimaryAction(); assert.equal(calls.length, 7);
});
test('exception applicant confirms resume or cancel before submitting', async () => {
 let sheet, modal, command;
 const p = page('my_detail/mail_my_detail.js', { command: async (route, params) => { command = { route, params }; } }, { showActionSheet: value => sheet = value, showModal: value => modal = value, showToast() {} });
 p._visible = true; p.load = async () => {};
 const mail = { ...base, MAIL_STATUS: 3, myaccept: true, MAIL_EXCEPTION: { reason: '物品损坏' }, MAIL_EXCEPTION_CAN_RESOLVE: true };
 p.setData({ id: 'order', loading: false, mail, detailUI: UI.detail(mail, now) });
 p.bindResolveExceptionTap(); assert.deepEqual(Array.from(sheet.itemList), ['恢复订单流程']);
 await p._resolveException('cancel'); assert.equal(command, undefined);
 sheet.success({ tapIndex: 0 }); assert.match(modal.title, /恢复/); modal.success({ confirm: true }); await new Promise(resolve => setImmediate(resolve));
 assert.equal(command.route, 'mail/resolve_exception'); assert.equal(command.params.resolution, 'resume');
});
test('more menu filters mutations by role/state, and cancellation is never performed without confirmation', async () => {
 let sheet, modal, commands = 0, navigation;
 const p = page('my_detail/mail_my_detail.js', { command: async () => commands++ }, { navigateTo: options => { navigation = options.url; },
  showActionSheet: p => sheet = p, showModal: p => { modal = p; p.success({ confirm: false }); } });
 p.setData({ id: base._id, mail: base, loading: false, detailUI: UI.detail({ ...base, mypost: true }, now) });
 p.bindMoreTap(); assert.ok(sheet.itemList.includes('取消订单')); assert.ok(!sheet.itemList.includes('订单异常'));
 sheet.success({ tapIndex: 0 }); await new Promise(resolve => setImmediate(resolve)); assert.ok(modal.title.includes('取消')); assert.equal(commands, 0);
 for (const [status, role] of [[1, 'myaccept'], [4, 'myaccept'], [2, 'mypost']]) {
  const mail = { ...base, [role]: true, MAIL_STATUS: status };
  p.setData({ mail, detailUI: UI.detail(mail, now) });
  p.bindMoreTap();
  assert.ok(!sheet.itemList.some(label => /异常|未收到/.test(label)));
  assert.equal(sheet.itemList.includes('释放订单（个人原因）'), status === 1);
  sheet.success({ tapIndex: sheet.itemList.indexOf('意见反馈') });
  assert.match(navigation, /feedback_index\?orderId=order$/);
  p.bindPanel({ currentTarget: { dataset: { action: 'exception' } } });
  await p.perform('exception');
  assert.equal(commands, 0);
 }
 const legacy = { ...base, myaccept: true, MAIL_STATUS: 3, MAIL_EXCEPTION: { reason: '取件码错误' }, MAIL_EXCEPTION_CAN_RESOLVE: true };
 p.setData({ mail: legacy, detailUI: UI.detail(legacy, now) });
 p.bindMoreTap();
 assert.ok(sheet.itemList.includes('处理异常订单'));
 assert.equal(p.data.panel, '');
 p.setData({ detailUI: UI.detail(base, now) }); sheet = null; p.bindMoreTap(); assert.equal(sheet, null);
});
test('delivery sheet requires location and a photo, ignores unsupported actions and caps attachments at ten', async () => {
 const errors = [], requests = [], p = page('my_detail/mail_my_detail.js', { error: e => errors.push(e.message) }, { chooseMedia: options => requests.push(options) });
 p.setData({ loading: false, detailUI: UI.detail({ ...base, myaccept: true, MAIL_STATUS: 4 }, now) });
 p.bindPanel({ currentTarget: { dataset: { action: 'cancel' } } }); assert.equal(p.data.panel, '');
 p.bindPanel({ currentTarget: { dataset: { action: 'deliver' } } }); assert.equal(p.data.panel, 'deliver');
 assert.equal(p.data.deliveryMode, 'place');
 await p.bindSubmitPanel(); p.setData({ building:'2号楼', floor:'3楼', landmark:'楼梯口' }); await p.bindSubmitPanel(); assert.equal(errors.length, 2); assert.match(errors[0], /楼栋/); assert.match(errors[1], /照片/);
 p.setData({ images: ['a','b','c','d','e','f'] }); p.bindImages(); assert.equal(requests[0].count, 4);
 p.setData({ images: ['a','b','c','d','e','f','g','h','i','j'] }); p.bindImages(); assert.equal(requests.length, 1);
});
test('participant contact uses the other party and image previews stay in the authorized group', () => {
 const calls = [], previews = [];
 for (const file of ['my_detail/mail_my_detail.js', 'detail/mail_detail.js']) {
  const p = page(file, {}, { makePhoneCall: x => calls.push(x.phoneNumber), previewImage: x => previews.push(x) });
  p.setData({ detailUI: UI.detail({ ...base, mypost: true, acceptUser: { USER_MOBILE: '13900000000' } }, now), mail: { ...base, mypost: true, canSeeCode: true, MAIL_MEDIA: { proof: ['signed-a', 'signed-b'] } } });
  p.bindCallTap(); p.bindPreviewImageTap({ currentTarget: { dataset: { group: 'proof', url: 'signed-b' } } });
  p.bindPreviewImageTap({ currentTarget: { dataset: { group: 'proof', url: 'untrusted' } } });
  p.setData({ detailUI: UI.detail(base, now), mail: base }); p.bindCallTap();
 }
 assert.deepEqual(calls, ['13900000000','13900000000']); assert.equal(previews.length, 2); assert.equal(previews[0].urls.length, 2);
});
test('public accepting locks before confirmation, avoids repeat requests and exposes reactive button state', async () => {
 let release, commands = 0; const redirects = [];
 const p = page('detail/mail_detail.js', { command: async () => { commands++; return { id: 'order' }; } }, { showLoading() {}, hideLoading() {}, redirectTo: x => redirects.push(x) }, { showConfirm: () => new Promise(r => release = r), showSuccToast() {} });
 p._visible = true; p.setData({ isLoad: true, mail: { ...base, canAccept: true } });
 const pending = p.bindAcceptTap(); await new Promise(resolve => setImmediate(resolve)); assert.equal(p.data.accepting, true);
 await p.bindAcceptTap(); release(true); await pending;
 assert.equal(commands, 1); assert.equal(p.data.accepting, false); assert.equal(p.data.mail.canAccept, false); assert.equal(redirects.length, 1);
});

test('copying a parcel code uses that parcel and remains unavailable to other viewers', () => {
 for (const file of ['my_detail/mail_my_detail.js', 'detail/mail_detail.js']) {
  const copied = [], p = page(file, {}, { setClipboardData: value => copied.push(value.data) });
  const mail = { ...base, myaccept: true, canSeeCode: true, code: 'ALL-CODES', MAIL_OBJ: { ...base.MAIL_OBJ,
   packages: [{ type: 'small', pickupPoint: '二期 · 中通', code: 'FIRST' }, { type: 'small', pickupPoint: '五期 · 邮政', code: 'SECOND' }] } };
  p.setData({ mail, detailUI: UI.detail(mail, now) });
  p.bindCopyCodeTap({ currentTarget: { dataset: { index: 1 } } });
  p.bindCopyCodeTap({ currentTarget: { dataset: { index: 9 } } });
  assert.deepEqual(copied, ['SECOND']);
  mail.myaccept = false; mail.canSeeCode = false;
  p.setData({ mail, detailUI: UI.detail(mail, now) });
  p.bindCopyCodeTap({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(copied.length, 1);
 }
});

test('publish screenshot selection and hidden form both cap attachments at ten', () => {
 let request, images;
 const p = page('add/mail_add.js', {}, { chooseMedia: x => request = x, showToast() {} });
 p.setData({ proofImages: ['a','b','c','d','e'] }); p._setFormVal = (key,value) => { if (key === 'img') images = value; };
 p.bindUploadImageTap(); assert.equal(request.count, 5);
 request.success({ tempFiles: [{tempFilePath:'f',size:100},{tempFilePath:'g',size:100}] });
 assert.equal(p.data.proofImages.length, 7); assert.equal(images.length, 7);
 p.setData({ proofImages: ['a','b','c','d','e','f','g','h','i','j'] }); request = null;
 p.bindUploadImageTap(); assert.equal(request, null);
});
test('order command locks before async login/upload and refuses actions not allowed in the displayed state', async () => {
 let release, commands = 0, uploads = 0;
 const p = page('my_detail/mail_my_detail.js', { upload: async () => { uploads++; await new Promise(r => release = r); return ['cloud://proof']; }, uploadVideo: async () => ['cloud://proof-video'], error() {}, command: async () => commands++ }, { showToast() {} });
 p._visible = true; p.load = async () => {};
 p.setData({ loading: false, mail: base, id: 'order', panel: 'deliver', note: '已送达', images: ['local'], detailUI: UI.detail({ ...base, myaccept: true, MAIL_STATUS: 4 }, now) });
 await p.perform('confirm'); assert.equal(commands, 0);
 const pending = p.perform('deliver'); await p.perform('deliver'); await new Promise(resolve => setImmediate(resolve));
 assert.equal(uploads, 1); assert.equal(p.data.busy, true); release(); await pending; assert.equal(commands, 1); assert.equal(p.data.busy, false);
});

test('delivery requirement text always shows gender and upstairs status for take orders', () => {
 const take = obj => ({ MAIL_OBJ: { serviceType: 'take', ...obj } });
 assert.equal(UI.requirementText(take({})), '性别不限 · 不上楼');
 assert.equal(UI.requirementText(take({ riderGender: 'any', upstairs: false })), '性别不限 · 不上楼');
 assert.equal(UI.requirementText(take({ riderGender: 'female' })), '仅限女生 · 不上楼');
 assert.equal(UI.requirementText(take({ riderGender: 'male' })), '仅限男生 · 不上楼');
 assert.equal(UI.requirementText(take({ upstairs: true })), '性别不限 · 需送上楼');
 assert.equal(UI.requirementText(take({ riderGender: 'female', upstairs: true })), '仅限女生 · 需送上楼');
 assert.equal(UI.requirementText(take({ riderGender: 'male', upstairs: true })), '仅限男生 · 需送上楼');
 assert.equal(UI.requirementText({ MAIL_OBJ: { serviceType: 'send', riderGender: 'female', upstairs: true } }), '');
 assert.equal(UI.requirementText({ MAIL_OBJ: { serviceType: 'buy', riderGender: 'female', upstairs: true } }), '');
 assert.equal(UI.requirementText({}), '');
 assert.equal(UI.requirementText(null), '');
 const mail = { ...base, MAIL_OBJ: { ...base.MAIL_OBJ, riderGender: 'female', upstairs: true } };
 assert.equal(UI.detail(mail, now).requirementText, '仅限女生 · 需送上楼');
 assert.equal(UI.detail({ ...base, MAIL_OBJ: { ...base.MAIL_OBJ, riderGender: 'any' } }, now).requirementText, '性别不限 · 不上楼');
});

test('card requirement tags show gender and upstairs for active pre-delivery statuses', () => {
 const order = (status, obj) => ({ MAIL_STATUS: status, MAIL_OBJ: { serviceType: 'take', riderGender: 'female', upstairs: true, ...obj } });
 const texts = mail => UI.requirementTags(mail).map(tag => tag.text);
 assert.deepEqual(texts(order(0)), ['仅限女生', '需送上楼']);
 assert.deepEqual(texts(order(0, { riderGender: 'male' })), ['仅限男生', '需送上楼']);
 assert.deepEqual(UI.requirementTags(order(0)).map(tag => tag.tone), ['female', 'upstairs']);
 assert.deepEqual(texts(order(1)), ['仅限女生', '需送上楼']);
 assert.deepEqual(texts(order(4)), ['仅限女生', '需送上楼']);
 assert.deepEqual(texts(order(2)), []);
 assert.deepEqual(texts(order(3)), []);
 assert.deepEqual(texts(order(0, { riderGender: 'any', upstairs: false })), ['性别不限', '不上楼']);
 assert.deepEqual(UI.requirementTags(order(0, { riderGender: 'any', upstairs: false })).map(tag => tag.tone), ['neutral', 'neutral']);
 assert.deepEqual(texts(order(0, { upstairs: false })), ['仅限女生', '不上楼']);
 assert.deepEqual(texts({ MAIL_STATUS: 0, MAIL_OBJ: { serviceType: 'send', riderGender: 'female', upstairs: true } }), []);
 assert.deepEqual(UI.requirementTags(null), []);
});

test('detail navigation replaces public detail and resets order list tab when returning to orders', () => {
 const storage = new Map([['crun-order-tab', 3]]), navs = [];
 const wxStub = {
  setStorageSync: (k, v) => storage.set(k, v),
  switchTab: x => navs.push({ method: 'switchTab', url: x.url }),
  redirectTo: x => navs.push({ method: 'redirectTo', url: x.url }),
  navigateTo: x => navs.push({ method: 'navigateTo', url: x.url })
 };
 const pub = page('detail/mail_detail.js', {}, wxStub);
 pub.setData({ id: 'ord1', isLoad: true, detailUI: { participant: true, canUpdateProof: true } });
 pub._visible = true;
 pub.bindManageTap();
 pub.bindUpdateProofTap();
 pub.bindBackOrders();
 assert.deepEqual(navs.slice(0, 3), [
  { method: 'redirectTo', url: '../my_detail/mail_my_detail?id=ord1' },
  { method: 'redirectTo', url: '../my_detail/mail_my_detail?id=ord1&panel=update_proof' },
  { method: 'switchTab', url: '/projects/crun/pages/order/index/order_index' }
 ]);
 assert.equal(storage.get('crun-order-tab'), 0);

 storage.set('crun-order-tab', 3);
 const mine = page('my_detail/mail_my_detail.js', {}, wxStub);
 mine.bindBackOrders();
 assert.equal(storage.get('crun-order-tab'), 0);
 assert.deepEqual(navs[3], { method: 'switchTab', url: '/projects/crun/pages/order/index/order_index' });
});

test('post-accept modify routes to mail_add and modal confirm buttons stay on the left', () => {
 const navs = [];
 const mine = page('my_detail/mail_my_detail.js', {}, {
  navigateTo: x => navs.push(x.url),
  showActionSheet: opts => opts.success({ tapIndex: opts.itemList.indexOf('修改订单信息') })
 });
 mine.setData({ id: 'ord9', loading: false, error: false, detailUI: { participant: true, canModifyInfo: true } });
 mine.bindMoreTap();
 assert.deepEqual(navs, ['../add/mail_add?id=ord9&mode=modify']);

 const detailWxml = fs.readFileSync(path.join(root, 'miniprogram/projects/crun/pages/mail/my_detail/mail_my_detail.wxml'), 'utf8');
 assert.doesNotMatch(detailWxml, /modifySheet|bindOpenModifySheet|bindSubmitModify/);
 const gateActions = detailWxml.match(/class="confirm-gate-actions">([\s\S]*?)<\/view><\/view><\/view>/g) || [];
 assert.equal(gateActions.length, 2);
 assert.ok(gateActions[0].indexOf('bindGateConfirm') < gateActions[0].indexOf('bindGateCancel'), 'confirmGate 确认在左');
 assert.ok(gateActions[1].indexOf('bindPickupGateConfirm') < gateActions[1].indexOf('bindPickupGateCancel'), 'pickupGate 确定在左');

 const popupWxml = fs.readFileSync(path.join(root, 'miniprogram/projects/crun/cmpts/message_popup/message_popup.wxml'), 'utf8');
 assert.ok(popupWxml.indexOf('bindSubmitOverdue') < popupWxml.indexOf('bindOpen'), '超时弹窗提交按钮在左');
});
