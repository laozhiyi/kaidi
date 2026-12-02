'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('../test-support/operations-fixture.cjs');
const Address = require('../../miniprogram/projects/crun/biz/address_biz.js');
const UI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');
const Deadline = require('../../miniprogram/projects/crun/biz/deadline_biz.js');

test('管理员介入的异常仍对订单参与人可见，由管理员处理后恢复履约', async () => {
 const f = fixture(), id = await f.publish();
 await f.service.acceptMail('rider', id, { requestId: f.req('admin-hold-accept') });
 await f.service.holdMail('admin', id, { requestId: f.req('admin-hold'), note: '后台核对取件信息' });
 for (const userId of ['poster', 'rider']) {
  const detail = await f.service.viewMail(userId, id);
  assert.equal(detail.MAIL_STATUS, 3);
  assert.equal(detail.MAIL_EXCEPTION.reason, '管理员介入');
  assert.equal(detail.MAIL_EXCEPTION.note, '后台核对取件信息');
  assert.equal(UI.detail(detail).canResolveException, false);
 }
 await f.service.resolveMail('admin', id, { requestId: f.req('admin-resume'), resolution: 'resume', note: '取件信息已核对' });
 const resumed = await f.service.viewMail('poster', id);
 assert.equal(resumed.MAIL_STATUS, 1);
 assert.equal(resumed.MAIL_EXCEPTION.resolution, 'resume');
});

for (const picked of [false,true]) test('accepted order updates requirements and delivery deadline without changing funds: picked=' + picked,async()=>{
 const f=fixture(),id=(await f.service.insertMail('poster',{forms:parcelForms(),requestId:f.req('pub-requirements')}))._id;
 await f.service.acceptMail('rider',id,{requestId:f.req('accept-requirements')});
 if(picked)await f.service.pickupMail('rider',id,{requestId:f.req('pickup-requirements'),images:['cloud://pickup']});
 const before=structuredClone(f.table('mail').get(id)),start=Date.now()+3600000,end=start+3600000;
 f.table('mail').get(id).MAIL_OVERDUE_DELIVERY={reason:'historical'};
 const formEnd=Deadline.format(start)+' ~ '+Deadline.format(end),input={requestId:f.req('modify-requirements'),riderGender:'any',upstairs:true,formEnd};
 if (picked) {
  await assert.rejects(f.service.modifyMail('poster',id,input),/取件后不可修改/);
  delete input.formEnd;
 }
 const result=await f.service.modifyMail('poster',id,input);
 if (!picked) {
  assert.equal(result.mode,'pending_rider');
  assert.equal(f.table('mail').get(id).MAIL_EXPECT_TIME,before.MAIL_EXPECT_TIME);
  await assert.rejects(f.service.pickupMail('rider',id,{requestId:f.req('time-pick-block'),images:['cloud://p']}),/待确认/);
  await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,decision:'agree',requestId:f.req('time-agree')});
 }
 const after=f.table('mail').get(id);
 assert.equal(after.MAIL_STATUS,picked?4:1);assert.equal(after.MAIL_ACCEPT_USER_ID,'rider');
 assert.equal(after.MAIL_OBJ.riderGender,'any');assert.equal(after.MAIL_OBJ.upstairs,true);
 if (!picked) {assert.equal(after.MAIL_EXPECT_TIME,Deadline.parse(Deadline.format(end)));assert.equal(after.MAIL_DUE_TIME,after.MAIL_EXPECT_TIME);}
 else {assert.equal(after.MAIL_EXPECT_TIME,before.MAIL_EXPECT_TIME);assert.equal(after.MAIL_DUE_TIME,before.MAIL_DUE_TIME);}
 assert.equal(after.MAIL_TOTAL_FEE,before.MAIL_TOTAL_FEE);assert.equal(after.MAIL_OBJ.price,before.MAIL_OBJ.price);
 assert.equal(after.MAIL_END_TIME,before.MAIL_END_TIME);assert.deepEqual(after.MAIL_OVERDUE_DELIVERY,{reason:'historical'});
 for(const mark of (picked ? ['riderGender','upstairs'] : ['riderGender','upstairs','formEnd']))assert.ok(after.MAIL_FORMS.some(x=>x.mark===mark));
 const notices=[...f.table('notification').values()].filter(x=>x.userId==='rider'&&x.action===(picked?'modify':'modify_propose'));
 assert.match(notices.at(-1).content,/送上楼|期望送达/);
 await f.service.modifyMail('poster',id,input);
 assert.equal([...f.table('notification').values()].filter(x=>x.userId==='rider'&&x.action===(picked?'modify':'modify_propose')).length,notices.length);
 for(const gender of ['male','female'])await assert.rejects(f.service.modifyMail('poster',id,{requestId:f.req('wrong-gender-'+gender),riderGender:gender}),/接单后不可修改/);
 await assert.rejects(f.service.modifyMail('other',id,{requestId:f.req('wrong-person'),upstairs:false}),/无权限|仅发布者/);
 await assert.rejects(f.service.modifyMail('poster',id,{requestId:f.req('wrong-bool'),upstairs:'false'}),/有效选项/);
 await assert.rejects(f.service.modifyMail('poster',id,{requestId:f.req('past-time'),formEnd:'2020-01-01 12:00 ~ 2020-01-01 13:00'}),/取件后不可修改|未来7天/);
});

