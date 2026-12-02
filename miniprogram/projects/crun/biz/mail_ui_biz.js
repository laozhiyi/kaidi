'use strict';
// Presentation only. Authorization, prices and order transitions remain server-enforced.
const Address = require('./address_biz.js');
const STATUS = {
 0: { title: '等待骑手接单', note: '订单已发布，接单后将为你取送', icon: 'time', tone: 'blue' },
 1: { title: '等待骑手取件', note: '骑手已接单，等待确认取件', icon: 'time', tone: 'blue' },
 4: { title: '正在为你配送', note: '骑手已确认取件，等待送达，请保持电话畅通', icon: 'deliver', tone: 'blue' },
 2: { title: '等待确认收货', note: '送达凭证已提交，请核对物品后确认', icon: 'roundcheck', tone: 'green' },
 3: { title: '异常处理中', note: '订单已进入异常处理，请关注处理进展', icon: 'info', tone: 'amber' },
 9: { title: '订单已完成', note: '订单已结束，可查看实际履约记录', icon: 'roundcheck', tone: 'green' },
 99: { title: '订单已取消', note: '本次代取已结束，可重新发布订单', icon: 'close', tone: 'muted' }
};
function progress(mail, now = Date.now()) {
 const status = mail.MAIL_STATUS == null ? -1 : Number(mail.MAIL_STATUS);
 const expired = status === 0 && Number(mail.MAIL_END_TIME) > 0 && Number(mail.MAIL_END_TIME) <= now;
 const index = { 0: 0, 1: 1, 4: 2, 2: 3, 9: 4 }[status];
 const step = expired || index === undefined ? -1 : index;
 const history = (Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY : []).filter(item => item && typeof item === 'object');
 let lastReleaseIndex = -1;
 for (let i = history.length - 1; i >= 0; i--) {
  if (['release', 'modify_reject'].includes(history[i].action)) { lastReleaseIndex = i; break; }
 }
 const cycleHistory = lastReleaseIndex >= 0 ? history.slice(lastReleaseIndex + 1) : history;
 const adminCompleted = status === 9 && ((mail.MAIL_EXCEPTION || {}).resolution === 'complete'
  || history.some(item => item.actor === 'admin' && (item.action === 'resolve' && Number(item.status) === 9 || ['admin_finish', 'resolve_complete'].includes(item.action))));
 const buy = (mail.MAIL_OBJ || {}).serviceType === 'buy';
 const milestones = [
  ['已发布', '待发布', 'MAIL_ADD_TIME', ['publish']],
  ['已接单', '待接单', 'MAIL_ACCEPT_TIME', ['accept']],
  [buy ? '已购齐' : '已取件', buy ? '待购买' : '待取件', 'MAIL_PICKUP_TIME', ['pickup']],
  ['已送达', '待送达', 'MAIL_DELIVERED_TIME', ['deliver']],
  [adminCompleted ? '已完结' : '已完成', '待完成', 'MAIL_OVER_TIME', ['confirm', 'finish', 'complete', 'admin_finish', 'resolve_complete']]
 ];
 // A terminal status does not prove intermediate actions happened: an admin
 // can close an order before pickup. Only records or the current stage count.
 const steps = milestones.map(([label, pendingLabel, field, actions], index) => {
  if (index > 0 && status <= 0) {
   return { label, displayLabel: pendingLabel, pendingLabel, index, done: false, current: false, timeText: '', dateText: '', clockText: '', recordText: '' };
  }
  const sourceHistory = index === 0 ? history : cycleHistory;
  const events = sourceHistory.filter(item => actions.includes(item.action) || index === 4 && item.action === 'resolve' && Number(item.status) === 9);
  const timeText = time(mail[field]) || events.slice().reverse().map(item => time(item.at)).find(Boolean) || '';
  const current = step === index;
  const done = !!timeText || events.length > 0 || (mail.MAIL_MILESTONES || {})[field] === true || current;
  const unrecorded = !done && index < step;
  const displayLabel = done ? label : unrecorded ? ['发布', '接单', buy ? '购齐' : '取件', '送达', '完成'][index] : pendingLabel;
  return { label, displayLabel, pendingLabel, index, done, current, timeText, dateText: timeText.slice(5, 10), clockText: timeText.slice(11),
   recordText: done ? (timeText ? '' : '时间未记录') : unrecorded ? '未记录' : '' };
 });
 steps.forEach((item, index) => { item.connected = index > 0 && item.done && steps[index - 1].done; });
 return { step, visible: step >= 0, adminCompleted, steps };
}
function time(value) {
 let at = typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
 if (typeof value === 'string') {
  const local = value.match(/^(\d{4}[-/]\d{2}[-/]\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/);
  const iso = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/);
  if (local || iso) {
   const wall = local ? local[1].replace(/\//g, '-') + 'T' + local[2] + ':' + (local[3] || '00') : iso[1] + ':' + (iso[2] || '00');
   const calendar = new Date(wall + 'Z');
   if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 19) !== wall) return '';
   at = Date.parse(local ? wall + '+08:00' : value);
  }
 }
 if (!Number.isFinite(at) || at <= 0) return '';
 const date = new Date(at + 8 * 3600000);
 return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace('T', ' ') : '';
}
function service(config, now = Date.now()) {
 if (!config) return { kind: 'loading', title: '正在获取服务状态', description: '', hours: '', canPublish: false };
 const validHours = Number.isInteger(config.openHour) && Number.isInteger(config.closeHour) && config.openHour >= 0 && config.closeHour <= 24 && config.openHour < config.closeHour;
 const pad = n => String(n).padStart(2, '0');
 const hours = validHours ? pad(config.openHour) + ':00–' + pad(config.closeHour) + ':00' : '';
 if (config.enabled !== true) return { kind: 'paused', title: '校区暂时停止接单', hours,
  description: '管理员已暂停新订单。你可以先填写信息，或在「我的 · 意见反馈」咨询恢复时间。', canPublish: false };
 if (config.enforceBusinessHours !== true) return { kind: 'open', title: '正常接单', hours: '全天可发布',
  description: '填写取送信息，发布后等待骑手接单', canPublish: true };
 const hour = new Date(now + 8 * 3600000).getUTCHours();
 if (!validHours || !Number.isFinite(hour)) return { kind: 'paused', title: '营业时间待确认', hours,
  description: '校区营业配置暂不可用，请刷新或联系管理员。', canPublish: false };
 if (hour < config.openHour || hour >= config.closeHour) return { kind: 'closed', title: '休息中，营业后可发布', hours,
  description: '当前不在本校区营业时间，可以先填写信息，营业后再发布。', canPublish: false };
 return { kind: 'open', title: '正常接单', description: '填写取送信息，发布后等待骑手接单', hours, canPublish: true };
}
// 期待送达是一个时间段：同一天显示 "10-30 13:00 ~ 15:00"，跨天两端都带日期。
function expectSpan(mail) {
 const start = time(mail.MAIL_EXPECT_START) || time(mail.expectStart) || '', end = time(mail.MAIL_EXPECT_TIME) || time(mail.expect2) || '';
 if (!start) return end;
 if (!end || start === end) return end || start;
 const from = start.slice(5), to = end.slice(5);
 return from.slice(0, 5) === to.slice(0, 5) ? from + ' ~ ' + to.slice(6) : from + ' ~ ' + to;
}
function receipt(mail, now = Date.now()) { const status = mail.MAIL_STATUS == null ? -1 : Number(mail.MAIL_STATUS), poster = !!mail.mypost;
 const expired = status === 0 && Number(mail.MAIL_END_TIME) > 0 && Number(mail.MAIL_END_TIME) <= now;
 if (poster && status === 2 && mail.MAIL_OBJ?.serviceType === 'buy' && !mail.MAIL_GOODS_PAID && !mail.MAIL_GOODS_PURCHASE?.receivedAt) {
  return { visible:false, canConfirm:false, hint:'请先结清商品款，由骑手确认收款后才能完结订单' };
 }
 const hints = {
  0: '等待骑手接单，送达后可确认收货',
  1: '骑手已接单，取件送达后可确认收货',
  2: '骑手已送达，请核对包裹、数量和外观后确认收货；送达满8小时将自动确认收货',
  3: '订单异常处理中，处理完成并送达后可确认收货',
  4: '骑手正在配送，送达后可确认收货',
  9: '订单已完成，无需重复确认收货',
  99: '订单已取消，无法确认收货'
 };
 return { visible: poster && ![9, 99].includes(status), canConfirm: poster && status === 2,
  hint: !poster ? '仅订单发布人可以确认收货' : expired ? '订单已过期，无法确认收货，请重新发布订单' : hints[status] || '订单状态待更新，请刷新后重试' };
}
function maskPhone(value) {
 const phone = String(value || '');
 return /^1\d{10}$/.test(phone) ? phone.slice(0, 3) + '****' + phone.slice(-4) : phone;
}
// 配送要求文案：快递代取始终明确展示性别与送上楼要求。
function requirementText(mail) {
 const obj = mail && mail.MAIL_OBJ;
 if (!obj || (obj.serviceType || 'take') !== 'take') return '';
 const gender = obj.riderGender === 'male' ? '仅限男生' : obj.riderGender === 'female' ? '仅限女生' : '性别不限';
 const upstairs = obj.upstairs === true ? '需送上楼' : '不上楼';
 return gender + ' · ' + upstairs;
}
// 订单卡片上的配送要求标签：快递代取在送达前（待接单 / 已接单 / 已取件）始终展示性别与是否送上楼；送达后不再展示，详情页仍保留完整留档。
function requirementTags(mail) {
 const obj = mail && mail.MAIL_OBJ;
 if (!obj || (obj.serviceType || 'take') !== 'take') return [];
 const status = Number(mail.MAIL_STATUS);
 if (![0, 1, 4].includes(status)) return [];
 const genderTag = obj.riderGender === 'female'
  ? { key: 'gender', text: '仅限女生', tone: 'female' }
  : obj.riderGender === 'male'
   ? { key: 'gender', text: '仅限男生', tone: 'male' }
   : { key: 'gender', text: '性别不限', tone: 'neutral' };
 const upstairsTag = obj.upstairs === true
  ? { key: 'upstairs', text: '需送上楼', tone: 'upstairs' }
  : { key: 'upstairs', text: '不上楼', tone: 'neutral' };
 return [genderTag, upstairsTag];
}
// 价格协商（仅快递代取）：骑手在取件前可申请调价，发布人同意或拒绝；提交取件凭证后锁定。
const PRICE_ADJUST_MAX = 3;
function priceAdjust(mail, now = Date.now()) {
 const obj = mail && mail.MAIL_OBJ || {}, adjust = mail && mail.MAIL_PRICE_ADJUST || null;
 const status = mail ? Number(mail.MAIL_STATUS) : -1;
 const empty = { visible: false, pending: false, awaitingPayment: false, canPropose: false, canRespond: false, canPaySupplement: false, canCancelSupplement: false, supplementPaidText: '' };
 if (!mail || mail.MAIL_PAYMENT_MODE === 'wechat' || (obj.serviceType || 'take') !== 'take' || !(mail.mypost || mail.myaccept)) return empty;
 const money = cents => (Number(cents) / 100).toFixed(2);
 const used = Number(adjust && adjust.count || 0);
 const pending = !!adjust && adjust.status === 'pending' && status === 1;
 const awaitingPayment = !!adjust && adjust.status === 'awaiting_payment' && status === 1;
 const canPropose = !!mail.myaccept && status === 1 && !pending && !awaitingPayment && used < PRICE_ADJUST_MAX
  && (mail.MAIL_PAYMENT_MODE !== 'adapay' || Number(mail.MAIL_PAY_STATUS) === 1);
 const info = adjust ? { from: money(adjust.from), to: money(adjust.to), delta: money(adjust.delta || (Number(adjust.to) - Number(adjust.from))), reason: adjust.reason || '', payNo: adjust.payNo || '', quote: String(adjust.count || ''),
  remaining: awaitingPayment && Number(adjust.respondedAt) > 0 ? Math.max(0, Math.ceil((Number(adjust.respondedAt) + 30 * 60000 - now) / 1000)) : null,
  images: mail.MAIL_MEDIA && mail.MAIL_MEDIA.priceProof || [], video: mail.MAIL_MEDIA && mail.MAIL_MEDIA.priceVideo && mail.MAIL_MEDIA.priceVideo[0] || '' } : {};
 const supplements = Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS) ? mail.MAIL_SUPPLEMENT_PAYMENTS : [];
 const supplementPaid = supplements.filter(x => x && ['paid', 'settled'].includes(x.status)).reduce((sum, x) => sum + Number(x.amount || 0), 0);
 let tone = '', title = '', note = '';
 if (pending) {
  tone = 'pending';
  title = mail.mypost ? '骑手申请调整费用' : '调价申请等待发布人确认';
  note = mail.mypost
   ? (mail.MAIL_PAYMENT_MODE === 'adapay' ? '同意后需另付一笔补差价 ¥' + info.delta + '，两笔合并显示在本单；拒绝则仍按原价' : '同意后本单费用改为新价格；拒绝则仍按原价')
   : '发布人处理前也可以先取件，但提交取件凭证会自动撤回申请';
 } else if (awaitingPayment) {
  tone = 'pending';
  title = mail.mypost ? '待支付补差价 ¥' + info.delta : '发布人已同意，待支付补差价';
  note = mail.mypost ? '完成补差价支付后合计费用将更新为 ¥' + info.to + '；也可取消本次加价' : '等待发布人完成补差价 ¥' + info.delta + '，请稍候再取件';
 } else if (adjust && adjust.status === 'agreed') {
  tone = 'agreed'; title = '发布人已同意调价'; note = '本单费用已调整为 ¥' + info.to;
 } else if (adjust && adjust.status === 'rejected') {
  tone = 'rejected'; title = '发布人未同意调价'; note = '本单仍按 ¥' + info.from + ' 计费' + (mail.myaccept ? '；如有疑问可联系发布人或提交异常' : '');
 } else if (adjust && adjust.status === 'expired') {
  tone = 'withdrawn'; title = '补差价已超时'; note = '本单仍按 ¥' + info.from + ' 计费，可以继续取件';
 } else if (adjust && adjust.status === 'withdrawn') {
  tone = 'withdrawn'; title = '调价申请已撤回'; note = '骑手已提交取件凭证或状态已变更，本单按 ¥' + info.from + ' 计费';
 }
 return { visible: !!tone || canPropose, tone, title, note, pending, awaitingPayment, canPropose,
  canRespond: pending && !!mail.mypost,
  canPaySupplement: awaitingPayment && info.remaining !== 0 && !!mail.mypost,
  canCancelSupplement: awaitingPayment && !!mail.mypost,
  countdown: info.remaining === null || info.remaining === undefined ? '' : Math.floor(info.remaining / 60) + ':' + String(info.remaining % 60).padStart(2, '0'),
  supplementPaidText: status !== 0 && supplementPaid > 0 ? money(supplementPaid) : '',
  hasRecord: !!tone, left: Math.max(0, PRICE_ADJUST_MAX - used), ...info };
}
function modifyRequest(mail) {
 const req = mail && mail.MAIL_MODIFY_REQUEST || null;
 const status = mail ? Number(mail.MAIL_STATUS) : -1;
 if (!mail || !(mail.mypost || mail.myaccept) || !req || !req.status) {
  return { visible: false, pending: false, canRespond: false };
 }
 const pending = req.status === 'pending' && status === 1;
 let tone = '', title = '', note = '';
 if (pending) {
  tone = 'pending';
  title = mail.myaccept ? '发布者申请修改订单' : '订单修改等待骑手确认';
  note = mail.myaccept ? '同意后按新要求配送；不同意则释放，已过接单截止则取消退款' : '确认前仍按原要求执行，并暂停取件；拒绝则释放，接单截止已过则取消退款';
 } else if (req.status === 'agreed') {
  tone = 'agreed'; title = '骑手已同意修改订单'; note = req.summary || '订单已按新要求继续履约';
 } else if (req.status === 'rejected') {
  tone = 'rejected'; title = status === 99 ? '骑手未同意修改，订单已过期取消' : '骑手未同意修改，订单已释放'; note = status === 99 ? '接单截止时间已过，已付款项将申请原路退回' : (req.summary || '订单已按新要求恢复待接单');
 } else if (req.status === 'withdrawn') {
  tone = 'withdrawn'; title = '订单修改申请已撤回'; note = '订单状态已变化';
 }
 return { visible: !!tone, pending, tone, title, note, summary: req.summary || '', id: req.id || String(req.at || ''), oldAddress: req.oldAddress2 || '', newAddress: req.newAddress2 || '', oldPickup: req.oldPickup || '', newPickup: req.newPickup || '', timeChanged: !!req.timeChanged, oldExpect: expectSpan({MAIL_EXPECT_START:req.oldExpectStart,MAIL_EXPECT_TIME:req.oldExpectTime}) || '未设置', newExpect: expectSpan({MAIL_EXPECT_START:req.newExpectStart,MAIL_EXPECT_TIME:req.newExpectTime}) || '未设置', canRespond: pending && !!mail.myaccept };
}
// 订单结束后 10 天清理凭证：已清理显示日期，已结束未清理显示预告，其余状态不显示。
// 平台抽成：在线支付订单完成后骑手实得跑腿费的 90%（按分向下取整），与云端结算一致。
const COMMISSION_RATE = 10;
function commission(mail) {
 const total = Number(mail && mail.MAIL_TOTAL_FEE);
 if (!mail || !['wechat', 'adapay'].includes(mail.MAIL_PAYMENT_MODE) || !Number.isSafeInteger(total) || total < 1) return { visible: false };
 const supplements = Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS) ? mail.MAIL_SUPPLEMENT_PAYMENTS.filter(x => x && ['paid', 'settled'].includes(x.status) && Number.isSafeInteger(x.amount) && x.amount > 0) : [];
 let net = 0;
 if (mail.MAIL_PAYMENT_MODE === 'adapay' && supplements.length) {
  const base = Number(mail.MAIL_BASE_FEE) || Math.max(0, total - supplements.reduce((s, x) => s + x.amount, 0));
  net = Math.floor(base * (100 - COMMISSION_RATE) / 100) + supplements.reduce((s, x) => s + Math.floor(x.amount * (100 - COMMISSION_RATE) / 100), 0);
 } else {
  net = Math.floor(total * (100 - COMMISSION_RATE) / 100);
 }
 // 只展示骑手到手金额，不在界面上突出扣费；发布者看到的是「骑手到手」。
 return { visible: true, rate: COMMISSION_RATE, gross: (total / 100).toFixed(2), net: (net / 100).toFixed(2), cut: ((total - net) / 100).toFixed(2), label: mail.mypost ? '骑手到手' : '到手' };
}
function mediaPurgeNotice(mail) {
 const status = mail.MAIL_STATUS == null ? -1 : Number(mail.MAIL_STATUS);
 if (mail.MAIL_MEDIA_PURGED_AT) {
  const at = time(mail.MAIL_MEDIA_PURGED_AT);
  return { purged: true, text: at ? '凭证照片和视频已于 ' + at.slice(0, 10) + ' 清理' : '凭证照片和视频已清理' };
 }
 if ([9, 99].includes(status)) return { purged: false, text: '订单结束 10 天后将自动清理凭证照片和视频' };
 return { purged: false, text: '' };
}
function detail(mail, now = Date.now()) {
 const obj = mail.MAIL_OBJ || {}, status = mail.MAIL_STATUS == null ? -1 : Number(mail.MAIL_STATUS);
 const serviceType = obj.serviceType || 'take';
 const serviceName = { take: '快递代取', send: '物品代送', buy: '商品代买' }[serviceType] || '快递代取';
 const participant = !!(mail.mypost || mail.myaccept);
 const canResolveException = participant && status === 3 && mail.MAIL_EXCEPTION_CAN_RESOLVE === true;
 const legacyPayment = !['offline','wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE);
 const expired = status === 0 && Number(mail.MAIL_END_TIME) > 0 && Number(mail.MAIL_END_TIME) <= now;
 // 已完成：顶栏整体转灰，并按角色显示发布人 / 骑手各自看到的结果。
 const done = status === 9 ? { title: mail.mypost ? '已收货' : mail.myaccept ? '已送达' : '订单已完成',
  note: mail.mypost ? '你已确认收货，订单已结束' : mail.myaccept ? '发布人已确认收货，本单已结束' : '订单已结束，可查看实际履约记录',
  icon: 'roundcheck', tone: 'muted', step: 4 } : null;
 const state = expired ? { title: '订单已过期', note: '已超过接单截止时间，本单不再接受接取', icon: 'time', tone: 'muted', step: -1 }
  : done || STATUS[status] || { title: '订单状态待确认', note: '请刷新订单，仍有疑问可提交反馈', icon: 'info', tone: 'muted', step: -1 };
 const orderProgress = progress(mail, now);
 const fee = obj.price == null ? Number(mail.MAIL_TOTAL_FEE) / 100 : Number(obj.price);
 const packages = ['small', 'medium', 'large'].map((key, i) => ({ key, label: ['小件', '中件', '大件'][i], count: Number(obj[key]) || 0 })).filter(x => x.count > 0);
 const pickupItems = participant && Array.isArray(obj.packages) ? obj.packages.map((item, index) => item && typeof item === 'object' ? ({
  index, label: '第' + (index + 1) + '件 · ' + ({ small: '小件', medium: '中件', large: '大件' }[item.type] || '包裹'),
  pickupPoint: item.pickupPoint || obj.address1 || '请联系发布者确认', code: item.code || '', note: item.note || '',
  images: mail.MAIL_MEDIA && mail.MAIL_MEDIA.packages && mail.MAIL_MEDIA.packages[index] || []
 }) : null).filter(Boolean) : [];
 // 订单完成后不再展示对方信息：称呼显示为匿名用户，不给电话，也就没有联系按钮。
 const contactHidden = participant && [9, 99].includes(status);
 const phone = participant && !contactHidden ? (mail.mypost ? mail.acceptUser && mail.acceptUser.USER_MOBILE : obj.tel) : '';
 const contactName = contactHidden ? '匿名用户' : participant ? (mail.mypost ? mail.acceptUser && mail.acceptUser.USER_NAME : obj.poster) : '';
 let primary = 'orders', primaryLabel = '返回订单列表';
 if (participant && mail.mypost && status === -1) { primary = 'pay'; primaryLabel = '微信支付并发布'; }
 else if (participant && mail.mypost && status === 0 && !expired && ['offline','wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE)) { primary = 'edit'; primaryLabel = '编辑订单'; }
 else if (participant && mail.myaccept && status === 1) { primary = 'pickup'; primaryLabel = serviceType === 'buy' ? '已购齐' : '已取件'; }
 else if (participant && mail.myaccept && status === 4) { primary = 'deliver'; primaryLabel = '已送达'; }
 else if (participant && mail.myaccept && status === 2) { primary = 'remind'; primaryLabel = '提醒发布人收货'; }
 else if (participant && mail.mypost && status === 2) { primary = 'confirm'; primaryLabel = '确认收货'; }
 // 已完成订单不再在详情页提供评价入口；评价只在订单列表「已完成」分组里发起。
 else if (participant && status === 9) { primary = 'done'; primaryLabel = mail.mypost ? '已收货' : mail.myaccept ? '已送达' : '订单已完成'; }
 else if (canResolveException) { primary = 'resolve_exception'; primaryLabel = '处理异常订单'; }
 else if (phone) { primary = 'contact'; primaryLabel = mail.mypost ? '联系骑手' : '联系发布者'; }
 const actions = { overdue: '已超过预计送达时间', overdue_reason: '骑手提交超时说明', overdue_penalty: '超时信誉分核验', archive: '订单已归档', expire: '已超过接单截止时间', hold: '管理员已介入', resume: '配送已恢复', admin_cancel: '管理员已取消订单', admin_finish: '管理员已完结订单', publish: '订单已发布', accept: '骑手已接单', pickup: '骑手已取件，开始配送', edit: '订单信息已更新', modify: '发布者已修改订单信息', modify_propose: '发布者申请修改订单', modify_agree: '骑手同意跨驿站改址', modify_reject: '骑手未同意订单修改', release: '订单已释放回待接单', correct_pickup: '换件记录已更新', price_expired: '补差价已超时', deliver: '骑手已提交送达凭证', update_proof: '骑手已更新送达凭证', price_propose: '骑手申请调整费用', price_respond: '发布人已处理调价申请', price_paid: '发布人已完成补差价', finish: '已确认收货', confirm: '已确认收货', cancel: '订单已取消', exception: '已提交配送异常', resolve: '异常处理已更新', resolve_exception: '异常申请人已处理', media_purge: '凭证照片和视频已清理' };
 const history = mail.mypost && Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY.filter(x => x && typeof x === 'object').map((x, i) => ({
  id: x.id || String(i), title: actions[x.action] || '订单状态已更新', note: x.note || '',
  actor: x.actor === 'admin' ? '管理员' : x.actor === 'poster' ? '发布者' : x.actor === 'rider' ? '骑手' : '系统', time: time(x.at) || '时间待确认'
 })).reverse() : [];
 let title = mail.myaccept && status === 1 ? '请前往快递点取件' : mail.myaccept && status === 4 ? '配送进行中' : mail.myaccept && status === 2 ? '等待发布者确认' : state.title;
 let note = !participant && status === 0 && !expired ? '接单后可查看联系人信息、取件码和截图' : mail.myaccept && status === 1 ? '取齐本单包裹后，上传凭证（照片或视频）并点击“已取件”开始配送' : mail.myaccept && status === 4 ? '送到收件地址后，选择放置指定位置或当面交付，并提交凭证' : mail.myaccept && status === 2 ? '已通知发布者核对，可提醒对方确认收货；送达满8小时自动确认' : state.note;
 if (status === -1) {title='待支付，尚未发布';note='微信支付确认后订单才会出现在接单列表';}
 if (canResolveException) { title = '请处理配送异常'; note = mail.mypost && !(mail.MAIL_PICKUP_TIME > 0) && mail.MAIL_EXCEPTION && mail.MAIL_EXCEPTION.previousStatus === 1 ? '你是本次异常申请人，可以恢复原订单流程或取消订单' : '你是本次异常申请人，可以恢复原订单流程；其他问题请提交反馈'; }
 if (orderProgress.adminCompleted) { title = '管理员已完结订单'; note = '本单由管理员处理完结，具体情况请查看处理记录'; }
 if (serviceType !== 'take') {
  if (status === 1) { title = serviceType === 'buy' ? (mail.myaccept ? '请前往购买商品' : '等待骑手购买') : (mail.myaccept ? '请前往取件地址' : '等待骑手取件'); note = serviceType === 'buy' ? '请按要求购买，超出预算先联系发布者；购齐后开始配送' : '请按填写的取件位置交接物品，取齐后开始配送'; }
  if (!participant && status === 0 && !expired) note = '接单后可查看联系人信息并开始服务';
  if (status === 99) note = '本次服务已结束，可重新发布订单';
 }
 const autoConfirmedAt = status === 9 && mail.MAIL_AUTO_CONFIRMED === true ? time(mail.MAIL_OVER_TIME) : '';
 if (status === 9 && mail.MAIL_AUTO_CONFIRMED === true) {
  title = '系统已自动确认收货';
  note = autoConfirmedAt ? '自动确认时间：' + autoConfirmedAt : '订单已由系统自动确认收货';
 }
 const refundLabel = { success: '已原路退款', needs_review: '退款待财务核对', failed: '退款失败，待财务核对' };
 const refundStatus = status === 99 ? mail.MAIL_REFUND_STATUS : '';
 const feeRows = [];
 if (participant && ['wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE)) {
  const items = (mail.MAIL_SUPPLEMENT_PAYMENTS || []).filter(item=>item?.paidAt || ['paid','settled','refund_pending','refunded','refund_failed'].includes(item?.status));
  const valid = items.filter(item=>!item.refundOnly && ['paid','settled'].includes(item.status));
  const base = Number(mail.MAIL_BASE_FEE) || Number(mail.MAIL_TOTAL_FEE) - valid.reduce((sum,item)=>sum + item.amount,0);
  const row = (key,label,amount,result,earning) => ({ key,label,amount:(amount/100).toFixed(2),result,earning:earning ? (Math.floor(amount * 9 / 10)/100).toFixed(2) : '' });
  if (refundStatus && base > 0) {
   const primary = mail.MAIL_PRIMARY_REFUND_STATUS || (mail.MAIL_PAY_STATUS === 2 ? 'success' : refundStatus === 'failed' && mail.MAIL_PAYMENT_MODE === 'adapay' ? 'pending' : refundStatus);
   feeRows.push(row('primary','首款',base,refundLabel[primary] || '退款处理中',false));
  } else if (mail.myaccept && mail.MAIL_PAYMENT_MODE === 'adapay' && base > 0 && valid.length) {
   feeRows.push(row('primary','首款',base,'',true));
  }
  for (const item of items) {
   const isRefund = item.refundOnly || ['refund_pending','refunded','refund_failed'].includes(item.status) || refundStatus;
   if (!isRefund && (!mail.myaccept || mail.MAIL_PAYMENT_MODE !== 'adapay')) continue;
   const result = { refunded:'已原路退款', refund_failed:'退款失败，待财务核对' }[item.status] || (isRefund ? '退款处理中' : item.status === 'settled' ? '已分账' : '');
   feeRows.push(row(item.payNo,item.refundOnly ? '无效补差价' : '补差价',item.amount,result,!isRefund));
  }
 }
 if (refundStatus) {
  title = refundLabel[refundStatus] || '退款处理中';
  note = refundStatus === 'success' ? '款项已原路退回' : ['needs_review', 'failed'].includes(refundStatus) ? '可通过「反馈」核对退款记录' : '请留意支付渠道的退款通知';
 }
 const goodsPending = serviceType === 'buy' && !mail.MAIL_GOODS_PURCHASE?.receivedAt;
 const goodsAmount = mail.MAIL_GOODS_PURCHASE ? (Number(mail.MAIL_GOODS_PURCHASE.amount)/100).toFixed(2) : '';
 const receiptEntry = receipt(mail, now);
 if (goodsPending && participant && status === 2) {
  note = '请先结清商品款，由骑手确认收款后才能完结订单';
  if (primary === 'confirm') { primary = 'orders'; primaryLabel = '返回订单列表'; }
 }
 return { ...state, title, note, serviceType, serviceName, feeLabel: serviceType === 'take' ? '代取费用' : serviceType === 'send' ? '代送费用' : '跑腿费（不含商品款）', participant, expired, status, legacyPayment, fee: Number.isFinite(fee) && fee >= 0 ? fee.toFixed(2) : '—', packages, pickupItems,
  count: packages.reduce((sum, x) => sum + x.count, 0) || Number(obj.num) || 1,
  role: mail.mypost ? '我的发布' : mail.myaccept ? '我的接单' : '订单详情',
  step: orderProgress.step, showProgress: orderProgress.visible, steps: orderProgress.steps, deliveryAddress: Address.formatOrderAddress(mail),
  secondaryContact: participant && mail.myaccept && !contactHidden && status !== 2 ? String(obj.tel2 || '').trim() : '',
  phone: phone || '', phoneDisplay: maskPhone(phone), contactName: contactName || (mail.mypost ? (status === 0 && !expired ? '等待骑手接单' : '暂无骑手信息') : '发布者'), contactRole: mail.mypost ? '接单骑手' : '订单发布者',
  createdAt: time(mail.MAIL_ADD_TIME), endAt: time(mail.MAIL_END_TIME) || time(mail.end2), expectAt: expectSpan(mail), deliveredAt: time(mail.MAIL_DELIVERED_TIME),
  requirementText: requirementText(mail), commission: commission(mail), feeRows, refundStatus, mediaPurge: mediaPurgeNotice(mail), priceAdjust: priceAdjust(mail, now), modifyRequest: modifyRequest(mail), tipText: serviceType === 'take' && Number(obj.tip) > 0 ? '含上楼费 ¥' + Number(obj.tip) : '',
  autoConfirmAt: time(mail.MAIL_AUTO_CONFIRM_AT), autoConfirmed: mail.MAIL_AUTO_CONFIRMED === true,
  remindedAt: mail.myaccept ? time(mail.MAIL_REMIND_AT) : '',
  overdueDelivery: mail.MAIL_OVERDUE_DELIVERY && mail.MAIL_OVERDUE_DELIVERY.reason ? { overdueMinutes: Number(mail.MAIL_OVERDUE_DELIVERY.overdueMinutes) || 0, reason: mail.MAIL_OVERDUE_DELIVERY.reason, expected: time(mail.MAIL_OVERDUE_DELIVERY.expectedAt) } : null,
  overduePenalty: mail.MAIL_OVERDUE_PENALTY && typeof mail.MAIL_OVERDUE_PENALTY === 'object' ? { deduct: Number(mail.MAIL_OVERDUE_PENALTY.deduct) || 0, reason: mail.MAIL_OVERDUE_PENALTY.reason || '' } : null,
  refundAmount: ['wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE) && mail.MAIL_PAY_STATUS === 1 && Number(mail.MAIL_TOTAL_FEE) > 0 ? (mail.MAIL_TOTAL_FEE / 100).toFixed(2) : '',
  pickupInfoUpdatedAt: mail.myaccept && status === 1 ? time(mail.MAIL_PICKUP_INFO_UPDATED_AT) : '',
  deliverOverdue: status === 4 && Number(mail.MAIL_DUE_TIME) > 0 && now > Number(mail.MAIL_DUE_TIME),
  canExplainOverdue: !!(participant && mail.myaccept && mail.overdue && [1, 3, 4].includes(status)),
  deliveryMode: mail.MAIL_DELIVERY_PROOF && mail.MAIL_DELIVERY_PROOF.mode || '', deliveryModeLabel: mail.MAIL_DELIVERY_PROOF && mail.MAIL_DELIVERY_PROOF.mode === 'face' ? '当面交付' : mail.MAIL_DELIVERY_PROOF ? '放置指定位置' : '',
  canRequestLocation: !!(mail.mypost && status === 2 && mail.MAIL_DELIVERY_PROOF?.mode === 'place'
   && !(Number(mail.MAIL_LOCATION_REQUEST_AT) >= (mail.MAIL_DELIVERY_PROOF.updatedAt || mail.MAIL_DELIVERY_PROOF.at))),
  goodsPending, goodsAmount, canAddGoodsReceipt: !!(mail.myaccept && [2,4].includes(status) && goodsPending && !goodsAmount),
  canConfirmGoodsPayment: !!(mail.myaccept && [2,4].includes(status) && goodsPending && goodsAmount),
  canCorrectPickup: !!mail.myaccept && status === 4 && serviceType === 'take' && !!mail.MAIL_PICKUP_PROOF,
  correctionPending: !!(mail.MAIL_PICKUP_PROOF && (mail.MAIL_PICKUP_PROOF.corrections || []).some(item => !item.repickedAt)),
  pickupCorrections: (mail.MAIL_PICKUP_PROOF && mail.MAIL_PICKUP_PROOF.corrections || []).map(item => ({ at: item.returnedAt, returned: time(item.returnedAt), repicked: time(item.repickedAt) })),
  correctionImages: mail.MAIL_MEDIA && mail.MAIL_MEDIA.correctedPickup || [],
  proofVideo: mail.MAIL_MEDIA && mail.MAIL_MEDIA.proofVideo && mail.MAIL_MEDIA.proofVideo[0] || '',
  pickupProof: mail.MAIL_PICKUP_PROOF ? { note: mail.MAIL_PICKUP_PROOF.note || '', at: time(mail.MAIL_PICKUP_PROOF.at), images: mail.MAIL_MEDIA && mail.MAIL_MEDIA.pickupProof || [], video: mail.MAIL_MEDIA && mail.MAIL_MEDIA.pickupVideo && mail.MAIL_MEDIA.pickupVideo[0] || '' } : null,
  // 已送达待确认时不再暴露发布人电话，改为站内提醒。
  hideContactCall: !!(mail.myaccept && status === 2), contactHidden,
  canUpdateProof: !!mail.myaccept && status === 2 && !!mail.MAIL_DELIVERY_PROOF, proofUpdatedAt: time(mail.MAIL_DELIVERY_PROOF && mail.MAIL_DELIVERY_PROOF.updatedAt),
  primary, primaryLabel, receipt: receiptEntry, history, canResolveException, canModifyInfo: !!(mail.mypost && [1, 4].includes(status) && !(mail.MAIL_MODIFY_REQUEST && mail.MAIL_MODIFY_REQUEST.status === 'pending')), canRelease: !(mail.MAIL_PICKUP_TIME > 0) && participant && (status === 1 || status === 3 && mail.MAIL_EXCEPTION && mail.MAIL_EXCEPTION.previousStatus === 1 && mail.MAIL_EXCEPTION.reason !== '管理员介入'), cancelRequiresReason: ![-1, 0].includes(status), canCancel: !(mail.MAIL_PICKUP_TIME > 0) && !!mail.mypost && ([-1,0,1].includes(status) || status === 3 && mail.MAIL_EXCEPTION && mail.MAIL_EXCEPTION.previousStatus === 1 && mail.MAIL_EXCEPTION.reason !== '管理员介入')
 };
}
module.exports = { COMMISSION_RATE, time, service, receipt, progress, detail, requirementText, requirementTags, priceAdjust, modifyRequest, commission, mediaPurgeNotice, deliveryAddress: Address.formatOrderAddress };
