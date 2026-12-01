'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runMiniProgram } = require('../test-support/miniprogram-module.cjs');
const { fixture } = require('../test-support/operations-fixture.cjs');
const UI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');
const Address = require('../../miniprogram/projects/crun/biz/address_biz.js');
const Profile = require('../../miniprogram/projects/crun/biz/profile_biz.js');
const Deadline = require('../../miniprogram/projects/crun/biz/deadline_biz.js');
const setting = require('../../miniprogram/projects/crun/public/project_setting.js');
const root = path.resolve(__dirname, '../..');
const event = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } });
const copy = value => JSON.parse(JSON.stringify(value));

function mailController(f) {
 class Base {
  constructor(params, userId) { this.params = params; this._userId = userId; }
  validateData(schema) { return require('../../cloudfunctions/mcloud/framework/validate/data_check.js').check(copy(this.params), schema); }
  AppError(message) { throw Error(message); }
 }
 return runMiniProgram(path.join(root, 'cloudfunctions/mcloud/project/crun/controller/mail_controller.js'), {
  require(name) {
   if (name.endsWith('base_project_controller.js')) return Base;
   if (name.endsWith('mail_service.js')) return f.load('mail_service.js');
   if (name.endsWith('order_rules.js')) return f.load('order_rules.js');
   if (name.endsWith('operation_store.js')) return f.store;
   if (name.endsWith('time_util.js')) return require('../../cloudfunctions/mcloud/framework/utils/time_util.js');
   if (name.endsWith('content_check.js')) return { async checkTextMultiClient() {}, async checkCloudImage(id) { return id; } };
   throw Error('Unexpected controller dependency ' + name);
  }
 });
}

function orderPage(file, Controller, f, actor = 'rider') {
 let page;
 const view = params => new Controller(params, actor).viewMail();
 runMiniProgram(path.join(root, 'miniprogram/projects/crun/pages', file + '.js'), {
  Page: value => { page = value; }, wx: { getStorageSync() {}, removeStorageSync() {} }, console,
  require(name) {
   if (name.includes('mail_ui_biz')) return UI;
   if (name.includes('project_biz')) return { initPage() {} };
   if (name.includes('passport_biz')) return { getUserId: () => actor };
   if (name.includes('cloud_helper')) return { callCloudSumbit: async (_, params) => ({ data: await view(params) }) };
   if (name.includes('operations_biz')) return { get: async (route, params) => route === 'operations/config' ? f.config : view(params) };
   if (name.includes('order_fav_biz')) return { watch: () => ({ refresh() {}, stop() {} }) };
   if (name.includes('order_sync_biz')) return { subscribe: () => () => {} };
   return {};
  }
 });
 page.data = copy(page.data);
 page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback(); };
 return page;
}

async function formHarness(entry = 'mail_add.js', options = {}) {
 const f = options.backend || fixture(), calls = [], errors = [], uploads = [];
 options = { profile: { USER_MOBILE: f.table('user').get('poster').USER_MOBILE, USER_FORMS: [] }, ...options };
 const Controller = options.backend ? mailController(f) : null;
 let definition, component;
 const wx = { setNavigationBarTitle() {}, showLoading() {}, hideLoading() {}, hideKeyboard() {}, showModal(options) { if (options && options.success) options.success({ confirm: true }); }, showToast() {}, stopPullDownRefresh() {}, redirectTo() {}, navigateBack() {} };
 runMiniProgram(path.join(root, 'miniprogram/projects/crun/pages/mail/add', entry), { wx, console,
  Page: value => { definition = value; }, Component: value => { component = value; }, require(name) {
   if (name.includes('mail_ui_biz')) return UI;
   if (name.includes('address_biz')) return Address;
   if (name.includes('profile_biz')) return Profile;
   if (name.includes('deadline_biz')) return Deadline;
   if (name.includes('passport_biz')) return { isLogin: () => !!options.profile, getToken: () => ({ id: 'poster', status: 1, profileComplete: true, phoneVerified: true, sessionToken: 'session' }), loginMustBackWin: async () => true, loginMustCancelWin: async () => true, loginForPublish: async () => true };
   if (name.includes('project_biz')) return { initPage() {} };
   if (name.includes('mail_biz')) return { CHECK_FORM: {}, initFormData: () => ({ fields: setting.MAIL_FIELDS, formCateId: '1', formOrder: 9999 }) };
   if (name.includes('/validate.js')) return { check: data => ({ cateId: data.formCateId, end: data.formEnd }) };
   if (name.includes('cloud_helper')) return { callCloudSumbit: async () => ({ data: options.mail }), callCloudData: async () => options.profile };
   if (name.includes('content_check_helper')) return { imgTypeCheck: () => true, imgSizeCheck: () => true };
   if (name.includes('public_biz')) return { removeCacheList() {} };
   if (name.includes('page_helper')) return { fmtURLByPID: url => '/projects/crun' + url, showSuccToast() {} };
   if (name.includes('operations_biz')) return { get: async () => f.config, pendingCommand: () => null, error: error => errors.push(error.message),
    upload: async images => { uploads.push(copy(images)); return images.map(image => image.startsWith('cloud://') ? image : 'cloud://fixture/private-evidence/poster/' + image); },
    uploadVideo: async paths => (paths || []).map(() => 'cloud://fixture/private-evidence/poster/proof.mp4'),
    command: async (route, params) => { calls.push({ route, params: copy(params) }); return Controller ? new Controller({ ...params, requestId: f.req('client-' + route.replace('/', '-') + '-' + calls.length) }, 'poster')[route === 'mail/edit' ? 'editMail' : 'insertMail']() : { _id: 'saved' }; }
   };
   return {};
  }
 });
 if (component) definition = { data: component.data, ...component.methods };
 const page = { ...definition, data: { ...copy(definition.data), service: options.service || 'take' }, triggerEvent() {}, setData(patch, callback) {
  for (const [key, value] of Object.entries(patch)) {
   const parts = key.split('.'); let target = this.data;
   for (const part of parts.slice(0, -1)) target = target[part] ||= {};
   target[parts.at(-1)] = value;
  }
  if (callback) callback();
 }, selectComponent() { return { data: { forms: this.data.formForms || [] }, getForms: () => this.data.formForms, setOneFormVal() {}, reload() {} }; } };
 if (component) { component.lifetimes.attached.call(page); await new Promise(resolve => setImmediate(resolve)); }
 else await page.onLoad(options.mail ? { id: options.mail._id } : { service: options.service });
 assert.equal(page.data.isLoad, true);
 // Parcel counts now start at 0; new-order pages add one small parcel like a user tapping "+".
 if (!options.mail && !page.data.packageItems.length) page.bindPackageTap({ currentTarget: { dataset: { index: 0, step: 1 } } });
 return { page, calls, errors, uploads, backend: f, Controller, wx, async show() {
  if (component) { component.pageLifetimes.show.call(page); await new Promise(resolve => setImmediate(resolve)); }
  else await page.onShow();
 } };
}