test('a cross-station request keeps its new delivery deadline pending until the rider responds',async()=>{
 const f=fixture();f.config.locations={...f.config.locations,pickupStations:stations};
 const id=(await f.service.insertMail('poster',{forms:parcelForms(),requestId:f.req('pub-time-pending')}))._id;
 await f.service.acceptMail('rider',id,{requestId:f.req('accept-time-pending')});
 const oldDue=f.table('mail').get(id).MAIL_DUE_TIME,end=Date.now()+3*3600000;
 await f.service.modifyMail('poster',id,{requestId:f.req('propose-time'),address1:'知园 · 京东',packages:[{pickupPoint:'知园 · 京东',code:'11-2-304',images:[]}],formEnd:Deadline.format(end-3600000)+' ~ '+Deadline.format(end)});
 assert.equal(f.table('mail').get(id).MAIL_DUE_TIME,oldDue);
 await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('agree-time'),decision:'agree'});
 assert.equal(f.table('mail').get(id).MAIL_DUE_TIME,Deadline.parse(Deadline.format(end)));
});

const stations = [
  { name: '雅园', list: ['中通', '圆通', '申通', '韵达', '顺丰'] },
  { name: '知园', list: ['邮政', '极兔', '京东'] }
];

for(const paidTip of [0,2])test('paid unaccepted orders can toggle upstairs without changing their paid fee: tip='+paidTip,async()=>{
 const f=fixture(),id=(await f.service.insertMail('poster',{forms:parcelForms({upstairs:paidTip>0,tip:String(paidTip)}),requestId:f.req('pub-stairs')}))._id;
 const row=f.table('mail').get(id);row.MAIL_PAYMENT_MODE='adapay';row.MAIL_PAY_STATUS=1;
 const total=row.MAIL_TOTAL_FEE;
 for(const upstairs of [false,true,false]){
  await f.service.editMail('poster',{id,forms:parcelForms({upstairs,tip:String(paidTip)}),requestId:f.req('edit-stairs-'+String(upstairs)+'-'+f.table('mail').get(id).MAIL_VERSION)});
  const updated=f.table('mail').get(id);
  assert.equal(updated.MAIL_OBJ.upstairs,upstairs);assert.equal(updated.MAIL_TOTAL_FEE,total);assert.equal(updated.MAIL_OBJ.price,total/100);assert.equal(updated.MAIL_OBJ.tip,paidTip);
 }
 await assert.rejects(f.service.editMail('poster',{id,forms:parcelForms({upstairs:true,tip:String(paidTip),packages:[{type:'small',price:9,pickupPoint:'雅园 · 中通',code:'x',images:[]}]}),requestId:f.req('tamper-stairs-price')}),/不能修改费用/);
});

