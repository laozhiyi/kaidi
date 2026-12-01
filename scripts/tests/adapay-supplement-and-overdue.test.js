'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const { fixture } = require('../test-support/operations-fixture.cjs');
const MailUI = require('../../miniprogram/projects/crun/biz/mail_ui_biz.js');

const base = path.resolve(__dirname, '../../cloudfunctions/mcloud/project/crun');
const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
const cfg = { appid: 'app_test', prod: false, wxAppid: 'wx0123456789abcdef', privateKey: pair.privateKey, publicKey: pair.publicKey, ready: () => true, notifyUrl: 'https://example.test/adapay/notify', digestKey: 'h'.repeat(32) };

function adapayHarness() {
  const f = fixture();
  const realCfg = f.load('../config/adapay_config.js');
  const ver = f.load('../public/agreement_versions.js').VERSION;
  f.table('payment').set(f.store.scopeKey('adapay-account', realCfg.appid, realCfg.prod, 'rider'), {
    _pid: 'crun', userId: 'rider', status: 'ready', accountId: 'acc_rider', memberId: 'mem_rider',
    consentVersion: ver, authorizationVersion: ver, consentedAt: 1, prod: realCfg.prod, appid: realCfg.appid
  });
  const rows = {
    payment: Object.create(null),
    mail: Object.create(null)
  };
  const syncTables = () => {
    for (const [k, v] of f.table('payment')) rows.payment[k] = v;
    for (const [k, v] of f.table('mail')) rows.mail[k] = v;
  };
  const calls = [];
  const adapayApi = {
    ...(() => {
      const m = { exports: {} };
      vm.runInNewContext(fs.readFileSync(path.join(base, 'service/adapay_api.js'), 'utf8'), {
        module: m, require: n => n === 'crypto' ? crypto : n === '../config/adapay_config.js' ? cfg : {}, console, Buffer, URL, URLSearchParams, Intl
      });
      return m.exports;
    })(),
    request: async (method, urlPath, body) => {
      calls.push({ method, urlPath, body });
      throw new Error('Unhandled AdaPay call: ' + method + ' ' + urlPath);
    }
  };
  const storeWrapper = {
    ...f.store,
    scope: () => ({ schoolId: 'school', campusId: 'campus' }),
    get: (tx, name, id) => f.store.get(tx, name, id),
    set: async (tx, name, id, doc) => {
      await f.store.set(tx, name, id, doc);
      syncTables();
    }
  };
  class Account { async requireReady() { return { memberId: 'runner1', accountId: 'account1' }; } }
  const loadLocal = rel => {
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(base, rel), 'utf8'), {
      module: mod,
      require: n => {
        if (n === './operation_store.js') return storeWrapper;
        if (n === '../config/adapay_config.js') return cfg;
        if (n === './order_rules.js') return f.load('order_rules.js');
        if (n === './adapay_api.js') return adapayApi;
        if (n === '../../../framework/tenancy/tenant_context.js') return { system: fn => fn(), run: (_, fn) => fn() };
        if (n === '../../../framework/cloud/cloud_base.js') return { getCloud: () => ({ getWXContext: () => ({ APPID: cfg.wxAppid, OPENID: 'poster', CLIENTIP: '127.0.0.1' }) }) };
        if (n === '../../../framework/core/app_error.js') return Error;
        if (n === './adapay_account_service.js') return Account;
        if (n === './mail_service.js') return class MailProxy {
          set getProjectId(fn) { this._gp = fn; }
          get getProjectId() { return this._gp || (() => 'crun'); }
          _record(tx, o, actor, action, reqId, note, fp, sfp, msg) {
            return f.service._record(tx, o, actor, action, reqId, note, fp, sfp, msg);
          }
          expireSupplement(...args) { return f.service.expireSupplement(...args); }
          _quota(...args) { return f.service._quota(...args); }
        };
        if (n === './payment_service.js') return class { owned(uid, oid) { return new (f.load('payment_service.js'))().owned(uid, oid); } };
        throw new Error('Unexpected dep ' + n);
      },
      console, Buffer, URL, URLSearchParams, Intl, Date
    });
    return mod.exports;
  };
  const Service = loadLocal('service/adapay_payment_service.js');
  return { f, calls, adapayApi, service: new Service(), syncTables };
}

