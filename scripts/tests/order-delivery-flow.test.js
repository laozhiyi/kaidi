'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fixture } = require('../test-support/operations-fixture.cjs');
const { runMiniProgram } = require('../test-support/miniprogram-module.cjs');
const UI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const event = (id, action) => ({ currentTarget: { dataset: { id, action } } });
const labels = ['已发布', '已接单', '已取件', '已送达', '已完成'];

async function harness(pickedUp = false) {
 const f = fixture(), forms = f.forms();
 forms.find(field => field.mark === 'address1').val = '二期 · 中通';
 forms.find(field => field.mark === 'address2').val = '五期 3栋201室（东侧楼梯入口）';
 const id = await f.publish({ forms });
 await f.service.acceptMail('rider', id, { requestId: f.req('accept') });
 if (pickedUp) await f.service.pickupMail('rider', id, { requestId: f.req('pickup'), images: ['cloud://bucket/private-evidence/rider/pickup.png'] });
 let sequence = 0, actor = 'rider';
 const modals = [], navigation = [], commands = [], uploads = [], errors = [], actionSheets = [], media = [];
 const ops = {
  get: async (route, params) => route === 'operations/config' ? f.config : f.service.viewMail(actor, params.id),
  async command(route, params) {
   commands.push({ route, params: structuredClone(params) });
   const method = { 'mail/pickup': 'pickupMail', 'mail/deliver': 'deliverMail' }[route];
   assert.ok(method, route);
   return f.service[method](actor, params.id, { ...params, requestId: f.req('ui-' + ++sequence) });
  },
  async upload(paths) { const list = Array.from(paths || []); if (!list.length) return []; uploads.push(list); return list.map((_, index) => 'cloud://delivery/proof-' + index); },
 async uploadVideo(paths) {
   const list = Array.from(paths || []); if (!list.length) return [];
   if (list[0].startsWith('cloud://')) return list;
   uploads.push(['video:' + list[0]]);
   if (list[0] === 'bad.mp4') throw new Error('视频上传中断');
   return ['cloud://delivery/video-0'];
  },
  error: error => errors.push(error.message || error.msg),
 };
 const wx = {
  showModal: options => modals.push(options), navigateTo: options => navigation.push(options),
  showActionSheet: options => actionSheets.push(options), chooseMedia: options => media.push(options),
  getStorageSync() {}, removeStorageSync() {}, showToast() {},
 };
 function mount(file, options) {
  let page;
  runMiniProgram(path.join(__dirname, '../../miniprogram/projects/crun/pages', file + '.js'), {
   Page: value => { page = value; }, wx, console: { error() {} }, setInterval, clearInterval,
   require(name) {
    if (name.includes('mail_ui_biz')) return UI;
    if (name.includes('operations_biz')) return ops;
    if (name.includes('project_biz')) return { initPage() {} };
    if (name.includes('passport_biz')) return { getUserId: () => actor, loginMustCancelWin: async () => true };
    if (name.includes('public_biz')) return { removeCacheList() {} };
    if (name.includes('order_sync_biz')) return { subscribe: () => () => {} };
    if (name.includes('order_fav_biz')) return { watch: () => ({ refresh() {}, stop() {} }) };
    if (name.includes('page_helper')) return {
     fmtURLByPID: url => '/projects/crun' + url, showSuccToast() {},
     showConfirm: content => new Promise(resolve => wx.showModal({ content, success: result => resolve(!!result.confirm) })),
    };
    return {};
   },
  });
  page.data = structuredClone(page.data);
  page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback(); };
  page.selectComponent = () => ({ async refresh() {
   const sortType = ['wait', 'my_accept', 'my_post', 'my_done'][page.data.tabIndex];
   const dataList = await f.service.getMailList(actor, { sortType });
   page.bindCommListCmpt({ detail: { dataList } });
   return { ok: true };
  } });
  page.onLoad(options);
  return page;
 }
 return { f, id, ops, mount, modals, navigation, commands, uploads, errors, actionSheets, media,
  setActor(value) { actor = value; }, confirm(value = true) { modals.at(-1).success({ confirm: value }); },
  stored: () => f.table('mail').get(id),
 };
}