function parcelForms(overrides = {}) {
  const pkg = overrides.packages || [
    { type: 'small', price: 2, pickupPoint: '雅园 · 中通', code: '11-2-304', note: '', images: [] }
  ];
  const base = {
    title: '快递代取', serviceType: 'take', campus: '育才校区',
    address2: '二期3号宿舍楼201', poster: '小张', tel: '13800000000',
    small: pkg.filter(x => x.type === 'small').length,
    medium: pkg.filter(x => x.type === 'medium').length,
    large: pkg.filter(x => x.type === 'large').length,
    packages: pkg, urgent: false, riderGender: 'any', upstairs: false, tip: '0'
  };
  return Object.entries({ ...base, ...overrides }).map(([mark, val]) => ({ mark, val }));
}

test('station matching treats same-station couriers as same station and cross-station or unknown text as cross-station', () => {
  const f = fixture(), rules = f.load('order_rules.js');
  for (const api of [
    { stationOf: rules.stationOf, cross: rules.pickupChangedAcrossStation },
    { stationOf: Address.stationOf, cross: Address.isCrossStationPickup }
  ]) {
    assert.equal(api.stationOf('雅园 · 中通', stations), '雅园');
    assert.equal(api.stationOf('圆通速递', stations), '雅园');
    assert.equal(api.stationOf('知园 · 京东', stations), '知园');
    assert.equal(api.stationOf('校门口超市自提', stations), '');

    assert.equal(api.cross(['雅园 · 中通'], ['雅园 · 圆通'], stations), false);
    assert.equal(api.cross(['雅园 · 中通'], ['雅园 · 中通'], stations), false);
    assert.equal(api.cross(['雅园 · 中通'], ['知园 · 京东'], stations), true);
    assert.equal(api.cross(['雅园 · 中通'], ['校门口自提点'], stations), true);
    assert.equal(api.cross(['校门口A'], ['校门口B'], stations), true);
  }
});

test('pre-acceptance online paid orders allow editing non-fee fields while locking price and package counts, and allow reasonless cancel', async () => {
  const f = fixture();
  const id = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub-online') }))._id;
  const row = f.table('mail').get(id);
  row.MAIL_PAYMENT_MODE = 'adapay';
  row.MAIL_PAY_STATUS = 1;
  row.MAIL_PAY_NO = 'pay-online-1';
  assert.equal(UI.detail({ ...row, mypost: true }).primary, 'edit');

  await f.service.editMail('poster', {
    id,
    forms: parcelForms({
      address2: '二期4号楼502',
      packages: [{ type: 'small', price: 2, pickupPoint: '知园 · 京东', code: '88-9-102', note: '易碎', images: [] }]
    }),
    requestId: f.req('edit-ok')
  });
  const edited = f.table('mail').get(id);
  assert.equal(edited.MAIL_OBJ.address2, '二期4号楼502');
  assert.equal(edited.MAIL_OBJ.code, '88-9-102');
  assert.equal(edited.MAIL_TOTAL_FEE, 200);
  assert.equal(edited.MAIL_PAYMENT_MODE, 'adapay');

  await assert.rejects(f.service.editMail('poster', {
    id,
    forms: parcelForms({ packages: [{ type: 'small', price: 5, pickupPoint: '知园 · 京东', code: '88-9-102', note: '', images: [] }] }),
    requestId: f.req('edit-fee')
  }), /不能修改费用/);

  await assert.rejects(f.service.editMail('poster', {
    id,
    forms: parcelForms({ packages: [
      { type: 'small', price: 1, pickupPoint: '知园 · 京东', code: '1', note: '', images: [] },
      { type: 'small', price: 1, pickupPoint: '知园 · 京东', code: '2', note: '', images: [] }
    ] }),
    requestId: f.req('edit-count')
  }), /不能修改包裹件数/);

  await f.service.cancelMail('poster', id, { requestId: f.req('cancel-pre') });
  assert.equal(f.table('mail').get(id).MAIL_STATUS, 99);
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS, 'pending');
});