function setPickup(page, index, phase, name) {
 page.bindOpenPackagePickup(event({ id: page.data.packageItems[index].id }));
 page.bindSelectPackagePickup(event({ phase, name }));
 page.bindConfirmPackagePickup();
}

for (const service of ['send', 'buy']) {
 for (const entry of ['mail_add.js', 'mail_add_embedded.js']) {
  test(entry + ': ' + service + ' publishes without pickup credentials, edits and completes delivery', async () => {
   const f = fixture({ projectFields: true });
   const h = await formHarness(entry, { backend: f, service });
   const page = h.page;
   assert.equal(page.data.serviceType, service);
   page.bindOpenPackagePickup(event({ id: page.data.packageItems[0].id }));
   page.bindPackagePickupInput(event({}, service === 'buy' ? '二期超市' : '一期2栋101室门口'));
   page.bindConfirmPackagePickup();
   page.bindPackageItemInput(event({ index: 0, mark: 'price' }, '4.50'));
   for (const [mark, value] of Object.entries({ address2: '三期3栋102室', poster: '小王', tel: '13800000000',
    ...(service === 'buy' ? { goods: '纯牛奶250ml', buyQuantity: '3', goodsBudget: '18.50' } : {}) })) page.bindMailInput(event({ mark }, value));
   await page.bindFormSubmit();
   assert.deepEqual(h.errors, []); assert.equal(h.calls.length, 1);
   const id = page.data.mailId, stored = f.table('mail').get(id);
   assert.equal(stored.MAIL_OBJ.serviceType, service);
   assert.equal(stored.MAIL_CATE_NAME, service === 'buy' ? '商品代买' : '物品代送');
   assert.equal(stored.MAIL_CATE_ID, service === 'buy' ? '3' : '2');
   assert.equal(stored.MAIL_TOTAL_FEE, 450);
   if (service === 'send') {
    assert.equal(stored.MAIL_OBJ.code, '');
    assert.deepEqual(stored.MAIL_OBJ.imgUrls, []);
    assert.ok(!h.calls[0].params.forms.some(field => ['code', 'img'].includes(field.mark)));
   }
   const publicOrder = (await f.service.getMailList('rider', { sortType: 'wait' })).list[0];
   assert.equal(publicOrder.MAIL_OBJ.serviceType, service);
   assert.equal(publicOrder.MAIL_OBJ.tel, undefined);
   if (service === 'buy') {
    assert.equal(publicOrder.MAIL_OBJ.goods, '纯牛奶250ml');
    assert.equal(publicOrder.MAIL_OBJ.buyQuantity, 3);
    assert.equal(publicOrder.MAIL_OBJ.goodsBudget, 18.5);
   }
   const mail = await f.service.viewMail('poster', id);
   const edit = await formHarness('mail_add.js', { backend: f, mail });
   assert.equal(edit.page.data.serviceType, service);
   assert.equal(edit.page.data.packageItems[0].pickupPoint, stored.MAIL_OBJ.address1);
   if (service === 'buy') assert.equal(edit.page.data.mailValues.goodsBudget, '18.5');
   edit.page.setData({ formEnd: Deadline.rangeText(Deadline.defaultRange(Date.now(), edit.page.data.expectLead)) });
   edit.page.bindPackageItemInput(event({ index: 0, mark: 'price' }, '5.00'));
   await edit.page.bindFormSubmit(); assert.deepEqual(edit.errors, []);
   assert.equal(f.table('mail').get(id).MAIL_TOTAL_FEE, 500);
   const altered = copy(f.table('mail').get(id).MAIL_FORMS);
   altered.find(item => item.mark === 'serviceType').val = service === 'buy' ? 'send' : 'buy';
   if (service === 'send') altered.push(...Object.entries({goods:'水',buyQuantity:1,goodsBudget:2}).map(([mark,val])=>({mark,val})));
   await assert.rejects(f.service.editMail('poster', { id, forms: altered, requestId: f.req('change-service') }), /服务类型/);
   await f.service.acceptMail('rider', id, { requestId: f.req('accept') });
   const accepted = await f.service.viewMail('rider', id);
   assert.equal(UI.detail(accepted).primaryLabel, service === 'buy' ? '已购齐' : '已取件');
   await f.service.pickupMail('rider', id, { requestId: f.req('pickup'), images: ['cloud://bucket/private-evidence/rider/pickup.png'], ...(service==='buy'?{goodsPaid:'18.50'}:{}) });
   await f.service.deliverMail('rider', id, { requestId: f.req('deliver'), note: '物品已交付', images: ['cloud://fixture/proof.png'] });
   if (service==='buy') {
    assert.equal(f.table('mail').get(id).MAIL_GOODS_PURCHASE.amount,1850);
    await assert.rejects(f.service.finishMail('poster',id,{requestId:f.req('confirm-early')}),/商品款/);
    await assert.rejects(f.service.confirmGoodsPayment('poster',id,{requestId:f.req('wrong-confirm')}),/仅接单骑手/);
    f.table('mail').get(id).MAIL_DELIVERED_TIME=Date.now()-9*3600000;
    await new (f.load('maintenance_service.js'))()._sweep(id,'auto_confirm');
    assert.equal(f.table('mail').get(id).MAIL_STATUS,2);
    await f.service.confirmGoodsPayment('rider',id,{requestId:f.req('goods-confirm')});
   }
   await f.service.finishMail('poster', id, { requestId: f.req('confirm') });
   assert.equal(f.table('mail').get(id).MAIL_STATUS, 9);
   page.resetAfterPublish();
   assert.equal(page.data.serviceType, service);
   // 代取/代送默认 0 件（用户点选件数才发单），代买固定 1 件。
   assert.equal(page.data.packageItems.length, service === 'buy' ? 1 : 0);
   assert.equal(page.data.totalCount, service === 'buy' ? 1 : 0);
   assert.ok(!page.data.mailValues.goods); assert.ok(!page.data.mailValues.goodsBudget);
  });
 }
}

