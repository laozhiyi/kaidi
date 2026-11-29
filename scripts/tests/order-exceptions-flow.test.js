'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('../test-support/operations-fixture.cjs');
const Address = require('../../miniprogram/projects/crun/biz/address_biz.js');
const UI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');

const stations = [
  { name: '雅园', list: ['中通', '圆通', '申通', '韵达', '顺丰'] },
  { name: '知园', list: ['邮政', '极兔', '京东'] }
];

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
  }), /已有待骑手确认的跨驿站改址申请/);

  await assert.rejects(f.service.pickupMail('rider', id1, { requestId: f.req('pick-blocked'), images: ['cloud://p'] }), /跨驿站改址申请/);

  const agreed = await f.service.respondModify('rider', id1, { requestId: f.req('agree-1'), decision: 'agree' });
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
  const rejected = await f.service.respondModify('rider', id2, { requestId: f.req('reject-2'), decision: 'reject' });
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
  await f.service.cancelMail('rider2', id, { requestId: f.req('can-rider'), note: '面单姓名手机号不符且联系不上' });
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
    tel: '13912345678',
    desc: '到了打新电话'
  });
  assert.equal(res.mode, 'applied');
  const updated = f.table('mail').get(id);
  assert.equal(updated.MAIL_STATUS, 4);
  assert.equal(updated.MAIL_OBJ.address2, '二期8号宿舍楼101');
  assert.equal(updated.MAIL_OBJ.tel, '13912345678');
  assert.equal(updated.MAIL_OBJ.code, '新取件码888');
  const ui = UI.detail({ ...updated, mypost: true });
  assert.equal(ui.canModifyInfo, true);
  assert.equal(ui.canRelease, false);
  assert.equal(ui.canCancel, false);
});