test('AdaPay price negotiation creates independent supplement payment, displays combined fee, and splits 90:10 separately on completion', async () => {
  const h = adapayHarness(), { f, service, adapayApi, calls } = h;
  const id = await f.publish();
  const primaryNo = f.store.key('adapay', id);
  const mail = f.table('mail').get(id);
  Object.assign(mail, {
    MAIL_PAYMENT_MODE: 'adapay', MAIL_PAY_STATUS: 1, MAIL_PAY_NO: primaryNo, MAIL_TOTAL_FEE: 1000,
    MAIL_OBJ: { ...mail.MAIL_OBJ, price: 10 }, MAIL_EARNINGS_STATUS: 'pending'
  });
  f.table('payment').set(primaryNo, {
    _id: primaryNo, _pid: 'crun', provider: 'adapay', appid: cfg.appid, prod: cfg.prod,
    orderId: id, userId: 'poster', openid: 'poster', amount: 1000, state: 'paid', providerId: 'pay_primary'
  });
  await f.service.acceptMail('rider', id, { requestId: f.req('acc') });

  await assert.rejects(f.service.proposePrice('rider', id, { requestId: f.req('tiny'), price: '10.01', reason: '略重' }), /0.02/);
  await f.service.proposePrice('rider', id, { requestId: f.req('prop'), price: '15.00', reason: '实际是大件' });

  const agreed = await f.service.respondPrice('poster', id, { quote: String(f.table('mail').get(id).MAIL_PRICE_ADJUST.count), requestId: f.req('agree'), decision: 'agree' });
  assert.equal(agreed.requiresPayment, true);
  assert.equal(agreed.delta, 500);
  const supNo = agreed.payNo;
  assert.equal(f.table('mail').get(id).MAIL_PRICE_ADJUST.status, 'awaiting_payment');
  assert.equal(f.table('mail').get(id).MAIL_TOTAL_FEE, 1000, '支付完成前合计金额保持首笔原价');

  await assert.rejects(f.service.pickupMail('rider', id, { requestId: f.req('pick-wait'), images: ['cloud://p'] }), /补差价/);

  // 即使接单截止时间已过，仍允许拉起补差价支付
  f.table('mail').get(id).MAIL_END_TIME = Date.now() - 1000;
  let supSucceeded = false;
  const confirmed = [];
  adapayApi.request = async (method, urlPath, body) => {
    calls.push({ method, urlPath, body });
    if (urlPath === '/v1/payments/list') return { status: 'succeeded', payments: [] };
    if (urlPath === '/v1/payments') {
      assert.equal(body.order_no, supNo);
      assert.equal(body.pay_amt, '5.00');
      assert.equal(body.pay_mode, 'delay');
      assert.equal(Object.hasOwn(body, 'fee_mode'), false);
      supSucceeded = true;
      return { id: 'pay_sup', order_no: supNo, pay_amt: '5.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: 'pending', expend: { pay_info: JSON.stringify({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=sup1', signType: 'RSA', paySign: 's' }) } };
    }
    if (urlPath === '/v1/payments/pay_sup') {
      return { id: 'pay_sup', order_no: supNo, pay_amt: '5.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: supSucceeded ? 'succeeded' : 'pending', expend: { open_id: 'poster' } };
    }
    if (urlPath === '/v1/payments/confirm/list') {
      const match = confirmed.find(x => x.payment_id === body.payment_id && x.order_no === body.order_no);
      return { status: 'succeeded', payment_confirms: match ? [{ id: match.id, order_no: match.order_no }] : [] };
    }
    if (urlPath === '/v1/payments/confirm') {
      const cid = 'conf_' + confirmed.length;
      confirmed.push({ id: cid, ...body });
      return { id: cid, status: 'succeeded' };
    }
    if (urlPath.startsWith('/v1/payments/confirm/conf_')) {
      const cid = urlPath.split('/').pop();
      const item = confirmed.find(x => x.id === cid);
      return { id: cid, order_no: item.order_no, payment_id: item.payment_id, confirm_amt: item.confirm_amt, div_members: item.div_members, status: 'succeeded' };
    }
    throw new Error('Unhandled ' + urlPath);
  };

  const prep = await service.prepareSupplement('poster', id, supNo);
  assert.equal(prep.payment.package, 'prepay_id=sup1');

  const statusRes = await service.supplementStatus('poster', id, supNo);
  assert.equal(statusRes.paid, true);
  assert.equal(statusRes.totalFee, 1500);
  const afterSup = f.table('mail').get(id);
  assert.equal(afterSup.MAIL_BASE_FEE, 1000);
  assert.equal(afterSup.MAIL_TOTAL_FEE, 1500);
  assert.equal(afterSup.MAIL_OBJ.price, 15);
  assert.equal(afterSup.MAIL_PRICE_ADJUST.status, 'agreed');

  const ui = MailUI.detail({ ...afterSup, mypost: true });
  assert.equal(ui.fee, '15.00');
  assert.equal(ui.priceAdjust.supplementPaidText, '5.00');
  assert.equal(ui.commission.net, '13.50');
  const invalidNo = primaryNo + '_S9';
  afterSup.MAIL_SUPPLEMENT_PAYMENTS.push({payNo:invalidNo,amount:101,status:'refunded',refundOnly:true});
  f.table('payment').set(invalidNo,{state:'refunded',refundOnly:true});

  // 完成订单并分别分账（第一遍创建 confirm，第二遍核对终态）
  await f.service.pickupMail('rider', id, { requestId: f.req('pick-ok'), images: ['cloud://p'] });
  await f.service.deliverMail('rider', id, { requestId: f.req('deliv-ok'), note: '送达', images: ['cloud://d'] });
  await f.service.finishMail('poster', id, { requestId: f.req('fin-ok') });

  await service.reconcile(primaryNo);
  await service.reconcile(primaryNo);
  assert.equal(f.table('payment').get(primaryNo).state, 'complete');
  assert.equal(f.table('mail').get(id).MAIL_EARNINGS_STATUS, 'pending', '仅首笔完成分账、补差价未分账前不能标记为 settled');

  await service.reconcile(supNo);
  await service.reconcile(supNo);
  assert.equal(f.table('payment').get(supNo).state, 'complete');
  assert.equal(f.table('mail').get(id).MAIL_EARNINGS_STATUS, 'settled');
  const fees = MailUI.detail({...f.table('mail').get(id),myaccept:true}).feeRows;
  assert.deepEqual(fees.map(row=>[row.label,row.amount,row.earning,row.result]),[
   ['首款','10.00','9.00',''],['补差价','5.00','4.50','已分账'],['无效补差价','1.01','','已原路退款']
  ]);
  assert.equal(confirmed.length, 2);
  assert.deepEqual(confirmed.map(c => ({ amt: c.confirm_amt, rider: c.div_members[0].amount, platform: c.div_members[1].amount })), [
    { amt: '10.00', rider: '9.00', platform: '1.00' },
    { amt: '5.00', rider: '4.50', platform: '0.50' }
  ]);
});