test('both parties can enter exception handling after pickup or delivery, then resume the original state', async () => {
 const h = await harness(true);
 assert.equal(h.stored().MAIL_STATUS, 4);
 await h.f.service.exceptionMail('poster', h.id, { requestId: h.f.req('exception-pickup'), reason: '物品损坏', note: '申请异常处理' });
 assert.equal(h.stored().MAIL_STATUS, 3); assert.equal(h.stored().MAIL_EXCEPTION.previousStatus, 4);
 assert.equal((await h.f.service.viewMail('poster', h.id)).MAIL_EXCEPTION_CAN_RESOLVE, true);
 await h.f.service.resolveExceptionMail('poster', h.id, { requestId: h.f.req('resume-pickup-exception'), resolution: 'resume' });
 assert.equal(h.stored().MAIL_STATUS, 4);
 await h.f.service.deliverMail('rider', h.id, { requestId: h.f.req('deliver-after-pickup'), note: '已送达', images: ['cloud://proof/delivered.png'] });
 assert.equal(h.stored().MAIL_STATUS, 2);
 await h.f.service.exceptionMail('rider', h.id, { requestId: h.f.req('exception-delivered'), reason: '联系不上', note: '申请异常处理' });
 assert.equal(h.stored().MAIL_STATUS, 3); assert.equal(h.stored().MAIL_EXCEPTION.previousStatus, 2);
 assert.equal((await h.f.service.viewMail('rider', h.id)).MAIL_EXCEPTION_CAN_RESOLVE, true);
 await assert.rejects(h.f.service.resolveExceptionMail('rider', h.id, { requestId: h.f.req('cancel-delivered-exception'), resolution: 'cancel' }), /骑手接单后不能取消订单/);
 await h.f.service.resolveExceptionMail('rider', h.id, { requestId: h.f.req('resume-delivered-exception'), resolution: 'resume' });
 assert.equal(h.stored().MAIL_STATUS, 2);
});

test('the exception applicant can resume or cancel while other participants cannot', async () => {
 const f = fixture(), id = await f.publish();
 await f.service.acceptMail('rider', id, { requestId: f.req('accept') });
 await f.service.exceptionMail('poster', id, { requestId: f.req('exception-poster'), reason: '取件失败', note: '快递点暂时找不到包裹' });
 assert.equal((await f.service.viewMail('poster', id)).MAIL_EXCEPTION_CAN_RESOLVE, true);
 const riderView = await f.service.viewMail('rider', id);
 assert.equal(riderView.MAIL_EXCEPTION_CAN_RESOLVE, false); assert.equal(riderView.MAIL_EXCEPTION.applicantUserId, undefined);
 await assert.rejects(f.service.resolveExceptionMail('rider', id, { requestId: f.req('resolve-rider'), resolution: 'resume' }), /仅异常申请人/);
 await assert.rejects(f.service.resolveExceptionMail('poster', id, { requestId: f.req('resolve-complete'), resolution: 'complete' }), /只能恢复流程或取消订单/);
 await f.service.resolveExceptionMail('poster', id, { requestId: f.req('resolve-resume'), resolution: 'resume' });
 assert.equal(f.table('mail').get(id).MAIL_STATUS, 1);
 const replay = await new (f.load('request_recovery_service.js'))().recover('poster', { route: 'mail/resolve_exception', id, requestId: f.req('resolve-resume') });
 assert.equal(replay.state, 'committed');
 await f.service.exceptionMail('rider', id, { requestId: f.req('exception-rider'), reason: '联系不上', note: '无法联系发布者' });
 assert.equal((await f.service.viewMail('rider', id)).MAIL_EXCEPTION_CAN_RESOLVE, true);
 assert.equal((await f.service.viewMail('poster', id)).MAIL_EXCEPTION_CAN_RESOLVE, false);
 await assert.rejects(f.service.resolveExceptionMail('poster', id, { requestId: f.req('resolve-other-poster'), resolution: 'cancel' }), /仅异常申请人/);
 await assert.rejects(f.service.resolveExceptionMail('rider', id, { requestId: f.req('resolve-cancel'), resolution: 'cancel' }), /骑手接单后不能取消订单/);
 assert.equal(f.table('mail').get(id).MAIL_STATUS, 3);
 await f.service.resolveExceptionMail('rider', id, { requestId: f.req('rider-resume'), resolution: 'resume' });
 await assert.rejects(f.service.cancelMail('rider', id, { requestId: f.req('rider-cancel'), note: '无法继续配送' }), /骑手接单后不能取消订单/);
 assert.equal(f.table('mail').get(id).MAIL_STATUS, 1);
 await f.service.cancelMail('poster', id, { requestId: f.req('poster-cancel'), note: '不再需要服务' });
 assert.equal(f.table('mail').get(id).MAIL_STATUS, 99);
});

