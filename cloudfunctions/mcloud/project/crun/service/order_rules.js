'use strict';
const AppError = require('../../../framework/core/app_error.js');
const deliveryAddress = require('./delivery_address.js');
const tenantDefaults = require('./tenant_defaults.js');
const fail = message => { throw new AppError(message); };
const ACTIVE = [1, 2, 3, 4];
const LABELS = { '-1':'待支付', 0: '待接单', 1: '已接单', 2: '待收货', 3: '异常处理中', 4: '已取件', 9: '已完成', 99: '已取消' };
const plugins = require('./order_plugins/index.js');
const SERVICES = plugins.services;
// All evidence uploads share one ceiling: up to 10 photos and one short video.
const MAX_IMAGES = 10;
const MAX_VIDEOS = 1;
function text(value, name, max, required = false) { if (typeof value !== 'string' || value.trim().length > max || required && !value.trim()) fail(name + '格式不正确'); return value.trim(); }
// Wall-clock minute text (UTC+8) -> timestamp, rejecting impossible calendar days.
function wallTime(value) {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) return NaN;
 const at = Date.parse(value.replace(' ', 'T') + ':00+08:00');
 if (!Number.isFinite(at) || new Date(at + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') !== value) return NaN;
 return at;
}
function images(value) { if (!Array.isArray(value) || value.length > MAX_IMAGES || value.some(x => typeof x !== 'string' || !x.startsWith('cloud://') || x.length > 500)) fail('图片必须先成功上传，最多' + MAX_IMAGES + '张'); return [...new Set(value)]; }
function videos(value) {
 if (value === undefined || value === null) return [];
 if (!Array.isArray(value) || value.length > MAX_VIDEOS || value.some(x => typeof x !== 'string' || !x.startsWith('cloud://') || x.length > 500)) fail('视频必须先成功上传，最多' + MAX_VIDEOS + '段');
 return [...new Set(value)];
}
function validateForms(forms, config, now) {
 if (!Array.isArray(forms) || forms.length > 30) fail('表单数据无效');
 const input = Object.create(null);
 for (const item of forms) { if (!item || typeof item.mark !== 'string' || Object.prototype.hasOwnProperty.call(input,item.mark)) fail('表单字段重复或无效'); input[item.mark] = item.val; }
 const obj = {};
 obj.serviceType = input.serviceType == null ? 'take' : text(input.serviceType, '服务类型', 10, true);
 if (!Object.prototype.hasOwnProperty.call(SERVICES, obj.serviceType)) fail('服务类型无效');

 for (const [key,name,max,required] of [['title','任务名称',50,true],['code','取件码',500,false],['address2','收件地址',200,true],['poster','联系人',30,true],['tel','手机号',11,true],['desc','备注',500,false],['tel2','\u7b2c\u4e8c\u8054\u7cfb\u65b9\u5f0f',100,false],['campus','校区',30,true]]) obj[key] = text(input[key] == null ? '' : input[key],name,max,required);
 if (!/^1[3-9][0-9]{9}$/.test(obj.tel)) fail('手机号格式不正确');
 if (!config.campuses.includes(obj.campus)) fail('该校区不在服务范围');
 const phases = deliveryAddress.phasesOf(config.locations);
 const addressPhase = text(input.addressPhase == null ? '' : input.addressPhase, '配送地点', 30);
 if (addressPhase) {
  if (!phases.includes(addressPhase)) fail('所选地点不在可选范围内');
  const prefix = deliveryAddress.phaseOf(obj.address2, obj.campus, phases);
  if (prefix && prefix !== addressPhase) fail('收件地址与所选地点不一致');
  obj.addressPhase = addressPhase;
 }
 obj.address2 = text(deliveryAddress.resolve({ MAIL_OBJ:obj, MAIL_FORMS:forms }, phases),'收件地址',200,true);
 const resolvedPhase = deliveryAddress.phaseOf(obj.address2, obj.campus, phases);
 if (resolvedPhase) obj.addressPhase = resolvedPhase;
 if (input.urgent != null && typeof input.urgent !== 'boolean') fail('加急参数无效'); obj.urgent = !!input.urgent; if (obj.urgent && !config.urgentEnabled) fail('当前未开放加急服务');
 // 配送要求只随快递代取保存；其他服务类型收到即丢弃，不报错。
 if (obj.serviceType === 'take') {
  const riderGender = input.riderGender == null ? 'any' : input.riderGender;
  if (!['any', 'male', 'female'].includes(riderGender)) fail('骑手性别要求无效');
  obj.riderGender = riderGender;
  const upstairs = input.upstairs == null ? false : input.upstairs;
  if (typeof upstairs !== 'boolean') fail('送上楼要求无效');
  obj.upstairs = upstairs;
 }
 const quote = plugins.get(obj.serviceType).normalize(input, obj, config, {text,images,fail});
 let totalFee = quote.totalFee;
 // 上楼费（快递代取）：选了「需要送上楼」时才收，给骑手的额外费用；骑手接单前可见，计入订单总价。
 // 金额由发布人自定义，最多 20 元、两位小数（上限防止误填与刷单）。没选送上楼时一律清零。
 if (obj.serviceType === 'take') {
  const raw = obj.upstairs === true ? (input.tip == null || input.tip === '' ? '0' : String(input.tip).trim()) : '0';
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(raw)) fail('上楼费须在0至20元之间，最多两位小数');
  const tipFee = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(tipFee) || tipFee < 0 || tipFee > 2000) fail('上楼费须在0至20元之间，最多两位小数');
  obj.tip = tipFee / 100;
  if (tipFee) { totalFee += tipFee; obj.price = totalFee / 100; }
 }
 if (!Number.isSafeInteger(totalFee) || totalFee < 1 || totalFee > 1000000) fail('本单合计（跑腿费加上楼费）须在1至10000元之间，请调整跑腿费');
 // 接单截止允许发布者直接设置；仅传期待送达时间段时默认设为最晚送达前 10 分钟。
 // 状态机只认 endTime。
 const deliveryMinutes = obj.urgent ? config.urgentMinutes : config.deliveryMinutes;
 const deliveryMs = (Number.isFinite(deliveryMinutes) && deliveryMinutes > 0 ? deliveryMinutes : 60) * 60000;
 const windowText = deliveryMs >= 3600000 ? Math.round(deliveryMs / 3600000 * 10) / 10 + ' 小时' : Math.round(deliveryMs / 60000) + ' 分钟';
 let endTime = now + 3 * 86400000, expectTime = 0, expectStart = 0;
 if (input.formEnd) {
  // 「期待送达时间」是一个时间段：最早 ~ 最晚，精确到分钟。
  // 也接受旧客户端的单个时间点，此时区间起止相同。
  const raw = text(input.formEnd, '期待送达时间', 60, true);
  const [from, to] = raw.split(/\s*~\s*/);
  const startAt = wallTime(from), expectEnd = to === undefined ? startAt : wallTime(to);
  if (!Number.isFinite(startAt) || !Number.isFinite(expectEnd)) fail('期待送达时间不是有效日期与时间');
  if (expectEnd < startAt) fail('最晚送达时间须晚于最早送达时间');
  if (startAt <= now) fail('最早送达时间须在未来');
  if (expectEnd <= now + deliveryMs) fail('最晚送达时间至少要留出 ' + windowText + ' 的配送时间');
  if (expectEnd > now + 7 * 86400000) fail('期待送达时间须在未来7天内');
  expectStart = startAt; expectTime = expectEnd;
  endTime = expectEnd - 10 * 60000;
  if (endTime <= now) fail('最晚送达时间须在当前时间10分钟后');
 }
 if (input.endAt) {
  const rawEnd = text(input.endAt, '接单截止时间', 30, true);
  const cutoff = wallTime(rawEnd);
  if (!Number.isFinite(cutoff)) fail('接单截止时间不是有效日期与时间');
  if (cutoff <= now) fail('接单截止时间须在未来');
  if (cutoff > now + 7 * 86400000) fail('接单截止时间须在未来7天内');
  if (expectTime > 0 && cutoff > expectTime) fail('接单截止时间不能晚于最晚送达时间');
  endTime = cutoff;
 }
 if (!Number.isFinite(endTime) || endTime <= now || endTime > now + 7 * 86400000) fail('接单截止时间须在未来7天内');
 const normalized = Object.keys(obj).filter(k => !['imgUrl','imgUrls'].includes(k)).map(mark => ({ mark, title:mark, type:typeof obj[mark] === 'number' ? 'digit' : typeof obj[mark] === 'boolean' ? 'switch' : 'text', val:obj[mark] })); normalized.push({mark:'img',title:'相关图片',type:'image',val:obj.imgUrls}); if (input.formEnd) normalized.push({mark:'formEnd',title:'期待送达时间',type:'date',val:input.formEnd}); if (input.endAt) normalized.push({mark:'endAt',title:'接单截止时间',type:'date',val:input.endAt});
 return { obj, forms:normalized, totalFee, endTime, expectTime, expectStart, schemaVersion:2,
  ruleSnapshot:{serviceType:obj.serviceType,pluginVersion:plugins.get(obj.serviceType).version,configVersion:config.version || 0,
   currency:'CNY',paymentMode:'offline',referenceFee:quote.referenceFee,totalFee,
   smallPrice:config.smallPrice,mediumPrice:config.mediumPrice,largePrice:config.largePrice,
   expectStart,expectEnd:expectTime,
   deliveryMinutes:obj.urgent ? config.urgentMinutes : config.deliveryMinutes,quotedAt:now} };
}
function requireOpen(config, now = Date.now()) {
 if (!config.enabled) fail('服务暂停中，可通过「意见反馈」提交问题');
 if (config.enforceBusinessHours !== true) return;
 const hour = new Date(now + 8 * 3600000).getUTCHours();
 if (!Number.isInteger(config.openHour) || !Number.isInteger(config.closeHour) || config.openHour < 0 || config.closeHour > 24
  || config.openHour >= config.closeHour || !Number.isFinite(hour) || hour < config.openHour || hour >= config.closeHour) fail('当前不在营业时间，请稍后再试');
}
const POSTER_CONTACT_KEYS = ['poster','posterPic','tel','tel2'];
function project(mail, userId, admin = false, locations) {
 mail = deliveryAddress.complete(mail);
 const mypost = !!userId && mail.MAIL_USER_ID === userId;
 const myaccept = !!userId && mail.MAIL_ACCEPT_USER_ID === userId;
 const privateAccess = admin || mypost || myaccept;
 const keys = ['_id','MAIL_ID','MAIL_STATUS','MAIL_END_TIME','MAIL_EXPECT_TIME','MAIL_EXPECT_START','MAIL_ADD_TIME','MAIL_ACCEPT_TIME','MAIL_PICKUP_TIME','MAIL_OVER_TIME','MAIL_END_AT','MAIL_MEDIA_PURGED_AT','MAIL_TOTAL_FEE','MAIL_PAYMENT_MODE','MAIL_PAY_STATUS','MAIL_CATE_ID','MAIL_CATE_NAME','MAIL_DUE_TIME','MAIL_DELIVERED_TIME','MAIL_AUTO_CONFIRM_AT','MAIL_AUTO_CONFIRMED','MAIL_VERSION','MAIL_SCHEMA_VERSION','schoolId','campusId'];
 if (privateAccess) keys.push('MAIL_PICKUP_INFO_UPDATED_AT','MAIL_BASE_FEE','MAIL_SUPPLEMENT_PAYMENTS','MAIL_PRICE_ADJUST','MAIL_MODIFY_REQUEST','MAIL_OVERDUE_DELIVERY','MAIL_OVERDUE_PENALTY','MAIL_RULE_SNAPSHOT','MAIL_FORMS','MAIL_EXCEPTION','MAIL_DELIVERY_PROOF','MAIL_PICKUP_PROOF','MAIL_PAY_STATUS','MAIL_REFUND_STATUS','MAIL_CAN_REVIEW','MAIL_REVIEWED','MAIL_REVIEW_AUTO','MAIL_EARNINGS_STATUS');
 if (admin || mypost) keys.push('MAIL_HISTORY');
 if (privateAccess) keys.push('MAIL_LOCATION_REQUEST_AT');
 if (privateAccess) keys.push('MAIL_GOODS_PURCHASE');
 if (privateAccess) keys.push('MAIL_PRIMARY_REFUND_STATUS');
 if (myaccept) keys.push('MAIL_REMIND_AT');
 const out = {}; keys.forEach(k => { if (mail[k] !== undefined) out[k] = mail[k]; });
 // Preserve safe milestone times before private history is removed. Projection
 // must not backfill the stored object or expose event notes to other readers.
 const recordedTime = (value, legacyEvent = false) => {
  let at = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  // Some old event logs store ISO dates. Numeric sentinels such as '-1' must
  // never fall through to Date.parse, which interprets them as calendar dates.
  const iso = legacyEvent && typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/);
  if (iso) {
   const wall = iso[1] + ':' + (iso[2] || '00'), calendar = new Date(wall + 'Z');
   if (Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 19) === wall) at = Date.parse(value);
  }
  return Number.isFinite(at) && at > 0 && Number.isFinite(new Date(at).getTime()) ? at : 0;
 };
 const history = (Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY : []).filter(item => item && typeof item === 'object');
 const status = Number(mail.MAIL_STATUS);
 let lastReleaseIndex = -1;
 for (let i = history.length - 1; i >= 0; i--) {
  if (['release', 'modify_reject'].includes(history[i].action)) { lastReleaseIndex = i; break; }
 }
 const cycleHistory = lastReleaseIndex >= 0 ? history.slice(lastReleaseIndex + 1) : history;
 out.MAIL_MILESTONES = {};
 for (const [field, actions] of [
  ['MAIL_ADD_TIME', ['publish']], ['MAIL_ACCEPT_TIME', ['accept']],
  ['MAIL_PICKUP_TIME', ['pickup']], ['MAIL_DELIVERED_TIME', ['deliver']],
  ['MAIL_OVER_TIME', ['confirm', 'finish', 'complete', 'admin_finish', 'resolve_complete']]
 ]) {
  if (field !== 'MAIL_ADD_TIME' && status <= 0) {
   if (mail[field] !== undefined) out[field] = 0;
   out.MAIL_MILESTONES[field] = false;
   continue;
  }
  const sourceHistory = field === 'MAIL_ADD_TIME' ? history : cycleHistory;
  const events = sourceHistory.filter(item => actions.includes(item.action) || field === 'MAIL_OVER_TIME' && item.action === 'resolve' && Number(item.status) === 9);
  const event = events.slice().reverse().find(item => recordedTime(item.at, true));
  const at = recordedTime(mail[field]) || (event ? recordedTime(event.at, true) : 0);
  if (mail[field] !== undefined || at) out[field] = at;
  // An event can prove an action even if its old timestamp is missing. Expose
  // only that fact, never its note, author or a fabricated replacement date.
  out.MAIL_MILESTONES[field] = !!at || events.length > 0;
 }
 const obj = mail.MAIL_OBJ || {};
 if (privateAccess && obj.serviceType === 'buy') out.MAIL_GOODS_PAID = !!(mail.MAIL_GOODS_PURCHASE?.receivedAt > 0);
 const plugin = Object.prototype.hasOwnProperty.call(SERVICES,obj.serviceType || 'take') ? plugins.get(obj.serviceType || 'take') : null;
 const publicFields = ['title','serviceType','small','medium','large','num','price','referencePrice','urgent','riderGender','upstairs','tip','campus',...(plugin ? plugin.publicFields : [])];
 out.MAIL_OBJ = privateAccess ? { ...obj } : Object.fromEntries(publicFields.filter(k => obj[k] !== undefined).map(k => [k,obj[k]]));
 if (!privateAccess) {
  const phases = deliveryAddress.phasesOf(locations);
  const from = String(obj.address1 || '');
  const stationNames = (locations && Array.isArray(locations.pickupStations) ? locations.pickupStations : tenantDefaults.locations.pickupStations)
   .map(station => station && station.name).filter(Boolean).sort((a, b) => b.length - a.length);
  const pickupPoints = (obj.serviceType || 'take') === 'take' ? from.split('；') : [from];
  out.MAIL_OBJ.address1 = [...new Set(pickupPoints.map(point =>
   stationNames.find(name => point.startsWith(name)) || deliveryAddress.publicArea(point, obj.campus, phases)
  ))].join('；');
  out.MAIL_OBJ.address2 = deliveryAddress.publicArea(obj.address2, obj.campus, phases);
  const phase = deliveryAddress.phaseOf(out.MAIL_OBJ.address2, '', phases);
  if (phase) out.MAIL_OBJ.addressPhase = phase;
 }
 // 订单完成后骑手不再看到发布者的称呼、头像和电话（MAIL_OBJ 与表单快照 MAIL_FORMS 都要去掉）；发布者那边由 viewMail 不再附带骑手资料。
 if (!admin && myaccept && [9,99].includes(Number(mail.MAIL_STATUS))) {
  for (const key of POSTER_CONTACT_KEYS) delete out.MAIL_OBJ[key];
  if (Array.isArray(out.MAIL_FORMS)) out.MAIL_FORMS = out.MAIL_FORMS.filter(item => !(item && POSTER_CONTACT_KEYS.includes(item.mark)));
 }
 out.mypost = mypost; out.myaccept = myaccept;
 out.status = LABELS[mail.MAIL_STATUS] || '状态未知'; if (mail.MAIL_STATUS === 0 && mail.MAIL_END_TIME < Date.now()) out.status = '已过期';
 out.overdue = [1, 3, 4].includes(mail.MAIL_STATUS) && mail.MAIL_DUE_TIME > 0 && mail.MAIL_DUE_TIME < Date.now();
 const exception = mail.MAIL_EXCEPTION && typeof mail.MAIL_EXCEPTION === 'object' ? mail.MAIL_EXCEPTION : null;
 const exceptionEvent = history.filter(item => item.action === 'exception').slice(-1)[0];
 const exceptionRole = exception && (exception.applicantRole || exceptionEvent && exceptionEvent.actor) || '';
 out.MAIL_EXCEPTION_CAN_RESOLVE = !admin && !!userId && Number(mail.MAIL_STATUS) === 3 && !!exception && !exception.requiresReview && !exception.feedbackId && exception.reason !== '管理员介入'
  && (exception.applicantUserId ? exception.applicantUserId === userId : exceptionRole === 'poster' ? mypost : exceptionRole === 'rider' ? myaccept : false);
 if (privateAccess && out.MAIL_EXCEPTION && typeof out.MAIL_EXCEPTION === 'object') {
  const { applicantUserId, resolvedBy, ...safeException } = out.MAIL_EXCEPTION;
  out.MAIL_EXCEPTION = safeException;
 }
 if (privateAccess && out.MAIL_MODIFY_REQUEST && typeof out.MAIL_MODIFY_REQUEST === 'object') {
  const req = out.MAIL_MODIFY_REQUEST;
  out.MAIL_MODIFY_REQUEST = {
   status: req.status || '', summary: req.summary || '', id: req.id || String(req.at || ''),
   timeChanged: !!req.timeChanged, oldExpectStart: req.oldExpectStart || 0, oldExpectTime: req.oldExpectTime || 0,
   newExpectStart: req.newExpectStart || 0, newExpectTime: req.newExpectTime || 0,
   oldPickup: req.oldPickup || '', newPickup: req.newPickup || '',
   oldAddress2: req.oldAddress2 || '', newAddress2: req.newAddress2 || '',
   at: req.at || 0, respondedAt: req.respondedAt || 0
  };
 }
 if (privateAccess && Array.isArray(out.MAIL_SUPPLEMENT_PAYMENTS)) {
  out.MAIL_SUPPLEMENT_PAYMENTS = out.MAIL_SUPPLEMENT_PAYMENTS.filter(item => item && typeof item === 'object').map(item => ({
   payNo: item.payNo || '', amount: Number(item.amount) || 0, status: item.status || '', count: Number(item.count) || 0,
   createdAt: Number(item.createdAt) || 0, paidAt: Number(item.paidAt) || 0, refundOnly: item.refundOnly === true
  }));
 }
 const progressMap = { 0: 0, 1: 1, 4: 2, 2: 3, 9: 4 };
 out.progressStep = progressMap[mail.MAIL_STATUS] === undefined || mail.MAIL_STATUS === 0 && mail.MAIL_END_TIME <= Date.now() ? -1 : progressMap[mail.MAIL_STATUS];
 // This identifies the current stage only; preceding milestones require their
 // own timestamps/events and must not be inferred from an admin-closed order.
 out.progressLabels = ['已发布', '已接单', obj.serviceType === 'buy' ? '已购齐' : '已取件', '已送达', '已完成'];
 return out;
}
const SUPPLEMENT_WINDOW_MS = 30 * 60000;
function supplementDeadline(adjust) {
 return Number(adjust && adjust.respondedAt) > 0 ? Number(adjust.respondedAt) + SUPPLEMENT_WINDOW_MS : 0;
}
function stationOf(pickupPoint, pickupStations) {
 const stations = Array.isArray(pickupStations) && pickupStations.length ? pickupStations : tenantDefaults.locations.pickupStations;
 const text = String(pickupPoint || '').trim();
 if (!text) return '';
 const ordered = stations.filter(s => s && typeof s.name === 'string' && s.name.trim()).slice().sort((a, b) => b.name.length - a.name.length);
 const byName = ordered.find(s => text.startsWith(s.name.trim()));
 if (byName) return byName.name.trim();
 const byCourier = ordered.filter(s => Array.isArray(s.list) && s.list.some(k => {
  const kw = String(k || '').trim();
  return kw && (text === kw || text.includes(kw));
 }));
 return byCourier.length === 1 ? byCourier[0].name.trim() : '';
}
function pickupChangedAcrossStation(oldPoints, newPoints, pickupStations) {
 const a = (Array.isArray(oldPoints) ? oldPoints : []).map(x => String(x || '').trim()).filter(Boolean);
 const b = (Array.isArray(newPoints) ? newPoints : []).map(x => String(x || '').trim()).filter(Boolean);
 if (a.length === b.length && a.every((v, i) => v === b[i])) return false;
 if (a.length === b.length) {
  for (let i = 0; i < a.length; i++) {
   if (a[i] === b[i]) continue;
   const oldS = stationOf(a[i], pickupStations), newS = stationOf(b[i], pickupStations);
   if (!oldS || !newS || oldS !== newS) return true;
  }
  return false;
 }
 const all = [...a, ...b].map(p => stationOf(p, pickupStations));
 return all.some(s => !s) || new Set(all).size > 1;
}
function canCompleteException(mail) {
 const proof = mail.MAIL_DELIVERY_PROOF;
 return !!(!goodsPaymentPending(mail) && mail.MAIL_ACCEPT_USER_ID && mail.MAIL_ACCEPT_USER_ID !== mail.MAIL_USER_ID && mail.MAIL_DELIVERED_TIME > 0
  && proof && (proof.mode === 'face' || proof.video || Array.isArray(proof.images) && proof.images.length));
}
function goodsPaymentPending(mail) {
 return mail.MAIL_OBJ?.serviceType === 'buy' && !(mail.MAIL_GOODS_PURCHASE?.receivedAt > 0);
}
function goodsPurchase(value, images, now) {
 const amount = Math.round(Number(value) * 100);
 if (typeof value !== 'string' || !/^\d{1,5}(?:\.\d{1,2})?$/.test(value) || amount < 1 || amount > 1000000) fail('请填写实际商品款，金额须为0.01至10000元');
 if (!images.length) fail('请上传商品小票照片');
 return {amount,images,recordedAt:now,receivedAt:0};
}
module.exports = { SUPPLEMENT_WINDOW_MS, supplementDeadline, ACTIVE, LABELS, SERVICES, MAX_IMAGES, MAX_VIDEOS, text, images, videos, wallTime, validateForms, requireOpen, project, fail, stationOf, pickupChangedAcrossStation, canCompleteException, goodsPaymentPending, goodsPurchase };