test('AdaPay order cancellation refunds primary and paid supplement separately, and closes unpaid supplement', async () => {
  const h = adapayHarness(), { f, service, adapayApi } = h;
  const id = await f.publish();
  const primaryNo = f.store.key('adapay', id);
  const mail = f.table('mail').get(id);
  Object.assign(mail, {
    MAIL_PAYMENT_MODE: 'adapay', MAIL_PAY_STATUS: 1, MAIL_PAY_NO: primaryNo, MAIL_TOTAL_FEE: 1000,
    MAIL_OBJ: { ...mail.MAIL_OBJ, price: 10 }
  });
  f.table('payment').set(primaryNo, {
    _id: primaryNo, _pid: 'crun', provider: 'adapay', appid: cfg.appid, prod: cfg.prod,
    orderId: id, userId: 'poster', openid: 'poster', amount: 1000, state: 'paid', providerId: 'pay_primary'
  });
  await f.service.acceptMail('rider', id, { requestId: f.req('acc') });
  await f.service.proposePrice('rider', id, { requestId: f.req('prop1'), price: '13.00', reason: '大件' });
  const agree1 = await f.service.respondPrice('poster', id, { quote: String(f.table('mail').get(id).MAIL_PRICE_ADJUST.count), requestId: f.req('ag1'), decision: 'agree' });
  const sup1 = agree1.payNo;

  const reversed = [];
  adapayApi.request = async (method, urlPath, body) => {
    if (urlPath === '/v1/payments/list') return { status: 'succeeded', payments: [] };
    if (urlPath === '/v1/payments') return { id: 'pay_sup1', order_no: sup1, pay_amt: '3.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: 'pending', expend: { pay_info: JSON.stringify({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=s1', signType: 'RSA', paySign: 's' }) } };
    if (urlPath === '/v1/payments/pay_sup1') return { id: 'pay_sup1', order_no: sup1, pay_amt: '3.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: 'succeeded', expend: { open_id: 'poster' } };
    if (urlPath === '/v1/payments/reverse/list') {
      const match = reversed.find(x => x.payment_id === body.payment_id && x.order_no === body.order_no);
      return { status: 'succeeded', payment_reverses: match ? [{ id: match.id, order_no: match.order_no }] : [] };
    }
    if (urlPath === '/v1/payments/reverse') {
      const rid = 'rev_' + reversed.length;
      reversed.push({ id: rid, ...body });
      return { id: rid, status: 'succeeded' };
    }
    if (urlPath.startsWith('/v1/payments/reverse/rev_')) {
      const rid = urlPath.split('/').pop();
      const item = reversed.find(x => x.id === rid);
      return { id: rid, order_no: item.order_no, payment_id: item.payment_id, reverse_amt: item.reverse_amt, status: 'succeeded' };
    }
    throw new Error('Unhandled ' + urlPath);
  };
  await service.prepareSupplement('poster', id, sup1);
  await service.reconcile(sup1);
  assert.equal(f.table('mail').get(id).MAIL_TOTAL_FEE, 1300);

  // 取消订单，两笔各自退款
  await f.service.cancelMail('poster', id, { requestId: f.req('can'), note: '不需要取了' });
  await service.reconcile(primaryNo);
  await service.reconcile(primaryNo);
  assert.equal(f.table('payment').get(primaryNo).state, 'refunded');
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS, 'pending', '补差价未退完前不标记为 success');

  await service.reconcile(sup1);
  await service.reconcile(sup1);
  assert.equal(f.table('payment').get(sup1).state, 'refunded');
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS, 'success');
  assert.equal(f.table('mail').get(id).MAIL_PAY_STATUS, 2);
  assert.deepEqual(reversed.map(r => r.reverse_amt), ['10.00', '3.00']);
  const late = 'MAIL' + '1'.repeat(28) + '_S2', order = f.table('mail').get(id);
  order.MAIL_SUPPLEMENT_PAYMENTS.push({payNo:late,amount:200,status:'closed'});
  f.table('payment').set(late,{_pid:'crun',provider:'adapay',appid:cfg.appid,prod:cfg.prod,orderId:id,
   userId:'poster',openid:'poster',amount:200,state:'closed',kind:'supplement',providerId:'pay_late'});
  const reverseRequest = adapayApi.request;
  adapayApi.request = async (method,url,params) => url === '/v1/payments/pay_late'
   ? {id:'pay_late',order_no:late,pay_amt:'2.00',pay_channel:'wx_lite',status:'succeeded'} : reverseRequest(method,url,params);
  adapayApi.notification=()=>({order_no:late,status:'succeeded'});
  assert.equal((await service.callback({})).statusCode,200);
  assert.equal(f.table('payment').get(late).state,'pending');
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS,'success','回调只排入渠道核对队列');
  await service.reconcile(late);
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS,'pending');
  assert.equal(f.table('mail').get(id).MAIL_PAY_STATUS,2);
  await service.reconcile(late);
  await service.reconcile(late);
  assert.equal(f.table('payment').get(late).state,'refunded');
  assert.equal(f.table('mail').get(id).MAIL_REFUND_STATUS,'success');
  assert.deepEqual(reversed.map(r=>r.reverse_amt),['10.00','3.00','2.00']);
});