test('pre-pickup code and same-station pickup edits apply immediately and notify rider', async () => {
  const f = fixture();
  const id = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub') }))._id;
  await f.service.acceptMail('rider', id, { requestId: f.req('acc') });

  const r1 = await f.service.modifyMail('poster', id, {
    requestId: f.req('mod-code'),
    packages: [{ pickupPoint: '雅园 · 中通', code: '99-1-203', note: '', images: [] }],
    address2: '二期3号宿舍楼201'
  });
  assert.equal(r1.mode, 'applied');
  assert.equal(f.table('mail').get(id).MAIL_OBJ.code, '99-1-203');

  const r2 = await f.service.modifyMail('poster', id, {
    requestId: f.req('mod-same-station'),
    packages: [{ pickupPoint: '雅园 · 顺丰', code: '99-1-203', note: '', images: [] }],
    address2: '二期5号宿舍楼108'
  });
  assert.equal(r2.mode, 'applied');
  assert.equal(f.table('mail').get(id).MAIL_OBJ.address1, '雅园 · 顺丰');
  assert.equal(f.table('mail').get(id).MAIL_OBJ.address2, '二期5号宿舍楼108');

  const riderNotices = [...f.table('notification').values()].filter(n => n.userId === 'rider' && n.action === 'modify');
  assert.equal(riderNotices.length, 2);
  assert.match(riderNotices[1].content, /取件点：雅园 · 中通 → 雅园 · 顺丰/);
});

test('cross-station pickup modification pauses pickup until rider responds; agree continues, reject releases order with new address', async () => {
  const f = fixture();
  const id1 = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub-1') }))._id;
  await f.service.acceptMail('rider', id1, { requestId: f.req('acc-1') });

  const propose = await f.service.modifyMail('poster', id1, {
    requestId: f.req('mod-cross-1'),
    packages: [{ pickupPoint: '知园 · 极兔', code: '11-2-304', note: '', images: [] }]
  });
  assert.equal(propose.mode, 'pending_rider');
  assert.equal(f.table('mail').get(id1).MAIL_OBJ.address1, '雅园 · 中通');
  assert.equal(UI.detail({ ...f.table('mail').get(id1), myaccept: true }).modifyRequest.canRespond, true);
  assert.equal(UI.detail({ ...f.table('mail').get(id1), mypost: true }).canModifyInfo, false);

  await assert.rejects(f.service.modifyMail('poster', id1, {
    requestId: f.req('mod-while-pending'),
    tel: '13900001111'
  }), /已有待骑手确认的订单修改申请/);

  await assert.rejects(f.service.pickupMail('rider', id1, { requestId: f.req('pick-blocked'), images: ['cloud://p'] }), /订单修改申请/);

  const agreed = await f.service.respondModify('rider', id1, {application:f.table('mail').get(id1).MAIL_MODIFY_REQUEST.id, requestId: f.req('agree-1'), decision: 'agree' });
  assert.equal(agreed.mode, 'agreed');
  assert.equal(f.table('mail').get(id1).MAIL_STATUS, 1);
  assert.equal(f.table('mail').get(id1).MAIL_OBJ.address1, '知园 · 极兔');
  await f.service.pickupMail('rider', id1, { requestId: f.req('pick-ok'), images: ['cloud://p'] });
  assert.equal(f.table('mail').get(id1).MAIL_STATUS, 4);

  const id2 = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub-2') }))._id;
  await f.service.acceptMail('rider', id2, { requestId: f.req('acc-2') });
  await f.service.modifyMail('poster', id2, {
    requestId: f.req('mod-cross-2'),
    packages: [{ pickupPoint: '知园 · 邮政', code: '66-6-666', note: '', images: [] }]
  });
  const rejected = await f.service.respondModify('rider', id2, {application:f.table('mail').get(id2).MAIL_MODIFY_REQUEST.id, requestId: f.req('reject-2'), decision: 'reject' });
  assert.equal(rejected.mode, 'released');
  const order2 = f.table('mail').get(id2);
  assert.equal(order2.MAIL_STATUS, 0);
  assert.equal(order2.MAIL_ACCEPT_USER_ID, '');
  assert.equal(order2.MAIL_OBJ.address1, '知园 · 邮政');
  assert.equal(f.table('order_quota').get(f.store.key('crun', 'rider', 'rider')).active.includes(id2), false);

  await f.service.acceptMail('rider2', id2, { requestId: f.req('reaccept-2') });
  assert.equal(f.table('mail').get(id2).MAIL_ACCEPT_USER_ID, 'rider2');
});