test('buy form rejects missing goods, invalid quantities and budgets before submission', async () => {
 const { page, calls, errors } = await formHarness('mail_add_embedded.js', { service: 'buy' });
 page.bindPackageItemInput(event({ index: 0, mark: 'pickupPoint' }, '就近购买'));
 for (const patch of [{}, { goods:'牛奶',buyQuantity:'1.5',goodsBudget:'10' }, { goods:'牛奶',buyQuantity:'1',goodsBudget:'0' }]) {
  for (const [mark,value] of Object.entries(patch)) page.bindMailInput(event({mark},value));
  await page.bindFormSubmit();
  assert.equal(page.data.guideField, !page.data.mailValues.goods ? 'goods' : page.data.mailValues.buyQuantity === '1.5' ? 'buyQuantity' : 'goodsBudget');
 }
 assert.equal(errors.length, 0); assert.equal(calls.length, 0);
});

test('order validation locates missing contacts and preserves the entire draft without upload or payment', async () => {
 const {page,calls,uploads}=await formHarness('mail_add_embedded.js');
 setPickup(page,0,'雅园','中通');page.bindPackageItemInput(event({index:0,mark:'code'},'123-456'));
 await page.bindFormSubmit();assert.equal(page.data.guideField,'address2');
 page.bindMailInput(event({mark:'address2'},'二期1栋101'));assert.equal(page.data.guideField,'');
 await page.bindFormSubmit();assert.equal(page.data.guideField,'poster');
 page.bindMailInput(event({mark:'poster'},'测试同学'));
 page._setFormVal('tel','13800000000');assert.equal(page.data.mailValues.tel,'13800000000');
 assert.equal(page.data.packageItems[0].code,'123-456');assert.equal(page.data.mailValues.address2,'二期1栋101');
 assert.equal(calls.length,0);assert.equal(uploads.length,0);
 page.bindMailInput(event({mark:'tel'},'13900000000'));assert.equal(page.data.mailValues.tel,'13800000000');
});