test('overdue delivery requires rider reason, notifies poster, and lets manager decide reputation deduction', async () => {
  const f = fixture(), id = await f.publish();
  await f.service.acceptMail('rider', id, { requestId: f.req('acc') });
  await f.service.pickupMail('rider', id, { requestId: f.req('pick'), images: ['cloud://pickup'] });
  f.table('mail').get(id).MAIL_DUE_TIME = Date.now() - 25 * 60000;

  await assert.rejects(f.service.deliverMail('rider', id, {
    requestId: f.req('deliv-noreason'), mode: 'place', note: '已放门口', images: ['cloud://proof']
  }), /超时送达理由/);

  await f.service.deliverMail('rider', id, {
    requestId: f.req('deliv-ok'), mode: 'place', note: '已放门口', images: ['cloud://proof'], overdueReason: '驿站爆仓排队半小时'
  });
  const delivered = f.table('mail').get(id);
  assert.ok(delivered.MAIL_OVERDUE_DELIVERY.overdueMinutes >= 25);
  assert.equal(delivered.MAIL_OVERDUE_DELIVERY.reason, '驿站爆仓排队半小时');
  const deliverNotice = [...f.table('notification').values()].find(n => n.userId === 'poster' && n.action === 'deliver');
  assert.match(deliverNotice.content, /驿站爆仓排队半小时/);
  assert.equal(MailUI.detail({ ...delivered, mypost: true }).overdueDelivery.reason, '驿站爆仓排队半小时');

  // 客服账号禁止操作超时扣分
  f.table('admin').set('svc', { _id: 'svc', _pid: 'crun', ADMIN_STATUS: 1, ADMIN_TYPE: 0, ADMIN_ROLE: 'service' });
  await assert.rejects(f.service.overduePenalty('svc', id, { requestId: f.req('svc-pen'), deduct: 3, reason: '越权' }), /权限/);

  const rep = new (f.load('reputation_service.js'))();
  assert.equal((await rep.summary('rider')).score, 80);

  // 非故意短时超时先判不扣分
  await f.service.overduePenalty('admin', id, { requestId: f.req('pen-0'), deduct: 0, reason: '驿站排队属于客观原因，不予扣分' });
  assert.equal((await rep.summary('rider')).score, 80);

  // 复核改判扣 3 分
  await f.service.overduePenalty('admin', id, { requestId: f.req('pen-3'), deduct: 3, reason: '超时较久未及时说明，酌情扣3分' });
  const sum = await rep.summary('rider');
  assert.equal(sum.score, 77);
  assert.equal(sum.overdue.count, 1);
  assert.equal(sum.overdue.points, -3);

  const recs = await rep.records('rider', { source: 'admin' });
  assert.equal(recs.list.length, 1);
  assert.equal(recs.list[0].points, -3);
  assert.equal(recs.list[0].role, '超时扣分');
  assert.match(recs.list[0].content, /酌情扣3分/);

  const repNotices = [...f.table('notification').values()].filter(n => n.userId === 'rider' && n.reputation);
  assert.equal(repNotices.length, 2);
  assert.match(repNotices[1].content, /扣除信誉分 3 分/);

  // 未超时订单不能触发超时扣分
  const normalId = await f.publish({ requestId: f.req('pub-norm') });
  await f.service.acceptMail('rider', normalId, { requestId: f.req('acc-norm') });
  await assert.rejects(f.service.overduePenalty('admin', normalId, { requestId: f.req('pen-norm'), deduct: 2, reason: '未超时' }), /未发生超时/);
});