test('pre-pickup release and cancel enforce required reasons, release reopens order and notifies counterparty', async () => {
  const f = fixture();
  const id = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub-rel') }))._id;
  await f.service.acceptMail('rider', id, { requestId: f.req('acc-rel') });

  await assert.rejects(f.service.releaseMail('rider', id, { requestId: f.req('rel-empty'), note: '   ' }), /释放理由/);
  await assert.rejects(f.service.cancelMail('poster', id, { requestId: f.req('can-empty'), note: '' }), /取消原因/);

  await f.service.releaseMail('rider', id, { requestId: f.req('rel-rider'), note: '临时有课去不了' });
  const afterRiderRelease = f.table('mail').get(id);
  assert.equal(afterRiderRelease.MAIL_STATUS, 0);
  assert.equal(afterRiderRelease.MAIL_ACCEPT_USER_ID, '');
  assert.equal(f.table('order_quota').get(f.store.key('crun', 'rider', 'rider')).active.length, 0);
  const posterNoticed = [...f.table('notification').values()].find(n => n.userId === 'poster' && n.action === 'release');
  assert.ok(posterNoticed && posterNoticed.content.includes('临时有课去不了'));

  await f.service.acceptMail('rider2', id, { requestId: f.req('acc-rel-2') });
  await f.service.releaseMail('poster', id, { requestId: f.req('rel-poster'), note: '骑手一直不取件' });
  assert.equal(f.table('mail').get(id).MAIL_STATUS, 0);
  const rider2Noticed = [...f.table('notification').values()].find(n => n.userId === 'rider2' && n.action === 'release');
  assert.ok(rider2Noticed && rider2Noticed.content.includes('骑手一直不取件'));

  await f.service.acceptMail('rider2', id, { requestId: f.req('acc-can') });
  await assert.rejects(f.service.cancelMail('rider2', id, { requestId: f.req('can-rider'), note: '面单姓名手机号不符且联系不上' }), /骑手接单后不能取消订单/);
  assert.equal(f.table('mail').get(id).MAIL_STATUS, 1);
  await f.service.cancelMail('poster', id, { requestId: f.req('can-poster'), note: '面单姓名手机号不符且联系不上' });
  assert.equal(f.table('mail').get(id).MAIL_STATUS, 99);
  const posterCancelNotice = [...f.table('notification').values()].find(n => n.userId === 'poster' && n.action === 'cancel');
  assert.ok(posterCancelNotice && posterCancelNotice.content.includes('面单姓名手机号不符且联系不上'));
});

test('in-delivery (after pickup) allows modifying delivery info and code without releasing, and blocks pickupPoint changes, release, and cancel', async () => {
  const f = fixture();
  const id = (await f.service.insertMail('poster', { forms: parcelForms(), requestId: f.req('pub-del') }))._id;
  await f.service.acceptMail('rider', id, { requestId: f.req('acc-del') });
  await f.service.pickupMail('rider', id, { requestId: f.req('pick-del'), images: ['cloud://pickup'] });

  await assert.rejects(f.service.releaseMail('rider', id, { requestId: f.req('rel-after'), note: '不想送了' }), /尚未取件/);
  await assert.rejects(f.service.modifyMail('poster', id, {
    requestId: f.req('mod-station-after'),
    packages: [{ pickupPoint: '知园 · 京东', code: '11-2-304', note: '', images: [] }]
  }), /不能修改取件点/);

  const res = await f.service.modifyMail('poster', id, {
    requestId: f.req('mod-deliver-ok'),
    packages: [{ pickupPoint: '雅园 · 中通', code: '新取件码888', note: '放门卫处', images: [] }],
    address2: '二期8号宿舍楼101',
    tel: '13800000000',
    tel2: '13912345678',
    desc: '到了联系备用电话'
  });
  assert.equal(res.mode, 'applied');
  const updated = f.table('mail').get(id);
  assert.equal(updated.MAIL_STATUS, 4);
  assert.equal(updated.MAIL_OBJ.address2, '二期8号宿舍楼101');
  assert.equal(updated.MAIL_OBJ.tel, '13800000000');
  assert.equal(updated.MAIL_OBJ.tel2, '13912345678');
  assert.equal(updated.MAIL_OBJ.code, '新取件码888');
  const ui = UI.detail({ ...updated, mypost: true });
  assert.equal(ui.canModifyInfo, true);
  assert.equal(ui.canRelease, false);
  assert.equal(ui.canCancel, false);
});