test('parcel screenshots stop at the server limit of 10 before anything is uploaded', async () => {
 const {page,calls,uploads,wx}=await formHarness('mail_add_embedded.js');
 for(let i=1;i<11;i++)page.bindPackageTap(event({index:0,step:1}));
 assert.equal(page.data.packageItems.length,11);
 const toasts=[];let picks=0;wx.showToast=data=>toasts.push(data.title);
 wx.chooseMedia=options=>{picks++;options.success({tempFiles:[{tempFilePath:'temp/shot-'+picks+'.png',size:1000}]});};
 for(let i=0;i<10;i++)page.bindPackageImageTap(event({index:i}));
 assert.equal(picks,10);assert.equal(page.data.packageItems.filter(item=>item.images&&item.images.length).length,10);
 // 第 11 件不能再选图，提示改填取件码；替换已有截图不受影响。
 page.bindPackageImageTap(event({index:10}));assert.equal(picks,10);assert.match(toasts.at(-1),/最多上传10张截图.*取件码/);
 page._choosePackageImage(3);assert.equal(picks,11);
 // 旧草稿里已有 11 张时，提交前定位到超出的包裹，不上传也不提交。
 const items=page.data.packageItems.map((item,i)=>({...item,pickupPoint:'雅园 · 中通',images:['temp/'+i+'.png'],code:''}));page.setData({packageItems:items});
 page.bindMailInput(event({mark:'address2'},'二期1栋101'));page.bindMailInput(event({mark:'poster'},'测试同学'));page.bindMailInput(event({mark:'tel'},'13800000000'));
 await page.bindFormSubmit();
 assert.equal(page.data.guideField,'parcel-'+items[10].id);assert.match(page.data.guideMessage,/最多上传10张取件截图.*第11件/);
 assert.equal(uploads.length,0);assert.equal(calls.length,0);
});

test('pickup codes are limited to 200 characters on the client and named clearly by the server', async () => {
 const fields=fs.readFileSync(path.join(root,'miniprogram/projects/crun/pages/mail/add/business_order_fields.wxml'),'utf8');
 assert.match(fields,/data-mark="code" bindinput="bindPackageItemInput" placeholder="取件码" maxlength="200" disabled="\{\{submitting\}\}"/);
 const {page,calls,uploads}=await formHarness('mail_add_embedded.js');
 setPickup(page,0,'雅园','中通');page.bindPackageItemInput(event({index:0,mark:'code'},'快递短信'.repeat(51)));
 page.bindMailInput(event({mark:'address2'},'二期1栋101'));page.bindMailInput(event({mark:'poster'},'测试同学'));page.bindMailInput(event({mark:'tel'},'13800000000'));
 await page.bindFormSubmit();
 assert.equal(page.data.guideField,'parcel-'+page.data.packageItems[0].id);assert.match(page.data.guideMessage,/第1件包裹的取件码最多200字/);
 assert.equal(calls.length,0);assert.equal(uploads.length,0);
 const parcel=fs.readFileSync(path.join(root,'cloudfunctions/mcloud/project/crun/service/order_plugins/parcel.js'),'utf8');
 assert.doesNotMatch(parcel,/'code',200/);assert.match(parcel,/件包裹的取件码（最多200字）/);
});

test('the order total including the upstairs fee is checked against the server limit of 10000 before upload', async () => {
 const {page,calls,uploads}=await formHarness('mail_add_embedded.js');
 page.bindPackageTap(event({index:0,step:1}));
 for(const i of [0,1]){page.bindPackageItemInput(event({index:i,mark:'code'},'CODE'+i));}
 setPickup(page,0,'雅园','中通');setPickup(page,1,'雅园','中通');
 page.bindMailInput(event({mark:'address2'},'二期1栋101'));page.bindMailInput(event({mark:'poster'},'测试同学'));page.bindMailInput(event({mark:'tel'},'13800000000'));
 const price=(i,v)=>{page.bindPackageItemInput(event({index:i,mark:'price'},v));page.bindPackagePriceBlur(event({index:i,mark:'price'},v));};
 price(0,'6000');price(1,'6000');
 await page.bindFormSubmit();
 assert.equal(page.data.guideField,'parcel-'+page.data.packageItems[1].id);assert.match(page.data.guideMessage,/合计.*不能超过10000元.*第2件/);
 price(1,'4000');page.setData({upstairs:true,tip:5,tipInput:'5'});
 await page.bindFormSubmit();assert.match(page.data.guideMessage,/加上楼费.*第2件/);
 assert.equal(calls.length,0);assert.equal(uploads.length,0);
});

test('the buy fee completes on blur like per-parcel prices', () => {
 const fields=fs.readFileSync(path.join(root,'miniprogram/projects/crun/pages/mail/add/business_order_fields.wxml'),'utf8');
 assert.match(fields,/placeholder="请填写本单跑腿费" bindinput="bindPackageItemInput" bindblur="bindPackagePriceBlur" data-index="0" data-mark="price"/);
 const rules=fs.readFileSync(path.join(root,'cloudfunctions/mcloud/project/crun/service/order_rules.js'),'utf8');
 assert.doesNotMatch(rules,/订单费用超出范围/);
});

