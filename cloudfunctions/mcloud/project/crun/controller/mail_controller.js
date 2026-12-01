'use strict';
const Base = require('./base_project_controller.js');
const MailService = require('../service/mail_service.js');
const check = require('../../../framework/validate/content_check.js');
const time = require('../../../framework/utils/time_util.js');
const store = require('../service/operation_store.js');
class MailController extends Base {
 async _limitAudit(){await store.limit('crun',this._userId,'order_audit',20,60000);}
 _input(extra = {}) { return this.validateData({id:'must|id',requestId:'must|string|min:16|max:100',...extra}); }
 async _action(method, extra = {}, audit = false) {
  const input=this._input(extra), svc=new MailService();
  if(audit) {
   const action={pickupMail:'pickup',buyReceipt:'buy_receipt',cancelMail:'cancel',releaseMail:'release',deliverMail:'deliver',updateDeliveryProof:'update_proof',exceptionMail:'exception',explainOverdue:'overdue_reason',correctPickup:'correct_pickup',proposePrice:'price_propose'}[method];
   const replay=await svc.replayRequest(this._userId,action,input); if(replay)return replay;
   input._sourceFingerprint=store.key(input);
   const oldProof=method === 'updateDeliveryProof' ? await svc.getDeliveryProofForUpdate(this._userId,input.id) : null;
   if (method === 'deliverMail' && input.mode !== 'face' || oldProof?.location && oldProof.mode !== 'face' || method === 'updateDeliveryProof' && input.building) {
    const rules = require('../service/order_rules.js');
    for (const [key,label] of [['building','楼栋'],['floor','楼层'],['landmark','具体参照物']]) input[key]=rules.text(input[key] || '',label,60,true);
   }
   await this._limitAudit();await check.checkTextMultiClient(input); input.images=await this._checkImages(input.images || [],oldProof && oldProof.images || []);
   if(input.videos!==undefined && input.videos!==null) input.videos=await this._checkVideos(input.videos,oldProof && oldProof.video ? [oldProof.video] : []);
  }
  return svc[method](this._userId,input.id,input);
 }
 async _checkVideos(videos,allowed=[]) { const result=[];for (const id of require('../service/order_rules.js').videos(videos)) result.push(await check.checkCloudVideo(id,allowed));return result; }
 async _checkImages(images,allowed=[]) { const result=[];for (const id of require('../service/order_rules.js').images(images)) result.push(await check.checkCloudImage(id,allowed));return result; }
 async preparePayment() {const p=this.validateData({id:'must|id'});return new (require('../service/payment_service.js'))().prepare(this._userId,p.id);}
 async prepareEarningsAuthorization() {const p=this.validateData({id:'must|id'});return new (require('../service/earnings_authorization_service.js'))().prepare(this._userId,p.id);}
 async confirmEarningsAuthorization() {return new (require('../service/earnings_authorization_service.js'))().confirm(this._userId);}
 async earningsConfirmPackage() {const p=this.validateData({id:'must|id'});return new (require('../service/earnings_service.js'))().confirmPackage(this._userId,p.id);}
 async reissueEarnings() {const p=this.validateData({id:'must|id',attempt:'must|int|min:1'});return new (require('../service/earnings_service.js'))().reissue(this._userId,p.id,p.attempt);}
 async paymentStatus() {const p=this.validateData({id:'must|id'});return new (require('../service/payment_service.js'))().status(this._userId,p.id);}
 async acceptMail() {return this._action('acceptMail');}
 async pickupMail() {return this._action('pickupMail',{note:'string|max:300',goodsPaid:'string|max:8',images:'array',videos:'array'},true);}
 async buyReceipt() {return this._action('buyReceipt',{goodsPaid:'must|string|max:8',images:'array'},true);}
 async confirmGoodsPayment() {return this._action('confirmGoodsPayment');}
 async remindReceipt() {return this._action('remindReceipt');}
 async proposePrice() {return this._action('proposePrice',{price:'must|string|max:12',reason:'must|string|max:100',images:'array',videos:'array'},true);}
 async respondPrice() {return this._action('respondPrice',{decision:'must|string|max:10',quote:'must|string|max:10'});}
 async prepareSupplementPayment() {const p=this.validateData({id:'must|id',payNo:'string|max:64'});return new (require('../service/adapay_payment_service.js'))().prepareSupplement(this._userId,p.id,p.payNo||'');}
 async supplementPaymentStatus() {const p=this.validateData({id:'must|id',payNo:'string|max:64'});return new (require('../service/adapay_payment_service.js'))().supplementStatus(this._userId,p.id,p.payNo||'');}
 async releaseMail() {return this._action('releaseMail',{note:'must|string|min:1|max:300'},true);}
 async respondModify() {return this._action('respondModify',{decision:'must|string|max:10',application:'must|string|max:100'});}
 async modifyMail() {
  const input=this._input({packages:'array',code:'string|max:500',img:'array',address1:'string|max:100',address2:'string|max:200',addressPhase:'string|max:30',poster:'string|max:30',tel:'string|max:11',tel2:'string|max:100',desc:'string|max:500',riderGender:'string|max:10',upstairs:'bool',formEnd:'string|max:60',releaseEndAt:'string|max:30'});
  const svc=new MailService();
  const replay=await svc.replayRequest(this._userId,'modify',input); if(replay)return replay;
  input._sourceFingerprint=store.key(input);
  await this._limitAudit(); await check.checkTextMultiClient(input);
  const old=await svc.getMailDetail(this._userId,input.id);
  const obj=old && old.MAIL_OBJ || {};
  const allowed=[...(Array.isArray(obj.imgUrls)?obj.imgUrls:[]),...(Array.isArray(obj.packages)?obj.packages:[]).flatMap(row=>row&&Array.isArray(row.images)?row.images:[])];
  if(input.img!==undefined) input.img=await this._checkImages(input.img,allowed);
  if(input.packages!==undefined) {
   for(const item of input.packages) {
    if(!item || typeof item!=='object') this.AppError('包裹信息格式错误');
    item.images=await this._checkImages(item.images || [],allowed);
   }
  }
  return svc.modifyMail(this._userId,input.id,input);
 }
 async cancelMail() {return this._action('cancelMail',{note:'string|max:300'},true);}
 async finishMail() {return this._action('finishMail');}
 async deliverMail() {return this._action('deliverMail',{note:'string|max:300',mode:'string|max:10',building:'string|max:60',floor:'string|max:60',landmark:'string|max:60',overdueReason:'string|max:300',images:'array',videos:'array'},true);}
 async explainOverdue() {return this._action('explainOverdue',{reason:'must|string|min:1|max:300',eta:'must|string|max:16'},true);}
 async correctPickup() {return this._action('correctPickup',{step:'must|string|max:10',images:'array'},true);}
 async updateDeliveryProof() {return this._action('updateDeliveryProof',{note:'string|max:300',building:'string|max:60',floor:'string|max:60',landmark:'string|max:60',images:'array',videos:'array'},true);}
 async exceptionMail() {return this._action('exceptionMail',{reason:'must|string|max:30',note:'must|string|max:500',images:'array'},true);}
 async requestDeliveryLocation() {return this._action('requestDeliveryLocation');}
 async resolveException() {return this._action('resolveExceptionMail',{resolution:'must|string|max:10'});}
 async statusMail() {return new MailService().statusMail();}
 async delMail() {return this._action('delMail');}
 async updateMailForms() {return new MailService().updateMailForms();}
 async _form(edit) {
  const input=this.validateData({...(edit?{id:'must|id'}:{}),requestId:'must|string|min:16|max:100',forms:'must|array',cateId:'string|max:30'}), svc=new MailService();
  // A committed request is acknowledged before audit quotas, media downloads
  // or current deadline validation. A lost response must stay recoverable.
  const replay=await svc.replayRequest(this._userId,edit?'edit':'publish',input); if(replay)return replay;
  input._sourceFingerprint=store.key(input);
  await this._limitAudit();await check.checkTextMultiClient(input);
  const old=edit?await svc.getMailDetail(this._userId,input.id):null;
  const obj=old && old.MAIL_OBJ || {};
  const allowed=[...(Array.isArray(obj.imgUrls) ? obj.imgUrls : []),...(Array.isArray(obj.packages) ? obj.packages : []).flatMap(row=>row && Array.isArray(row.images) ? row.images : [])];
  for(const f of input.forms) {
   if(!f || typeof f!=='object')this.AppError('订单表单格式错误');
   if(f.mark==='img') f.val=await this._checkImages(f.val,allowed);
   if(f.mark==='packages') {
    if(typeof f.val==='string'){try{f.val=JSON.parse(f.val);}catch(_){this.AppError('包裹信息格式错误');}}
    if(!Array.isArray(f.val))this.AppError('包裹信息格式错误');
    for(const item of f.val) {if(!item || typeof item!=='object')this.AppError('包裹信息格式错误');item.images=await this._checkImages(item.images || [],allowed);}
   }
  }
  return edit?svc.editMail(this._userId,input):svc.insertMail(this._userId,input);
 }
 async insertMail() {return this._form(false);}
 async editMail() {return this._form(true);}
 async getMailDetail() {const p=this.validateData({id:'must|id'});return new MailService().getMailDetail(this._userId,p.id);}
 _format(mail) {
  if(!mail)return mail;
  const format = (value, pattern) => {
   const at = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
   return Number.isFinite(at) && at > 0 && Number.isFinite(new Date(at).getTime()) ? time.timestamp2Time(at, pattern) : '';
  };
  mail.end=format(mail.MAIL_END_TIME,'Y/M/D h:m:s'); mail.end2=format(mail.MAIL_END_TIME,'Y-M-D h:m');
  mail.expect=format(mail.MAIL_EXPECT_TIME,'Y/M/D h:m:s'); mail.expect2=format(mail.MAIL_EXPECT_TIME,'Y-M-D h:m');
  for(const key of ['MAIL_ADD_TIME','MAIL_ACCEPT_TIME','MAIL_OVER_TIME']) mail[key]=format(mail[key],'Y-M-D h:m');
  return mail;
 }
 /** 「期待送达」展示文案：今天/明天/后天 + 时间，更远则用 MM-DD + 时间。固定按东八区计算，不受运行环境时区影响。 */
 _expectLabel(at) {
  const value = Number(at);
  if (!Number.isFinite(value) || value <= 0) return '';
  const zone = 8 * 3600000, day = 86400000;
  const part = (ts, mode) => {
   const d = new Date(ts + zone);
   if (mode === 'md') return String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
   return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  };
  const dayKey = ts => Math.floor((ts + zone) / day);
  const diff = dayKey(value) - dayKey(Date.now());
  const hm = part(value, 'hm');
  if (diff === 0) return '今天 ' + hm;
  if (diff === 1) return '明天 ' + hm;
  if (diff === 2) return '后天 ' + hm;
  return part(value, 'md') + ' ' + hm;
 }
 /** 「期待送达」区间文案：同一天合并为 “今天 13:30 ~ 15:30”，跨天保留两端完整日期。 */
 _rangeLabel(startAt, endAt) {
  const start = Number(startAt) || 0, end = Number(endAt) || 0;
  if (!end || start <= 0 || start === end) return this._expectLabel(end || start);
  const from = this._expectLabel(start), to = this._expectLabel(end);
  const split = value => { const at = value.indexOf(' '); return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at + 1)]; };
  const [dayFrom, timeFrom] = split(from), [dayTo, timeTo] = split(to);
  return dayFrom === dayTo && dayTo ? dayFrom + ' ' + timeFrom + ' ~ ' + timeTo : from + ' ~ ' + to;
 }
 async viewMail() {const p=this.validateData({id:'must|id'});const mail=this._format(await new MailService().viewMail(this._userId,p.id));if(mail)mail.expectLabel=mail.MAIL_EXPECT_TIME>0?this._rangeLabel(mail.MAIL_EXPECT_START,mail.MAIL_EXPECT_TIME):'';return mail;}
 async getMailList() {const p=this.validateData({search:'string|max:30',sortType:'string|max:30',sortVal:'string|max:30',orderBy:'object',whereEx:'object',cursor:'object',isTotal:'bool',oldTotal:'int|min:0',page:'int|default=1|min:1|max:500',size:'int|default=20|min:1|max:50'});const result=await new MailService().getMailList(this._userId,p);result.list=result.list.map(m=>{const left=m.MAIL_END_TIME-Date.now(),minutes=left<=0?0:Math.ceil(left/60000),hours=Math.floor(minutes/60),rest=minutes%60;m.MAIL_OBJ=m.MAIL_OBJ||{};m.MAIL_OBJ.leftTimeLabel=left<=0?'已截止':hours>0?hours+'小时'+(rest?rest+'分钟':''):minutes+'分钟';m.MAIL_OBJ.leftSoon=left>0&&left<=7200000;m.MAIL_OBJ.expectLabel=m.MAIL_EXPECT_TIME>0?this._rangeLabel(m.MAIL_EXPECT_START,m.MAIL_EXPECT_TIME):'';return this._format(m);});return result;}
}
module.exports=MailController;