test('订单电话必须为注册手机号，发布、未接单编辑和接单后修改均拒绝其他号码', async () => {
 const f=fixture();
 const wrong=f.forms().map(x=>x.mark==='tel'?{...x,val:'13900000000'}:x);
 await assert.rejects(f.service.insertMail('poster',{forms:wrong,requestId:f.req('phone-publish')}),/注册手机号/);
 const id=await f.publish();
 await assert.rejects(f.service.editMail('poster',{id,forms:wrong,requestId:f.req('phone-edit')}),/注册手机号/);
 await f.service.acceptMail('rider',id,{requestId:f.req('phone-accept')});
 await assert.rejects(f.service.modifyMail('poster',id,{tel:'13900000000',requestId:f.req('phone-modify')}),/注册手机号/);
 await f.service.modifyMail('poster',id,{tel:'13800000000',tel2:'备用微信号',requestId:f.req('phone-correct')});
 const mail=f.table('mail').get(id);
 assert.equal(mail.MAIL_OBJ.tel,'13800000000');
 assert.equal(mail.MAIL_OBJ.tel2,'备用微信号');
 assert.equal(UI.detail({...mail,myaccept:true,mypost:false}).secondaryContact,'备用微信号');
 for(const view of [{...mail,myaccept:false,mypost:false},{...mail,myaccept:false,mypost:true},{...mail,myaccept:true,MAIL_STATUS:9},{...mail,myaccept:true,MAIL_STATUS:2}])assert.equal(UI.detail(view).secondaryContact,'');
});

for (const extend of [false,true]) test('拒绝时间变更时，已过截止则取消退款；用户明确设置新截止才重新接单: extend='+extend,async()=>{
 const f=fixture(),id=await f.publish();
 await f.service.acceptMail('rider',id,{requestId:f.req('reject-time-accept')});
 const row=f.table('mail').get(id);row.MAIL_PAYMENT_MODE='adapay';row.MAIL_PAY_STATUS=1;row.MAIL_END_TIME=Date.now()-60000;
 const start=Date.now()+3600000,end=start+3600000;
 const input={requestId:f.req('reject-time-propose'),formEnd:Deadline.format(start)+' ~ '+Deadline.format(end),...(extend?{releaseEndAt:Deadline.format(start)}:{})};
 await f.service.modifyMail('poster',id,input);
 const pending=f.table('mail').get(id);assert.equal(pending.MAIL_STATUS,1);assert.equal(pending.MAIL_MODIFY_REQUEST.timeChanged,true);
 assert.equal(UI.modifyRequest({...pending,myaccept:true}).newExpect.includes('~'),true);
 const result=await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('reject-time'),decision:'reject'});
 const after=f.table('mail').get(id);
 assert.equal(result.mode,extend?'released':'cancelled');assert.equal(after.MAIL_STATUS,extend?0:99);assert.equal(after.MAIL_ACCEPT_USER_ID,'');
 if(extend){assert.equal(after.MAIL_END_TIME,Deadline.parse(input.releaseEndAt));assert.notEqual(after.MAIL_REFUND_STATUS,'pending');}
 else {assert.equal(after.MAIL_REFUND_STATUS,'pending');assert.equal(UI.modifyRequest({...after,mypost:true}).title,'骑手未同意修改，订单已过期取消');}
 await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('reject-time'),decision:'reject'});
});