test('editing a different parcel does not hide the first parcel problem', async () => {
 const {page}=await formHarness();page.bindPackageTap(event({index:0,step:1}));
 await page.bindFormSubmit();const field=page.data.guideField;
 page.bindPackageItemInput(event({index:1,mark:'code'},'second'));assert.equal(page.data.guideField,field);
 setPickup(page,0,'雅园','中通');assert.equal(page.data.guideField,'');
});

test('server validates service and buying fields and preserves legacy pickup proof requirements', () => {
 const f = fixture(), rules = f.load('order_rules.js');
 const forms = (extra) => [...f.forms().filter(item => item.mark !== 'code'), ...Object.entries(extra).map(([mark,val])=>({mark,val}))];
 for (const serviceType of ['bogus','',{},'__proto__']) assert.throws(() => rules.validateForms(forms({serviceType}),f.config,Date.now()), /服务类型/);
 assert.throws(() => rules.validateForms(forms({}),f.config,Date.now()), /取件码/);
 for (const extra of [{goods:''},{buyQuantity:0},{buyQuantity:1.5},{buyQuantity:100},{goodsBudget:0},{goodsBudget:'1.001'},{goodsBudget:10001}]) {
  assert.throws(() => rules.validateForms(forms({serviceType:'buy',goods:'牛奶',buyQuantity:1,goodsBudget:10,...extra}),f.config,Date.now()));
 }
 assert.equal(rules.validateForms(forms({serviceType:'send'}),f.config,Date.now()).obj.serviceType, 'send');
});

for (const entry of ['mail_add.js', 'mail_add_embedded.js']) {
 test(entry + ': the typed delivery address survives profile refresh and reaches the order unchanged', async () => {
  const f = fixture({ projectFields: true }), profile = { USER_NAME: '小王', USER_MOBILE: '13800000000', USER_FORMS: [
   { mark: 'campus', val: '育才校区' }, { mark: 'address2', val: '47' }
  ] };
  const { page, errors, Controller, show } = await formHarness(entry, { backend: f, profile });
  page.bindCampusChange(event({}, f.config.campuses.indexOf('雁山校区')));
  for (const value of ['四期 64', '']) {
   const refresh = page._loadProfileDefaults();
   page.bindMailInput(event({ mark: 'address2' }, value));
   await refresh;
   await show();
   await page.bindRetryLoad();
   assert.equal(page.data.mailValues.address2, value, 'a delayed default or page return must not overwrite manual input, including a cleared address');
   assert.equal(page.data.campus, '雁山校区');
  }
  page.bindMailInput(event({ mark: 'address2' }, '四期 64'));
  setPickup(page, 0, '雅园', '中通');
  page.bindPackageItemInput(event({ index: 0, mark: 'code' }, 'ADDRESS-CODE'));
  await page.bindFormSubmit();
  assert.deepEqual(errors, []);
  const id = page.data.mailId, stored = f.table('mail').get(id);
  assert.equal(stored.MAIL_OBJ.address2, '四期 64');
  assert.equal(stored.MAIL_FORMS.find(item => item.mark === 'address2').val, '四期 64');
  const list = orderPage('order/index/order_index', Controller, f);
  await list.onLoad({}); list.onShow();
  list.bindCommListCmpt({ detail: { dataList: await new Controller({ sortType: 'wait' }, 'rider').getMailList() } });
  assert.equal(list.data.dataList.list[0].deliveryAddress, '雁山校区 · 四期');
  const detail = orderPage('mail/detail/mail_detail', Controller, f);
  await detail.onLoad({ id });
  assert.equal(detail.data.detailUI.deliveryAddress, '雁山校区 · 四期');
  const ownDetail = orderPage('mail/my_detail/mail_my_detail', Controller, f, 'poster');
  ownDetail.onLoad({ id }); await ownDetail.onShow();
  assert.equal(ownDetail.data.detailUI.deliveryAddress, '雁山校区 · 四期 64');
  list.onHide(); detail.onHide(); ownDetail.onHide();
 });

 test(entry + ': the full selected delivery address reaches the server even if the hidden form is stale', async () => {
  for (const phase of Address.PHASES) {
   const f = fixture(), detail = '3栋201室（东侧楼梯入口）', expected = phase + ' ' + detail;
   const profile = { USER_NAME: '小王', USER_MOBILE: '13800000000', USER_FORMS: [
    { mark: 'campus', val: f.config.campuses[0] },
    { mark: 'addresses', val: [{ label: '一期', detail: '1栋101室', isDefault: true }, { label: phase, detail }] }
   ] };
   const { page, calls, errors } = await formHarness(entry, { backend: f, profile });
   assert.equal(page.data.mailValues.address2, '一期 1栋101室');
   page.bindChooseProfileAddress(); page.bindSelectProfileAddress(event({ index: 1 })); page.bindConfirmProfilePicker();
   assert.equal(page.data.mailValues.address2, expected);
   setPickup(page, 0, '雅园', '中通');
   page.bindPackageItemInput(event({ index: 0, mark: 'code' }, 'ADDRESS-CODE'));
   const hiddenForms = copy(page.data.formForms);
   hiddenForms.find(item => item.mark === 'address2').val = detail;
   let checkedAddress;
   page.selectComponent = () => ({
    setOneFormVal(mark, val) { hiddenForms.find(item => item.mark === mark).val = val; },
    getForms() { checkedAddress = hiddenForms.find(item => item.mark === 'address2').val; return hiddenForms; }
   });
   await page.bindFormSubmit();
   assert.deepEqual(errors, []); assert.equal(calls.length, 1);
   assert.equal(checkedAddress, expected);
   const id = page.data.mailId, stored = f.table('mail').get(id);
   assert.equal(stored.MAIL_OBJ.address2, expected);
   assert.equal(stored.MAIL_OBJ.addressPhase, phase);
   assert.equal(stored.MAIL_FORMS.find(item => item.mark === 'address2').val, expected);
   assert.equal(stored.MAIL_FORMS.find(item => item.mark === 'addressPhase').val, phase);
   assert.equal((await f.service.viewMail('rider', id)).MAIL_OBJ.address2, phase + ' 3栋');
   assert.equal((await f.service.getMailList('rider', { sortType: 'wait' })).list[0].MAIL_OBJ.address2, phase + ' 3栋');
   await f.service.acceptMail('rider', id, { requestId: f.req('address-accept') });
   assert.equal((await f.service.viewMail('rider', id)).MAIL_OBJ.address2, expected);
   assert.equal((await f.service.getMailList('rider', { sortType: 'my_accept' })).list[0].MAIL_OBJ.address2, expected);
  }
 });

 test(entry + ': submission keeps the selected phase when the form component returns only the detail', async () => {
  const f = fixture(), detail = '3栋201室', profile = { USER_NAME: '小王', USER_MOBILE: '13800000000', USER_FORMS: [
   { mark: 'campus', val: f.config.campuses[0] },
   { mark: 'addresses', val: [{ label: '雅园', detail, isDefault: true }, { label: '知园', detail }] }
  ] };
  const { page, calls, errors } = await formHarness(entry, { backend: f, profile });
  page.bindChooseProfileAddress(); page.bindSelectProfileAddress(event({ index: 1 })); page.bindConfirmProfilePicker();
  setPickup(page, 0, '雅园', '中通');
  page.bindPackageItemInput(event({ index: 0, mark: 'code' }, 'ADDRESS-CODE'));
  const staleForms = copy(page.data.formForms);
  staleForms.find(item => item.mark === 'address2').val = detail;
  page.selectComponent = () => ({ setOneFormVal() {}, getForms: () => staleForms });
  await page.bindFormSubmit();
  assert.deepEqual(errors, []); assert.equal(calls.length, 1);
  assert.equal(calls[0].params.forms.find(item => item.mark === 'address2').val, '知园 ' + detail);
  assert.equal(calls[0].params.forms.find(item => item.mark === 'addressPhase').val, '知园');
  assert.equal(UI.detail(await f.service.viewMail('rider', page.data.mailId)).deliveryAddress, f.config.campuses[0] + ' · 知园 3栋');
 });
}

