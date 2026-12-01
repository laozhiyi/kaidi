const Dialog = require('../../../helper/dialog_helper.js');
const cloud = require('../../../helper/cloud_helper.js');
const Passport = require('../../../comm/biz/passport_biz.js');
const Admin = require('../../../comm/biz/admin_biz.js');
const md5 = require('../../../lib/tools/md5_lib.js').md5;
const uploadCache = new Map();
let sessionGeneration = 0;
if (cloud.onSessionChange) cloud.onSessionChange(() => { sessionGeneration++; uploadCache.clear(); });
const commands = new Map(), changeListeners = new Set();
const requestId = () => 'req_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
async function get(route, params = {}, scope) { const result = await cloud.callCloudSumbit(route, params, {hint:false, ...(scope ? { scope } : {})}); if (!result || result.data === undefined) throw new Error('未收到有效响应，请重试'); return result.data; }
function pendingKey(route, params = {}) {
 const admin = route.startsWith('admin/') && Admin.getAdminToken();
 const identity = admin ? 'admin:'+admin.name+':'+md5(admin.token) : Passport.getUserId();
 if (!identity) return '';
 const legacy = 'crun-pending:' + identity + ':' + route + ':' + (params.id || 'new');
 // Existing uncertain requests must be reconciled before creating a new one.
 if (wx.getStorageSync(legacy)) return legacy;
 return legacy + (cloud.scopeKey && cloud.scopeKey() ? ':' + cloud.scopeKey() : '');
}
function pendingCommand(route, params = {}) {
 const key = pendingKey(route, params);
 return key ? wx.getStorageSync(key) || null : null;
}
function recoverCommand(route, params = {}) {
 const key = pendingKey(route, params);
 if (!key) return Promise.reject(new Error('请先登录'));
 if (commands.has(key)) return Promise.reject(new Error('上一项操作仍在处理中，请稍后核对'));
 const pending = pendingCommand(route, params);
 if (!pending) return Promise.reject(new Error('没有需要核对的提交'));
 const scope = pending.scope || cloud.scopeSnapshot && cloud.scopeSnapshot();
 if (pending.scope && cloud.scopeKey && cloud.scopeKey(pending.scope) !== cloud.scopeKey()) return Promise.reject(new Error('请切回上次提交的校区再核对'));
 const unlock = cloud.scopeLock ? cloud.scopeLock() : () => {};
 const task = { signature: 'recover' };
 task.promise = Promise.resolve().then(async () => {
  if (pendingKey(route, params) !== key) throw new Error('登录账号已变化，请返回重试');
  const result = await get(route.startsWith('admin/') ? 'admin/operations_recover' : 'operations/recover', {
   route, requestId: pending.requestId, id: pending.resourceId || params.id || params.orderId || ''
  }, scope);
  if (!result || !['committed', 'cancelled'].includes(result.state)) throw new Error('上次提交结果尚未确认，请稍后重试');
  const current = wx.getStorageSync(key);
  if (current && current.requestId === pending.requestId) wx.removeStorageSync(key);
  if (result.state === 'committed') orderChanged(route, result.result || {});
  return result;
 }).finally(() => { if (commands.get(key) === task) commands.delete(key); unlock(); });
 commands.set(key, task);
 return task.promise;
}
function command(route, params = {}, options = {}) {
 // Freeze the payload before signing or yielding. A form can keep changing
 // while the request is in flight, and retries must send the identical body.
 params = JSON.parse(JSON.stringify(params));
 const generation = sessionGeneration;
 if (cloud.scopeSnapshot && !cloud.scopeSnapshot() && cloud.ensureScope) return cloud.ensureScope({ allowDisabled: route.startsWith('admin/') }).then(() => {
  if (!route.startsWith('admin/') && generation !== sessionGeneration) throw new Error('登录状态已变化，请重新操作');
  return command(route, params, options);
 });
 const key = pendingKey(route, params); if (!key) return Promise.reject(new Error('请先登录'));
 const signature = md5(JSON.stringify(params));
 const active = commands.get(key);
 if (active) {
  if (active.signature === signature) return active.promise;
  return Promise.reject(new Error('上一项操作仍在处理中，请稍后再提交修改'));
 }
 const task = { signature };
 options = { ...options, generation, scope: cloud.scopeSnapshot && cloud.scopeSnapshot() };
 const unlock = cloud.scopeLock ? cloud.scopeLock() : () => {};
 // Install the lock before any asynchronous login, upload or cloud response.
 task.promise = Promise.resolve().then(() => sendCommand(route, params, options, key, signature)).finally(() => {
  if (commands.get(key) === task) commands.delete(key);
  unlock();
 });
 commands.set(key, task);
 return task.promise;
}
function withRecovery(error, route, params, key) {
 if (!error || typeof error !== 'object') error = new Error(String(error || '请求结果尚未确认，请核对上次提交'));
 error.recover = () => {
  if (pendingKey(route, params) !== key) return Promise.reject(new Error('登录账号已变化，请返回重试'));
  return recoverCommand(route, params);
 };
 return error;
}
async function sendCommand(route, params, options, key, signature) {
 const sameSession = () => route.startsWith('admin/') || options.generation === sessionGeneration;
 if (!sameSession()) throw new Error('登录状态已变化，请重新操作');
 if (pendingKey(route, params) !== key) throw new Error('登录账号已变化，请返回重试');
 let pending = wx.getStorageSync(key);
 if (pending && pending.signature !== signature) {
  const error = new Error('上次提交结果尚未确认。核对后，已保存的记录会保留；未保存的提交会停止，随后可提交当前修改。');
  throw withRecovery(error, route, params, key);
 }
 // Persist identifiers only. Contact details, evidence and form contents stay
 // out of local storage; the server can reconcile an unknown outcome safely.
 if (!pending) { pending = {signature,requestId:requestId(),resourceId:params.id || params.orderId || '',createdAt:Date.now(), ...(options.scope ? {scope:options.scope} : {})}; wx.setStorageSync(key,pending); }
 if (pending.scope && cloud.scopeKey && cloud.scopeKey(pending.scope) !== cloud.scopeKey()) throw new Error('请切回上次提交的校区再重试');
 const retries = options.retries === undefined ? 2 : Math.min(2, Math.max(0, Number(options.retries) || 0));
 let result;
 for (let attempt = 0; ; attempt++) {
  if (!sameSession()) throw withRecovery(new Error('登录状态已变化，请先核对上次提交结果'), route, params, key);
  if (pendingKey(route, params) !== key) throw new Error('登录账号已变化，请返回重试');
  try {
   result = await get(route,{...params,requestId:pending.requestId},options.scope);
   if (!sameSession()) throw Object.assign(new Error('登录状态已变化，请先核对上次提交结果'), { staleSession: true });
   break;
  }
  catch (error) {
   const businessError = error && error.code && error.code !== 500 && !error.staleSession;
   if (!businessError) { pending = {...pending,uncertain:true}; wx.setStorageSync(key,pending); }
   if (attempt >= retries || !error || error.retryable !== true || error.code && error.code !== 500) {
    if (businessError && !pending.uncertain) {
     const current = wx.getStorageSync(key);
     if (current && current.requestId === pending.requestId) wx.removeStorageSync(key);
    }
    if (businessError && pending.uncertain) {
     const unresolved = new Error((error.msg || error.message || '本次重试未完成') + '；此前提交结果尚未确认，请先核对上次结果。');
     throw withRecovery(unresolved, route, params, key);
    }
    if (!businessError) throw withRecovery(error, route, params, key);
    throw error;
   }
   if (typeof options.onRetry === 'function') options.onRetry(attempt + 1);
   await new Promise(resolve => setTimeout(resolve, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200)));
  }
 }
 const current=wx.getStorageSync(key);if(current && current.requestId===pending.requestId)wx.removeStorageSync(key);
 orderChanged(route, {...result,id:params.id || result._id || result.id});
 return result;
}
function orderChanged(route, result) {
 if (route.startsWith('mail/') || ['admin/operations_hold', 'admin/operations_resolve', 'admin/operations_delete_order'].includes(route)) {
  for (const name of ['order-mail-take', 'order-mail-mine', 'order-mail-posted', 'order-mail-done', 'mail-list', 'admin-mail-list']) wx.removeStorageSync(name.toUpperCase() + '_LIST');
  for (const listener of changeListeners) { try { listener({ route, id: result._id || result.id }); } catch (_) {} }
 }
}
async function upload(paths, orderId) {
 if(!Array.isArray(paths)||paths.length>10)throw new Error('最多上传10张图片');
 if (!paths.length) return [];
 const generation = sessionGeneration;
 const isCurrent = () => { if (generation !== sessionGeneration) throw new Error('登录状态已变化，请重新选择图片'); };
 const config=await get('operations/config',orderId?{orderId}:{}),result=[];
 isCurrent();
 for(const original of paths){
  if(original.startsWith('cloud://')){result.push(original);continue;}
  if(uploadCache.has(config.uploadPrefix+original)){result.push(uploadCache.get(config.uploadPrefix+original));continue;}
  let filePath=original;
  const info=await new Promise((resolve,reject)=>wx.getFileInfo({filePath,success:resolve,fail:reject}));
  if(info.size>1024*1024){const compressed=await new Promise((resolve,reject)=>wx.compressImage({src:filePath,quality:60,success:resolve,fail:reject}));filePath=compressed.tempFilePath;}
  const finalInfo=await new Promise((resolve,reject)=>wx.getFileInfo({filePath,success:resolve,fail:reject}));if(finalInfo.size>1024*1024)throw new Error('图片压缩后仍超过1MB，请选择较小图片');
  isCurrent();
  const file=await wx.cloud.uploadFile({cloudPath:config.uploadPrefix+requestId()+'.jpg',filePath});isCurrent();if(uploadCache.size>100)uploadCache.clear();uploadCache.set(config.uploadPrefix+original,file.fileID);result.push(file.fileID);
 }
 return result;
}
// 凭证视频：每条凭证最多1段、15秒内，直接上传原始文件（不压缩）。
async function uploadVideo(paths, orderId) {
 if (!Array.isArray(paths)) throw new Error('视频参数无效');
 if (paths.length > 1) throw new Error('每条凭证最多上传1段视频');
 if (!paths.length) return [];
 const generation = sessionGeneration;
 const isCurrent = () => { if (generation !== sessionGeneration) throw new Error('登录状态已变化，请重新选择视频'); };
 const config = await get('operations/config',orderId?{orderId}:{}), result = [];
 for (const original of paths) {
  if (String(original).startsWith('cloud://')) { result.push(original); continue; }
  const info = await new Promise((resolve, reject) => wx.getFileInfo({ filePath: original, success: resolve, fail: reject }));
  if (info.size > 20 * 1024 * 1024) throw new Error('视频不能超过20MB，请重新拍摄');
  isCurrent();
  const file = await wx.cloud.uploadFile({ cloudPath: config.uploadPrefix + 'video/' + requestId() + '.mp4', filePath: original });
  isCurrent();
  result.push(file.fileID);
 }
 return result;
}
async function subscribe(config) { if(!config.templateId || !wx.requestSubscribeMessage)return 'unavailable';
 try {
  const result=await new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:[config.templateId],success:resolve,fail:reject}));
  if(result[config.templateId]!=='accept')return 'declined';
  await get('operations/subscribe',{enabled:true});
  return 'subscribed';
 } catch(_){return 'failed';}
}
// 客服回复提醒：模板未配置时静默跳过；一天内不重复打扰用户授权。
async function subscribeChat() {
 if (!wx.requestSubscribeMessage) return 'unavailable';
 try {
  const config = await get('operations/config');
  if (!config || !config.chatTemplateId) return 'unavailable';
  const key = 'crun-chat-subscribe-at', last = Number(wx.getStorageSync(key) || 0);
  if (last && Date.now() - last < 24 * 3600000) return 'cached';
  const result = await new Promise((resolve, reject) => wx.requestSubscribeMessage({ tmplIds: [config.chatTemplateId], success: resolve, fail: reject }));
  if (wx.setStorageSync) wx.setStorageSync(key, Date.now());
  return result[config.chatTemplateId] === 'accept' ? 'subscribed' : 'declined';
 } catch (_) { return 'failed'; }
}
function error(e, origin = Dialog.currentPage()){
 const recover = e && e.recover;
 const message = e && (e.msg || e.message) || '';
 const profileAgreement = /^请到个人资料阅读并确认新版用户服务协议与隐私政策后再(?:发单|接单)$/.test(message);
 const riderAgreement = message === '请到跑腿结算页阅读并确认新版骑手协议';
 if (!recover && (profileAgreement || riderAgreement)) {
  const scope = cloud.scopeKey ? cloud.scopeKey() : '', generation = sessionGeneration, userId = Passport.getUserId();
  Dialog.showModal({title:'请先确认协议',content:message,showCancel:true,confirmText:'去确认协议',cancelText:'暂不处理',success:res=>{
   if (!res.confirm || generation !== sessionGeneration || userId !== Passport.getUserId() || scope !== (cloud.scopeKey ? cloud.scopeKey() : '')) return;
   if (origin && typeof getCurrentPages === 'function' && getCurrentPages().slice(-1)[0] !== origin) return;
   const path = profileAgreement ? 'personal/my_personal?retUrl=back&focus=agreement' : 'settlement/settlement?focus=agreement';
   wx.navigateTo({url:'/projects/crun/pages/my/'+path,fail:()=>Dialog.showModal({title:'暂时无法打开',content:'请返回“我的”，打开'+(profileAgreement?'个人资料':'跑腿结算')+'确认协议。当前内容已保留。',showCancel:false}, origin)});
  }}, origin);
  return;
 }
 Dialog.showModal({title:'操作未完成',content:e && (e.msg || e.message) || '网络异常，请重试',showCancel:!!recover,confirmText:recover?'核对上次':'确定',cancelText:'稍后',success:async res=>{
  if (!recover || !res.confirm) return;
  wx.showLoading({title:'核对上次提交',mask:true});
  try {
   const result=await recover();
   const decision = result.result && result.result.decision;
   const saved = decision === 'agree' ? '上次答复已保存：同意修改。' : decision === 'reject' ? '上次答复已保存：不同意修改。' : '上次提交已保存，请查看最新记录后再继续。当前修改仍保留。';
   wx.hideLoading();
   Dialog.showModal({title:'上次提交已核对',content:result.state==='committed'?saved:'上次提交未保存且已停止，可以继续提交当前内容。',showCancel:false}, origin);
  }
  catch (next) { wx.hideLoading(); error(next, origin); }
 }}, origin);
}
module.exports={get,command,pendingCommand,recoverCommand,upload,uploadVideo,subscribe,subscribeChat,requestId,error,scopeKey:()=>cloud.scopeKey ? cloud.scopeKey() : '',clearUploadCache:()=>uploadCache.clear(),onOrderChanged(listener){changeListeners.add(listener);return()=>changeListeners.delete(listener);}};