test('未变化的送达时间不触发确认，合并时间与跨驿站改址只有一笔申请',async()=>{
 const f=fixture(),id=await f.publish();await f.service.acceptMail('rider',id,{requestId:f.req('combine-accept')});
 const start=Date.now()+3600000,end=start+3600000,formEnd=Deadline.format(start)+' ~ '+Deadline.format(end);
 const result=await f.service.modifyMail('poster',id,{requestId:f.req('combine-propose'),formEnd,address1:'知园 · 京东'});
 assert.equal(result.mode,'pending_rider');const pending=f.table('mail').get(id).MAIL_MODIFY_REQUEST;
 assert.equal(pending.timeChanged,true);assert.equal(pending.acrossStation,true);
 await assert.rejects(f.service.respondModify('other',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('combine-forged'),decision:'agree'}),/无权限|仅接单骑手/);
 await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('combine-agree'),decision:'agree'});
 const current=f.table('mail').get(id),due=current.MAIL_DUE_TIME;
 const same=await f.service.modifyMail('poster',id,{requestId:f.req('same-time'),formEnd,desc:'新配送备注'});
 assert.equal(same.mode,'applied');assert.equal(f.table('mail').get(id).MAIL_DUE_TIME,due);
});

test('待确认的新送达时间已经过期时禁止同意，拒绝后也不能重新展示为可接单',async()=>{
 const f=fixture(),id=await f.publish();await f.service.acceptMail('rider',id,{requestId:f.req('stale-accept')});
 const start=Date.now()+3600000,end=start+3600000;
 await f.service.modifyMail('poster',id,{requestId:f.req('stale-time'),formEnd:Deadline.format(start)+' ~ '+Deadline.format(end)});
 const row=f.table('mail').get(id);row.MAIL_MODIFY_REQUEST.newExpectTime=Date.now()-60000;row.MAIL_MODIFY_REQUEST.timePatch.MAIL_EXPECT_TIME=Date.now()-60000;
 await assert.rejects(f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('stale-agree'),decision:'agree'}),/送达时间已过/);
 assert.equal(f.table('mail').get(id).MAIL_MODIFY_REQUEST.status,'pending');
 const result=await f.service.respondModify('rider',id,{application:f.table('mail').get(id).MAIL_MODIFY_REQUEST.id,requestId:f.req('stale-reject'),decision:'reject'});
 assert.equal(result.mode,'cancelled');assert.equal(f.table('mail').get(id).MAIL_STATUS,99);
});

test('改单答复核对准确且停止后不能补写，已生效的调价在同意时保留', async () => {
 const f=fixture(), id=await f.publish();
 await f.service.acceptMail('rider',id,{requestId:f.req('accept-modify')});
 const start=Date.now()+3600000, end=start+3600000;
 await f.service.modifyMail('poster',id,{requestId:f.req('new-delivery'),formEnd:Deadline.format(start)+' ~ '+Deadline.format(end)});
 const confirm=f.table('mail').get(id).MAIL_MODIFY_REQUEST.id;
 const oldRequest=f.req('stopped-response');
 const recovery=new (f.load('request_recovery_service.js'))(), route='mail/modify_respond';
 assert.equal((await recovery.recover('rider',{route,id,requestId:oldRequest})).state,'cancelled');
 await assert.rejects(f.service.respondModify('rider',id,{requestId:oldRequest,application:confirm,decision:'agree'}),/未保存的提交已停止/);
 await assert.rejects(f.service.respondModify('rider',id,{requestId:f.req('old-application'),application:'older',decision:'agree'}),/申请已变化/);
 await f.service.proposePrice('rider',id,{requestId:f.req('new-price'),price:'4.50',reason:'实际大件'});
 await f.service.respondPrice('poster',id,{requestId:f.req('approve-price'),quote:'1',decision:'agree'});
 const requestId=f.req('live-response');
 await f.service.respondModify('rider',id,{requestId,application:confirm,decision:'agree'});
 assert.equal(f.table('mail').get(id).MAIL_OBJ.price,4.5);
 assert.equal(f.table('mail').get(id).MAIL_TOTAL_FEE,450);
 const confirmed=await recovery.recover('rider',{route,id,requestId});
 assert.equal(confirmed.state,'committed');
 assert.equal(confirmed.result.decision,'agree');
});