for (const entry of ['mail_add.js', 'mail_add_embedded.js']) {
 test(entry + ': each parcel selects its own pickup point and cancellation preserves the saved choice', async () => {
  const { page } = await formHarness(entry);
  page.bindPackageTap(event({ index: 0, step: 1 }));
  page.bindPackageItemInput(event({ index: 0, mark: 'code' }, 'FIRST-CODE'));
  page.bindPackageItemInput(event({ index: 1, mark: 'code' }, 'SECOND-CODE'));
  setPickup(page, 0, '雅园', '中通'); setPickup(page, 1, '知园', '邮政');
  assert.deepEqual(Array.from(page.data.packageItems, item => [item.code, item.pickupPoint]), [['FIRST-CODE', '雅园 · 中通'], ['SECOND-CODE', '知园 · 邮政']]);
  page.bindOpenPackagePickup(event({ id: page.data.packageItems[0].id }));
  assert.equal(page.data.packagePickupDraft, '雅园 · 中通');
  page.bindSelectPackagePickup(event({ phase: '知园', name: '京东' })); page.bindClosePackagePickup();
  assert.equal(page.data.packageItems[0].pickupPoint, '雅园 · 中通');
  page.bindOpenPackagePickup(event({ id: page.data.packageItems[1].id }));
  page.bindPackagePickupInput(event({}, '  校门口临时取件柜  ')); page.bindConfirmPackagePickup();
  assert.equal(page.data.packageItems[1].pickupPoint, '校门口临时取件柜');
  assert.equal(page.data.mailValues.address1, undefined);
  assert.ok(!page.data.formForms.some(field => field.mark === 'address1'));
  assert.ok(!page.data.fields.some(field => field.mark === 'address1'));
 });
}

