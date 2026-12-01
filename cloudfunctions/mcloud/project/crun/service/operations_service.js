'use strict';
const Base = require('./base_project_service.js');
const store = require('./operation_store.js');
const Mail = require('./mail_service.js');
const Config = require('./operation_config_service.js');
const rules = require('./order_rules.js');
const profileRules = require('./profile_rules.js');
class OperationsService extends Base {
 async feed(){const rows=await store.database().collection(store.collection('order_feed')).where({_pid:this.getProjectId()}).field({_id:true,revision:true}).limit(64).get();return {docs:rows.data};}
 async list(name, where = {}, page = 1, orderField = 'createdAt', size = 20, options = {}) {
  page = Number(page);
  size = Number(size);
  if (!Number.isInteger(page) || page < 1 || page > 500 || !Number.isInteger(size) || size < 1 || size > 50) this.AppError('分页参数无效');
  const db = store.database();
  const conditions = [{ ...where, _pid: this.getProjectId() }, ...(options.conditions || [])];
  if (options.search) {
   const text = rules.text(options.search, '搜索关键词', 50, true).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
   const expression = db.RegExp({ regexp: text, options: 'i' });
   conditions.push(db.command.or(options.searchFields.map(field => ({ [field]: expression }))));
  }
  const filter = conditions.length === 1 ? conditions[0] : db.command.and(conditions);
  const query = () => db.collection(store.collection(name)).where(filter);
  const direction = options.direction === 'asc' ? 'asc' : 'desc';
  const sorted = extra => {
   let rows = extra ? db.collection(store.collection(name)).where(db.command.and([filter, extra])) : query();
   rows = rows.orderBy(options.sortField || orderField, direction);
   if (options.sortField && options.sortField !== orderField) rows = rows.orderBy(orderField, 'desc');
   return rows.orderBy('_id', direction);
  };
  const count = await query().count();
  let result;
  if (options.exceptionsFirst) {
   const priority = { MAIL_STATUS: 3 }, others = { MAIL_STATUS: db.command.neq(3) };
   const priorityCount = (await db.collection(store.collection(name)).where(db.command.and([filter, priority])).count()).total;
   const offset = (page - 1) * size;
   const take = Math.min(size, Math.max(0, priorityCount - offset));
   const [first, rest] = await Promise.all([
    take ? sorted(priority).skip(offset).limit(take).get() : { data: [] },
    take < size ? sorted(others).skip(Math.max(0, offset - priorityCount)).limit(size - take).get() : { data: [] }
   ]);
   result = { data: first.data.concat(rest.data) };
  } else result = await sorted().skip((page - 1) * size).limit(size).get();
  const total = count.total;
  return { list: result.data, page, size, total, count: Math.ceil(total / size), hasMore: page * size < total };
 }
 async config(userId, orderId) {
  const generation = require('./account_service.js').mediaGeneration();
  const config = await new Config().getConfig(), scope = store.scope();
  if (scope?.campus?.enabled === false) {
   const order = orderId && await store.get(store.database(),'mail',orderId);
   if (!order || order.MAIL_ADMIN_DELETED || !userId || ![order.MAIL_USER_ID,order.MAIL_ACCEPT_USER_ID].includes(userId)) this.AppError('该校区已停用，仅原当事人可办理存量订单');
   config.enabled = false;
  }
  // 可选校区按学校目录与内测范围计算，营业状态仍按当前校区配置。
  if (scope) {
   const TenantService = require('./tenant_service.js');
   config.campuses = await new TenantService().campusNames(scope.schoolId, scope.campusId);
   if (!TenantService.isPublicCampus(scope)) config.enabled = false;
  }
  return {...config,allowManualRegistration:profileRules.allowsManualRegistration(),phoneLoginEnabled:profileRules.isPhoneLoginEnabled(),profilePhoneRequired:profileRules.requiresProfilePhoneVerification(),templateId:process.env.ORDER_SUBSCRIBE_TEMPLATE_ID || '',
   chatTemplateId:process.env.CHAT_SUBSCRIBE_TEMPLATE_ID || '',
   uploadPrefix:userId ? 'private/'+userId.split('^^^').pop()+'/'+(generation ? generation+'/' : '') : ''};
 }
 async notifications(userId,page,options={}) {return new (require('./notification_service.js'))().list(userId,{...options,page});}
 async notificationSummary(userId) {return new (require('./notification_service.js'))().summary(userId);}
 async markRead(userId,id,kind) {return new (require('./notification_service.js'))().markRead(userId,id,kind);}
 async markAllRead(userId) {return new (require('./notification_service.js'))().markAllRead(userId);}
 async subscribe(userId,enabled) {await new Mail()._user(userId);if(typeof enabled!=='boolean')this.AppError('订阅设置无效');await store.transaction(tx=>store.set(tx,'subscription',store.scopeKey(this.getProjectId(),userId),{_pid:this.getProjectId(),userId,enabled,updatedAt:Date.now()}));return {ok:true};}
 async orders(page, status, options = {}) {
  const db = store.database(), where = { MAIL_ADMIN_DELETED: db.command.neq(true) };
  if (status !== undefined && status !== -1) {
   if (![-3, -2, 0, 1, 2, 3, 4, 9, 99].includes(status)) this.AppError('状态无效');
   where.MAIL_STATUS = status === -2 ? db.command.in([0,1,2,3,4]) : status === -3 ? -1 : status;
  }
  if (options.campus) where['MAIL_OBJ.campus'] = rules.text(options.campus, '校区', 30, true);
  const sorts = { recent: ['MAIL_ADD_TIME', 'desc'], oldest: ['MAIL_ADD_TIME', 'asc'], price_high: ['MAIL_OBJ.price', 'desc'], price_low: ['MAIL_OBJ.price', 'asc'], exceptions_first: ['MAIL_ADD_TIME','desc'] };
  if (options.sort && !Object.prototype.hasOwnProperty.call(sorts, options.sort)) this.AppError('排序方式无效');
  if (options.overdue !== undefined && typeof options.overdue !== 'boolean') this.AppError('超时筛选无效');
  const [sortField, direction] = sorts[options.sort || 'recent'];
  const conditions = options.overdue ? [{ MAIL_STATUS: db.command.in([1, 3, 4]) }, { MAIL_DUE_TIME: db.command.gt(0) }, { MAIL_DUE_TIME: db.command.lt(Date.now()) }] : [];
  const range = options.range || 'all';
  if (!['all','today_created','today_completed'].includes(range)) this.AppError('日期筛选范围无效');
  if (range !== 'all') {
   const day = options.date || new Date(Date.now()+8*3600000).toISOString().slice(0,10);
   const start = rules.wallTime(day+' 00:00');
   if (!Number.isFinite(start)) this.AppError('筛选日期无效');
   const field = range === 'today_created' ? 'MAIL_ADD_TIME' : 'MAIL_OVER_TIME';
   conditions.push({[field]:db.command.gte(start)},{[field]:db.command.lt(start+86400000)});
   if (range === 'today_completed') conditions.push({MAIL_STATUS:9});
  }
  const result = await this.list('mail', where, page, 'MAIL_ADD_TIME', 20, { sortField, direction, conditions, exceptionsFirst: (status === undefined || status === -1 || status === -2) && (!options.sort || options.sort === 'exceptions_first'), search: options.search, searchFields: ['MAIL_ID', 'MAIL_OBJ.title'] });
  result.list = result.list.map(row => rules.project(row, ''));
  return result;
 }
 async orderDetail(id) {
  const mail = await store.get(store.database(), 'mail', id);
  if (!mail || mail._pid !== this.getProjectId() || mail.MAIL_ADMIN_DELETED === true) return null;
  const User = require('../model/user_model.js');
  const contact = async userId => {
   if (!userId) return null;
   const user = await User.getOne({ USER_MINI_OPENID: userId });
   return user ? { id: user.USER_MINI_OPENID, name: user.USER_NAME || '未填写', phone: user.USER_MOBILE || '' } : null;
  };
  const [detail, poster, rider] = await Promise.all([new Mail().getMailDetail(null, id), contact(mail.MAIL_USER_ID), contact(mail.MAIL_ACCEPT_USER_ID)]);
  return detail ? { ...detail, poster, rider, canCompleteException:rules.canCompleteException(mail) } : null;
 }
 async overview() {
  const db = store.database(), pid = this.getProjectId();
  const count = async (name, where, extra = []) => {
   const conditions = [{ ...where, _pid: pid, ...(name === 'mail' ? { MAIL_ADMIN_DELETED: db.command.neq(true) } : {}) }, ...extra];
   const result = await db.collection(store.collection(name)).where(conditions.length === 1 ? conditions[0] : db.command.and(conditions)).count();
   return result.total;
  };
  const now = Date.now(), today = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  const [waiting, accepted, picked, confirming, exceptions, completed, cancelled, complaints, failedNotifications, users, pendingUsers, news, todayOrders, todayCompleted, overdue, unpaid] = await Promise.all([
   ...[0, 1, 4, 2, 3, 9, 99].map(status => count('mail', { MAIL_STATUS: status })),
   count('feedback', { FB_STATUS: 0 }), count('notification', { delivery: 'failed' }),
   count('user', {}), count('user', { USER_STATUS: 0, USER_PROFILE_COMPLETE: true }), count('news', {}),
   count('mail', { MAIL_ADD_TIME: db.command.gte(today) }, [{MAIL_ADD_TIME:db.command.lt(today+86400000)}]),
   count('mail', { MAIL_STATUS: 9, MAIL_OVER_TIME: db.command.gte(today) }, [{MAIL_OVER_TIME:db.command.lt(today+86400000)}]),
   count('mail', { MAIL_STATUS: db.command.in([1, 3, 4]) }, [{ MAIL_DUE_TIME: db.command.gt(0) }, { MAIL_DUE_TIME: db.command.lt(now) }]), count('mail',{MAIL_STATUS:-1})
  ]);
  const delivering = accepted + picked;
  return { date:new Date(today+8*3600000).toISOString().slice(0,10), unpaid, waiting, accepted, picked, delivering, confirming, exceptions, completed, cancelled, complaints, failedNotifications, users, pendingUsers, news, todayOrders, todayCompleted, overdue, total: unpaid + waiting + delivering + confirming + exceptions + completed + cancelled };
 }
}
module.exports=OperationsService;