test('card pickup opens details for photo proof, and delivery only advances after proof is submitted', async () => {
 const h = await harness(), list = h.mount('order/index/order_index', { tab: 1 });
 list.onShow(); await list._syncOrders();
 assert.equal(list.data.dataList.list[0].progressStep, 1);
 await list.bindOrderAction(event(h.id, 'deliver'));
 assert.equal(h.modals.length, 0, 'delivery cannot skip pickup');

 // 取件同样需要凭证：卡片只负责跳转到详情页填写，自己不推进状态。
 const pickup = list.bindOrderAction(event(h.id, 'pickup')); await tick();
 assert.equal(h.modals.length, 1); h.confirm(); await tick();
 assert.equal(h.navigation.length, 1);
 assert.match(h.navigation[0].url, /mail_my_detail\?id=.+&panel=pickup$/);
 h.navigation[0].success({}); await pickup;
 assert.equal(h.stored().MAIL_STATUS, 1); assert.equal(h.commands.length, 0);

 const pickupOptions = Object.fromEntries(new URL(h.navigation[0].url, 'https://local.test').searchParams);
 const pickupPage = h.mount('mail/my_detail/mail_my_detail', pickupOptions); await pickupPage.onShow();
 assert.equal(pickupPage.data.panel, 'pickup'); assert.equal(pickupPage.data.detailUI.primaryLabel, '已取件');
 await pickupPage.bindSubmitPanel(); assert.equal(h.stored().MAIL_STATUS, 1);
 pickupPage.setData({ images: ['pickup.jpg'] }); await pickupPage.bindSubmitPanel();
 // 必须手动确认；取消不提交，再次提交凭证后重新弹出确认。
 assert.equal(pickupPage.data.pickupGate, true); assert.equal(h.stored().MAIL_STATUS, 1);
 assert.equal(pickupPage._pickupTimer, undefined);
 pickupPage.bindPickupGateCancel();
 assert.equal(pickupPage.data.pickupGate, false); assert.equal(h.stored().MAIL_STATUS, 1);
 assert.equal(h.commands.length, 0);
 await pickupPage.bindPickupGateConfirm(); assert.equal(h.stored().MAIL_STATUS, 1);
 await pickupPage.bindSubmitPanel(); assert.equal(pickupPage.data.pickupGate, true);
 await pickupPage.bindPickupGateConfirm(); assert.equal(pickupPage.data.pickupGate, false);
 assert.equal(h.stored().MAIL_STATUS, 4);
 assert.deepEqual(Array.from(h.stored().MAIL_PICKUP_PROOF.images), ['cloud://delivery/proof-0']);
 pickupPage.onHide();

 list.onShow(); await list._syncOrders();
 const card = list.data.dataList.list[0];
 assert.equal(card.progressStep, 2); assert.deepEqual(Array.from(card.progressLabels), labels);
 assert.equal(card.deliveryAddress, '育才校区 · 五期 3栋201室（东侧楼梯入口）');

 const delivery = list.bindOrderAction(event(h.id, 'deliver')); await tick();
 assert.match(h.modals.at(-1).content, /订单详情.*凭证/);
 h.confirm(); await tick();
 assert.equal(h.navigation.length, 2);
 assert.match(h.navigation[1].url, /mail_my_detail\?id=.+&panel=deliver$/);
 await list.bindOrderAction(event(h.id, 'deliver'));
 assert.equal(h.modals.length, 2, 'navigation remains locked until it completes');
 h.navigation[1].success({}); await delivery; list.onHide();
 assert.equal(h.stored().MAIL_STATUS, 4); assert.equal(h.commands.length, 1); assert.equal(h.uploads.length, 1);

 const options = Object.fromEntries(new URL(h.navigation[1].url, 'https://local.test').searchParams);
 const detail = h.mount('mail/my_detail/mail_my_detail', options); await detail.onShow();
 assert.equal(detail.data.panel, 'deliver'); assert.equal(detail.data.detailUI.primaryLabel, '已送达');
 assert.equal(detail.data.detailUI.step, card.progressStep);
 assert.deepEqual(detail.data.detailUI.steps.map(step => step.label), labels);
 assert.equal(detail.data.detailUI.deliveryAddress, card.deliveryAddress);
 await detail.bindSubmitPanel(); detail.setData({ note: '   ' }); await detail.bindSubmitPanel();
 detail.setData({ note: '已放到201室门口，请及时查收。', building:'2号楼', floor:'2楼', landmark:'201室门口' }); await detail.bindSubmitPanel();
 assert.equal(h.uploads.length, 1); assert.equal(h.stored().MAIL_STATUS, 4);
 detail.setData({ images: ['local-photo.jpg'] }); await detail.bindSubmitPanel();
 assert.equal(h.stored().MAIL_STATUS, 2);
 assert.equal(h.stored().MAIL_DELIVERY_PROOF.mode, 'place');
 assert.equal(h.stored().MAIL_DELIVERY_PROOF.note, detail.data.note);
 assert.deepEqual(Array.from(h.stored().MAIL_DELIVERY_PROOF.images), ['cloud://delivery/proof-0']);
 assert.deepEqual(h.commands.map(command => command.route), ['mail/pickup', 'mail/deliver']);
 assert.equal(detail.data.panel, ''); assert.equal(detail.data.detailUI.step, 3);
 list.onShow(); await list._syncOrders();
 assert.equal(list.data.dataList.list[0].MAIL_STATUS, 2); assert.equal(list.data.dataList.list[0].progressStep, 3);
 detail.onHide(); list.onHide();
});

