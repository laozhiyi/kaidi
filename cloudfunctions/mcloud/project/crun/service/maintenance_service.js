'use strict';
const Base = require('./base_project_service.js');
const store = require('./operation_store.js');
const Mail = require('./mail_service.js');
const rules = require('./order_rules.js');
const cloudBase = require('../../../framework/cloud/cloud_base.js');
const OVERDUE_NOTE = '订单已超过预计送达时间，已提醒骑手尽快履约';
const OVERDUE_MESSAGE = {
 only: 'rider',
 title: '订单配送已超时',
 content: '订单已超过预计送达时间，请尽快取件或送达；超时送达须填写理由'
};
class MaintenanceService extends Base {
 async runScheduled(kind, options = {}) {
  if (!['orders','notifications','media_purge'].includes(kind)) throw new Error('INVALID_WORKER_KIND');
  const tenant=require('../../../framework/tenancy/tenant_context.js');
  const Tenant=require('./tenant_service.js');
  const batchSize=Math.max(1,Math.min(100,Number(options.batchSize)||50));
  const maxBatches=Math.max(1,Math.min(20,Number(options.maxBatches)||10));
  const deadline=Date.now()+Math.max(1000,Math.min(45000,Number(options.budgetMs)||40000));
  const shard=options.shard;
  if (shard!==undefined && (!Number.isInteger(shard)||shard<0||shard>15)) throw new Error('INVALID_WORKER_SHARD');
  const result={kind,scanned:0,processed:0,failed:0,batches:0,hasMore:false,startedAt:Date.now()};
  const scopes=new Map();
  const runRow=async(row,work)=>{
   const key=row.schoolId+'/'+row.campusId;
   if(!scopes.has(key)){if(scopes.size>=128)scopes.delete(scopes.keys().next().value);scopes.set(key,new Tenant().resolve({schoolId:row.schoolId,campusId:row.campusId},{allowDisabled:true}));}
   const scope=await scopes.get(key);return tenant.run(scope,()=>work(row));
  };
  return tenant.system(async()=>{
   const db=store.database(),cmd=db.command;
   if(kind==='orders') {
    result.payments=await this._stage(result,'payment',()=>new (require('./payment_service.js'))().sweep(deadline));
    result.accounts=await this._stage(result,'account',()=>new (require('./account_service.js'))().sweep({budgetMs:Math.min(8000,Math.max(1,deadline-Date.now()))}));
   }
   const stateId=store.key('scheduled',kind,shard===undefined?'all':shard);
   const previous=await store.get(db,'worker_state',stateId);
   const cursors={...(previous&&previous.cursors||{})};
   const finished=new Set();
   for(let batch=0;batch<maxBatches && Date.now()<deadline;batch++){
    const now=Date.now();
    const queries=kind==='notifications'
     ? [['notification',{delivery:cmd.in(['pending','retry','sending']),nextAttemptAt:cmd.lte(now)},'nextAttemptAt']]
     : kind==='media_purge' ? []
     : [['mail',{MAIL_STATUS:cmd.in([-1,0]),MAIL_END_TIME:cmd.lt(now)},'MAIL_END_TIME','expire'],
        ['mail',cmd.and([{MAIL_STATUS:cmd.in([1,3,4]),MAIL_DUE_TIME:cmd.lt(now),MAIL_OVERDUE_NOTIFIED:cmd.neq(true)},{MAIL_DUE_TIME:cmd.gt(0)}]),'MAIL_DUE_TIME','overdue'],
        ['mail',{'MAIL_STATUS':1,'MAIL_PRICE_ADJUST.status':'awaiting_payment','MAIL_PRICE_ADJUST.respondedAt':cmd.lte(now-rules.SUPPLEMENT_WINDOW_MS)},'MAIL_PRICE_ADJUST.respondedAt','price_expired'],
        // 送达后 8 小时未确认收货：自动确认，订单双方都收到一次状态更新。
        ['mail',cmd.and([{MAIL_STATUS:2,MAIL_DELIVERED_TIME:cmd.lt(now-Mail.AUTO_CONFIRM_MS)},{MAIL_DELIVERED_TIME:cmd.gt(0)}]),'MAIL_DELIVERED_TIME','auto_confirm'],
        // 完成满 12 小时仍有一方未评价：自动评 5 星，订单仍留在「已完成」。
        ['mail',cmd.and([{MAIL_STATUS:9,MAIL_OVER_TIME:cmd.lt(now-Mail.REVIEW_WINDOW_MS)},{MAIL_OVER_TIME:cmd.gt(0)},{MAIL_ACCEPT_USER_ID:cmd.neq('')},cmd.or([{MAIL_POSTER_REVIEWED:cmd.neq(true)},{MAIL_RIDER_REVIEWED:cmd.neq(true)}])]),'MAIL_OVER_TIME','auto_review']];
    let count=0;
    let more=false;
    for(const [collection,where,order,scheduled] of queries){
     if(finished.has(order)||Date.now()>=deadline)continue;
     const cursor=cursors[order];
     const filters=[{_pid:'crun',tenantRetired:cmd.neq(true),...(collection==='mail'?{MAIL_ADMIN_DELETED:cmd.neq(true)}:{}),...(shard===undefined?{}:{workerShard:shard})},where];
     if(cursor)filters.push(cmd.or([{[order]:cmd.gt(cursor.time)},{[order]:cursor.time,_id:cmd.gt(cursor.id)}]));
     const rows=await this._stage(result,scheduled||collection,()=>db.collection(store.collection(collection)).where(cmd.and(filters)).orderBy(order,'asc').orderBy('_id','asc').limit(batchSize).get());
     if(!rows){finished.add(order);continue;}
     count+=rows.data.length;result.scanned+=rows.data.length;
     const work=await this._scheduledBatch(rows.data,row=>runRow(row,item=>kind==='notifications'?this.dispatch(item._id):this._sweep(item._id,scheduled||(order==='MAIL_END_TIME'?'expire':'overdue'))),deadline);
     result.failed+=work.failed;result.processed+=work.started-work.failed;
     const full=rows.data.length===batchSize || work.started<rows.data.length;
     more=more||full;
     // Persist progress past failed rows. Each completed cycle starts again at
     // the oldest due row, so failures are retried without starving later work.
     cursors[order]=full?(work.started?{time:order.split('.').reduce((value,key)=>value && value[key],rows.data[work.started-1]),id:rows.data[work.started-1]._id}:cursor||null):null;
     if(!full)finished.add(order);
    }
    result.batches++;result.hasMore=more || finished.size<queries.length;
    if(!count || !result.hasMore)break;
   }
   result.pruned=0;result.cleanupFailed=0;result.cleanupHasMore=false;
   if(kind==='orders')for(const collection of ['operation_limit','admin_limit']){
    if(Date.now()>=deadline){result.cleanupHasMore=true;break;}
    const rows=(await db.collection(store.collection(collection)).where({_pid:'crun',expiresAt:cmd.lt(Date.now())}).field({_id:true}).orderBy('expiresAt','asc').limit(100).get()).data;
    const cleaned=await this._scheduledBatch(rows,row=>db.collection(store.collection(collection)).doc(row._id).remove(),deadline);
    result.pruned+=cleaned.started-cleaned.failed;result.cleanupFailed+=cleaned.failed;result.cleanupHasMore=result.cleanupHasMore||rows.length===100||cleaned.started<rows.length;
   }
   // 结束满 10 天的订单凭证媒体（kind 'media_purge' 时只跑这一段）。
   // 随订单维护执行时最多每小时一次；单独调用 media_purge 不受间隔限制。
   result.mediaPurge={ran:false,scanned:0,purged:0,failed:0,skipped:0,hasMore:false};
   const lastPurgeAt=Number(previous&&previous.mediaPurgeAt)||0;
   let mediaPurgeAt=lastPurgeAt;
   if(kind==='orders'||kind==='media_purge'){
    if(kind==='orders'&&lastPurgeAt>0&&Date.now()-lastPurgeAt<3600000)result.mediaPurge.reason='interval';
    else if(Date.now()<deadline){
     // 单个清理阶段失败不能中断维护：不写间隔时间，下轮自动重试，worker_state 照常落盘。
     try{result.mediaPurge=await require('./order_media_purge.js').sweep({batchSize,shard,budgetMs:Math.max(1,deadline-Date.now())});result.mediaPurge.ran=true;mediaPurgeAt=Date.now();}
     catch(error){result.mediaPurge.reason='error';console.error('[worker] media_purge failed',{code:error&&(error.code||error.errCode)||'PURGE_FAILED'});}
    }
    else result.mediaPurge.reason='deadline';
   }
   result.hasMore=result.hasMore||result.mediaPurge.hasMore;
   // 导出文件保留 2 天：每小时最多清理一次，每批与预算沿用本次 sweep。
   result.exportCleanup={ran:false,scanned:0,deleted:0,failed:0,hasMore:false};
   const lastExportCleanupAt=Number(previous&&previous.exportCleanupAt)||0;
   let exportCleanupAt=lastExportCleanupAt;
   if(kind==='orders'){
    if(lastExportCleanupAt>0&&Date.now()-lastExportCleanupAt<3600000)result.exportCleanup.reason='interval';
    else if(Date.now()<deadline){
     try{result.exportCleanup=await require('./export_cleanup.js').sweep({batchSize,budgetMs:Math.max(1,deadline-Date.now())});result.exportCleanup.ran=true;exportCleanupAt=Date.now();}
     catch(error){result.exportCleanup.reason='error';console.error('[worker] export_cleanup failed',{code:error&&(error.code||error.errCode)||'CLEANUP_FAILED'});}
    }
    else result.exportCleanup.reason='deadline';
   }
   result.hasMore=result.hasMore||result.exportCleanup.hasMore;
   result.finishedAt=Date.now();result.durationMs=result.finishedAt-result.startedAt;
   // Only scheduling diagnostics are written here; no contact or order payload.
   await store.set(db,'worker_state',stateId,{_pid:'crun',...result,cursors,mediaPurgeAt,exportCleanupAt});
   console.info('[worker]',result);
   return result;
  });
 }
 async _scheduledBatch(rows,work,deadline){
  let started=0,failed=0;
  await Promise.all(Array.from({length:Math.min(4,rows.length)},async()=>{
   while(started<rows.length&&Date.now()<deadline){const row=rows[started++];try{await work(row);}catch(error){failed++;console.error('[maintenance] item failed',{id:row._id,code:error&&(error.code||error.errCode)||'PROCESS_FAILED'});}}
  }));
  return {started,failed};
 }
 async _stage(result,name,work){
  try{return await work();}
  catch(error){
   result.failed++;
   (result.failedStages ||= []).push(name);
   console.error('[maintenance] stage failed',{name,code:error&&(error.code||error.errCode)||'PROCESS_FAILED'});
   return null;
  }
 }
 async _sweep(id,action){
  // 自动好评只写评价和已评价标记，不改订单状态，也不给双方发通知。
  if(action==='auto_review')return store.transaction(async tx=>{const row=await store.get(tx,'mail',id);if(!row||row.MAIL_ADMIN_DELETED===true)return;return new (require('./review_service.js'))().autoReview(tx,row,id);});
  const result=await store.transaction(async tx=>{
   const row=await store.get(tx,'mail',id),now=Date.now();if(!row||row._pid!==this.getProjectId()||row.MAIL_ADMIN_DELETED===true)return;
  const svc=new Mail();row._id=id;
  if(action==='price_expired')return svc.expireSupplement(tx,row,now);
  if(action==='expire'){
   if(![-1,0].includes(row.MAIL_STATUS)||row.MAIL_END_TIME>=now)return;
   row.MAIL_STATUS=99;row.MAIL_END_AT=now;await svc._quota(tx,row.MAIL_USER_ID,'poster',id,false,0);
  }else if(action==='auto_confirm'){
   // 送达满 8 小时仍未确认收货，视为收货，避免订单长期挂在待收货。
   const dueAt=Number(row.MAIL_DELIVERED_TIME)+Mail.AUTO_CONFIRM_MS+(Number(row.MAIL_RECEIPT_PAUSED_MS)||0);
   if(row.MAIL_STATUS!==2||!(row.MAIL_DELIVERED_TIME>0)||dueAt>now||rules.goodsPaymentPending(row))return false;
   row.MAIL_STATUS=9;row.MAIL_END_AT=now;row.MAIL_OVER_TIME=now;row.MAIL_AUTO_CONFIRMED=true;row.MAIL_POSTER_ARCHIVED=true;row.MAIL_RIDER_ARCHIVED=true;
   await svc._quota(tx,row.MAIL_USER_ID,'poster',id,false,0);
   if(row.MAIL_ACCEPT_USER_ID)await svc._quota(tx,row.MAIL_ACCEPT_USER_ID,'rider',id,false,0);
   // 自动确认同样算订单完成：与状态写在同一个事务里记积分。
   await new (require('./point_service.js'))().awardOrderCompleted(tx,row,now);
  }else{
   if(![1,3,4].includes(row.MAIL_STATUS)||row.MAIL_OVERDUE_NOTIFIED||!row.MAIL_ACCEPT_USER_ID||!(row.MAIL_DUE_TIME>0&&row.MAIL_DUE_TIME<now))return;
   row.MAIL_OVERDUE_NOTIFIED=true;
  }
  const actor={userId:action==='overdue'?row.MAIL_ACCEPT_USER_ID:row.MAIL_USER_ID,system:action==='auto_confirm'};
  const note=action==='expire'?'超过接单截止时间，自动关闭':action==='auto_confirm'?'送达超过8小时未确认，系统已自动确认收货':OVERDUE_NOTE;
  await svc._record(tx,row,actor,action,store.key(action,id,action==='overdue'?row.MAIL_ACCEPT_TIME:''),note,'','',action==='overdue'?OVERDUE_MESSAGE:null);
  if(action==='overdue') {
   const event = row.MAIL_HISTORY[row.MAIL_HISTORY.length - 1];
   await store.set(tx,'notification',store.key(event.id,row.MAIL_USER_ID),{
    _pid:this.getProjectId(), userId:row.MAIL_USER_ID, orderId:row._id,
    title:'订单配送延误', content:'订单已超过预计送达时间，骑手补充说明后将通知你。',
    action:'overdue_delay', createdAt:now, read:false, delivery:'pending', attempts:0, nextAttemptAt:now
   });
  }
  return true;
  });
  if(action==='auto_confirm'&&result)return new Mail()._settleCompletedOrder(id);
  return result;
 }
 async _batch(rows, work) {
  let cursor=0,failed=0;
  await Promise.all(Array.from({length:Math.min(4,rows.length)},async()=>{
   while(cursor<rows.length){const row=rows[cursor++];try{await work(row);}catch(error){failed++;console.error('[maintenance] item failed',{code:error && (error.code||error.errCode)||'PROCESS_FAILED'});}}
  }));
  return failed;
 }
 async run() {
  const failures={failed:0,failedStages:[]};
  const payments=await this._stage(failures,'payment',()=>new (require('./payment_service.js'))().sweep(undefined,store.scope()));
  const db=store.database(),pid=this.getProjectId(),now=Date.now(),cmd=db.command;
  const expired=await db.collection(store.collection('mail')).where({_pid:pid,MAIL_ADMIN_DELETED:cmd.neq(true),MAIL_STATUS:cmd.in([-1,0]),MAIL_END_TIME:cmd.lt(now)}).orderBy('MAIL_END_TIME','asc').limit(30).get();
  const expiredFailed=await this._batch(expired.data,item=>store.transaction(async tx=>{const row=await store.get(tx,'mail',item._id);if(!row||row._pid!==pid||row.MAIL_ADMIN_DELETED===true||![-1,0].includes(row.MAIL_STATUS)||row.MAIL_END_TIME>=Date.now())return;row._id=item._id;row.MAIL_STATUS=99;row.MAIL_END_AT=Date.now();const svc=new Mail();await svc._quota(tx,row.MAIL_USER_ID,'poster',row._id,false,0);await svc._record(tx,row,{userId:row.MAIL_USER_ID},'expire',store.key('expire',row._id),'超过接单截止时间，自动关闭');}));
  const overdue=await db.collection(store.collection('mail')).where({_pid:pid,MAIL_ADMIN_DELETED:cmd.neq(true),MAIL_STATUS:cmd.in([1,3,4]),MAIL_DUE_TIME:cmd.lt(now),MAIL_OVERDUE_NOTIFIED:cmd.neq(true)}).orderBy('MAIL_DUE_TIME','asc').limit(30).get();
  const overdueFailed=await this._batch(overdue.data,item=>this._sweep(item._id,'overdue'));
  const expiredPrice=await db.collection(store.collection('mail')).where({_pid:pid,MAIL_ADMIN_DELETED:cmd.neq(true),MAIL_STATUS:1,'MAIL_PRICE_ADJUST.status':'awaiting_payment','MAIL_PRICE_ADJUST.respondedAt':cmd.lte(now-rules.SUPPLEMENT_WINDOW_MS)}).orderBy('MAIL_PRICE_ADJUST.respondedAt','asc').limit(30).get();
  const expiredPriceFailed=await this._batch(expiredPrice.data,item=>this._sweep(item._id,'price_expired'));
  // 手动维护入口与定时任务保持一致：送达满 8 小时也自动确认收货。
  const autoConfirm=await db.collection(store.collection('mail')).where({_pid:pid,MAIL_ADMIN_DELETED:cmd.neq(true),MAIL_STATUS:2,MAIL_DELIVERED_TIME:cmd.lt(now-Mail.AUTO_CONFIRM_MS)}).orderBy('MAIL_DELIVERED_TIME','asc').limit(30).get();
  const settlement={offline:0,pending:0,paid:0,settled:0,failed:0};
  const autoConfirmFailed=await this._batch(autoConfirm.data,async item=>{
   const status=await this._sweep(item._id,'auto_confirm');
   if(status && Object.hasOwn(settlement,status))settlement[status]++;
  });
  // 完成满 12 小时未评价的订单自动好评，与定时任务一致。
  const autoReview=await db.collection(store.collection('mail')).where(cmd.and([{_pid:pid,MAIL_ADMIN_DELETED:cmd.neq(true),MAIL_STATUS:9,MAIL_OVER_TIME:cmd.lt(now-Mail.REVIEW_WINDOW_MS)},{MAIL_OVER_TIME:cmd.gt(0)},{MAIL_ACCEPT_USER_ID:cmd.neq('')},cmd.or([{MAIL_POSTER_REVIEWED:cmd.neq(true)},{MAIL_RIDER_REVIEWED:cmd.neq(true)}])])).orderBy('MAIL_OVER_TIME','asc').limit(30).get();
  const autoReviewFailed=await this._batch(autoReview.data,item=>this._sweep(item._id,'auto_review'));
  const pending=await db.collection(store.collection('notification')).where({_pid:pid,delivery:cmd.in(['pending','retry','sending']),nextAttemptAt:cmd.lte(now)}).orderBy('nextAttemptAt','asc').limit(30).get();
  const notificationFailed=await this._batch(pending.data,message=>this.dispatch(message._id));
  // Only transient rate-limit buckets are pruned. Orders, audit and idempotency records are retained.
  const buckets=await db.collection(store.collection('operation_limit')).where({_pid:pid,expiresAt:cmd.lt(now)}).limit(100).get();
  const cleanupFailed=await this._batch(buckets.data,row=>db.collection(store.collection('operation_limit')).doc(row._id).remove());
  // 客服邀请码：过期未用的码标记为已过期，避免后台一直显示「待使用」。
  const expiredInvites=await db.collection(store.collection('staff_invite')).where({_pid:pid,INVITE_STATUS:1,INVITE_EXPIRES_AT:cmd.lte(now)}).orderBy('INVITE_EXPIRES_AT','asc').limit(50).get();
  const inviteFailed=await this._batch(expiredInvites.data,item=>store.transaction(async tx=>{const row=await store.get(tx,'staff_invite',item._id);if(!row||row._pid!==pid||row.INVITE_STATUS!==1||row.INVITE_EXPIRES_AT>Date.now())return;await store.set(tx,'staff_invite',item._id,{...row,INVITE_STATUS:2});}));
  const inviteDuplicates=await this._inviteDuplicates(pid);
  return {expired:expired.data.length-expiredFailed,overdue:overdue.data.length-overdueFailed,autoConfirm:Object.values(settlement).reduce((sum,count)=>sum+count,0),settlement,payments,autoReview:autoReview.data.length-autoReviewFailed,notifications:pending.data.length-notificationFailed,cleaned:buckets.data.length-cleanupFailed,invites:expiredInvites.data.length-inviteFailed,inviteDuplicates,failedStages:failures.failedStages,failed:failures.failed+expiredFailed+overdueFailed+expiredPriceFailed+autoConfirmFailed+autoReviewFailed+notificationFailed+cleanupFailed+inviteFailed};
 }
 /**
  * 邀请码写入时用确定性文档 ID 保证同码只有一条；这里巡检的是绕过代码直接写库
  * 或人工导入造成的重复。发现重复只报告，不自动删除，由管理员确认保留哪一条。
  */
 async _inviteDuplicates(pid){
  const db=store.database(),seen=new Map();
  for(let page=0;page<5;page++){
   const rows=(await db.collection(store.collection('staff_invite')).where({_pid:pid}).orderBy('_id','asc').skip(page*500).limit(500).get()).data;
   for(const row of rows){if(!row.INVITE_CODE)continue;const item=seen.get(row.INVITE_CODE)||{code:row.INVITE_CODE,count:0};item.count++;seen.set(row.INVITE_CODE,item);}
   if(rows.length<500)break;
  }
  return [...seen.values()].filter(item=>item.count>1).sort((a,b)=>b.count-a.count).slice(0,10);
 }
 async dispatch(id) {
  const claim=store.key(id,Date.now(),Math.random());
  const row=await store.transaction(async tx=>{const row=await store.get(tx,'notification',id);if(!row||row._pid!==this.getProjectId()||!['pending','retry','sending'].includes(row.delivery)||row.nextAttemptAt>Date.now())return null;
   if((row.attempts||0)>=3){await store.set(tx,'notification',id,{...row,delivery:'failed',error:'RETRY_EXHAUSTED'});return null;}
   const next={...row,delivery:'sending',claim,attempts:(row.attempts||0)+1,nextAttemptAt:Date.now()+300000};await store.set(tx,'notification',id,next);return next;});
  if(!row)return;
  let state='skipped',error='';
  try{
   const subscription=await store.get(store.database(),'subscription',store.scopeKey(this.getProjectId(),row.userId));
   const templateId=process.env.ORDER_SUBSCRIBE_TEMPLATE_ID;
   if(templateId&&subscription&&subscription.enabled&&row.orderId){
    // Template field names must match the template selected in the WeChat console.
    const mapping=JSON.parse(process.env.ORDER_SUBSCRIBE_FIELDS || '{}');
    if(!mapping.order || !mapping.status || !mapping.time)throw new Error('TEMPLATE_FIELDS_NOT_CONFIGURED');
    const values={ [mapping.order]:{value:row.orderId.slice(0,20)},[mapping.status]:{value:row.content.slice(0,20)},[mapping.time]:{value:new Date(row.createdAt+8*3600000).toISOString().slice(0,16).replace('T',' ')} };
    const scope=store.scope();
    const page='projects/crun/pages/mail/my_detail/mail_my_detail?id='+encodeURIComponent(row.orderId)
     +(scope?'&schoolId='+encodeURIComponent(scope.schoolId)+'&campusId='+encodeURIComponent(scope.campusId):'')
     +'&notificationId='+encodeURIComponent(id);
    const result=await cloudBase.getCloud().openapi.subscribeMessage.send({touser:row.userId.split('^^^').pop(),templateId,page,data:values});
    if(result&&result.errCode)throw Object.assign(new Error('SEND_FAILED'),{errCode:result.errCode}); state='sent';
   }
   // 客服回复走独立模板：订阅授权由微信侧校验（一次性订阅），这里不再依赖订单订阅开关。
   const chatTemplateId=process.env.CHAT_SUBSCRIBE_TEMPLATE_ID;
   if(chatTemplateId&&row.chat){
    const mapping=JSON.parse(process.env.CHAT_SUBSCRIBE_FIELDS || '{}');
    if(!mapping.title || !mapping.content || !mapping.time)throw new Error('TEMPLATE_FIELDS_NOT_CONFIGURED');
    const values={ [mapping.title]:{value:String(row.title||'在线客服').slice(0,20)},[mapping.content]:{value:String(row.content||'').slice(0,20)},[mapping.time]:{value:new Date(row.createdAt+8*3600000).toISOString().slice(0,16).replace('T',' ')} };
    const scope=store.scope();
    const page='projects/crun/pages/customer_service/chat/customer_service_chat'
     +(scope?'?schoolId='+encodeURIComponent(scope.schoolId)+'&campusId='+encodeURIComponent(scope.campusId)+'&':'?')
     +'notificationId='+encodeURIComponent(id);
    const result=await cloudBase.getCloud().openapi.subscribeMessage.send({touser:row.userId.split('^^^').pop(),templateId:chatTemplateId,page,data:values});
    if(result&&result.errCode)throw Object.assign(new Error('SEND_FAILED'),{errCode:result.errCode}); state='sent';
   }
  }catch(e){error=String(e.errCode||e.code||'SEND_FAILED');state=Number(e.errCode)===43101?'skipped':row.attempts>=3?'failed':'retry';}
  await store.transaction(async tx=>{const current=await store.get(tx,'notification',id);if(!current||current.claim!==claim)return;await store.set(tx,'notification',id,{...current,delivery:state,error,nextAttemptAt:Date.now()+60000*Math.pow(2,row.attempts),deliveredAt:state==='sent'?Date.now():0});});
 }
}
module.exports=MaintenanceService;
