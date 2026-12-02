'use strict';
const Base = require('./base_project_service.js');
const MailModel = require('../model/mail_model.js');
const UserModel = require('../model/user_model.js');
const ConfigService = require('./operation_config_service.js');
const store = require('./operation_store.js');
const rules = require('./order_rules.js');
const profileRules = require('./profile_rules.js');
const Agreements = require('../public/agreement_versions.js');
const media = require('./private_media_service.js');
const TenantService = require('./tenant_service.js');
const deliveryAddress = require('./delivery_address.js');
const sameRequestAction = (seenAction, action) => seenAction === action
 || action === 'modify' && ['modify', 'modify_propose'].includes(seenAction)
 || action === 'modify_respond' && ['modify_agree', 'modify_reject'].includes(seenAction);
const REQUEST_ROUTES = {publish:'mail/insert',edit:'mail/edit',accept:'mail/accept',pickup:'mail/pickup',cancel:'mail/cancel',release:'mail/release',modify:'mail/modify',modify_propose:'mail/modify',modify_respond:'mail/modify_respond',modify_agree:'mail/modify_respond',modify_reject:'mail/modify_respond',deliver:'mail/deliver',overdue_reason:'mail/overdue_reason',correct_pickup:'mail/correct_pickup',update_proof:'mail/update_proof',price_propose:'mail/price_propose',price_respond:'mail/price_respond',price_paid:'mail/price_pay_status',confirm:'mail/finish',exception:'mail/exception',resolve_exception:'mail/resolve_exception',remind:'mail/remind',auto_confirm:'mail/auto_confirm',archive:'mail/del',hold:'admin/operations_hold',resolve:'admin/operations_resolve',overdue_penalty:'admin/operations_overdue_penalty',admin_delete:'admin/operations_delete_order'};
Object.assign(REQUEST_ROUTES,{request_delivery_location:'mail/request_delivery_location',buy_receipt:'mail/buy_receipt',confirm_goods_payment:'mail/confirm_goods_payment'});
// 送达后 8 小时内未确认收货，由订单维护任务自动确认。
const AUTO_CONFIRM_MS = 8 * 3600000;
// 订单完成满 12 小时仍未评价的一方，由系统自动评 5 星；订单仍留在「已完成」，直到本人删除。
const REVIEW_WINDOW_MS = 12 * 3600000;
// 「提醒发布人收货」的冷却：同一订单 5 分钟内只允许提醒一次，避免刷消息。
const REMIND_COOLDOWN_MS = 5 * 60000;
// 价格协商：骑手到快递点发现包裹比所选大小大，可在取件前申请调价，由发布人同意或拒绝。
// 每单最多申请 3 次；提交取件凭证即视为确认包裹大小，此后不能再调价。
const PRICE_ADJUST_MAX = 3;
const yuan = cents => (cents / 100).toFixed(2);
class MailService extends Base {
 getStatusDesc(mail) { return rules.project(mail, '').status; }
 getFormObj(forms) { return Object.fromEntries((forms || []).map(x => [x.mark,x.val])); }
 // 待审核（0）即可发单，接单仍需审核通过（1）；审核未过与被停用不可操作。
 async _user(userId, options = {}) {
  if (!userId) this.AppError('请先登录');
  const user = await UserModel.getOne({ USER_MINI_OPENID:userId });
  const allowed = user && (options.allowPending ? [0, 1].includes(user.USER_STATUS) : user.USER_STATUS === 1);
  if (!allowed) this.AppError(options.allowPending ? '请先提交注册资料，或联系管理员解除停用' : '请先完成注册审核，或联系管理员解除停用');
  if (!profileRules.isReady(user)) this.AppError('请先微信登录并补全个人资料');
  return user;
 }
 async _actor(tx, actor) {
  if (actor.adminId) { const admin = await store.get(tx,'admin',actor.adminId); const tenant = require('../../../framework/tenancy/tenant_context.js'); if (!tenant.isAdminEnabled(admin) || admin._pid !== this.getProjectId()) this.AppError('管理员已停用'); return admin; }
  const user = await store.get(tx,'user',actor.user._id);
  const allowed = user && user._pid === this.getProjectId() && user.USER_MINI_OPENID === actor.userId
   && (actor.allowPending ? [0, 1].includes(user.USER_STATUS) : user.USER_STATUS === 1);
  if (!allowed) this.AppError('用户状态已变更');
  if (!profileRules.isReady(user)) this.AppError('请先微信登录并补全个人资料');
  return user;
 }
 // 联系电话只能使用账号登记号码；在事务内用最新用户资料核对。
 _assertOrderPhone(user, phone) {
  const registered = String(user.USER_MOBILE || '').trim();
  if (!/^1[3-9][0-9]{9}$/.test(registered) || String(phone || '').trim() !== registered) this.AppError('订单手机号须使用注册手机号，不可修改，请刷新后重试');
  return registered;
 }
 _request(value) { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(value)) this.AppError('请求标识无效，请刷新后重试'); return value; }
 _isExceptionApplicant(mail, userId) {
  const exception = mail.MAIL_EXCEPTION;
  if (!exception || typeof exception !== 'object' || !userId || exception.requiresReview || exception.feedbackId) return false;
  if (exception.applicantUserId) return exception.applicantUserId === userId;
  if (exception.reason === '管理员介入') return false;
  const event = (Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY : []).filter(item => item && item.action === 'exception').slice(-1)[0];
  return !!event && (event.actor === 'poster' && mail.MAIL_USER_ID === userId || event.actor === 'rider' && mail.MAIL_ACCEPT_USER_ID === userId);
 }
 async replayRequest(userId, action, input) {
  this._request(input.requestId);
  const seen = await store.get(store.database(), 'order_request', store.key(this.getProjectId(), userId, input.requestId));
  if (!seen || !seen.sourceFingerprint) return null;
  await this._user(userId, { allowPending: ['publish','edit','archive','cancel','release','modify'].includes(action) });
  if (seen._pid !== this.getProjectId() || !sameRequestAction(seen.action, action) || action !== 'publish' && seen.orderId !== input.id
   || seen.sourceFingerprint !== store.key(input)) this.AppError('相同请求标识不能提交不同内容');
  const mail = await store.get(store.database(), 'mail', seen.orderId);
  if (!mail || mail._pid !== this.getProjectId()) this.AppError('订单记录暂不可用，请联系管理员核对');
  return action === 'publish' ? {id:mail.MAIL_ID,_id:seen.orderId,fee:mail.MAIL_TOTAL_FEE/100,paymentMode:mail.MAIL_PAYMENT_MODE}
   : {id:seen.orderId,statusDesc:this.getStatusDesc(mail)};
 }
 async _seed(userId, role) {
  if (await store.get(store.database(), 'order_quota', store.scopeKey(this.getProjectId(), userId, role))) return [];
  const rows = await MailModel.getAll({ [role === 'rider' ? 'MAIL_ACCEPT_USER_ID' : 'MAIL_USER_ID']:userId, MAIL_ADMIN_DELETED:['<>',true], MAIL_STATUS:['in',role === 'rider' ? rules.ACTIVE : [-1,0,...rules.ACTIVE]] },'_id',{},1000);
  if (rows.length >= 1000) this.AppError('历史在途订单数量异常，请先完成配额核验');
  return rows.map(x => x._id);
 }
 async _quota(tx, userId, role, orderId, add, maximum, seed = []) {
  const id = store.scopeKey(this.getProjectId(),userId,role); const old = await store.get(tx,'order_quota',id);
  if (!old && !add) return;
  let active = [...new Set(old && old.active || seed)].filter(x => x !== orderId);
  // A legacy seed was read before the transaction. Recheck it in the transaction
  // so a concurrent completion/cancellation cannot reserve a dead slot forever.
  if (add && (!old || active.length >= maximum)) {
   const current = [];
   for (const candidate of active) {
    const row = await store.get(tx, 'mail', candidate);
    if (row && row.MAIL_ADMIN_DELETED !== true && row._pid === this.getProjectId() && row[role === 'rider' ? 'MAIL_ACCEPT_USER_ID' : 'MAIL_USER_ID'] === userId
     && (rules.ACTIVE.includes(row.MAIL_STATUS) || role === 'poster' && [-1,0].includes(row.MAIL_STATUS) && row.MAIL_END_TIME > Date.now())) current.push(candidate);
   }
   active = current;
  }
  if (add) { if (active.length >= maximum) this.AppError('当前进行中的订单已达上限'); active.push(orderId); }
  await store.set(tx,'order_quota',id,{ _pid:this.getProjectId(), userId, role, active, updatedAt:Date.now() });
 }
 async _record(tx, mail, actor, action, requestId, note = '', fingerprint = '', sourceFingerprint = '', message = null) {
  await store.assertRequestScope(tx,this.getProjectId(),actor.adminId || actor.userId,REQUEST_ROUTES[action] || action,requestId);
  const now = Date.now(); const version = Number(mail.MAIL_VERSION || 0) + 1;
  const event = { id:store.key(mail._id,version), action, status:mail.MAIL_STATUS, at:now, actor:actor.system ? 'system' : actor.adminId ? 'admin' : actor.userId === mail.MAIL_USER_ID ? 'poster' : 'rider', note };
  mail.MAIL_VERSION = version; mail.MAIL_EDIT_TIME = now;
  mail.workerShard=parseInt(store.key(mail._id).slice(0,8),16)%16;
  mail.MAIL_HISTORY = [...(Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY : []),event].slice(-100);
  await store.set(tx,'mail',mail._id,mail);
  await store.set(tx,'order_event',event.id,{ _pid:this.getProjectId(), orderId:mail._id, ...event, proof:mail.MAIL_DELIVERY_PROOF || null, exception:mail.MAIL_EXCEPTION || null, actorId:actor.adminId || actor.userId });
  await store.set(tx,'order_request',store.key(this.getProjectId(),actor.adminId || actor.userId,requestId),{ _pid:this.getProjectId(), orderId:mail._id, action, fingerprint, sourceFingerprint, createdAt:now });
  // Only an opaque revision leaves the server. The signal and order commit
  // together; 64 shards avoid a single global counter on every order write.
  const shard = parseInt(store.key(mail._id).slice(0, 8), 16) % 64;
  const scope = store.scope();
  await store.set(tx, 'order_feed', scope ? store.scopeKey(this.getProjectId(), 'feed', shard) : this.getProjectId() + '_' + shard, {
   _pid: this.getProjectId(), shard, revision: event.id, updatedAt: now
  });
  const title = message && message.title || (action === 'update_proof' ? '送达凭证已更新' : '订单状态更新');
  const content = message && message.content || (action === 'update_proof' ? '骑手已更新送达说明或照片，请核对后确认收货' : rules.LABELS[mail.MAIL_STATUS]);
  const recipients = message && Array.isArray(message.recipients)
   ? message.recipients
   : message && message.only === 'poster'
    ? [mail.MAIL_USER_ID]
    : message && message.only === 'rider'
     ? [mail.MAIL_ACCEPT_USER_ID]
     : [mail.MAIL_USER_ID, mail.MAIL_ACCEPT_USER_ID];
  for (const userId of new Set(recipients.filter(Boolean))) {
   await store.set(tx,'notification',store.key(event.id,userId),{ _pid:this.getProjectId(), userId, orderId:mail._id, title, content, action, createdAt:now, read:false, delivery:'pending', attempts:0, nextAttemptAt:now });
  }
 }
 async insertMail(userId, input) {
  const user = await this._user(userId, {allowPending:true}), now = Date.now();
  this._request(input.requestId); const fingerprint=store.key(input);
  const id = store.key(this.getProjectId(),userId,input.requestId), seed = await this._seed(userId,'poster');
  return store.transaction(async tx => {
   const currentUser = await this._actor(tx,{userId,user,allowPending:true}); const old = await store.get(tx,'mail',id);
   if (old) { if (old.MAIL_PUBLISH_FINGERPRINT!==fingerprint) this.AppError('相同请求标识不能提交不同内容'); if (old._pid !== this.getProjectId() || old.MAIL_USER_ID !== userId) this.AppError('订单标识冲突'); return {id:old.MAIL_ID,_id:id,fee:old.MAIL_TOTAL_FEE/100,paymentMode:old.MAIL_PAYMENT_MODE}; }
   if (!Agreements.currentUser(currentUser.USER_AGREEMENTS)) this.AppError('请到个人资料阅读并确认新版用户服务协议与隐私政策后再发单');
   if (store.scope()?.campus?.enabled === false || !TenantService.isPublicCampus(store.scope() || {})) this.AppError('该校区暂未开放发单');
   if(await store.get(tx,'order_request',store.key(this.getProjectId(),userId,input.requestId)))this.AppError('请求标识已被使用');
   await store.assertRequestOpen(tx,this.getProjectId(),userId,REQUEST_ROUTES.publish,input.requestId);
   await store.limitInTransaction(tx,this.getProjectId(),userId,'publish',10,60000);
   const config = await new ConfigService().getConfig(tx);
   if (config.paymentMode === 'unavailable') this.AppError('微信支付暂不可用，订单未发布，请联系管理员');
   const normalized=rules.validateForms(input.forms,config,Date.now());this._assertOrderPhone(currentUser,normalized.obj.tel);rules.requireOpen(config,Date.now());
   if (config.paymentMode === 'wechat') require('./payment_service.js').assertWechatEarningsAmount(normalized.totalFee);
   await this._quota(tx,userId,'poster',id,true,config.maxOpenOrders,seed);
   const orderNo = 'MAIL' + id.slice(0, 28);
   const mail = { _id:id,_pid:this.getProjectId(),MAIL_ID:orderNo,MAIL_PUBLISH_FINGERPRINT:fingerprint,MAIL_STATUS:['wechat','adapay'].includes(config.paymentMode) ? -1 : 0,MAIL_USER_ID:userId,MAIL_USER_NAME:user.USER_NAME,MAIL_ACCEPT_USER_ID:'',MAIL_ORDER:9999,MAIL_CATE_ID:rules.SERVICES[normalized.obj.serviceType].id,MAIL_CATE_NAME:rules.SERVICES[normalized.obj.serviceType].name,MAIL_OBJ:normalized.obj,MAIL_FORMS:normalized.forms,MAIL_END_TIME:normalized.endTime,MAIL_EXPECT_START:normalized.expectStart,MAIL_EXPECT_TIME:normalized.expectTime,MAIL_TOTAL_FEE:normalized.totalFee,MAIL_PAYMENT_MODE:config.paymentMode,MAIL_PAY_NO:['wechat','adapay'].includes(config.paymentMode) ? orderNo : '',MAIL_PAY_STATUS:0,MAIL_ADD_TIME:now,MAIL_ACCEPT_TIME:0,MAIL_OVER_TIME:0,MAIL_DELIVERY_MINUTES:normalized.obj.urgent ? config.urgentMinutes : config.deliveryMinutes };
   mail.MAIL_SCHEMA_VERSION=normalized.schemaVersion; mail.MAIL_RULE_SNAPSHOT=normalized.ruleSnapshot;
   await this._record(tx,mail,{userId},'publish',input.requestId,['wechat','adapay'].includes(config.paymentMode) ? '待支付，尚未发布' : '发布订单；线下结算',fingerprint,input._sourceFingerprint || '');
   return {id:mail.MAIL_ID,_id:id,fee:normalized.totalFee/100,paymentMode:config.paymentMode};
  });
 }
 _buildModifyPatch(mail, input, config) {
  const oldObj = mail.MAIL_OBJ || {}, state = Number(mail.MAIL_STATUS);
  const serviceType = oldObj.serviceType || 'take';
  const nextObj = JSON.parse(JSON.stringify(oldObj));
  const phases = deliveryAddress.phasesOf(config.locations);
  const address2 = input.address2 !== undefined ? rules.text(input.address2, '收件地址', 200, true) : String(oldObj.address2 || '').trim();
  let addressPhase = input.addressPhase !== undefined ? rules.text(input.addressPhase, '配送地点', 30) : String(oldObj.addressPhase || '').trim();
  if (addressPhase) {
   if (!phases.includes(addressPhase)) this.AppError('所选地点不在可选范围内');
   const prefix = deliveryAddress.phaseOf(address2, nextObj.campus, phases);
   if (prefix && prefix !== addressPhase) this.AppError('收件地址与所选地点不一致');
  }
  const resolvedPhase = deliveryAddress.phaseOf(address2, nextObj.campus, phases);
  if (resolvedPhase) addressPhase = resolvedPhase;
  else if (input.address2 !== undefined && input.addressPhase === undefined) addressPhase = '';
  nextObj.address2 = rules.text(deliveryAddress.resolve({ MAIL_OBJ: { ...nextObj, address2, addressPhase }, MAIL_FORMS: [] }, phases), '收件地址', 200, true);
  if (deliveryAddress.phaseOf(nextObj.address2, nextObj.campus, phases)) nextObj.addressPhase = deliveryAddress.phaseOf(nextObj.address2, nextObj.campus, phases);
  else if (addressPhase) nextObj.addressPhase = addressPhase;
  else delete nextObj.addressPhase;
  if (input.poster !== undefined) nextObj.poster = rules.text(input.poster, '联系人', 30, true);
  if (input.tel !== undefined) {
   nextObj.tel = rules.text(input.tel, '手机号', 11, true);
   if (!/^1[3-9][0-9]{9}$/.test(nextObj.tel)) this.AppError('手机号格式不正确');
  }
  if (input.tel2 !== undefined) nextObj.tel2 = rules.text(input.tel2, '第二联系方式', 100, false);
  if (input.desc !== undefined) nextObj.desc = rules.text(input.desc, '备注', 500, false);
  const oldPackages = Array.isArray(oldObj.packages) ? oldObj.packages : [];
  let oldPoints = [], newPoints = [], pickupChanged = false, proofChanged = false;
  if (oldPackages.length) {
   oldPoints = oldPackages.map(item => String(item && item.pickupPoint || oldObj.address1 || '').trim());
   if (input.packages !== undefined) {
    if (!Array.isArray(input.packages) || input.packages.length !== oldPackages.length) this.AppError('修改订单不能增减包裹数量');
    const updated = oldPackages.map((prev, index) => {
     const item = input.packages[index];
     if (!item || typeof item !== 'object') this.AppError('包裹信息格式错误');
     const pickupPoint = item.pickupPoint !== undefined ? rules.text(item.pickupPoint, '第' + (index + 1) + '件包裹的取件点', 100, true) : String(prev.pickupPoint || '').trim();
     if (state === 4 && pickupPoint !== String(prev.pickupPoint || '').trim()) this.AppError('骑手已取件，暂不能修改取件点，可修改送达地址、取件码或联系信息');
     const code = serviceType === 'take' ? (item.code !== undefined ? rules.text(item.code, '第' + (index + 1) + '件包裹的取件码（最多200字）', 200, false) : String(prev.code || '').trim()) : '';
     const images = serviceType === 'take' ? (item.images !== undefined ? rules.images(item.images) : (Array.isArray(prev.images) ? prev.images.slice() : [])) : [];
     if (serviceType === 'take') {
      if (code && images.length) this.AppError('第' + (index + 1) + '件包裹取件码和截图只能选一种');
      if (!code && !images.length) this.AppError('第' + (index + 1) + '件包裹请填写取件码或上传取件截图');
     }
     const note = item.note !== undefined ? rules.text(item.note, '备注', 300, false) : String(prev.note || '');
     if (pickupPoint !== String(prev.pickupPoint || '').trim()) pickupChanged = true;
     if (code !== String(prev.code || '') || JSON.stringify(images) !== JSON.stringify(prev.images || [])) proofChanged = true;
     return { type: prev.type, price: prev.price, pickupPoint, code, note, images };
    });
    nextObj.packages = updated;
    nextObj.address1 = [...new Set(updated.map(item => item.pickupPoint))].join('；');
    if (serviceType === 'take') {
     const allImages = updated.reduce((all, item) => all.concat(item.images || []), []);
     if (allImages.length > 10) this.AppError('图片必须先成功上传，最多10张');
     nextObj.code = updated.map(item => item.code).filter(Boolean).join('\n');
     nextObj.imgUrls = allImages.slice(0, 10);
     nextObj.imgUrl = nextObj.imgUrls[0] || '';
    }
   }
   newPoints = (nextObj.packages || oldPackages).map(item => String(item && item.pickupPoint || nextObj.address1 || '').trim());
  } else {
   oldPoints = [String(oldObj.address1 || '').trim()].filter(Boolean);
   if (input.address1 !== undefined) {
    const address1 = rules.text(input.address1, '取件点', 100, true);
    if (state === 4 && address1 !== String(oldObj.address1 || '').trim()) this.AppError('骑手已取件，暂不能修改取件点，可修改送达地址、取件码或联系信息');
    if (address1 !== String(oldObj.address1 || '').trim()) pickupChanged = true;
    nextObj.address1 = address1;
   }
   if (serviceType === 'take') {
    if (input.code !== undefined) nextObj.code = rules.text(input.code, '取件码', 500, false);
    if (input.img !== undefined) { nextObj.imgUrls = rules.images(input.img); nextObj.imgUrl = nextObj.imgUrls[0] || ''; }
    if (!nextObj.code && !(nextObj.imgUrls && nextObj.imgUrls.length)) this.AppError('请填写取件码或上传取件截图');
    if (nextObj.code !== String(oldObj.code || '') || JSON.stringify(nextObj.imgUrls || []) !== JSON.stringify(oldObj.imgUrls || [])) proofChanged = true;
   }
   newPoints = [String(nextObj.address1 || '').trim()].filter(Boolean);
  }
  const changeList = [];
  const timePatch = {};
  if (input.riderGender !== undefined) {
   if (serviceType !== 'take' || !['any','male','female'].includes(input.riderGender)) this.AppError('骑手性别限制无效');
   if (input.riderGender !== (oldObj.riderGender || 'any')) this.AppError('骑手接单后不可修改性别限制');
  }
  if (input.upstairs !== undefined) {
   if (serviceType !== 'take' || typeof input.upstairs !== 'boolean') this.AppError('是否上楼须为有效选项');
   nextObj.upstairs = input.upstairs;
   if (nextObj.upstairs !== !!oldObj.upstairs) changeList.push('送上楼：' + (nextObj.upstairs ? '需要' : '不需要') + '（原订单金额不变）');
  }
  if (input.formEnd !== undefined && String(input.formEnd).trim()) {
   const raw = rules.text(input.formEnd,'期望送达时间',60,true), parts = raw.split(/\s*~\s*/);
   const start = rules.wallTime(parts[0]), end = rules.wallTime(parts[1] === undefined ? parts[0] : parts[1]);
   if (parts.length > 2 || !Number.isFinite(start) || !Number.isFinite(end) || end < start) this.AppError('请选择有效的期望送达时间段');
   if (start !== Number(mail.MAIL_EXPECT_START) || end !== Number(mail.MAIL_EXPECT_TIME)) {
    if (state !== 1 || Number(mail.MAIL_PICKUP_TIME) > 0) this.AppError('取件后不可修改期望送达时间');
    const now = Date.now();
    if (start <= now || end <= now || end > now + 7*86400000 || end-start < 10*60000) this.AppError('新的期望送达时间须在未来7天内，区间至少10分钟');
    Object.assign(timePatch,{MAIL_EXPECT_START:start,MAIL_EXPECT_TIME:end,MAIL_DUE_TIME:end,MAIL_OVERDUE_NOTIFIED:false});
    changeList.push('期望送达时间：' + raw);
   }
  }
  if (pickupChanged) changeList.push('取件点：' + (oldObj.address1 || '') + ' → ' + (nextObj.address1 || ''));
  if (proofChanged) changeList.push('取件码/截图已更新');
  if (nextObj.address2 !== String(oldObj.address2 || '') || (nextObj.addressPhase || '') !== String(oldObj.addressPhase || '')) changeList.push('送达地址：' + nextObj.address2);
  if (nextObj.poster !== String(oldObj.poster || '') || nextObj.tel !== String(oldObj.tel || '') || String(nextObj.tel2 || '') !== String(oldObj.tel2 || '')) changeList.push('联系人信息已更新');
  if (String(nextObj.desc || '') !== String(oldObj.desc || '')) changeList.push('备注已更新');
  if (!changeList.length) this.AppError('订单信息未发生变化');
  const patchMap = { address1: nextObj.address1, address2: nextObj.address2, addressPhase: nextObj.addressPhase || '', poster: nextObj.poster, tel: nextObj.tel, tel2: nextObj.tel2 || '', desc: nextObj.desc || '', code: nextObj.code || '', img: nextObj.imgUrls || [], packages: nextObj.packages || [] };
  if (input.riderGender !== undefined) patchMap.riderGender=nextObj.riderGender;
  if (input.upstairs !== undefined) patchMap.upstairs=nextObj.upstairs;
  if (input.formEnd !== undefined && String(input.formEnd).trim()) patchMap.formEnd=String(input.formEnd).trim();
  const existing = Array.isArray(mail.MAIL_FORMS) ? mail.MAIL_FORMS : [];
  const nextForms = existing.filter(item => item && item.mark !== 'addressPhase' && (!Object.prototype.hasOwnProperty.call(patchMap, item.mark))).map(item => ({ ...item }));
  for (const item of existing) {
   if (item && Object.prototype.hasOwnProperty.call(patchMap, item.mark) && item.mark !== 'addressPhase') {
    nextForms.push({ ...item, val: patchMap[item.mark] });
   }
  }
  if (nextObj.addressPhase) nextForms.push({ mark: 'addressPhase', title: '所在地点', type: 'text', val: nextObj.addressPhase });
  for (const [mark,title,type] of [['riderGender','骑手性别','text'],['upstairs','送上楼','switch'],['formEnd','期望送达时间','date']]) {
   if (Object.prototype.hasOwnProperty.call(patchMap,mark) && !nextForms.some(item=>item.mark===mark)) nextForms.push({mark,title,type,val:patchMap[mark]});
  }
  const acrossStation = state === 1 && pickupChanged && rules.pickupChangedAcrossStation(oldPoints, newPoints, config.locations && config.locations.pickupStations);
  return { nextObj, nextForms, timePatch, pickupInfoChanged:pickupChanged || proofChanged, summary: changeList.join('；'), acrossStation, needsConfirmation: acrossStation || Object.keys(timePatch).length > 0 };
 }
 async _change(userId, id, action, input = {}, adminId = '') {
  this._request(input.requestId); if (typeof id !== 'string' || !id || id.length > 100) this.AppError('订单标识无效');
  // 发布人改单、撤销、释放、删除自己的待履约订单不要求审核通过；接单与骑手履约仍要求正常账号。
  const allowPending = ['edit','archive','cancel','release','modify'].includes(action);
  const actor = adminId ? {adminId} : {userId,allowPending,user:await this._user(userId,{allowPending})};
  const seed = action === 'accept' ? await this._seed(userId,'rider') : [];
  const result = await store.transaction(async tx => {
   const currentUser = await this._actor(tx,actor);
   const mail = await store.get(tx,'mail',id); if (!mail || mail.MAIL_ADMIN_DELETED === true || mail._pid !== this.getProjectId()) this.AppError('订单不存在'); mail._id = id;
   const seen = await store.get(tx,'order_request',store.key(this.getProjectId(),adminId || userId,input.requestId));
   if (seen) { if (seen.orderId !== id || !sameRequestAction(seen.action, action) || seen.fingerprint !== store.key(input)) this.AppError('请求标识已被使用'); return {id,statusDesc:this.getStatusDesc(mail)}; }
   await store.assertRequestOpen(tx,this.getProjectId(),adminId || userId,REQUEST_ROUTES[action],input.requestId);
   await store.limitInTransaction(tx,this.getProjectId(),adminId || userId,'order_action',30,60000);
   const config = await new ConfigService().getConfig(tx);
   const poster = mail.MAIL_USER_ID === userId, rider = mail.MAIL_ACCEPT_USER_ID === userId, oldRider = mail.MAIL_ACCEPT_USER_ID;
   const acceptedAt = mail.MAIL_ACCEPT_TIME || 0;
   const state = mail.MAIL_STATUS, now = Date.now(); let note = '', message = null, recordAction = action, extraResult = {};
   if (action !== 'accept' && !adminId && !poster && !rider) this.AppError('无权限操作该订单');
   if (action === 'pickup' && rider && state === 1) await this.expireSupplement(tx, mail, now);
   if (action === 'accept') {
    if (!Agreements.currentUser(currentUser.USER_AGREEMENTS)) this.AppError('请到个人资料阅读并确认新版用户服务协议与隐私政策后再接单');
    if (store.scope()?.campus?.enabled === false || !TenantService.isPublicCampus(store.scope() || {})) this.AppError('该校区暂未开放接单');
    rules.requireOpen(config,now);
    if (state !== 0 || mail.MAIL_ACCEPT_USER_ID) this.AppError('该订单已被接取或状态已变化，请查看其他订单');
    if (poster) this.AppError('不能接取自己发布的订单');
    if (mail.MAIL_PAYMENT_MODE === 'adapay') {
     const settlementAccount = await new (require('./adapay_account_service.js'))().requireReady(userId,tx);
     if (!Agreements.currentRider(settlementAccount)) this.AppError('请到跑腿结算页阅读并确认新版骑手协议');
    }
    if (mail.MAIL_END_TIME <= now) this.AppError('该订单已超过接单截止时间');
    if (!(mail.MAIL_PAYMENT_MODE === 'offline' || ['wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE) && mail.MAIL_PAY_STATUS === 1)) this.AppError('订单尚未确认付款，不能接单');
    if (!store.scope() && !config.campuses.includes(mail.MAIL_OBJ.campus)) this.AppError('该订单校区暂不在服务范围');
    if (!adminId) {
     const required = (mail.MAIL_OBJ || {}).riderGender;
     if (required === 'male' || required === 'female') {
      const sex = profileRules.formValue(currentUser.USER_FORMS, 'sex');
      if (!['男', '女'].includes(sex)) this.AppError('该订单有性别要求，请先在个人资料中填写性别');
      if ((required === 'female' && sex !== '女') || (required === 'male' && sex !== '男')) this.AppError('该订单仅限' + (required === 'female' ? '女生' : '男生') + '配送');
     }
    }
    await this._quota(tx,userId,'rider',id,true,config.maxActiveOrders,seed);
    // 旧版本释放时未清除提醒标记，新的履约周期必须重新提醒。
    mail.MAIL_OVERDUE_NOTIFIED = false;
    mail.MAIL_STATUS = 1; mail.MAIL_ACCEPT_USER_ID = userId; mail.MAIL_ACCEPT_USER_NAME = currentUser.USER_NAME; mail.MAIL_ACCEPT_TIME = now;
    // 期待送达时间是「最早 ~ 最晚」区间：在区间最晚时间内送达都不算超时。
    const expectEnd = Number(mail.MAIL_EXPECT_TIME) || 0;
    mail.MAIL_DUE_TIME = expectEnd > now ? expectEnd : now + (mail.MAIL_DELIVERY_MINUTES || config.deliveryMinutes) * 60000;
   } else if (action === 'pickup') {
    if (!rider || state !== 1) this.AppError('仅已接单订单可确认取件');
    if (mail.MAIL_MODIFY_REQUEST && mail.MAIL_MODIFY_REQUEST.status === 'pending') this.AppError('发布者有待确认的订单修改申请，请先处理后再取件');
    if (mail.MAIL_PRICE_ADJUST && mail.MAIL_PRICE_ADJUST.status === 'awaiting_payment') this.AppError('发布人正在支付补差价，请等待补差价完成或让对方取消后再取件');
    // 取件须留证：照片（最多10张）与视频（1段15秒）二选一，有其一即可。
    const proof = rules.images(input.images || []), video = rules.videos(input.videos || [])[0] || '';
    if (!proof.length && !video) this.AppError('取件请上传至少1张凭证照片或1段视频');
    if (mail.MAIL_OBJ?.serviceType === 'buy') {
     mail.MAIL_GOODS_PURCHASE=rules.goodsPurchase(input.goodsPaid,proof,now);
     message={title:'代买商品已购齐，待结清商品款',content:'请核对订单中的小票与实付金额。发布者支付商品款后，由骑手确认收款，订单才可完结。'};
    }
    mail.MAIL_PICKUP_PROOF = {images:proof, video, note:rules.text(input.note || '','取件说明',300,false), at:now};
    mail.MAIL_STATUS = 4; mail.MAIL_PICKUP_TIME = now;
   } else if (action === 'buy_receipt') {
    if (!rider || ![2,4].includes(state) || mail.MAIL_OBJ?.serviceType !== 'buy' || mail.MAIL_GOODS_PURCHASE) this.AppError('当前订单无法补登记商品款');
    mail.MAIL_GOODS_PURCHASE=rules.goodsPurchase(input.goodsPaid,rules.images(input.images||[]),now);
    message={title:'代买订单已补登记商品款',content:'请核对实付金额与小票，骑手确认收到商品款后订单才可完结。'};
   } else if (action === 'confirm_goods_payment') {
    if (!rider || ![2,4].includes(state) || mail.MAIL_OBJ?.serviceType !== 'buy' || !mail.MAIL_GOODS_PURCHASE || mail.MAIL_GOODS_PURCHASE.receivedAt) this.AppError('仅接单骑手可确认收到待结清的商品款');
    mail.MAIL_GOODS_PURCHASE={...mail.MAIL_GOODS_PURCHASE,receivedAt:now};
    message={title:'骑手已确认收到商品款',content:'商品款已结清，送达后可确认收货。'};
   } else if (action === 'price_propose') {
    if (!['offline','adapay'].includes(mail.MAIL_PAYMENT_MODE)) this.AppError('当前支付方式暂不支持协商调价');
    if (mail.MAIL_PAYMENT_MODE === 'adapay' && mail.MAIL_PAY_STATUS !== 1) this.AppError('订单尚未完成首笔付款，暂不能申请调价');
    if (!rider || state !== 1) this.AppError('仅已接单、尚未提交取件凭证的骑手可申请调价');
    if ((mail.MAIL_OBJ.serviceType || 'take') !== 'take') this.AppError('仅快递代取订单可申请调价');
    const old = mail.MAIL_PRICE_ADJUST || null;
    if (old && ['pending','awaiting_payment'].includes(old.status)) this.AppError('上一次调价申请尚未处理，请等待发布人回复');
    const count = Number(old && old.count || 0);
    if (count >= PRICE_ADJUST_MAX) this.AppError('本单调价申请已达' + PRICE_ADJUST_MAX + '次，如有争议请提交异常');
    const raw = String(input.price == null ? '' : input.price).trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) this.AppError('请填写有效的新价格（最多两位小数）');
    const from = Number(mail.MAIL_TOTAL_FEE), to = Math.round(Number(raw) * 100);
    if (!Number.isSafeInteger(to) || to <= from) this.AppError('新价格须高于当前价格 ¥' + yuan(from));
    if (to > 1000000) this.AppError('新价格不能超过 ¥10000');
    const delta = to - from;
    if (mail.MAIL_PAYMENT_MODE === 'adapay' && Math.floor(delta * 9 / 10) < 1) this.AppError('加价金额至少为 ¥0.02');
    note = rules.text(input.reason || '','调价理由',100,true);
    const images = rules.images(input.images || []), video = rules.videos(input.videos || [])[0] || '';
    if (images.length > 1 || images.length && video) this.AppError('调价凭证请选择一张照片或一段视频');
    const base = old && Number.isSafeInteger(old.base) ? old.base : from;
    if (old && (old.images && old.images.length || old.video)) {
     mail.MAIL_PRICE_EVIDENCE = [...(mail.MAIL_PRICE_EVIDENCE || []), { images:old.images || [], video:old.video || '' }];
    }
    mail.MAIL_PRICE_ADJUST = { status:'pending', from, to, delta, base, reason:note, at:now, count:count + 1, images, video };
    message = { only:'poster', title:'骑手申请调整费用', content:'骑手取件时发现包裹与所选大小不符，申请将费用由 ¥' + yuan(from) + ' 调整为 ¥' + yuan(to) + '，请在订单详情中同意或拒绝' };
   } else if (action === 'price_respond') {
    if (!poster || state !== 1) this.AppError('仅发布人可在骑手取件前处理调价申请');
    const pending = mail.MAIL_PRICE_ADJUST;
    if (!pending || !['pending','awaiting_payment'].includes(pending.status)) this.AppError('没有待处理的调价申请');
    if (!['agree','reject'].includes(input.decision)) this.AppError('处理方式无效');
    if (input.quote !== String(pending.count)) this.AppError('调价报价已变化，请刷新后重新确认');
    if (pending.status === 'awaiting_payment' && rules.supplementDeadline(pending) <= now) this.AppError('补差价已超时，请刷新订单');
    if (pending.status === 'awaiting_payment' && input.decision === 'agree') this.AppError('补差价支付单已生成，请直接完成补差价支付');
    const agree = input.decision === 'agree';
    if (agree && Number(mail.MAIL_TOTAL_FEE) !== pending.from) this.AppError('订单费用已变化，请刷新后重试');
    if (agree && mail.MAIL_PAYMENT_MODE === 'adapay') {
     const delta = pending.to - pending.from;
     const orderNo = mail.MAIL_ID || ('MAIL' + id.slice(0, 28));
     const payNo = orderNo + '_S' + pending.count;
     if (!mail.MAIL_BASE_FEE) mail.MAIL_BASE_FEE = Number(mail.MAIL_TOTAL_FEE);
     const list = Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS) ? mail.MAIL_SUPPLEMENT_PAYMENTS.slice() : [];
     if (!list.some(x => x && x.payNo === payNo)) list.push({ payNo, amount: delta, status: 'pending', count: pending.count, createdAt: now });
     mail.MAIL_SUPPLEMENT_PAYMENTS = list;
     mail.MAIL_PRICE_ADJUST = { ...pending, status: 'awaiting_payment', payNo, delta, respondedAt: now };
     note = '同意调价，待补差价 ¥' + yuan(delta);
     message = { only: 'rider', title: '发布人已同意调价，待支付补差价', content: '发布人已同意将本单调整为 ¥' + yuan(pending.to) + '，等待支付补差价 ¥' + yuan(delta) + ' 后生效' };
     extraResult = { requiresPayment: true, payNo, delta };
    } else {
     if (agree) { mail.MAIL_TOTAL_FEE = pending.to; mail.MAIL_OBJ = { ...mail.MAIL_OBJ, price:pending.to / 100 }; }
     if (!agree && pending.status === 'awaiting_payment' && Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS)) {
      mail.MAIL_SUPPLEMENT_PAYMENTS = mail.MAIL_SUPPLEMENT_PAYMENTS.map(x => x && x.payNo === pending.payNo && x.status === 'pending' ? { ...x, status: 'closed' } : x);
     }
     mail.MAIL_PRICE_ADJUST = { ...pending, status:agree ? 'agreed' : 'rejected', respondedAt:now };
     note = (agree ? '同意调价 ¥' : '拒绝调价 ¥') + yuan(pending.from) + ' → ¥' + yuan(pending.to);
     message = { only:'rider', title:agree ? '发布人已同意调价' : '发布人未同意调价',
      content:agree ? '本单费用已调整为 ¥' + yuan(pending.to) + '，请按约取件' : '本单仍按 ¥' + yuan(pending.from) + ' 计费；如有争议可联系发布人或提交异常' };
    }
   } else if (action === 'cancel') {
    const unpickedException = state === 3 && mail.MAIL_EXCEPTION && mail.MAIL_EXCEPTION.previousStatus === 1 && mail.MAIL_EXCEPTION.reason !== '管理员介入';
    if (rider && !poster) this.AppError('骑手接单后不能取消订单，取件前可释放订单或提交反馈');
    if (!(poster && ([-1,0,1].includes(state) || unpickedException)) || mail.MAIL_PICKUP_TIME > 0) this.AppError('仅订单参与人可在取件前取消；取件后或管理员介入后请通过反馈与投诉处理');
    const needReason = ![-1, 0].includes(state);
    note = needReason ? rules.text(input.note || '', '取消原因', 300, true) : rules.text(input.note || '发布者取消', '取消原因', 300, true);
    mail.MAIL_STATUS = 99;
    if (!oldRider || [-1, 0].includes(state)) {
     message = { recipients: [mail.MAIL_USER_ID], title: '订单已取消', content: '订单已取消，已付款项将申请原路退回。' };
    } else if (poster) {
     message = { recipients: [oldRider, mail.MAIL_USER_ID].filter(Boolean), title: '发布者已取消订单', content: '取消原因：' + note + '。订单已关闭，已付款项将申请原路退回。' };
    } else {
     message = { recipients: [mail.MAIL_USER_ID, oldRider].filter(Boolean), title: '骑手已取消订单', content: '取消原因：' + note + '。订单已关闭并申请原路退回，请核对信息后重新下单。' };
    }
   } else if (action === 'release') {
    const unpickedException = state === 3 && mail.MAIL_EXCEPTION && mail.MAIL_EXCEPTION.previousStatus === 1 && mail.MAIL_EXCEPTION.reason !== '管理员介入';
    if (!((poster || rider) && (state === 1 || unpickedException)) || mail.MAIL_PICKUP_TIME > 0 || !oldRider) this.AppError('仅已接单、尚未取件的订单参与人可释放订单');
    note = rules.text(input.note || '', '释放理由', 300, true);
    mail.MAIL_STATUS = 0; mail.MAIL_ACCEPT_USER_ID = ''; mail.MAIL_ACCEPT_USER_NAME = ''; mail.MAIL_ACCEPT_TIME = 0; mail.MAIL_DUE_TIME = 0;
    if (Number.isSafeInteger(mail.MAIL_TOTAL_FEE) && mail.MAIL_TOTAL_FEE > 0) mail.MAIL_OBJ = { ...(mail.MAIL_OBJ || {}), price: mail.MAIL_TOTAL_FEE / 100 };
    if (state === 3 && mail.MAIL_EXCEPTION) mail.MAIL_EXCEPTION = { ...mail.MAIL_EXCEPTION, resolution: 'release', resolvedAt: now, resolvedBy: userId, resolvedByRole: poster ? 'poster' : 'rider', result: note };
    await this._quota(tx, oldRider, 'rider', id, false, config.maxActiveOrders);
    message = poster
     ? { recipients: [oldRider], title: '订单已被发布者释放', content: '释放理由：' + note + '。订单已恢复为待接单，不再由你配送。' }
     : { recipients: [mail.MAIL_USER_ID], title: '骑手已释放订单', content: '释放理由：' + note + '。' + (mail.MAIL_END_TIME > now ? '订单已恢复为待接单，等待其他骑手接单。' : '订单已过接单截止时间，将按过期处理。') };
   } else if (action === 'correct_pickup') {
    if (!rider || state !== 4 || (mail.MAIL_OBJ.serviceType || 'take') !== 'take' || !mail.MAIL_PICKUP_PROOF) this.AppError('仅配送中的快递代取骑手可记录换件');
    const proof = mail.MAIL_PICKUP_PROOF;
    const corrections = Array.isArray(proof.corrections) ? proof.corrections.slice() : [];
    const open = corrections[corrections.length - 1];
    if (input.step === 'return') {
     if (open && !open.repickedAt) this.AppError('已有待重新取件的记录');
     corrections.push({ returnedAt: now });
     note = '骑手已将错件退回';
    } else if (input.step === 'repick') {
     if (!open || open.repickedAt) this.AppError('请先记录退回错件');
     const images = rules.images(input.images || []);
     if (images.length !== 1) this.AppError('请上传一张正确包裹的面单照片');
     corrections[corrections.length - 1] = { ...open, repickedAt: now, images };
     note = '骑手已重新取件并补传正确面单';
     message = { only:'poster', title:'骑手已重新取件', content:'错件已退回，骑手已重新取件，请在订单详情核对正确包裹的面单。' };
    } else this.AppError('换件操作无效');
    mail.MAIL_PICKUP_PROOF = { ...proof, corrections };
    if (!message) message = { recipients: [], title: note };
   } else if (action === 'modify') {
    if (!poster || ![1, 4].includes(state)) this.AppError('仅发布者可在骑手接单后、配送中修改订单信息');
    if (mail.MAIL_MODIFY_REQUEST && mail.MAIL_MODIFY_REQUEST.status === 'pending') this.AppError('已有待骑手确认的订单修改申请，请等待骑手处理或先释放/取消订单');
    const registeredPhone = this._assertOrderPhone(currentUser, input.tel === undefined ? currentUser.USER_MOBILE : input.tel);
    const built = this._buildModifyPatch(mail, { ...input, tel: registeredPhone }, config);
    if (built.needsConfirmation) {
     if (Number(mail.MAIL_PICKUP_TIME) > 0) this.AppError('取件后不可申请修改取件点或期望送达时间');
     let releaseEndTime = 0;
     if (input.releaseEndAt) {
      releaseEndTime = rules.wallTime(rules.text(input.releaseEndAt,'释放后接单截止时间',30,true));
      if (!Number.isFinite(releaseEndTime) || releaseEndTime <= now || releaseEndTime > now+7*86400000) this.AppError('释放后接单截止时间须在未来7天内');
      const expectEnd = built.timePatch.MAIL_EXPECT_TIME || mail.MAIL_EXPECT_TIME;
      if (expectEnd > 0 && releaseEndTime > expectEnd) this.AppError('接单截止时间不能晚于最晚送达时间');
     }
     const oldObj = mail.MAIL_OBJ || {};
     const oldForms = this.getFormObj((mail.MAIL_FORMS || []).filter(Boolean));
     const patch = Object.fromEntries(Object.entries(built.nextObj).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(oldObj[key])));
     if (oldObj.addressPhase && !built.nextObj.addressPhase) patch.addressPhase = '';
     mail.MAIL_MODIFY_REQUEST = {
      id: input.requestId, status: 'pending',
      patch,
      forms: built.nextForms.filter(item => JSON.stringify(item.val) !== JSON.stringify(oldForms[item.mark])),
      timePatch: built.timePatch, summary: built.summary, pickupInfoChanged:built.pickupInfoChanged,
      timeChanged: Object.keys(built.timePatch).length > 0, acrossStation: built.acrossStation, releaseEndTime,
      oldExpectStart: Number(mail.MAIL_EXPECT_START)||0, oldExpectTime: Number(mail.MAIL_EXPECT_TIME)||0,
      newExpectStart: built.timePatch.MAIL_EXPECT_START || Number(mail.MAIL_EXPECT_START)||0, newExpectTime: built.timePatch.MAIL_EXPECT_TIME || Number(mail.MAIL_EXPECT_TIME)||0,
      oldPickup: oldObj.address1 || '', newPickup: built.nextObj.address1 || '',
      oldAddress2: oldObj.address2 || '', newAddress2: built.nextObj.address2 || '', at: now
     };
     recordAction = 'modify_propose';
     note = built.summary;
     message = { recipients: [mail.MAIL_ACCEPT_USER_ID], title: '发布者申请修改订单',
      content: built.summary + '。请前往订单详情确认；不同意将释放订单，已过接单截止则取消退款。' };
     extraResult = { mode: 'pending_rider', summary: built.summary };
    } else {
     mail.MAIL_OBJ = built.nextObj; mail.MAIL_FORMS = built.nextForms; Object.assign(mail,built.timePatch);
     if (state === 1 && built.pickupInfoChanged) mail.MAIL_PICKUP_INFO_UPDATED_AT = now;
     note = built.summary;
     message = { recipients: [mail.MAIL_ACCEPT_USER_ID], title: '发布者已修改订单信息', content: built.summary };
     extraResult = { mode: 'applied', summary: built.summary };
    }
   } else if (action === 'modify_respond') {
    if (!rider || state !== 1 || Number(mail.MAIL_PICKUP_TIME) > 0) this.AppError('仅接单骑手可在取件前处理订单修改申请');
    const pending = mail.MAIL_MODIFY_REQUEST;
    if (!pending || pending.status !== 'pending') this.AppError('没有待处理的订单修改申请');
    if (!['agree', 'reject'].includes(input.decision)) this.AppError('处理方式无效');
    if (input.application !== (pending.id || String(pending.at || ''))) this.AppError('订单修改申请已变化，请刷新后重新确认');
    const agree = input.decision === 'agree';
    if (agree && pending.timeChanged && Number(pending.newExpectTime) <= now) this.AppError('申请的送达时间已过，请选择不同意并释放订单');
    const patch = { ...pending.patch };
    delete patch.price;
    mail.MAIL_OBJ = { ...mail.MAIL_OBJ, ...patch };
    const forms = (pending.forms || []).filter(item => item.mark !== 'price');
    const marks = new Set(forms.map(item => item.mark));
    if (Object.prototype.hasOwnProperty.call(patch, 'addressPhase')) marks.add('addressPhase');
    mail.MAIL_FORMS = (mail.MAIL_FORMS || []).filter(item => !marks.has(item.mark)).concat(forms);
    Object.assign(mail,pending.timePatch || {});
    mail.MAIL_MODIFY_REQUEST = { ...pending, status: agree ? 'agreed' : 'rejected', respondedAt: now };
    if (agree) {
     if (pending.pickupInfoChanged || pending.acrossStation) mail.MAIL_PICKUP_INFO_UPDATED_AT = now;
     recordAction = 'modify_agree';
     note = '同意订单修改：' + pending.summary;
     message = { recipients: [mail.MAIL_USER_ID], title: '骑手已同意修改订单', content: '骑手已同意修改（' + pending.summary + '），订单将继续配送' };
     extraResult = { mode: 'agreed' };
    } else {
     recordAction = 'modify_reject';
     mail.MAIL_STATUS = 0; mail.MAIL_ACCEPT_USER_ID = ''; mail.MAIL_ACCEPT_USER_NAME = ''; mail.MAIL_ACCEPT_TIME = 0; mail.MAIL_DUE_TIME = 0;
     if (Number.isSafeInteger(mail.MAIL_TOTAL_FEE) && mail.MAIL_TOTAL_FEE > 0) mail.MAIL_OBJ = { ...(mail.MAIL_OBJ || {}), price: mail.MAIL_TOTAL_FEE / 100 };
     await this._quota(tx, oldRider, 'rider', id, false, config.maxActiveOrders);
     const originalCutoff = mail.MAIL_END_TIME;
     if (Number(pending.releaseEndTime) > now) mail.MAIL_END_TIME = Number(pending.releaseEndTime);
     if (pending.timeChanged && Number(mail.MAIL_EXPECT_TIME) > 0) mail.MAIL_END_TIME = Math.min(mail.MAIL_END_TIME, Number(mail.MAIL_EXPECT_TIME));
     if (mail.MAIL_END_TIME !== originalCutoff) {
      mail.MAIL_FORMS = (mail.MAIL_FORMS || []).filter(x=>x.mark !== 'endAt').concat({mark:'endAt',title:'接单截止时间',type:'date',val:new Date(mail.MAIL_END_TIME+8*3600000).toISOString().slice(0,16).replace('T',' ')});
     }
     const expired = mail.MAIL_END_TIME <= now;
     if (expired) mail.MAIL_STATUS = 99;
     note = '不同意订单修改，订单已' + (expired ? '过期取消' : '释放') + '：' + pending.summary;
     message = { recipients: [mail.MAIL_USER_ID], title: expired ? '订单已过期取消' : '骑手未同意修改，订单已释放', content: expired ? '骑手未同意修改，且接单截止时间已过，已取消订单；已付款项将申请原路退回。' : '骑手未同意修改，订单已按新要求恢复待接单，等待其他骑手接单。' };
     extraResult = { mode: expired ? 'cancelled' : 'released' };
    }
   } else if (action === 'deliver') {
    if (!rider || state !== 4) this.AppError('仅配送中的接单人可提交送达');
    // 两种送达方式：放置指定位置（须凭证）/ 当面交付（由发布人确认收货）。
    const mode = input.mode === 'face' ? 'face' : 'place';
    // 送达凭证同样是照片 / 视频二选一。
    const proof = rules.images(input.images || []), video = rules.videos(input.videos || [])[0] || '';
    const location = mode === 'place' && input.building ? { building: input.building, floor: input.floor, landmark: input.landmark } : null;
    note = rules.text(input.note || '','送达说明',300,mode !== 'face' && !location);
    if (mode === 'place' && !proof.length && !video) this.AppError('放置指定位置请上传至少1张凭证照片或1段视频');
    const overdueMs = mail.MAIL_DUE_TIME > 0 && now > mail.MAIL_DUE_TIME ? now - mail.MAIL_DUE_TIME : 0;
    const overdueMinutes = overdueMs > 0 ? Math.ceil(overdueMs / 60000) : 0;
    let overdueReason = '';
    if (overdueMinutes > 0) {
     const rawOverdueReason = String(input.overdueReason || (mail.MAIL_OVERDUE_DELIVERY && mail.MAIL_OVERDUE_DELIVERY.reason) || '');
     overdueReason = rules.text(rawOverdueReason, '超时送达理由', 300, true);
     mail.MAIL_OVERDUE_DELIVERY = { ...(mail.MAIL_OVERDUE_DELIVERY && typeof mail.MAIL_OVERDUE_DELIVERY === 'object' ? mail.MAIL_OVERDUE_DELIVERY : {}), overdueMinutes, dueAt: mail.MAIL_DUE_TIME, deliveredAt: now, reason: overdueReason };
     note = (note ? note + '；' : '') + '超时' + overdueMinutes + '分钟说明：' + overdueReason;
    }
    mail.MAIL_DELIVERY_PROOF = {images:proof, video, note: rules.text(input.note || '', '送达说明', 300, mode !== 'face' && !location), mode, at:now, ...(location ? {location} : {})};
    mail.MAIL_DELIVERED_TIME = now; mail.MAIL_STATUS = 2;
    mail.MAIL_AUTO_CONFIRM_AT = now + AUTO_CONFIRM_MS;
    message = overdueMinutes > 0
     ? { title: mode === 'face' ? '骑手已当面交付（超时送达）' : '骑手已放置包裹（超时送达）',
      content: '本单超时约 ' + overdueMinutes + ' 分钟，骑手说明：' + overdueReason + '。请核对后确认收货；送达满8小时将自动确认收货' }
     : { title: mode === 'face' ? '骑手已当面交付' : '骑手已放置包裹',
      content: mode === 'face' ? '骑手已当面交付，请核对后确认收货；送达满8小时将自动确认收货' : '骑手已放置包裹并上传凭证，请核对后确认收货；送达满8小时将自动确认收货' };
   } else if (action === 'overdue_reason') {
    if (!rider || ![1, 3, 4].includes(state)) this.AppError('仅履约中的接单骑手可提交超时说明');
    const overdueMs = mail.MAIL_DUE_TIME > 0 && now > mail.MAIL_DUE_TIME ? now - mail.MAIL_DUE_TIME : 0;
    if (overdueMs <= 0) this.AppError('当前订单尚未超时');
    const reason = rules.text(input.reason || '', '超时理由', 300, true);
    const eta = rules.text(input.eta || '', '新的预计到达时间', 16, true);
    const expectedAt = rules.wallTime(eta);
    if (!Number.isFinite(expectedAt) || expectedAt <= now) this.AppError('新的预计到达时间须晚于当前时间');
    const overdueMinutes = Math.ceil(overdueMs / 60000);
    mail.MAIL_OVERDUE_DELIVERY = { ...(mail.MAIL_OVERDUE_DELIVERY && typeof mail.MAIL_OVERDUE_DELIVERY === 'object' ? mail.MAIL_OVERDUE_DELIVERY : {}), overdueMinutes, dueAt: mail.MAIL_DUE_TIME, explainedAt: now, reason, expectedAt };
    note = '骑手超时说明：' + reason;
    message = { only: 'poster', title: '骑手已说明订单超时原因', content: '订单超时约 ' + overdueMinutes + ' 分钟，骑手说明：' + reason + '。预计到达：' + eta };
   } else if (action === 'update_proof') {
    if (!rider || state !== 2 || !mail.MAIL_DELIVERY_PROOF) this.AppError('仅待收货订单的接单骑手可更新送达凭证');
    const mode = mail.MAIL_DELIVERY_PROOF.mode === 'face' ? 'face' : 'place';
    const location = mode === 'place' && input.building ? { building: input.building, floor: input.floor, landmark: input.landmark } : null;
    const proof = rules.images(input.images || []); note = rules.text(input.note || '','送达说明',300,mode !== 'face' && !location);
    const video = rules.videos(input.videos === undefined ? (mail.MAIL_DELIVERY_PROOF.video ? [mail.MAIL_DELIVERY_PROOF.video] : []) : input.videos)[0] || '';
    if (mode === 'place' && !proof.length && !video) this.AppError('请至少保留1张送达照片或1段视频');
    mail.MAIL_DELIVERY_PROOF = {...mail.MAIL_DELIVERY_PROOF,images:proof,video,note,updatedAt:now,...(location ? {location} : {})};
   } else if (action === 'request_delivery_location') {
    const proof = mail.MAIL_DELIVERY_PROOF;
    if (!poster || state !== 2 || proof?.mode !== 'place' || !mail.MAIL_ACCEPT_USER_ID) this.AppError('仅待收货订单的发布者可请求补充放置位置');
    if (Number(mail.MAIL_LOCATION_REQUEST_AT) > 0 && mail.MAIL_LOCATION_REQUEST_AT >= (proof.updatedAt || proof.at || 0)) this.AppError('已经请求骑手补充位置，请等待更新');
    mail.MAIL_LOCATION_REQUEST_AT = now;
    note = '发布者请求补充包裹放置位置';
    message = { only:'rider', title:note, content:'请在订单送达凭证中补充楼栋、楼层和具体参照物。' };
   } else if (action === 'confirm') {
    if (!poster || state !== 2) this.AppError('仅发布者可确认已送达订单');
    if (rules.goodsPaymentPending(mail)) this.AppError('请先由骑手确认收到商品款');
    mail.MAIL_STATUS = 9; mail.MAIL_OVER_TIME = now; mail.MAIL_POSTER_ARCHIVED = true; mail.MAIL_RIDER_ARCHIVED = true;
   } else if (action === 'exception') {
    if (![1,2,4].includes(state)) this.AppError('仅履约中的订单可申请异常');
    const allowed = ['取件失败','取件码错误','联系不上','物品损坏','送错地址','订单异常','其他','未收到']; if (!allowed.includes(input.reason)) this.AppError('异常原因无效');
    if (input.reason === '未收到' && (!poster || state !== 2)) this.AppError('仅待收货订单的发布者可报告未收到');
    const images = rules.images(input.images || []);
    const damagedOnDelivery = input.reason === '物品损坏' && poster && state === 2;
    if (damagedOnDelivery && new Set(images).size < 3) this.AppError('请依次上传外包装、面单和损坏部位三类照片');
    note = rules.text(input.note || '','异常说明',500,true);
    mail.MAIL_EXCEPTION = { reason:input.reason,note,images,previousStatus:state,at:now,applicantUserId:userId,applicantRole:poster ? 'poster' : 'rider',
     ...(damagedOnDelivery || input.reason==='未收到' ? { requiresReview:true } : {}), ...(damagedOnDelivery ? { damageEvidence:true } : {}) }; mail.MAIL_STATUS = 3;
   } else if (action === 'hold') {
    if(!adminId || ![0,1,2,4].includes(state))this.AppError('仅管理员可将未结束订单转异常处理');
    note=rules.text(input.note || '', '人工介入依据',500,true);mail.MAIL_EXCEPTION={reason:'管理员介入',note,images:[],previousStatus:state,at:now,applicantUserId:'',applicantRole:'admin'};mail.MAIL_STATUS=3;
   } else if (action === 'resolve' || action === 'resolve_exception') {
    const byApplicant = action === 'resolve_exception';
    if (state !== 3) this.AppError('仅异常处理中的订单可继续处理');
    if (byApplicant) {
     if (adminId || !this._isExceptionApplicant(mail,userId)) this.AppError('仅异常申请人可处理该异常');
     if (!['resume','cancel'].includes(input.resolution)) this.AppError('异常申请人只能恢复流程或取消订单');
     if (input.resolution === 'cancel' && !poster) this.AppError('骑手接单后不能取消订单，取件前可释放订单或提交反馈');
     if (input.resolution === 'cancel' && (mail.MAIL_EXCEPTION.previousStatus !== 1 || mail.MAIL_PICKUP_TIME > 0)) this.AppError('取件后不能自行取消，请通过反馈解决');
     note = input.resolution === 'resume' ? '异常申请人恢复订单流程' : '异常申请人取消订单';
     message = input.resolution === 'resume'
      ? { title:'订单流程已恢复', content:'异常申请人已恢复订单，请继续按订单进度履约' }
      : { title:'订单已取消', content:'异常申请人已取消订单，本次服务结束' };
    } else {
     if (!adminId) this.AppError('仅管理员可处理异常订单');
     if (mail.MAIL_EXCEPTION?.feedbackId) {
      const complaint = await store.get(tx,'feedback',mail.MAIL_EXCEPTION.feedbackId);
      if (!complaint || complaint.FB_STATUS === 0) this.AppError('请先在投诉待办中完成核验并记录处理结论');
     }
     note = rules.text(input.note || '','处理依据',500,true);
     if (!['resume','cancel','complete'].includes(input.resolution)) this.AppError('处理方式无效');
     if (input.resolution === 'complete' && !rules.canCompleteException(mail)) this.AppError('完结前须核实接单骑手和送达凭证，请选择恢复流程或取消退款');
    }
    mail.MAIL_STATUS = input.resolution === 'resume' ? mail.MAIL_EXCEPTION.previousStatus : input.resolution === 'cancel' ? 99 : 9;
    if (![0,1,2,4,9,99].includes(mail.MAIL_STATUS)) this.AppError('异常订单原状态无效'); if (mail.MAIL_STATUS === 9) mail.MAIL_OVER_TIME = now;
    if (mail.MAIL_STATUS === 2) {
     const startedAt = Number(mail.MAIL_EXCEPTION.at) || now;
     mail.MAIL_RECEIPT_PAUSED_MS = (Number(mail.MAIL_RECEIPT_PAUSED_MS) || 0) + Math.max(0, now - startedAt);
     mail.MAIL_AUTO_CONFIRM_AT = Number(mail.MAIL_DELIVERED_TIME) > 0 ? Number(mail.MAIL_DELIVERED_TIME) + AUTO_CONFIRM_MS + mail.MAIL_RECEIPT_PAUSED_MS : 0;
    }
    mail.MAIL_EXCEPTION = {...mail.MAIL_EXCEPTION,resolution:input.resolution,resolvedAt:now,resolvedBy:adminId || userId,resolvedByRole:adminId ? 'admin' : 'applicant',result:note};
   } else if (action === 'edit') {
    if (!poster || state !== 0) this.AppError('仅可编辑尚未被接取的订单');
    if (mail.MAIL_END_TIME <= now) this.AppError('订单已过期，无法编辑');
    if (!['offline','wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE)) this.AppError('旧支付订单不可编辑，请联系管理员核对');
    const normalized = rules.validateForms(input.forms,config,now);
    this._assertOrderPhone(currentUser,normalized.obj.tel);
    const oldObj = mail.MAIL_OBJ || {};
    if (normalized.obj.serviceType !== (oldObj.serviceType || 'take')) this.AppError('不能修改订单服务类型');
    const baseFee = Number(mail.MAIL_BASE_FEE || mail.MAIL_TOTAL_FEE);
    const paidSup = Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS)
     ? mail.MAIL_SUPPLEMENT_PAYMENTS.filter(x => x && ['paid', 'settled'].includes(x.status)).reduce((sum, x) => sum + Number(x.amount || 0), 0)
     : 0;
    if (mail.MAIL_PAYMENT_MODE !== 'offline') {
     if (normalized.obj.serviceType === 'take') {
      const paidTip=Math.round((Number(oldObj.tip)||0)*100), nextTip=Math.round((Number(normalized.obj.tip)||0)*100);
      if (nextTip !== (normalized.obj.upstairs ? paidTip : 0) || normalized.totalFee-nextTip !== baseFee-paidTip) this.AppError('已支付订单不能修改费用，请保持原金额不变');
      // Service requirements can change; retain the original paid fee allocation.
      normalized.totalFee=baseFee; normalized.obj.price=baseFee/100; normalized.obj.tip=paidTip/100;
      normalized.ruleSnapshot.totalFee=baseFee;
      for(const field of normalized.forms)if(field.mark==='tip')field.val=paidTip/100;
     }
     if (normalized.totalFee !== baseFee) this.AppError('已支付订单不能修改费用，请保持原金额不变');
     if (normalized.obj.serviceType !== 'buy') {
      if (normalized.obj.small !== Number(oldObj.small || 0) || normalized.obj.medium !== Number(oldObj.medium || 0) || normalized.obj.large !== Number(oldObj.large || 0)
       || Math.round((Number(normalized.obj.tip) || 0) * 100) !== Math.round((Number(oldObj.tip) || 0) * 100)) {
       this.AppError('已支付订单不能修改包裹件数或费用，请保持原规格不变');
      }
     }
    }
    const finalTotalFee = mail.MAIL_PAYMENT_MODE !== 'offline' ? baseFee + paidSup : normalized.totalFee;
    if (paidSup > 0) normalized.obj.price = finalTotalFee / 100;
    normalized.ruleSnapshot.paymentMode = mail.MAIL_PAYMENT_MODE;
    Object.assign(mail,{MAIL_CATE_ID:rules.SERVICES[normalized.obj.serviceType].id,MAIL_CATE_NAME:rules.SERVICES[normalized.obj.serviceType].name,MAIL_OBJ:normalized.obj,MAIL_FORMS:normalized.forms,MAIL_END_TIME:normalized.endTime,MAIL_EXPECT_START:normalized.expectStart,MAIL_EXPECT_TIME:normalized.expectTime,MAIL_TOTAL_FEE:finalTotalFee,MAIL_DELIVERY_MINUTES:normalized.obj.urgent ? config.urgentMinutes : config.deliveryMinutes});
    mail.MAIL_SCHEMA_VERSION=normalized.schemaVersion; mail.MAIL_RULE_SNAPSHOT=normalized.ruleSnapshot;
    note = '修改待接单订单信息';
   } else if (action === 'archive') {
    // 已完成订单：发布者、骑手各自从「已完成」删除，互不影响；已取消订单沿用发布者隐藏。
    if (state === 9 && poster) mail.MAIL_POSTER_DONE_DELETED = true;
    else if (state === 9 && rider) mail.MAIL_RIDER_DONE_DELETED = true;
    else if (state === 99 && poster) mail.MAIL_POSTER_ARCHIVED = true;
    else this.AppError('仅可删除已完成的本人订单');
   } else this.AppError('不支持的订单操作');
   if (oldRider && !mail.MAIL_ACCEPT_USER_ID) {
    await this._markOverdueNoticeRead(tx, { ...mail, MAIL_ACCEPT_USER_ID: oldRider }, now);
    if (mail.MAIL_OVERDUE_DELIVERY) {
     mail.MAIL_OVERDUE_HISTORY = [...(mail.MAIL_OVERDUE_HISTORY || []), { ...mail.MAIL_OVERDUE_DELIVERY, acceptedAt }];
    }
    if (mail.MAIL_OVERDUE_PENALTY) {
     const penalty = { ...mail.MAIL_OVERDUE_PENALTY, acceptedAt, riderId: mail.MAIL_OVERDUE_PENALTY.riderId || oldRider };
     mail.MAIL_OVERDUE_PENALTY_HISTORY = [...(mail.MAIL_OVERDUE_PENALTY_HISTORY || []), penalty];
     mail.MAIL_OVERDUE_PENALTY_RIDERS = [...new Set((mail.MAIL_OVERDUE_PENALTY_RIDERS || []).concat(penalty.riderId))];
    }
    mail.MAIL_PICKUP_INFO_UPDATED_AT = 0;
    mail.MAIL_OVERDUE_DELIVERY = null;
    mail.MAIL_OVERDUE_PENALTY = null;
    mail.MAIL_OVERDUE_NOTIFIED = false;
   }
   if (mail.MAIL_STATUS !== 1 && mail.MAIL_PRICE_ADJUST && ['pending','awaiting_payment'].includes(mail.MAIL_PRICE_ADJUST.status)) {
    mail.MAIL_PRICE_ADJUST = { ...mail.MAIL_PRICE_ADJUST, status:'withdrawn', respondedAt:now };
   }
   if (mail.MAIL_STATUS === 0 && mail.MAIL_PRICE_ADJUST && mail.MAIL_PRICE_ADJUST.status !== 'archived') {
    const { images, video, ...adjust } = mail.MAIL_PRICE_ADJUST;
    if (images && images.length || video) {
     mail.MAIL_PRICE_EVIDENCE = [...(mail.MAIL_PRICE_EVIDENCE || []), { images:images || [], video:video || '' }];
    }
    mail.MAIL_PRICE_ADJUST = { ...adjust, status: 'archived', archivedAt: now };
   }
   if (mail.MAIL_STATUS !== 1 && Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS) && mail.MAIL_SUPPLEMENT_PAYMENTS.some(x => x && x.status === 'pending')) {
    mail.MAIL_SUPPLEMENT_PAYMENTS = mail.MAIL_SUPPLEMENT_PAYMENTS.map(x => x && x.status === 'pending' ? { ...x, status: 'closed' } : x);
   }
   if (mail.MAIL_STATUS !== 1 && mail.MAIL_MODIFY_REQUEST && mail.MAIL_MODIFY_REQUEST.status === 'pending') {
    mail.MAIL_MODIFY_REQUEST = { ...mail.MAIL_MODIFY_REQUEST, status:'withdrawn', respondedAt:now };
   }
   if ([9,99].includes(mail.MAIL_STATUS) && ![9,99].includes(state)) {
    mail.MAIL_END_AT = now;
    await this._quota(tx,mail.MAIL_USER_ID,'poster',id,false,config.maxOpenOrders);
    if (oldRider) await this._quota(tx,oldRider,'rider',id,false,config.maxActiveOrders);
   }
   // 完单积分与订单状态在同一个事务内写入。
   if (mail.MAIL_STATUS === 9 && state !== 9) {
    await new (require('./point_service.js'))().awardOrderCompleted(tx, mail, now);
   }
   if (mail.MAIL_STATUS === 99 && state !== 99 && ['wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE) && mail.MAIL_PAY_STATUS === 1) {
    mail.MAIL_REFUND_STATUS='pending';
    const payNos=[mail.MAIL_PAY_NO,...(mail.MAIL_SUPPLEMENT_PAYMENTS||[]).filter(item=>item?.status==='paid').map(item=>item.payNo)].filter(Boolean);
    for (const payNo of payNos) {
     const record=await store.get(tx,'payment',payNo);
     if (record?.state==='paid' && record.orderId===id) await store.set(tx,'payment',payNo,{...record,refundDueAt:record.refundDueAt||now,nextCheckAt:now});
    }
   }
   if (['overdue_reason', 'deliver'].includes(action)) await this._markOverdueNoticeRead(tx, mail, now);
   await this._record(tx,mail,actor,recordAction,input.requestId,note,store.key(input),input._sourceFingerprint || '',message);
   return {id,statusDesc:this.getStatusDesc(mail),...extraResult};
  });
  if (action === 'confirm' || action === 'resolve' && input.resolution === 'complete') await this._settleCompletedOrder(id);
  return result;
 }
 async expireSupplement(tx, mail, now) {
  const adjust = mail.MAIL_PRICE_ADJUST;
  const deadline = rules.supplementDeadline(adjust);
  if (mail.MAIL_STATUS !== 1 || !adjust || adjust.status !== 'awaiting_payment' || !deadline || deadline > now) return false;
  mail.MAIL_PRICE_ADJUST = { ...adjust, status:'expired', expiredAt:now };
  mail.MAIL_SUPPLEMENT_PAYMENTS = (mail.MAIL_SUPPLEMENT_PAYMENTS || []).map(item => item && item.payNo === adjust.payNo && item.status === 'pending' ? { ...item, status:'closed' } : item);
  await this._record(tx, mail, { userId:mail.MAIL_USER_ID }, 'price_expired', store.key('price_expired', mail._id, adjust.payNo),
   '补差价超时，订单继续按原价配送', '', '', { title:'补差价已超时', content:'订单仍按 ¥' + yuan(adjust.from) + ' 计费，骑手可继续取件。' });
  return true;
 }
 async _markOverdueNoticeRead(tx, mail, now) {
  if (!mail.MAIL_ACCEPT_USER_ID || !Array.isArray(mail.MAIL_HISTORY)) return;
  for (const ev of mail.MAIL_HISTORY) {
   if (!ev || ev.action !== 'overdue' || !ev.id) continue;
   const noticeKey = store.key(ev.id, mail.MAIL_ACCEPT_USER_ID);
   const notice = await store.get(tx, 'notification', noticeKey);
   if (notice && notice.read !== true) await store.set(tx, 'notification', noticeKey, { ...notice, read: true, readAt: now });
  }
 }
 async _settleCompletedOrder(id) {
  const order = await store.get(store.database(),'mail',id);
  if (!order || order.MAIL_STATUS !== 9) return null;
  if (!['wechat','adapay'].includes(order.MAIL_PAYMENT_MODE) || order.MAIL_PAY_STATUS !== 1) return 'offline';
  const payment = new (require('./payment_service.js'))();
  const list = [order.MAIL_PAY_NO, ...(Array.isArray(order.MAIL_SUPPLEMENT_PAYMENTS) ? order.MAIL_SUPPLEMENT_PAYMENTS.filter(x => x && ['paid','pending'].includes(x.status)).map(x => x.payNo) : [])].filter(Boolean);
  for (const payNo of list) {
   try { await payment.reconcile(payNo); }
   catch (error) {
    // Receipt is committed; the existing payment sweep continues the durable settlement.
    console.error('[earnings] automatic settlement pending',id,payNo,error.code || error.message);
   }
  }
  const current = await store.get(store.database(),'mail',id);
  return ['settled','paid','failed'].includes(current?.MAIL_EARNINGS_STATUS) ? current.MAIL_EARNINGS_STATUS : 'pending';
 }
 // 送达后 8 小时未确认收货，系统自动确认（见 maintenance_service）。
 static get AUTO_CONFIRM_MS() { return AUTO_CONFIRM_MS; }
 static get REVIEW_WINDOW_MS() { return REVIEW_WINDOW_MS; }
 static get REMIND_COOLDOWN_MS() { return REMIND_COOLDOWN_MS; }
 static get PRICE_ADJUST_MAX() { return PRICE_ADJUST_MAX; }
 async acceptMail(userId,id,input) { return this._change(userId,id,'accept',input); }
 async pickupMail(userId,id,input) { return this._change(userId,id,'pickup',input); }
 async buyReceipt(userId,id,input) { return this._change(userId,id,'buy_receipt',input); }
 async confirmGoodsPayment(userId,id,input) { return this._change(userId,id,'confirm_goods_payment',input); }
 async proposePrice(userId,id,input) { return this._change(userId,id,'price_propose',input); }
 async respondPrice(userId,id,input) { return this._change(userId,id,'price_respond',input); }
 async remindReceipt(userId,id,input = {}) {
  this._request(input.requestId);
  if (typeof id !== 'string' || !id || id.length > 100) this.AppError('订单标识无效');
  const user = await this._user(userId);
  return store.transaction(async tx => {
   await this._actor(tx,{userId,user});
   const mail = await store.get(tx,'mail',id);
   if (!mail || mail._pid !== this.getProjectId() || mail.MAIL_ADMIN_DELETED === true) this.AppError('订单不存在');
   mail._id = id;
   if (mail.MAIL_ACCEPT_USER_ID !== userId) this.AppError('仅接单骑手可提醒发布人收货');
   const requestKey = store.key(this.getProjectId(),userId,input.requestId);
   const seen = await store.get(tx,'order_request',requestKey), fingerprint = store.key(input);
   if (seen) {
    if (seen.orderId !== id || seen.action !== 'remind' || seen.fingerprint !== fingerprint) this.AppError('请求标识已被使用');
    const remindedAt = Number(seen.createdAt);
    return {id,reminded:true,remindedAt,nextRemindAt:remindedAt + REMIND_COOLDOWN_MS};
   }
   if (mail.MAIL_STATUS !== 2) this.AppError('当前订单无需提醒收货');
   const now = Date.now(), last = Number(mail.MAIL_REMIND_AT) || 0;
   // 冷却期内不再推送，避免骑手连续点击把发布人的消息刷满。
   if (last > 0 && now - last < REMIND_COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((REMIND_COOLDOWN_MS - (now - last)) / 60000));
    this.AppError('已经提醒过发布人，请 ' + wait + ' 分钟后再试');
   }
   await store.assertRequestOpen(tx,this.getProjectId(),userId,'mail/remind',input.requestId);
   await store.limitInTransaction(tx,this.getProjectId(),userId,'order_action',30,60000);
   // 不暴露发布人联系方式：只推送一条站内提醒，由发布人自行确认收货。
   const eventId = store.key(id,'remind',now);
   mail.MAIL_REMIND_AT = now;
   await store.set(tx,'mail',id,mail);
   await store.set(tx,'notification',store.key(eventId,mail.MAIL_USER_ID),{ _pid:this.getProjectId(), userId:mail.MAIL_USER_ID, orderId:id, title:'骑手提醒你确认收货', content:'骑手已送达，请核对后及时确认收货；送达满8小时将自动确认收货', action:'remind', createdAt:now, read:false, delivery:'pending', attempts:0, nextAttemptAt:now });
   await store.set(tx,'order_request',requestKey,{ _pid:this.getProjectId(), orderId:id, action:'remind', fingerprint, sourceFingerprint:input._sourceFingerprint || '', createdAt:now });
   return {id,reminded:true,remindedAt:now,nextRemindAt:now + REMIND_COOLDOWN_MS};
  });
 }
 async cancelMail(userId,id,input) { return this._change(userId,id,'cancel',input); }
 async releaseMail(userId,id,input) { return this._change(userId,id,'release',input); }
 async modifyMail(userId,id,input) { return this._change(userId,id,'modify',input); }
 async respondModify(userId,id,input) { return this._change(userId,id,'modify_respond',input); }
 async finishMail(userId,id,input) { return this._change(userId,id,'confirm',input); }
 async deliverMail(userId,id,input) { return this._change(userId,id,'deliver',input); }
 async explainOverdue(userId,id,input) { return this._change(userId,id,'overdue_reason',input); }
 async correctPickup(userId,id,input) { return this._change(userId,id,'correct_pickup',input); }
 async updateDeliveryProof(userId,id,input) { return this._change(userId,id,'update_proof',input); }
 async requestDeliveryLocation(userId,id,input) { return this._change(userId,id,'request_delivery_location',input); }
 async getDeliveryProofForUpdate(userId,id) {
  await this._user(userId);
  const mail = await MailModel.getOne(id);
  if (!mail || mail._pid !== this.getProjectId()) this.AppError('订单不存在');
  if (mail.MAIL_ACCEPT_USER_ID !== userId || mail.MAIL_STATUS !== 2 || !mail.MAIL_DELIVERY_PROOF) this.AppError('仅待收货订单的接单骑手可更新送达凭证');
  return mail.MAIL_DELIVERY_PROOF;
 }
 async exceptionMail(userId,id,input) { return this._change(userId,id,'exception',input); }
 async holdMail(adminId,id,input) { return this._change('',id,'hold',input,adminId); }
 async resolveMail(adminId,id,input) { return this._change('',id,'resolve',input,adminId); }
 async overduePenalty(adminId, id, input = {}) {
  if (!adminId) this.AppError('仅管理员可处理超时信誉分');
  if (typeof id !== 'string' || !id || id.length > 100) this.AppError('订单标识无效');
  this._request(input.requestId);
  const deduct = Number(input.deduct);
  if (!Number.isInteger(deduct) || deduct < 0 || deduct > 10) this.AppError('扣分值须为0至10的整数');
  const reason = rules.text(input.reason || '', '处理说明', 300, true);
  return store.transaction(async tx => {
   const admin = await this._actor(tx, { adminId });
   if (admin.ADMIN_ROLE === 'service') this.AppError('客服账号没有调整信誉分的权限');
   const mail = await store.get(tx, 'mail', id);
   if (!mail || mail._pid !== this.getProjectId() || mail.MAIL_ADMIN_DELETED === true) this.AppError('订单不存在');
   mail._id = id;
   const requestKey = store.key(this.getProjectId(), adminId, input.requestId);
   const fingerprint = store.key({ id, deduct, reason });
   const seen = await store.get(tx, 'order_request', requestKey);
   if (seen) {
    if (seen.orderId !== id || seen.action !== 'overdue_penalty' || seen.fingerprint !== fingerprint) this.AppError('请求标识已被使用');
    return { id, deduct, penalty: mail.MAIL_OVERDUE_PENALTY || null };
   }
   await store.assertRequestOpen(tx, this.getProjectId(), adminId, REQUEST_ROUTES.overdue_penalty, input.requestId);
   if (!mail.MAIL_ACCEPT_USER_ID) this.AppError('该订单没有接单骑手');
   const now = Date.now();
   const isOverdue = !!mail.MAIL_OVERDUE_DELIVERY || (mail.MAIL_DUE_TIME > 0 && (mail.MAIL_DELIVERED_TIME > mail.MAIL_DUE_TIME || [1, 3, 4].includes(mail.MAIL_STATUS) && now > mail.MAIL_DUE_TIME));
   if (!isOverdue) this.AppError('该订单未发生超时，无需处理超时扣分');
   await store.limitInTransaction(tx, this.getProjectId(), adminId, 'order_action', 30, 60000);
   mail.MAIL_OVERDUE_PENALTY = { deduct, reason, adminId, at: now, riderId: mail.MAIL_ACCEPT_USER_ID };
   const note = deduct > 0 ? '超时扣除信誉分 ' + deduct + ' 分：' + reason : '超时核验不扣分：' + reason;
   const message = {
    recipients: [mail.MAIL_ACCEPT_USER_ID],
    title: deduct > 0 ? '超时送达信誉分扣除' : '超时送达核验结果',
    content: deduct > 0 ? '订单超时送达，管理员核实后扣除信誉分 ' + deduct + ' 分。说明：' + reason : '订单超时送达已核实，本次不扣除信誉分。说明：' + reason
   };
   await this._record(tx, mail, { adminId }, 'overdue_penalty', input.requestId, note, fingerprint, '', message);
   const lastEventId = mail.MAIL_HISTORY[mail.MAIL_HISTORY.length - 1].id;
   const noticeKey = store.key(lastEventId, mail.MAIL_ACCEPT_USER_ID);
   const savedNotice = await store.get(tx, 'notification', noticeKey);
   if (savedNotice) await store.set(tx, 'notification', noticeKey, { ...savedNotice, reputation: true });
   return { id, deduct, penalty: mail.MAIL_OVERDUE_PENALTY };
  });
 }
 async resolveExceptionMail(userId,id,input) { return this._change(userId,id,'resolve_exception',input); }
 async deleteOrder(adminId,id,input) {
  if (!adminId) this.AppError('仅管理员可删除订单');
  if (typeof id !== 'string' || !id || id.length > 100) this.AppError('订单标识无效');
  this._request(input.requestId);
  return store.transaction(async tx => {
   await this._actor(tx,{adminId});
   const mail = await store.get(tx,'mail',id);
   if (!mail || mail._pid !== this.getProjectId()) this.AppError('订单不存在');
   mail._id = id;
   const fingerprint = store.key(input), requestKey = store.key(this.getProjectId(),adminId,input.requestId);
   const seen = await store.get(tx,'order_request',requestKey);
   if (seen) {
    if (seen.orderId !== id || seen.action !== 'admin_delete' || seen.fingerprint !== fingerprint) this.AppError('请求标识已被使用');
    return {id,deleted:true};
   }
   await store.assertRequestOpen(tx,this.getProjectId(),adminId,REQUEST_ROUTES.admin_delete,input.requestId);
   if (mail.MAIL_ADMIN_DELETED === true) {
    await store.set(tx,'order_request',requestKey,{_pid:this.getProjectId(),orderId:id,action:'admin_delete',fingerprint,createdAt:Date.now()});
    return {id,deleted:true};
   }
   if (![9,99].includes(mail.MAIL_STATUS)) this.AppError('请先处理订单，完结或取消后才能删除');
   if (['wechat','adapay'].includes(mail.MAIL_PAYMENT_MODE) && (mail.MAIL_STATUS === -1 ||
      mail.MAIL_PAY_STATUS === 1 && !['paid','settled'].includes(mail.MAIL_EARNINGS_STATUS))) {
    this.AppError('微信支付订单请先结清报酬或原路退款，再删除');
   }
   await store.limitInTransaction(tx,this.getProjectId(),adminId,'order_delete',30,60000);
   mail.MAIL_ADMIN_DELETED = true; mail.MAIL_ADMIN_DELETED_AT = Date.now(); mail.MAIL_ADMIN_DELETED_BY = adminId;
   // 管理员删除也视为结束：记录统一结束时间，供后续清理与统计使用。
   if (!mail.MAIL_END_AT) mail.MAIL_END_AT = mail.MAIL_ADMIN_DELETED_AT;
   await this._quota(tx,mail.MAIL_USER_ID,'poster',id,false,0);
   if (mail.MAIL_ACCEPT_USER_ID) await this._quota(tx,mail.MAIL_ACCEPT_USER_ID,'rider',id,false,0);
   await this._record(tx,mail,{adminId},'admin_delete',input.requestId,'管理员删除订单',fingerprint);
   return {id,deleted:true};
  });
 }
 async editMail(userId,input) { return this._change(userId,input.id,'edit',input); }
 async statusMail() { this.AppError('已禁用直接修改状态，请使用对应订单操作'); }
 async delMail(userId,id,input) { return this._change(userId,id,'archive',input); }
 async updateMailForms() { this.AppError('请在提交订单前上传图片，并通过编辑订单更新，禁止独立覆盖表单'); }
 async viewMail(userId,id) {
  const mail = await MailModel.getOne(id); if (!mail || mail.MAIL_ADMIN_DELETED === true) return null;
  if (store.scope()?.campus?.enabled === false && mail.MAIL_USER_ID !== userId && mail.MAIL_ACCEPT_USER_ID !== userId) return null;
  if (mail.MAIL_STATUS === -1 && mail.MAIL_USER_ID !== userId) return null;
  await new (require('./review_service.js'))().decorateOrders(userId, [mail]);
  const locations = (await new ConfigService().getConfig()).locations;
  const result = rules.project(mail,userId,false,locations);
  if (result.mypost || result.myaccept) { await this._user(userId, { allowPending: result.mypost && !result.myaccept }); if (mail.MAIL_ACCEPT_USER_ID && ![9,99].includes(mail.MAIL_STATUS)) result.acceptUser = await UserModel.getOne({USER_MINI_OPENID:mail.MAIL_ACCEPT_USER_ID},'USER_NAME,USER_MOBILE'); }
  if ((result.mypost || result.myaccept) && mail.MAIL_ACCEPT_USER_ID && mail.MAIL_ACCEPT_USER_ID !== mail.MAIL_USER_ID) result.MAIL_FEEDBACK_TARGET = {
   // 已完成订单双方匿名：反馈页只显示对方角色，不显示称呼。
   name: mail.MAIL_STATUS === 9 ? '匿名用户' : result.mypost ? mail.MAIL_ACCEPT_USER_NAME || '接单人' : mail.MAIL_USER_NAME || (mail.MAIL_OBJ || {}).poster || '发布者', role: result.mypost ? '接单人' : '发布者'
  };
  const favorite = (await new (require('./fav_service.js'))().orderStats(userId, [id], [mail])).list[0];
  Object.assign(result, { MAIL_FAV_CNT: favorite.count, MAIL_IS_FAV: favorite.isFav, MAIL_CAN_FAV: favorite.available });
  return media.order(result);
 }
 async getMailDetail(userId,id) {
  const mail = await MailModel.getOne(id); if (!mail || mail.MAIL_ADMIN_DELETED === true) return null;
  if (userId !== null) { await this._user(userId, { allowPending: true }); if (mail.MAIL_USER_ID !== userId) this.AppError('无权限查看该订单'); }
  return media.order(rules.project(mail,userId,userId === null));
 }
 async getMailList(userId,input) {
  let {search,sortType,sortVal,whereEx,page=1,size=20} = input;
  if (!Number.isInteger(page) || page < 1 || page > 500 || !Number.isInteger(size) || size < 1 || size > 50) this.AppError('分页参数无效');
  const where = {and:{_pid:this.getProjectId(),MAIL_ADMIN_DELETED:['<>',true]}};
  const now = Date.now();
  if (search === '我的发布') sortType = 'my_post'; if (search === '我的接单') sortType = 'my_accept';
  if (store.scope()?.campus?.enabled === false && !['my_post','my_accept','my_done','status','timeout','my_all'].includes(sortType)) this.AppError('该校区已停用，仅可查看本人存量订单');
  if (['my_post','my_accept','my_done','status','timeout','my_all'].includes(sortType)) {
   await this._user(userId, { allowPending: sortType !== 'my_accept' });
   if (sortType === 'my_post') { where.and.MAIL_USER_ID = userId; where.and.MAIL_POSTER_ARCHIVED = ['<>',true]; }
   if (sortType === 'my_accept') { where.and.MAIL_ACCEPT_USER_ID = userId; where.and.MAIL_RIDER_ARCHIVED = ['<>',true]; }
   if (['my_post','my_accept'].includes(sortType)) {
    // 「我的发布 / 我的接单」只放进行中的订单：已完成、已取消的订单发布者和骑手都不再看到。
    where.or = [{ MAIL_STATUS: ['in', rules.ACTIVE] }, { MAIL_STATUS: ['in', [-1, 0]], MAIL_END_TIME: ['>=', now] }];
   }
   // 申诉、客服咨询常常发生在订单结束很久之后：这里覆盖本人全部历史订单，不做时间窗裁剪。
   if (sortType === 'my_all') where.or = [{ MAIL_USER_ID: userId }, { MAIL_ACCEPT_USER_ID: userId }];
   // 「已完成」放本人全部已完成订单，直到本人在卡片上删除；删除只影响自己这一侧，反馈投诉里仍可选到。
   if (sortType === 'my_done') {
    where.and.MAIL_STATUS = 9;
    where.or = [{ MAIL_USER_ID: userId, MAIL_ACCEPT_USER_ID: ['<>', ''], MAIL_POSTER_DONE_DELETED: ['<>', true] }, { MAIL_ACCEPT_USER_ID: userId, MAIL_RIDER_DONE_DELETED: ['<>', true] }];
   }
   if (['status','timeout'].includes(sortType)) { where.or = [{MAIL_USER_ID:userId},{MAIL_ACCEPT_USER_ID:userId}]; const state = sortType === 'timeout' ? 0 : Number(sortVal); if (![0,1,2,3,4,9,99].includes(state)) this.AppError('该订单校区暂不在服务范围'); where.and.MAIL_STATUS = state; if (sortType === 'timeout') where.and.MAIL_END_TIME = ['<',now]; }
  } else { where.and.MAIL_STATUS = 0; where.or = [{MAIL_PAYMENT_MODE:'offline'},{MAIL_PAYMENT_MODE:'wechat',MAIL_PAY_STATUS:1},{MAIL_PAYMENT_MODE:'adapay',MAIL_PAY_STATUS:1}]; where.and.MAIL_END_TIME = ['>',now]; if (sortType === 'wait') where.and.MAIL_USER_ID = ['<>',userId]; }
  if (search && !['我的发布','我的接单'].includes(search)) { const q = rules.text(search,'搜索关键词',30,true); where.and['MAIL_OBJ.title'] = ['like',q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')]; }
  // 同一维度多选是「或」，不同维度之间继续走 where.and 的「且」，因此多选条件
  // 不能直接塞进 where.and，要单独收集成 or 分组，最后与基础条件合并。
  //
  // 送达地点：按下单时选的「所在地点」精确匹配 MAIL_OBJ.addressPhase；
  //   addressPhaseEmpty 表示「其他」——下单时没选地点、按详细地址送达的订单。
  // 取件地点：pickupPoint 是取件点（快递点/快递公司），匹配 address1；
  //   address2/address1 作为旧客户端的送达地点语义继续兼容。
  const LOCATION_FIELDS = { 'MAIL_OBJ.address2': 'MAIL_OBJ.address2', 'MAIL_OBJ.address1': 'MAIL_OBJ.address2', 'MAIL_OBJ.pickupPoint': 'MAIL_OBJ.address1' };
  const likeGroups = [];
  let deliverPhases = null, deliverEmpty = false;
  if (whereEx) {
   for (const [name,value] of Object.entries(whereEx)) {
    if (name === 'MAIL_OBJ.urgent' && typeof value === 'boolean') where.and[name] = value;
    else if (name === 'MAIL_OBJ.campus' && typeof value === 'string') where.and[name] = rules.text(value,'校区',30,true);
    else if (name === 'MAIL_OBJ.addressPhase' && Array.isArray(value) && value.length === 2 && value[0] === 'in') {
     const places = (Array.isArray(value[1]) ? value[1] : [value[1]]).map(item => {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > 30) this.AppError('送达地点须为1至30个字');
      return item.trim();
     });
     const unique = [...new Set(places)];
     if (!unique.length || unique.length > 20) this.AppError('送达地点筛选条件无效');
     deliverPhases = unique;
    }
    else if (name === 'MAIL_OBJ.addressPhaseEmpty' && typeof value === 'boolean') deliverEmpty = value;
    // 关键词一律按字面量转义后做模糊匹配，避免被当成正则扩大范围。
    else if (LOCATION_FIELDS[name] && Array.isArray(value) && value.length === 2 && value[0] === 'like') {
     const words = (Array.isArray(value[1]) ? value[1] : [value[1]]).map(item => {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > 30) this.AppError('地点筛选关键词须为1至30个字');
      return item.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
     });
     const unique = [...new Set(words)];
     // 取件点是「快递点 · 快递公司」成对提交，宿舍区两种写法（二期／雅园）各要一条，
     // 所以上限放宽到 20 条，与送达地点多选的上限对齐。
     if (!unique.length || unique.length > 20) this.AppError('地点筛选条件无效');
     const field = LOCATION_FIELDS[name];
     likeGroups.push({ or: unique.map(word => ({ [field]: ['like', word] })) });
    }
    else this.AppError('不允许的筛选条件');
   }
  }
  if (deliverPhases || deliverEmpty) {
   const alternatives = [];
   if (deliverPhases) alternatives.push({ 'MAIL_OBJ.addressPhase': ['in', deliverPhases] });
   if (deliverEmpty) {
    // 地点表来自当前校区配置，再并上内置地点表与旧期数，保证历史订单不会被误判成「其他」。
    const scope = store.scope();
    const deliveryAddress = require('./delivery_address.js');
    const known = [...new Set([...deliveryAddress.phasesOf(scope && scope.campus && scope.campus.locations), ...deliveryAddress.PHASES])];
    alternatives.push({ 'MAIL_OBJ.addressPhase': ['not in', known] });
   }
   likeGroups.push(alternatives.length > 1 ? { or: alternatives } : alternatives[0]);
  }
  const scoped = likeGroups.length ? { and: [where, ...likeGroups] } : where;
  let order = {MAIL_ADD_TIME:'desc'};
  if (input.orderBy && Object.keys(input.orderBy).length) { if (Object.keys(input.orderBy).length !== 1 || !['MAIL_ADD_TIME','MAIL_OBJ.price'].includes(Object.keys(input.orderBy)[0]) || !['asc','desc'].includes(Object.values(input.orderBy)[0])) this.AppError('排序参数无效'); order = input.orderBy; }
  order = { ...order, _id: 'desc' };
  // Resolve submitted addresses and legacy milestone times before removing
  // private forms and event history from the response below.
  const fields = '_id,_pid,MAIL_ID,MAIL_USER_ID,MAIL_ACCEPT_USER_ID,MAIL_STATUS,MAIL_END_TIME,MAIL_EXPECT_TIME,MAIL_ADD_TIME,MAIL_ACCEPT_TIME,MAIL_PICKUP_TIME,MAIL_OVER_TIME,MAIL_TOTAL_FEE,MAIL_BASE_FEE,MAIL_SUPPLEMENT_PAYMENTS,MAIL_PAYMENT_MODE,MAIL_PAY_STATUS,MAIL_REFUND_STATUS,MAIL_CATE_ID,MAIL_CATE_NAME,MAIL_DUE_TIME,MAIL_DELIVERED_TIME,MAIL_OBJ,MAIL_FORMS,MAIL_HISTORY,MAIL_VERSION,MAIL_PRICE_ADJUST,MAIL_MODIFY_REQUEST,MAIL_OVERDUE_DELIVERY,MAIL_OVERDUE_PENALTY,MAIL_GOODS_PURCHASE,MAIL_AUTO_CONFIRMED,MAIL_AUTO_CONFIRM_AT';
  const field = Object.keys(order)[0], direction = order[field];
  const cursor = input.cursor;
  if (cursor && (typeof cursor !== 'object' || cursor.field !== field || cursor.direction !== direction
   || typeof cursor.id !== 'string' || !/^[\w-]{1,128}$/.test(cursor.id) || !Number.isFinite(cursor.value))) this.AppError('订单分页位置无效，请刷新列表');
  const query = cursor ? { and: [scoped, { or: [
   { [field]: [direction === 'asc' ? '>' : '<', cursor.value] },
   { [field]: cursor.value, _id: ['<', cursor.id] }
  ] }] } : scoped;
  const countRequired=input.isTotal!==false || !cursor && page>1;
  const [rows, total] = await Promise.all([
   cursor || page === 1 ? MailModel.getAll(JSON.parse(JSON.stringify(query)), fields, order, size + 1)
    : MailModel.getList(JSON.parse(JSON.stringify(query)), fields, order, page, size, false, 0).then(result => result.list),
   countRequired ? MailModel.count(JSON.parse(JSON.stringify(scoped))) : Promise.resolve(Number(input.oldTotal)||0)
  ]);
  const list = rows.slice(0, size), last = list[list.length - 1];
  const value = last && (field === 'MAIL_ADD_TIME' ? last.MAIL_ADD_TIME : (last.MAIL_OBJ || {}).price);
  const result = { list, page, size, total, totalExact:countRequired, count: Math.ceil(total / size),
   hasMore: cursor || page === 1 ? rows.length > size : page * size < total,
   nextCursor: last && Number.isFinite(value) ? { field, direction, value, id: last._id } : null };
  await new (require('./review_service.js'))().decorateOrders(userId, result.list);
  const publicList = !['my_post','my_accept','my_done','status','timeout','my_all'].includes(sortType);
  const favorites = publicList ? (await new (require('./fav_service.js'))().orderStats(userId, result.list.map(row => row._id), result.list)).list : [];
  const favoriteMap = new Map(favorites.map(row => [row.id, row]));
  const locations = (await new ConfigService().getConfig()).locations;
  result.list = result.list.map(row => {
   const dto=rules.project(row,userId,false,locations);
   for(const key of ['MAIL_FORMS','MAIL_HISTORY','MAIL_EXCEPTION','MAIL_DELIVERY_PROOF','MAIL_GOODS_PURCHASE'])delete dto[key];
   delete dto.MAIL_OBJ.imgUrls;delete dto.MAIL_OBJ.imgUrl;
   const favorite = favoriteMap.get(row._id);
   if (favorite) Object.assign(dto, { MAIL_FAV_CNT: favorite.count, MAIL_IS_FAV: favorite.isFav, MAIL_CAN_FAV: favorite.available });
   return dto;
  }); return result;
 }
}
module.exports = MailService;