test('detail pickup and delivery use separate confirmations, and cancelling either leaves the order unchanged', async () => {
 const h = await harness(), page = h.mount('mail/my_detail/mail_my_detail', { id: h.id }); await page.onShow();
 assert.equal(page.data.detailUI.primaryLabel, '已取件');
 page.bindPanel(event(h.id, 'deliver')); assert.equal(page.data.panel, '');
 const cancelled = page.bindPrimaryAction(); h.confirm(false); await cancelled;
 assert.equal(h.stored().MAIL_STATUS, 1); assert.equal(h.commands.length, 0); assert.equal(page.data.panel, '');
 const pickup = page.bindPrimaryAction(); await page.bindPrimaryAction();
 assert.equal(h.modals.length, 2); assert.equal(h.modals.at(-1).title, '确认已取件');
 h.confirm(); await pickup;
 // 取件确认后先进入凭证面板：没有照片不提交，状态停在本页。
 assert.equal(page.data.panel, 'pickup'); assert.equal(h.commands.length, 0);
 await page.bindSubmitPanel(); assert.equal(h.stored().MAIL_STATUS, 1); assert.equal(page.data.panel, 'pickup');
 page.setData({ images: ['local-pickup.jpg'] }); await page.bindSubmitPanel(); await page.bindPickupGateConfirm();
 assert.equal(h.stored().MAIL_STATUS, 4); assert.equal(page.data.detailUI.primaryLabel, '已送达');
 assert.equal(page.data.detailUI.showProgress, true); assert.equal(page.data.detailUI.step, 2);
 assert.equal(h.commands.length, 1); assert.equal(page.data.panel, '');
 const cancelledDelivery = page.bindPrimaryAction();
 assert.equal(h.modals.at(-1).title, '确认已送达'); h.confirm(false); await cancelledDelivery;
 assert.equal(page.data.panel, ''); assert.equal(h.stored().MAIL_STATUS, 4);
 const delivery = page.bindPrimaryAction(); h.confirm(); await delivery;
 assert.equal(page.data.panel, 'deliver'); assert.equal(h.commands.length, 1);
 page.bindClosePanel(); assert.equal(h.stored().MAIL_STATUS, 4); page.onHide();
});

test('delivery links reload the order and refuse unpicked, changed or unrelated orders', async () => {
 for (const [status, actor] of [[1, 'rider'], [2, 'rider'], [3, 'rider'], [4, 'poster'], [4, 'other']]) {
  const h = await harness(); h.stored().MAIL_STATUS = status; h.setActor(actor);
  const page = h.mount('mail/my_detail/mail_my_detail', { id: h.id, panel: 'deliver' }); await page.onShow();
  assert.equal(page.data.panel, '', status + ':' + actor);
  assert.equal(h.modals.length, 1); assert.equal(h.modals[0].showCancel, false);
  await page.perform('deliver'); assert.equal(h.commands.length, 0); assert.equal(h.uploads.length, 0);
  page.onHide();
 }
});