test('maintenance alerts both parties and lets the rider submit a reason and revised arrival time', async () => {
  const f = fixture();
  const svc = new (f.load('maintenance_service.js'))();

  const overdueOrder = await f.publish({ requestId: f.req('pub-od1') });
  await f.service.acceptMail('rider', overdueOrder, { requestId: f.req('acc-od1') });
  f.table('mail').get(overdueOrder).MAIL_DUE_TIME = Date.now() - 60000;
  const beforeRun = new Set(f.table('notification').keys());
  await svc.run();
  const added1 = [...f.table('notification').values()].filter(n => !beforeRun.has(n._id) && n.orderId === overdueOrder && n.action === 'overdue');
  assert.equal(added1.length, 1);
  assert.equal(added1[0].userId, 'rider');
  assert.equal(added1[0].title, '订单配送已超时');
  assert.equal([...f.table('notification').values()].find(n => n.orderId === overdueOrder && n.action === 'overdue_delay').userId, 'poster');

  // 非接单骑手与未超时订单均不能提交超时说明
  await assert.rejects(f.service.explainOverdue('poster', overdueOrder, { requestId: f.req('exp-post'), reason: '越权' }), /接单骑手/);
  const freshOrder = await f.publish({ requestId: f.req('pub-fresh') });
  await f.service.acceptMail('rider2', freshOrder, { requestId: f.req('acc-fresh') });
  await assert.rejects(f.service.explainOverdue('rider2', freshOrder, { requestId: f.req('exp-fresh'), reason: '未超时' }), /尚未超时/);

  // 骑手提交超时说明后立即写入订单并通知发布者，且后续送达可自动沿用该理由
  await f.service.explainOverdue('rider', overdueOrder, { requestId: f.req('exp-ok'), reason: '驿站爆仓排队约20分钟', eta: new Date(Date.now() + 9 * 3600000).toISOString().slice(0,16).replace('T',' ') });
  const explainedMail = f.table('mail').get(overdueOrder);
  assert.equal(explainedMail.MAIL_OVERDUE_DELIVERY.reason, '驿站爆仓排队约20分钟');
  const explainNotices = [...f.table('notification').values()].filter(n => n.orderId === overdueOrder && n.action === 'overdue_reason');
  assert.equal(explainNotices.length, 1);
  assert.equal(explainNotices[0].userId, 'poster');
  assert.equal(explainNotices[0].title, '骑手已说明订单超时原因');
  assert.match(explainNotices[0].content, /驿站爆仓排队约20分钟/);

  await f.service.pickupMail('rider', overdueOrder, { requestId: f.req('pick-od1'), images: ['cloud://pickup'] });
  await f.service.deliverMail('rider', overdueOrder, { requestId: f.req('deliv-od1'), mode: 'face', note: '当面交付' });
  assert.equal(f.table('mail').get(overdueOrder).MAIL_STATUS, 2);
  assert.equal(f.table('mail').get(overdueOrder).MAIL_OVERDUE_DELIVERY.reason, '驿站爆仓排队约20分钟');
  // 骑手提交超时说明后，原超时提醒通知应自动标为已读，不再重复触发弹窗
  assert.equal(added1[0] && f.table('notification').get(added1[0]._id).read, true);
});