test('adding, removing and refreshing parcels keeps the picker attached to the same parcel', async () => {
 const { page } = await formHarness();
 page.bindPackageTap(event({ index: 1, step: 1 }));
 const mediumId = page.data.packageItems[1].id;
 page.bindPackageItemInput(event({ index: 1, mark: 'code' }, 'MEDIUM-CODE'));
 page.bindPackageItemInput(event({ index: 1, mark: 'price' }, '4.25'));
 page.bindOpenPackagePickup(event({ id: mediumId }));
 page.bindSelectPackagePickup(event({ phase: '知园', name: '京东' }));
 page.bindPackageTap(event({ index: 0, step: 1 }));
 assert.equal(page.data.packagePickupNumber, 3);
 page.bindConfirmPackagePickup();
 const medium = page.data.packageItems.find(item => item.id === mediumId);
 assert.equal(medium.pickupPoint, '知园 · 京东'); assert.equal(medium.code, 'MEDIUM-CODE'); assert.equal(medium.price, '4.25');
 const removedId = page.data.packageItems[1].id;
 page.bindPackageTap(event({ index: 0, step: -1 })); page.bindPackageTap(event({ index: 0, step: 1 }));
 assert.notEqual(page.data.packageItems[1].id, removedId); assert.equal(page.data.packageItems[1].pickupPoint, '');
 await page.bindRetryLoad();
 assert.equal(page.data.packageItems.find(item => item.id === mediumId).pickupPoint, '知园 · 京东');
 assert.equal(page.data.totalFee, (2 * page.data.config.smallPrice + 4.25).toFixed(2));
 page.bindOpenPackagePickup(event({ id: mediumId })); page.bindPackageTap(event({ index: 1, step: -1 }));
 assert.equal(page.data.packagePickupVisible, false);
});

test('editing restores every stored parcel even when database records have no client ids', async () => {
 const packages = [{ type: 'small', price: 2.25, code: 'A', pickupPoint: '雅园 · 中通', images: [] }, { type: 'small', price: 3.5, code: 'B', pickupPoint: '知园 · 邮政', images: [] }];
 const mail = { _id: 'existing', mypost: true, MAIL_STATUS: 0, MAIL_OBJ: { small: 2, price: 5.75, packages }, MAIL_FORMS: [] };
 const { page } = await formHarness('mail_add.js', { mail });
 assert.deepEqual(Array.from(page.data.packageItems, item => [item.code, item.pickupPoint, item.price]), packages.map(item => [item.code, item.pickupPoint, item.price]));
 assert.equal(new Set(page.data.packageItems.map(item => item.id)).size, 2);
 await page.bindRetryLoad(); assert.equal(page.data.packageItems[1].code, 'B');
 const legacy = { ...mail, MAIL_OBJ: { ...mail.MAIL_OBJ, address1: '旧快递点', packages: packages.map(({ pickupPoint, ...item }) => item) } };
 const old = await formHarness('mail_add.js', { mail: legacy });
 assert.ok(old.page.data.packageItems.every(item => item.pickupPoint === '旧快递点'));
 setPickup(old.page, 1, '知园', '邮政');
 assert.equal(old.page.data.packageItems[0].pickupPoint, '旧快递点');
});

test('publishing requires each pickup point before any upload and resets the next draft', async () => {
 const { page, calls, uploads, errors } = await formHarness('mail_add_embedded.js');
 page.bindPackageTap(event({ index: 0, step: 1 })); setPickup(page, 0, '雅园', '中通');
 page.bindPackageItemInput(event({index:0,mark:'code'},'123'));
 await page.bindFormSubmit();
 assert.match(page.data.guideMessage, /第2件包裹的取件点/); assert.equal(page.data.guideField,'parcel-'+page.data.packageItems[1].id); assert.equal(calls.length, 0); assert.equal(uploads.length, 0);
 setPickup(page, 1, '知园', '邮政');
 page.bindOpenPackagePickup(event({ id: page.data.packageItems[0].id }));
 page.bindPackagePickupInput(event({}, '   ')); page.bindConfirmPackagePickup();
 assert.match(page.data.packagePickupError, /取件点/); assert.equal(page.data.packageItems[0].pickupPoint, '雅园 · 中通');
 page.resetAfterPublish();
 assert.equal(page.data.packageItems.length, 0); assert.equal(page.data.packagePickupVisible, false);
 page.bindPackageTap(event({ index: 0, step: 1 }));
 assert.equal(page.data.packageItems.length, 1); assert.equal(page.data.packageItems[0].pickupPoint, '');
});