test('a failed photo upload keeps the delivery draft and allows one successful retry', async () => {
 const h = await harness(true), page = h.mount('mail/my_detail/mail_my_detail', { id: h.id, panel: 'deliver' }); await page.onShow();
 page.setData({ note: '已当面交付，照片为包裹外观。', images: ['local.jpg'], deliveryMode:'face' });
 const upload = h.ops.upload; h.ops.upload = async () => { throw new Error('照片上传失败'); };
 await page.bindSubmitPanel();
 assert.equal(h.stored().MAIL_STATUS, 4); assert.equal(h.commands.length, 0);
 assert.equal(page.data.panel, 'deliver'); assert.equal(page.data.busy, false); assert.equal(page.data.images[0], 'local.jpg');
 assert.equal(page.data.note, '已当面交付，照片为包裹外观。'); assert.equal(h.errors.at(-1), '照片上传失败');
 h.ops.upload = upload;
 const retry = page.bindSubmitPanel(); await page.bindSubmitPanel(); await retry;
 assert.equal(h.uploads.length, 1); assert.equal(h.commands.length, 1); assert.equal(h.stored().MAIL_STATUS, 2);
 page.onHide();
});

test('hidden, stale or unrelated card actions cannot advance the order, and navigation errors can be retried', async () => {
 const h = await harness(true), page = h.mount('order/index/order_index', { tab: 1 }); page.onShow(); await page._syncOrders();
 for (const action of ['pickup', 'invalid']) await page.bindOrderAction(event(h.id, action));
 await page.bindOrderAction(event('missing', 'deliver')); assert.equal(h.modals.length, 0);
 const hidden = page.bindOrderAction(event(h.id, 'deliver')); page.onHide(); h.confirm(); await hidden;
 assert.equal(h.navigation.length, 0); assert.equal(h.commands.length, 0);
 page.onShow(); await page._syncOrders();
 const failed = page.bindOrderAction(event(h.id, 'deliver')); h.confirm(); await tick();
 h.navigation.at(-1).fail(new Error('页面打开失败')); await failed;
 assert.equal(page.data.actionBusyId, ''); assert.equal(h.errors.at(-1), '页面打开失败');
 const retry = page.bindOrderAction(event(h.id, 'deliver')); h.confirm(); await tick();
 h.navigation.at(-1).success({}); await retry;
 assert.equal(h.navigation.length, 2); assert.equal(h.stored().MAIL_STATUS, 4); page.onHide();
});

test('card sections and details show coarse addresses to outsiders and full addresses to participants', async () => {
 const h = await harness(), list = h.mount('order/index/order_index', { tab: 1 }); list.onShow();
 const expected = '育才校区 · 五期 3栋201室（东侧楼梯入口）';
 for (const role of ['poster', 'rider', 'other']) {
  const mail = await h.f.service.viewMail(role, h.id);
  const visibleAddress = role === 'other' ? '育才校区 · 五期 3栋' : expected;
  for (const tabIndex of [0, 1, 2, 3]) {
   list.setData({ tabIndex }); list.bindCommListCmpt({ detail: { dataList: { list: [mail] } } });
   assert.equal(list.data.dataList.list[0].deliveryAddress, visibleAddress);
  }
  assert.equal(UI.detail(mail).deliveryAddress, visibleAddress);
 }
 const legacy = await h.f.service.viewMail('rider', h.id);
 legacy.MAIL_OBJ.address2 = '3栋201室（东侧楼梯入口）';
 assert.equal(UI.deliveryAddress(legacy), expected);
 assert.equal(UI.detail(legacy).deliveryAddress, expected);
 assert.equal(UI.deliveryAddress({ MAIL_OBJ: { campus: '育才校区', address2: expected } }), expected);
 for (const [status, step] of [[1, 1], [4, 2], [2, 3], [9, 4]]) {
  h.stored().MAIL_STATUS = status;
  const mail = await h.f.service.viewMail('rider', h.id), ui = UI.detail(mail), card = list._decorateOrder(mail);
  assert.deepEqual(Array.from(mail.progressLabels), labels); assert.equal(mail.progressStep, step);
  assert.equal(ui.step, step); assert.equal(card.progressStep, step);
  assert.deepEqual(ui.steps.filter(item => item.current).map(item => item.label), [labels[step]]);
 }
 list.onHide();
});