test('order number aligns with merchant order number, supplements close on release, released orders remain editable, and admin reputation paginates beyond 50 rows', async () => {
  const h = adapayHarness(), { f, service, adapayApi } = h;
  const PaymentSvc = f.load('payment_service.js');
  const origMode = PaymentSvc.newOrderMode;
  PaymentSvc.newOrderMode = () => 'adapay';
  let created;
  try {
    created = await f.service.insertMail('poster', { forms: f.forms(), requestId: f.req('aligned') });
  } finally { PaymentSvc.newOrderMode = origMode; }
  const orderRow = f.table('mail').get(created._id);
  assert.equal(orderRow.MAIL_PAYMENT_MODE, 'adapay');
  assert.equal(orderRow.MAIL_ID, orderRow.MAIL_PAY_NO);
  assert.match(orderRow.MAIL_PAY_NO, /^MAIL[a-f0-9]{28}$/);

  // 模拟首笔支付完成后接单 -> 调价 -> 同意补差价但未拉起支付即释放，补差价条目关闭
  Object.assign(orderRow, { MAIL_STATUS: 0, MAIL_PAY_STATUS: 1 });
  f.table('payment').set(orderRow.MAIL_PAY_NO, {
    _id: orderRow.MAIL_PAY_NO, _pid: 'crun', provider: 'adapay', appid: cfg.appid, prod: cfg.prod,
    orderId: created._id, userId: 'poster', openid: 'poster', amount: 200, state: 'paid', providerId: 'pay_aligned'
  });
  await f.service.acceptMail('rider', created._id, { requestId: f.req('acc-aligned') });
  await f.service.proposePrice('rider', created._id, { requestId: f.req('prop-rel'), price: '5.00', reason: '大件' });
  const agUnpaid = await f.service.respondPrice('poster', created._id, { quote: String(f.table('mail').get(created._id).MAIL_PRICE_ADJUST.count), requestId: f.req('ag-unpaid'), decision: 'agree' });
  assert.equal(agUnpaid.payNo, orderRow.MAIL_ID + '_S1');
  await f.service.releaseMail('rider', created._id, { requestId: f.req('rel-unpaid'), note: '无法取件' });
  assert.equal(f.table('mail').get(created._id).MAIL_SUPPLEMENT_PAYMENTS[0].status, 'closed');

  // 重新接单并完成第 2 次调价支付后释放订单，发布者编辑备注/取件码仍可保存且保留累计费用
  await f.service.acceptMail('rider', created._id, { requestId: f.req('acc-aligned-2') });
  await f.service.proposePrice('rider', created._id, { requestId: f.req('prop-paid'), price: '6.00', reason: '超重' });
  const agPaid = await f.service.respondPrice('poster', created._id, { quote: String(f.table('mail').get(created._id).MAIL_PRICE_ADJUST.count), requestId: f.req('ag-paid'), decision: 'agree' });
  const supNo = agPaid.payNo;
  assert.equal(supNo, orderRow.MAIL_ID + '_S2');

  adapayApi.request = async (method, urlPath) => {
    if (urlPath === '/v1/payments/list') return { status: 'succeeded', payments: [] };
    if (urlPath === '/v1/payments') return { id: 'pay_s2', order_no: supNo, pay_amt: '4.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: 'pending', expend: { pay_info: JSON.stringify({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=s2', signType: 'RSA', paySign: 's' }) } };
    if (urlPath === '/v1/payments/pay_s2') return { id: 'pay_s2', order_no: supNo, pay_amt: '4.00', pay_channel: 'wx_lite', pay_mode: 'delay', app_id: cfg.appid, prod_mode: 'false', status: 'succeeded', expend: { open_id: 'poster' } };
    throw new Error('Unhandled ' + urlPath);
  };
  await service.prepareSupplement('poster', created._id, supNo);
  await service.reconcile(supNo);
  // AdaPay 回调允许新格式商户单号（主单与补差价单）
  adapayApi.notification = () => ({ order_no: supNo, status: 'succeeded' });
  assert.equal((await service.callback({ body: '' })).statusCode, 200);

  await f.service.releaseMail('rider', created._id, { requestId: f.req('rel-after-paid'), note: '让其他骑手配送' });
  const releasedRow = f.table('mail').get(created._id);
  assert.equal(releasedRow.MAIL_STATUS, 0);
  assert.equal(releasedRow.MAIL_ACCEPT_TIME, 0);
  assert.equal(releasedRow.MAIL_TOTAL_FEE, 600);
  assert.equal(releasedRow.MAIL_OBJ.price, 6);
  assert.equal(releasedRow.MAIL_PRICE_ADJUST.status, 'archived');
  assert.equal(releasedRow.MAIL_SUPPLEMENT_PAYMENTS.find(x => x.payNo === supNo).status, 'paid', '释放回市场时已付差价不退回');

  // 回到待接单后：上方步骤条回到「已发布 / 待接单」，隐藏上一任骑手调价卡片，市场按调整后价格 ¥6.00 展示
  const posterMarketView = await f.service.viewMail('poster', created._id);
  assert.equal(posterMarketView.MAIL_ACCEPT_TIME, 0);
  assert.equal(posterMarketView.MAIL_MILESTONES.MAIL_ACCEPT_TIME, false);
  const marketUI = MailUI.detail(posterMarketView);
  assert.equal(marketUI.fee, '6.00');
  assert.equal(marketUI.steps[0].done, true);
  assert.equal(marketUI.steps[1].done, false);
  assert.equal(marketUI.steps[1].timeText, '');
  assert.equal(marketUI.priceAdjust.visible, false);
  assert.equal(marketUI.priceAdjust.supplementPaidText, '');

  const editedForms = f.forms().map(x => x.mark === 'code' ? { ...x, val: 'NEW-999' } : x);
  await f.service.editMail('poster', { id: created._id, forms: editedForms, requestId: f.req('edit-after-sup') });
  assert.equal(f.table('mail').get(created._id).MAIL_OBJ.code, 'NEW-999');
  assert.equal(f.table('mail').get(created._id).MAIL_TOTAL_FEE, 600);
  assert.equal(f.table('mail').get(created._id).MAIL_OBJ.price, 6);

  // 新骑手接单后仅显示本轮接单进度，不残留前一轮的接单时间
  const realCfg = f.load('../config/adapay_config.js');
  const ver = f.load('../public/agreement_versions.js').VERSION;
  f.table('payment').set(f.store.scopeKey('adapay-account', realCfg.appid, realCfg.prod, 'rider2'), {
    _pid: 'crun', userId: 'rider2', status: 'ready', accountId: 'acc_r2', memberId: 'mem_r2',
    consentVersion: ver, authorizationVersion: ver, consentedAt: 1, prod: realCfg.prod, appid: realCfg.appid
  });
  await f.service.acceptMail('rider2', created._id, { requestId: f.req('acc-r2') });
  const r2AcceptAt = f.table('mail').get(created._id).MAIL_ACCEPT_TIME;
  const r2UI = MailUI.detail(await f.service.viewMail('rider2', created._id));
  assert.equal(r2UI.steps[1].done, true);
  assert.equal(r2UI.steps[1].timeText, MailUI.time(r2AcceptAt));
  assert.equal(r2UI.fee, '6.00');

  // 管理员信誉记录超过 50 条反馈评分 + 超时扣分时仍可完整翻页
  for (let i = 0; i < 55; i++) {
    f.table('feedback').set('fb_' + String(i).padStart(3, '0'), {
      _id: 'fb_' + String(i).padStart(3, '0'), _pid: 'crun',
      FB_TARGET_USER_ID: 'rider', FB_STATUS: 1, FB_REVIEW_SCORE: 3, FB_ORDER_ID: 'ord_' + i,
      FB_REVIEW_REASON: '记录_' + i, FB_REVIEW_TIME: 100000 + i
    });
  }
  f.table('mail').set('od_page_test', {
    _id: 'od_page_test', _pid: 'crun', MAIL_ACCEPT_USER_ID: 'rider',
    MAIL_OVERDUE_PENALTY: { deduct: 2, reason: '超时分页校验', adminId: 'admin', at: 500, riderId: 'rider' }
  });
  const rep = new (f.load('reputation_service.js'))();
  const page3 = await rep.records('rider', { source: 'admin', page: 3, size: 20 });
  assert.equal(page3.total, 56);
  assert.equal(page3.count, 3);
  assert.equal(page3.list.length, 16);
  assert.equal(page3.hasMore, false);
  assert.equal(page3.list.at(-1).role, '超时扣分');
});

