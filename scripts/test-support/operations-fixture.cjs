const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../../cloudfunctions/mcloud/project/crun/service');
function fixture({ projectFields = false } = {}) {
 const tables = new Map();
 const reads = [];
 const table = name => { if(!tables.has(name))tables.set(name,new Map());return tables.get(name); };
 const clone = x => x == null ? x : structuredClone(x);
 const field = (row, key) => key.split('.').reduce((v,k)=>v && v[k],row);
 function project(row, fields) {
  if (!row || !projectFields || !fields || fields === '*') return clone(row);
  const selected = { _id: row._id };
  for (const key of String(fields).split(',').map(key => key.trim())) {
   const value = field(row, key); if (value === undefined) continue;
   const parts = key.split('.'); let target = selected;
   for (const part of parts.slice(0, -1)) target = target[part] ||= {};
   target[parts.at(-1)] = clone(value);
  }
  return selected;
 }
 function matches(row, where) {
  if(typeof where==='string')return row._id===where;
  return Object.entries(where || {}).every(([k,v])=>{
   if(k==='and')return Array.isArray(v) ? v.every(part=>matches(row,part)) : matches(row,v);
   if(k==='or')return v.some(part=>matches(row,part));
   const val=field(row,k); if(v instanceof RegExp)return v.test(String(val || '')); if(Array.isArray(v)){const [op,x]=v;return op==='in'?(Array.isArray(val)?val.some(item=>x.includes(item)):x.includes(val)):op==='not in'?!x.includes(val):op==='<'?val<x:op==='>'?val>x:['lte','<='].includes(op)?val<=x:['gte','>='].includes(op)?val>=x:op==='<>'?val!==x:op==='exists'?(val!==undefined)===x:op==='like'?new RegExp(x).test(val):false;}
   return val===v;
  });
 }
 const command={lt:v=>['<',v],gt:v=>['>',v],lte:v=>['lte',v],gte:v=>['gte',v],neq:v=>['<>',v],in:v=>['in',v],exists:v=>['exists',v],and:v=>({and:v}),or:v=>({or:v}),aggregate:{sum:value=>({sum:value})}};
 function collection(name) {
  let where={},sort=[],skip=0,limit=100;name=name.replace(/^bx_/,'');
  const api={where(v){where=v;return api;},field(){return api;},orderBy(k,d){sort.push([k,d]);return api;},skip(v){skip=v;return api;},limit(v){limit=v;return api;},
   aggregate(){let group;const aggregate={match(value){where=value;return aggregate;},group(value){group=value;return aggregate;},limit(value){limit=value;return aggregate;},async end(){const groups=new Map();for(const row of table(name).values()){if(!matches(row,where))continue;const id=field(row,group._id.slice(1));groups.set(id,(groups.get(id)||0)+1);}return {list:[...groups].slice(0,limit).map(([id,total])=>({_id:id,total}))};}};return aggregate;},
   async count(){return {total:[...table(name).values()].filter(r=>matches(r,where)).length};},
   async update({data}){let updated=0;for(const [id,row] of table(name))if(matches(row,where)){table(name).set(id,{...row,...clone(data)});updated++;}return {stats:{updated}};},
   async get(){let rows=[...table(name).values()].filter(r=>matches(r,where));rows.sort((a,b)=>{for(const [k,d] of sort){if(field(a,k)!==field(b,k))return (field(a,k)<field(b,k)?-1:1)*(d==='asc'?1:-1);}return 0;});return {data:clone(rows.slice(skip,skip+limit))};},
   doc(id){return {async get(){return {data:clone(table(name).get(id)||null)};},async set({data}){table(name).set(id,{...clone(data),_id:id});},async remove(){table(name).delete(id);}}}
  };return api;
 }
 const db={collection,command,RegExp:({regexp,options})=>new RegExp(regexp,options)};let tail=Promise.resolve();
 // 真实云开发事务只能按 _id 读写单个文档：事务对象上没有 where 查询。
 // 这里保持同样行为，事务里误用 where 会直接抛错，而不是被假实现悄悄放行。
 const documentOnly = name => {
  const base = collection(name);
  return {
   doc: id => base.doc(id),
   where() { throw new Error('TRANSACTION_QUERY_UNSUPPORTED: 事务内只能按 _id 读写文档'); },
   add() { throw new Error('TRANSACTION_QUERY_UNSUPPORTED: 事务内只能按 _id 读写文档'); },
   count() { throw new Error('TRANSACTION_QUERY_UNSUPPORTED: 事务内只能按 _id 读写文档'); }
  };
 };
 const tx = { collection: documentOnly, rollback: async () => {} };
 const store={key:(...parts)=>crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32),collection:n=>'bx_'+n,database:()=>db,
  get:async(_,n,id)=>clone(table(n).get(id)||null),set:async(_,n,id,row)=>{table(n).set(id,{...clone(row),_id:id});},
  transaction(fn){const job=tail.then(async()=>{const snapshot=clone(tables);try{return await fn(tx);}catch(e){tables.clear();for(const [k,v] of snapshot)tables.set(k,v);throw e;}});tail=job.catch(()=>{});return job;},limit:async()=>{}};
 // These fixtures isolate business invariants. Tenant enforcement is exercised
 // separately through the real database wrapper and request context.
 store.scope=()=>null; store.scopeKey=store.key; store.schoolKey=store.key;
 // SDK-facing helpers (including the global login limiter) use this same
 // rollback-capable adapter; business tests must not bypass those writes.
 db.runTransaction=fn=>store.transaction(fn);
 class Base {constructor(){this._timestamp=Date.now();}getProjectId(){return 'crun';}AppError(message){throw new Error(message);}async insertLog(){}fmtOrderBySort(sortVal,defaultSort){const orderBy={[defaultSort]:'desc'};if(String(sortVal).includes('|')){const [field,order]=String(sortVal).split('|');orderBy[field]=order;if(defaultSort!==field)orderBy[defaultSort]='desc';}return orderBy;}}
 function model(name){return {
  async insert(data){const id=name+'-document-'+(table(name).size+1);table(name).set(id,{_pid:'crun',...clone(data),_id:id});return id;},
  async getOne(w,f){reads.push({name,method:'getOne',fields:f});return project([...table(name).values()].find(x=>x._pid==='crun'&&matches(x,w))||null,f);},
  async getAll(w,f,o,n=100){reads.push({name,method:'getAll',fields:f});const q=collection(name).where({_pid:'crun',...w});for(const [key,direction] of Object.entries(o||{}))q.orderBy(key,direction);return (await q.limit(n).get()).data.map(row=>project(row,f));},
  async getList(w,f,o,page=1,size=20){reads.push({name,method:'getList',fields:f});let q=collection(name).where(w);for(const [k,d] of Object.entries(o))q.orderBy(k,d);const total=(await q.count()).total;return {list:(await q.skip((page-1)*size).limit(size).get()).data.map(row=>project(row,f)),page,size,total,count:Math.ceil(total/size)};},
  async edit(w,data){for(const [id,row] of table(name))if(matches(row,w))table(name).set(id,{...row,...clone(data)});},
  async count(w){return [...table(name).values()].filter(x=>matches(x,w)).length;},async inc(){}};}
 let sendError=null,sends=0;
 const deletedFiles=[],deleteFailed=new Set();let deleteError='';
 const cloud={database:()=>db,getTempFileURL:async({fileList})=>({fileList:fileList.map(x=>({fileID:x.fileID,tempFileURL:'https://signed.invalid/'+encodeURIComponent(x.fileID)}))}),openapi:{subscribeMessage:{send:async()=>{sends++;if(sendError)throw sendError;return {errCode:0};}}}};
 // 供媒体清理用例使用：deleteFailed 里的文件返回失败状态，deleteError 让整批抛错。
 cloud.deleteFile=async({fileList})=>{if(deleteError)throw Object.assign(new Error(deleteError),{errCode:deleteError});const out=[];for(const fileID of fileList){if(deleteFailed.has(fileID)){out.push({fileID,status:-1});continue;}deletedFiles.push(fileID);out.push({fileID,status:0});}return {fileList:out};};
 const cache={};function load(name){if(cache[name])return cache[name];const file=path.join(root,name);const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,Date,Buffer,process,console,setTimeout,clearTimeout,require(request){
   if(request.includes('base_project') || request.endsWith('/base_service.js'))return Base;
   if(request.endsWith('/app_error.js'))return Error;
   if(request.endsWith('operation_store.js'))return store;
   if(request.endsWith('cloud_base.js'))return {getCloud:()=>cloud};
   if(request.endsWith('/cloud_util.js'))return {};
   if(request.endsWith('/config/config.js'))return {COLLECTION_PRFIX:'bx_'};
   if(request.endsWith('/user_model.js'))return model('user');
   if(request.endsWith('/campus_service_model.js'))return model('campus_service');
   if(request.endsWith('/campus_service_message_model.js'))return model('campus_service_message');
   if(request.endsWith('/mail_model.js'))return model('mail');
   if(request.endsWith('/news_model.js'))return model('news');
   if(request.endsWith('/admin_model.js'))return model('admin');
   if(request.endsWith('/log_model.js'))return {TYPE:{SYS:1}};
   if(request.endsWith('password_util.js'))return require(path.resolve(root,'../../../framework/utils/password_util.js'));
   if(request.endsWith('/data_util.js'))return {dbForms2Obj:forms=>Object.fromEntries(forms.map(x=>[x.mark,x.val]))};
   if(request.endsWith('/time_util.js'))return {time:Date.now,timestamp2Time:String};
   if(request.endsWith('/util.js'))return {isDefined:value=>value!==undefined&&value!==null};
   if(request==='crypto')return crypto;
   if(request==='async_hooks')return require('node:async_hooks');
   if(request.startsWith('.'))return load(path.relative(root,path.resolve(path.dirname(file),request)));
   throw new Error('Unexpected dependency '+request);
  }},{filename:file});cache[name]=module.exports;return module.exports;
 }
 store.limitInTransaction = load('operation_store.js').limitInTransaction;
 store.limitAdmin = load('operation_store.js').limitAdmin;
 store.assertRequestOpen = load('operation_store.js').assertRequestOpen;
 store.assertRequestScope = load('operation_store.js').assertRequestScope;
 function user(id,extra={}){table('user').set(id,{_id:id,_pid:'crun',USER_MINI_OPENID:id,USER_STATUS:1,USER_NAME:id,USER_MOBILE:'13800000000',USER_MOBILE_VERIFIED:true,USER_PROFILE_COMPLETE:true,USER_AGREEMENTS:{userVersion:'2026-11-27',privacyVersion:'2026-11-27',acceptedAt:1},USER_PIC:'cloud://fixture/avatar',USER_FORMS:[{mark:'sex',val:'男'},{mark:'college',val:'计算机学院'},{mark:'sub',val:'软件工程'},{mark:'campus',val:'育才校区'}],...extra});}
 user('poster');user('rider');user('rider2');user('other');table('admin').set('admin',{_id:'admin',_pid:'crun',ADMIN_STATUS:1,ADMIN_TYPE:1});
 const Config=load('operation_config_service.js');const config={...Config.DEFAULTS,enabled:true,openHour:0,closeHour:24,locations:load('tenant_defaults.js').locations};table('operation_config').set(store.key('crun','config'),{value:config});
 const forms=()=>Object.entries({title:'快递代取',code:'123-456',address1:'菜鸟一期',address2:'宿舍101',poster:'小王',tel:'13800000000',campus:'育才校区',small:1,medium:0,large:0,img:[],urgent:false}).map(([mark,val])=>({mark,val}));
 const req=(value='default')=>'request_'+value.padEnd(16,'_');
 const Mail=load('mail_service.js'),service=new Mail();
 const publish=async(extra={},actor='poster')=>(await service.insertMail(actor,{forms:forms(),requestId:req('publish'),...extra}))._id;
 return {store,table,load,user,config,forms,req,service,publish,reads,cloud,deletedFiles,setDeleteError:e=>deleteError=e,failDeleteFile:f=>deleteFailed.add(f),setSendError:e=>sendError=e,get sends(){return sends;}};
}
module.exports={fixture};