test('proof entry is a single control and photo or video are mutually exclusive in the sheet and on the server', async () => {
 const h = await harness(), page = h.mount('mail/my_detail/mail_my_detail', { id: h.id, panel: 'pickup' }); await page.onShow();
 assert.equal(page.data.panel, 'pickup');

 // 一个入口：拍照 / 相册照片 / 录视频 / 相册视频，不再有第二个相机按钮。
 page.bindAddProof();
 assert.deepEqual(Array.from(h.actionSheets.at(-1).itemList), ['拍照', '从相册选择照片', '录制 15 秒视频', '从相册选择视频']);
 h.actionSheets.at(-1).success({ tapIndex: 1 });
 assert.equal(h.media.at(-1).mediaType[0], 'image'); assert.equal(h.media.at(-1).count, 10);
 h.media.at(-1).success({ tempFiles: [{ tempFilePath: 'photo-a.jpg' }] });
 assert.deepEqual(Array.from(page.data.images), ['photo-a.jpg']);

 // 取消拍摄或上传失败时保留照片，上传成功后才替换。
 for (const file of ['', 'bad.mp4', 'clip.mp4']) {
  page.bindAddProof(); h.actionSheets.at(-1).success({ tapIndex: 2 });
  assert.match(h.modals.at(-1).title, /改用视频/); h.modals.at(-1).success({ confirm: true });
  assert.deepEqual(Array.from(page.data.images), ['photo-a.jpg']);
  assert.equal(h.media.at(-1).mediaType[0], 'video'); assert.equal(h.media.at(-1).maxDuration, 15);
  await h.media.at(-1).success({ tempFiles: file ? [{ tempFilePath:file, duration:8, size:1024 }] : [] });
 }
 assert.deepEqual(h.errors, ['视频上传中断']);
 assert.equal(page.data.video, 'cloud://delivery/video-0');
 assert.equal(page.data.images.length, 0);

 // 只有视频也能提交取件凭证，服务端同样接受。
 await page.bindSubmitPanel(); await page.bindPickupGateConfirm();
 assert.equal(h.stored().MAIL_STATUS, 4);
 assert.equal(h.stored().MAIL_PICKUP_PROOF.images.length, 0);
 assert.equal(h.stored().MAIL_PICKUP_PROOF.video, 'cloud://delivery/video-0');
 assert.deepEqual(h.commands.map(command => command.route), ['mail/pickup']);
 page.onHide();

 // 照片与视频都为空的取件凭证会被服务端拒绝。
 const empty = await harness();
 await assert.rejects(empty.f.service.pickupMail('rider', empty.id, { requestId: empty.f.req('pickup-empty') }), /凭证照片或1段视频/);
 assert.equal(empty.stored().MAIL_STATUS, 1);
});

test('order cards always show explicit gender and upstairs requirement tags for active take orders', async () => {
 const h = await harness();
 Object.assign(h.stored().MAIL_OBJ, { riderGender: 'female', upstairs: true });
 const list = h.mount('order/index/order_index', { tab: 1 });
 list.onShow(); await list._syncOrders();
 assert.deepEqual(list.data.dataList.list[0].requirementTags.map(tag => tag.text), ['仅限女生', '需送上楼']);

 const plain = await harness();
 Object.assign(plain.stored().MAIL_OBJ, { riderGender: 'any', upstairs: false });
 const list2 = plain.mount('order/index/order_index', { tab: 1 });
 list2.onShow(); await list2._syncOrders();
 assert.deepEqual(list2.data.dataList.list[0].requirementTags.map(tag => tag.text), ['性别不限', '不上楼']);
});