test('补差价到期后双方收到通知，价格不变且可继续取件', async () => {
  const {f,service}=adapayHarness(), id=await f.publish();
  const order=f.table('mail').get(id);
  Object.assign(order,{MAIL_PAYMENT_MODE:'adapay',MAIL_PAY_STATUS:1,MAIL_TOTAL_FEE:1000});
  order.MAIL_OBJ.price=10;
  await f.service.acceptMail('rider',id,{requestId:f.req('expiry-accept')});
  await f.service.proposePrice('rider',id,{requestId:f.req('expiry-proposal'),price:'15.00',reason:'包裹超重'});
  const approved=await f.service.respondPrice('poster',id,{requestId:f.req('expiry-approve'),decision:'agree',quote:'1'});
  const pending=f.table('mail').get(id);
  pending.MAIL_PRICE_ADJUST.respondedAt=Date.now()-30*60000-1000;
  await assert.rejects(service.prepareSupplement('poster',id,approved.payNo),/补差价已超时/);
  await new (f.load('maintenance_service.js'))().run();
  const after=f.table('mail').get(id);
  assert.equal(after.MAIL_PRICE_ADJUST.status,'expired');
  assert.equal(after.MAIL_SUPPLEMENT_PAYMENTS[0].status,'closed');
  assert.equal(after.MAIL_TOTAL_FEE,1000);
  const notices=[...f.table('notification').values()].filter(n=>n.orderId===id&&n.action==='price_expired');
  assert.deepEqual(notices.map(n=>n.userId).sort(),['poster','rider']);
  await f.service.pickupMail('rider',id,{requestId:f.req('expiry-pickup'),images:['cloud://pickup']});
  assert.equal(f.table('mail').get(id).MAIL_STATUS,4);
});