test('home submission exposes coarse pickup locations but keeps complete addresses and credentials private until acceptance', async () => {
 const f = fixture(), { page, calls, errors } = await formHarness('mail_add_embedded.js', { backend: f });
 page.bindPackageTap(event({ index: 0, step: 1 }));
 setPickup(page, 0, '雅园', '中通'); setPickup(page, 1, '知园', '邮政');
 page.bindPackageItemInput(event({ index: 0, mark: 'code' }, 'PAIR-CODE'));
 page.data.packageItems[1].images = ['parcel.png'];
 for (const [mark, value] of Object.entries({ address2: '一期1栋101', poster: '小王', tel: '13800000000' })) page.bindMailInput(event({ mark }, value));
 await page.bindFormSubmit(); assert.deepEqual(errors, []); assert.equal(calls.length, 1);
 assert.ok(!calls[0].params.forms.some(field => ['address1', 'code', 'img'].includes(field.mark)));
 const stored = f.table('mail').get(page.data.mailId);
 assert.deepEqual(stored.MAIL_OBJ.packages.map(item => [item.code, item.pickupPoint]), [['PAIR-CODE', '雅园 · 中通'], ['', '知园 · 邮政']]);
 assert.equal(stored.MAIL_OBJ.address1, '雅园 · 中通；知园 · 邮政');
 const publicDetail = await f.service.viewMail('rider', stored._id);
 const publicList = await f.service.getMailList('rider', { sortType: 'wait' });
 assert.equal(publicList.list.length, 1);
 for (const order of [publicDetail, publicList.list[0]]) {
  assert.equal(order.MAIL_OBJ.address1, '雅园；知园');
  assert.equal(order.MAIL_OBJ.address2, '一期 1栋');
  for (const sensitive of ['pickupPoint', 'PAIR-CODE', '小王', '13800000000', 'cloud://', 'https://signed.invalid/']) assert.ok(!JSON.stringify(order).includes(sensitive), sensitive);
 }
 await f.service.acceptMail('rider', stored._id, { requestId: f.req('accept') });
 const accepted = await f.service.viewMail('rider', stored._id), ui = UI.detail(accepted);
 assert.equal(ui.pickupItems.length, 2); assert.equal(ui.pickupItems[0].code, 'PAIR-CODE');
 assert.equal(ui.pickupItems[1].pickupPoint, '知园 · 邮政'); assert.equal(ui.pickupItems[0].images.length, 0);
 assert.ok(ui.pickupItems[1].images[0].startsWith('https://signed.invalid/')); assert.equal(ui.history.length, 0);
 assert.equal(UI.detail({ ...accepted, myaccept: false, mypost: false }).pickupItems.length, 0);
});

test('server validates every modern parcel point without trusting an order-wide fallback', () => {
 const f = fixture(), rules = f.load('order_rules.js');
 const forms = () => [...f.forms().filter(item => item.mark !== 'address1'), { mark: 'packages', val: [{ type: 'small', price: 1.5, code: 'ONE', images: [], pickupPoint: '雅园 · 中通' }] }];
 assert.equal(rules.validateForms(forms(), f.config, Date.now()).obj.packages[0].pickupPoint, '雅园 · 中通');
 for (const value of ['', '   ', null, 123, {}, 'x'.repeat(101)]) {
  const input = forms(); input.at(-1).val[0].pickupPoint = value; input.push({ mark: 'address1', val: '不能替代本件取件点' });
  assert.throws(() => rules.validateForms(input, f.config, Date.now()), /取件点/);
 }
 const legacy = f.forms(); legacy.push({ mark: 'packages', val: [{ type: 'small', price: 1.5, code: 'OLD', images: [] }] });
 assert.equal(rules.validateForms(legacy, f.config, Date.now()).obj.packages[0].pickupPoint, '菜鸟一期');
});

test('legacy invalid media and empty parcel entries cannot move a photo to another parcel', async () => {
 const f = fixture(), media = f.load('private_media_service.js');
 const order = { mypost: true, MAIL_FORMS: [], MAIL_OBJ: { imgUrls: ['legacy-invalid-url'], packages: [null,
  { type: 'small', pickupPoint: '雅园 · 中通', images: ['cloud://fixture/first.png'] },
  { type: 'small', pickupPoint: '知园 · 邮政', images: ['cloud://fixture/second.png'] }
 ] } };
 const ui = UI.detail(await media.order(order));
 assert.equal(ui.pickupItems.length, 2);
 assert.ok(ui.pickupItems[0].images[0].endsWith('first.png')); assert.ok(ui.pickupItems[1].images[0].endsWith('second.png'));
 assert.equal(ui.pickupItems[0].pickupPoint, '雅园 · 中通'); assert.equal(ui.pickupItems[1].pickupPoint, '知园 · 邮政');
});

test('both form entries use one implementation and no longer bind the old pickup controls', () => {
 const folder = path.join(root, 'miniprogram/projects/crun/pages/mail/add');
 assert.match(fs.readFileSync(path.join(folder, 'mail_add.js'), 'utf8'), /Page\(require\('\.\/mail_add_logic\.js'\)\)/);
 assert.match(fs.readFileSync(path.join(folder, 'mail_add_embedded.wxml'), 'utf8'), /include src="\.\/mail_add\.wxml"/);
 const template = fs.readFileSync(path.join(folder, 'mail_add.wxml'), 'utf8');
 assert.ok(!/从哪里取|mailValues\.address1|bindOpenPickStation|bindSelectPickStation|data-mark="address1"/.test(template));
 assert.ok(template.includes('送到哪里'));
});