test('送达表单打开后跨过截止时间，提交显示理由框并保留照片', async () => {
 const h=await harness(true);
 const page=h.mount('mail/my_detail/mail_my_detail',{id:h.id,panel:'deliver'});
 await page.onShow();
 page.setData({note:'已放门口',images:['photo-a.jpg'],building:'2号楼',floor:'1楼',landmark:'门口'});
 assert.equal(page.data.isDeliverOverdue,false);
 page.data.mail.MAIL_DUE_TIME=Date.now()-1000;
 await page.bindSubmitPanel();
 assert.equal(page.data.isDeliverOverdue,true);
 assert.deepEqual(page.data.images,['photo-a.jpg']);
 assert.equal(h.commands.length,0);
 page.onHide();
});

test('快递代取换件记录退回和重取并向发布者提供新面单', async () => {
 const h=await harness(true), {f,id}=h;
 await assert.rejects(f.service.correctPickup('poster',id,{requestId:f.req('outsider-return'),step:'return'}),/仅配送中的/);
 await f.service.correctPickup('rider',id,{requestId:f.req('return'),step:'return'});
 await f.service.correctPickup('rider',id,{requestId:f.req('repick'),step:'repick',images:['cloud://proof/new-waybill.jpg']});
 const poster=await f.service.viewMail('poster',id), record=poster.MAIL_PICKUP_PROOF.corrections[0];
 assert.ok(record.returnedAt>0 && record.repickedAt>=record.returnedAt);
 assert.equal(poster.MAIL_MEDIA.correctedPickup.length,1);
 assert.equal([...f.table('notification').values()].filter(row=>row.orderId===id&&row.action==='correct_pickup'&&row.userId==='poster').length,1);
});

test('送达投诉先暂停自动收货，客服结案后才可继续原订单',async()=>{
 const {f,id,stored}=await harness(true);
 await f.service.deliverMail('rider',id,{requestId:f.req('deliver'),note:'门口',images:['cloud://proof/sent.jpg']});
 const feedback=new (f.load('feedback_service.js'))();
 const input={orderId:id,type:'complain',title:'送达投诉',content:'指定位置未收到',deliveryIssue:'未收到',requestId:f.req('complaint')};
 await assert.rejects(feedback.insertFeedback('other',input),/本人参与/);
 const complaint=await feedback.insertFeedback('poster',input);
 assert.equal((await feedback.insertFeedback('poster',input)).id,complaint.id);
 assert.equal(stored().MAIL_STATUS,3);
 assert.equal(stored().MAIL_EXCEPTION.feedbackId,complaint.id);
 await assert.rejects(f.service.resolveExceptionMail('poster',id,{requestId:f.req('user-resume'),resolution:'resume'}),/仅异常申请人/);
 const resolution={requestId:f.req('staff-resume'),resolution:'resume',note:'已核对取件、送达凭证和线下失物'};
 await assert.rejects(f.service.resolveMail('admin',id,resolution),/先在投诉待办/);
 await feedback.replyFeedback(complaint.id,'已核实收到', 'admin',0,f.req('staff-reply'));
 await f.service.resolveMail('admin',id,resolution);
 assert.equal(stored().MAIL_STATUS,2);
});

test('只有发布者可请求补充位置，同次重试不重复通知，损坏需保留三类照片',async()=>{
 const {f,id,stored}=await harness(true);
 await f.service.deliverMail('rider',id,{requestId:f.req('deliver'),mode:'place',building:'2号楼',floor:'1楼',landmark:'楼梯口',images:['cloud://proof/delivery.jpg']});
 const input={requestId:f.req('position')};
 await assert.rejects(f.service.requestDeliveryLocation('rider',id,input),/发布者/);
 await f.service.requestDeliveryLocation('poster',id,input);
 await f.service.requestDeliveryLocation('poster',id,input);
 assert.deepEqual(stored().MAIL_DELIVERY_PROOF.location,{building:'2号楼',floor:'1楼',landmark:'楼梯口'});
 assert.equal([...f.table('notification').values()].filter(item=>item.action==='request_delivery_location').length,1);
 const damage={requestId:f.req('damage'),reason:'物品损坏',note:'包装破裂'};
 await assert.rejects(f.service.exceptionMail('poster',id,damage),/外包装、面单和损坏部位/);
 await f.service.exceptionMail('poster',id,{...damage,images:['cloud://proof/package','cloud://proof/waybill','cloud://proof/damage']});
 assert.equal(stored().MAIL_EXCEPTION.damageEvidence,true);
 assert.equal(stored().MAIL_STATUS,3);
});