test('骑手释放后原扣分留在原骑手，下一次接单重新提醒', async () => {
  const f=fixture(), id=await f.publish();
  await f.service.acceptMail('rider',id,{requestId:f.req('first-rider')});
  const order=f.table('mail').get(id);
  const acceptedAt=order.MAIL_ACCEPT_TIME;
  order.MAIL_DUE_TIME=Date.now()-60000;
  const worker=new (f.load('maintenance_service.js'))();
  await worker.run();
  await f.service.explainOverdue('rider',id,{requestId:f.req('first-explain'),reason:'前一骑手说明',eta:new Date(Date.now()+9*3600000).toISOString().slice(0,16).replace('T',' ')});
  await f.service.overduePenalty('admin',id,{requestId:f.req('first-deduct'),deduct:3,reason:'超时较久'});
  await f.service.releaseMail('rider',id,{requestId:f.req('first-release'),note:'骑手临时有事'});
  await f.service.acceptMail('rider2',id,{requestId:f.req('second-rider')});
  const next=f.table('mail').get(id);
  assert.equal(next.MAIL_OVERDUE_NOTIFIED,false);
  assert.equal(next.MAIL_OVERDUE_DELIVERY,null);
  assert.equal(next.MAIL_OVERDUE_PENALTY,null);
  assert.equal(next.MAIL_OVERDUE_PENALTY_HISTORY[0].acceptedAt,acceptedAt);
  const reputation=new (f.load('reputation_service.js'))();
  assert.equal((await reputation.summary('rider')).overdue.points,-3);
  assert.equal((await reputation.summary('rider2')).overdue.count,0);
  next.MAIL_DUE_TIME=Date.now()-60000;
  await worker.run();
  assert.equal([...f.table('notification').values()].filter(n=>n.orderId===id&&n.action==='overdue'&&n.userId==='rider2').length,1);
});
