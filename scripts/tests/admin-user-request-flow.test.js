'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture } = require('../test-support/operations-fixture.cjs');
const { harness, root } = require('../test-support/admin-console-harness.cjs');
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const tap = dataset => ({ currentTarget: { dataset } });

// Keep the real request envelope, routes, controllers, validation and project
// models. Only the WeChat transport and database I/O use local sample records.
function requestFixture() {
  const f = fixture(), backendRoot = path.join(root, 'cloudfunctions/mcloud');
  const requests = [], writes = [], redirects = [], cache = new Map();
  let mediaDown = false;
  const database = f.store.database();
  const rows = (collection, where) => database.collection(collection).where(where).limit(1000).get();
  const project = (row, fields) => !row || !fields || fields === '*' ? copy(row) :
    Object.fromEntries(['_id', ...fields.split(',')].filter(key => Object.hasOwn(row, key)).map(key => [key, copy(row[key])]));
  const db = {
    async getOne(collection, where, fields) { return project((await rows(collection, where)).data[0] || null, fields); },
    async getAll(collection, where, fields, orderBy, size = 100) {
      const query = database.collection(collection).where(where);
      for (const [field, direction] of Object.entries(orderBy || {})) query.orderBy(field, direction);
      return (await query.limit(size).get()).data.map(row => project(row, fields));
    },
    async getList(collection, where, fields, orderBy, page = 1, size = 20) {
      const query = database.collection(collection).where(where);
      for (const [field, direction] of Object.entries(orderBy || {})) query.orderBy(field, direction);
      const total = (await query.count()).total;
      return { list: (await query.skip((page - 1) * size).limit(size).get()).data.map(row => project(row, fields)), page, size, total, count: Math.ceil(total / size) };
    },
    async edit(collection, where, data) {
      writes.push({ collection, where: copy(where), data: copy(data) });
      for (const row of (await rows(collection, where)).data) Object.assign(f.table(collection.replace(/^bx_/, '')).get(row._id), copy(data));
    },
    async inc(collection, where, field, amount) {
      for (const row of (await rows(collection, where)).data) f.table(collection.replace(/^bx_/, '')).get(row._id)[field] = Number(row[field] || 0) + amount;
    },
    async insert(collection, data) {
      const table = f.table(collection.replace(/^bx_/, '')), id = 'test-record-' + table.size;
      table.set(id, { ...copy(data), _id: id });
      return id;
    }
  };
  const overrides = {
    'framework/database/db_util.js': db,
    'framework/cloud/cloud_base.js': { getCloud: () => ({
      getWXContext: () => ({ OPENID: 'admin-openid', APPID: 'wx3d8dc6fb0e764ec7', CLIENTIP: '127.0.0.1' }),
      // User media lives in owner-only storage; the console can only show it
      // through a server-issued temp link, exactly like orders and feedback.
      async getTempFileURL({ fileList = [] } = {}) {
        if (mediaDown) throw Error('TEMP_URL_UNAVAILABLE');
        return { fileList: fileList.map(item => ({ fileID: item.fileID, tempFileURL: 'https://tmp.local/' + encodeURIComponent(item.fileID) })) };
      },
      openapi: { phonenumber: { async getPhoneNumber({ code }) {
        assert.equal(code, 'sample-phone-code');
        return { errCode: 0, phoneInfo: { purePhoneNumber: '13900000001', countryCode: '86', watermark: { appid: 'wx3d8dc6fb0e764ec7' } } };
      } } }
    }) },
    'config/config.js': { COLLECTION_PRFIX: 'bx_', ADMIN_LOGIN_EXPIRE: 86400 },
    'framework/utils/export_util.js': {},
    'project/crun/service/admin/admin_home_service.js': class {},
    'project/crun/service/operation_store.js': f.store,
    'project/crun/service/operation_config_service.js': f.load('operation_config_service.js')
  };
  function backend(relative) {
    const absolute = path.resolve(backendRoot, relative), key = path.relative(backendRoot, absolute).split(path.sep).join('/');
    if (Object.hasOwn(overrides, key)) return overrides[key];
    if (cache.has(absolute)) return cache.get(absolute).exports;
    const module = { exports: {} };
    cache.set(absolute, module);
    vm.runInNewContext(fs.readFileSync(absolute, 'utf8'), {
      module, Buffer, Date, process, global: { PID: 'crun' }, console: { log() {}, warn() {}, error() {} },
      require(name) {
        if (name === 'crypto') return require('node:crypto');
        if (name === 'async_hooks') return require('node:async_hooks');
        if (name.startsWith('.')) return backend(path.relative(backendRoot, path.resolve(path.dirname(absolute), name)));
        throw Error('Unexpected backend dependency: ' + name);
      }
    }, { filename: absolute });
    return module.exports;
  }
  const routes = backend('project/crun/public/route.js');
  async function dispatch(event) {
    if (!event.route.startsWith('admin/user_')) throw Error('Unexpected route: ' + event.route);
    const [file, method] = routes[event.route].split('#')[0].split('@');
    const Controller = backend('project/crun/controller/' + file + '.js');
    try { return { code: 200, data: copy(await backend('framework/tenancy/tenant_context.js').run(event.scope,()=>new Controller(event.route, 'admin-openid', event)[method]())) }; }
    catch (error) { return { code: error.code || 500, msg: error.message }; }
  }
  const admin = { _id: 'admin', _pid: 'crun', ADMIN_NAME: 'sample-admin', ADMIN_DESC: '测试管理员', ADMIN_STATUS: 1, ADMIN_TYPE: 1, ADMIN_PLATFORM:true, ADMIN_SCOPES:[],
    ADMIN_TOKEN: 'local-admin-token', ADMIN_TOKEN_USER: 'admin-openid', ADMIN_TOKEN_TIME: Date.now() };
  f.table('admin').set(admin._id, admin);
  const wx = {
    getStorageSync: key => key==='crun-campus-context' ? {schoolId:'gxnu',campusId:'yucai'} : null,
    reLaunch: options => redirects.push(options.url),
    cloud: { callFunction(options) {
      const event = copy(options.data);
      requests.push(event);
      dispatch(event).then(result => { options.success({ result }); options.complete({}); }, error => options.fail(error));
    } }
  };
  function client(relative, dependencies) {
    const absolute = path.join(root, 'miniprogram', relative), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(absolute, 'utf8'), { module, wx, setTimeout, clearTimeout, console: { log() {} }, require: dependencies }, { filename: absolute });
    return module.exports;
  }
  const cloud = client('helper/cloud_helper.js', name => {
    if (name.endsWith('/tenant_biz.js')) return client('projects/crun/biz/tenant_biz.js',()=>{throw Error('Unexpected tenant dependency');});
    if (name === './helper.js') return { isDefined: value => value !== undefined };
    if (name === './cache_helper.js') return { get: key => key === 'ADMIN_TOKEN' ? { token: admin.ADMIN_TOKEN } : null };
    if (name === '../comm/constants.js') return require('../../miniprogram/comm/constants.js');
    if (name.endsWith('/page_helper.js')) return { getPID: () => 'crun', fmtURLByPID: url => '/projects/crun' + url };
    return {};
  });
  const Ops = client('projects/crun/biz/operations_biz.js', name => {
    if (name.endsWith('/cloud_helper.js')) return cloud;
    return {};
  });
  const Passport = backend('project/crun/service/passport_service.js');
  f.config.registrationReview = false;
  return { ...f, admin, requests, writes, redirects, Ops, passport: new Passport(),
    failMedia: value => { mediaDown = value === true; },
    service: name => backend('project/crun/service/' + name + '.js'),
    page: relative => harness(relative, (route, params) => Ops.get(route, params)) };
}

async function registered(f, approved = false) {
  const login = await f.passport.wechatIdentityLogin('sample-user-openid');
  assert.equal(login.token.phoneVerified, false);
  assert.equal(login.token.profileComplete, false);
  const result = await f.passport.register('sample-user-openid', { name: '同学[1]', mobile: '13900000001', pic: 'cloud://test/sample-avatar.png',
    agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: [{ mark: 'sex', val: '男' }, { mark: 'college', val: '计算机学院' }, { mark: 'sub', val: '软件工程' }, { mark: 'studentId', val: '20240001' }, { mark: 'studentCard', val: ['cloud://test/student-card.png'] }, { mark: 'disclaimer', val: true },
      { mark: 'campus', title: '校区', val: '育才校区' }] });
  const id = f.store.key('crun', 'user', result.token.id);
  // 注册一律待审核；需要邀请码等已注册权益时，测试先把账号置为审核通过。
  if (approved) f.table('user').get(id).USER_STATUS = 1;
  return { token: result.token, id, row: f.table('user').get(id) };
}

test('registered login reaches user details through the real request and model layers and manages the same document', async () => {
  const f = requestFixture(), { token, id, row } = await registered(f);
  assert.notEqual(id, token.id);
  assert.notEqual(id, token.key);
  assert.equal(row.USER_LOGIN_CNT, 1);
  f.table('user').set('foreign-user', { ...copy(row), _id: 'foreign-user', _pid: 'another-project' });
  const list = f.page('user/list/admin_user_list.js');
  // 注册后处于待审核（0），列表按待审核筛选。
  await list.page.onLoad({ status: '0' });
  list.page.bindInput({ detail: { value: '同学[1]' } });
  await list.page.bindSearch();
  assert.deepEqual(Array.from(list.page.data.list, user => user.userId), [id]);
  list.page.bindDetail(tap({ id: list.page.data.list[0].userId }));
  const options = Object.fromEntries(new URLSearchParams(list.navigation.at(-1).url.split('?')[1]));
  const detail = f.page('user/detail/admin_user_detail.js');
  await detail.page.onLoad(options);
  assert.equal(detail.page.data.error, '');
  assert.equal(detail.page.data.loading, false);
  assert.equal(detail.page.data.user.USER_NAME, '同学[1]');
  assert.notEqual(detail.page.data.user.USER_LOGIN_TIME, '未登录');
  // 学生证是 owner-only 私有文件，详情必须拿到服务端签发的临时链接，而不是 cloud://。
  assert.match(detail.page.data.profile.studentCard[0], /^https:\/\/tmp\.local\//);
  assert.equal(detail.page.data.profile.studentCardNote, '');
  for (const status of [9, 1]) {
    await detail.page.bindStatus(tap({ status }));
    assert.equal(detail.page.data.user.USER_STATUS, status);
    assert.equal((await f.passport.login(token.id)).token.status, status);
    assert.equal(detail.page.data.busy, false);
  }
  // 复制出的外校区用户保持注册后的待审核状态，不受本次审核影响。
  assert.equal(f.table('user').get('foreign-user').USER_STATUS, 0);
  const statusWrites = f.writes.filter(write => Object.hasOwn(write.data, 'USER_STATUS'));
  assert.equal(statusWrites.length, 2);
  assert.ok(statusWrites.every(write => write.where._id === id && write.where._pid === 'crun'));
  assert.ok(f.requests.every(event => event.PID === 'crun' && event.token === 'local-admin-token'));
  for (const legacyId of [token.id, token.key]) {
    const legacy = f.page('user/detail/admin_user_detail.js');
    await legacy.page.onLoad({ id: encodeURIComponent(legacyId) });
    assert.equal(legacy.page.data.user.userId, id);
  }
  const foreign = f.page('user/detail/admin_user_detail.js');
  await foreign.page.onLoad({ id: 'foreign-user' });
  assert.equal(foreign.page.data.notFound, true);
});

test('user detail shows a readable hint instead of a raw cloud file id when preview links cannot be issued', async () => {
  const f = requestFixture(), { id } = await registered(f);
  f.failMedia(true);
  const detail = f.page('user/detail/admin_user_detail.js');
  await detail.page.onLoad({ id });
  assert.equal(detail.page.data.profile.studentCard.length, 0);
  assert.match(detail.page.data.profile.studentCardNote, /无法读取/);
  const profile = detail.page.data.profile;
  const rendered = [...profile.studentCard, ...profile.others.flatMap(item => item.images), ...profile.others.map(item => item.displayValue)].join('|');
  assert.ok(!rendered.includes('cloud://'), 'raw file ids must never be rendered as image sources');
});

async function settles(promise) {  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Request did not settle after the login redirect')), 1000); })]); }
  finally { clearTimeout(timer); }
}

test('an expired administrator session ends user reads and mutations, preserves the draft and redirects to login', async () => {
  const f = requestFixture(), { id, row } = await registered(f);
  const detail = f.page('user/detail/admin_user_detail.js');
  await detail.page.onLoad({ id });
  detail.page.bindReason({ detail: { value: '保留尚未提交的处理说明' } });
  f.admin.ADMIN_TOKEN_TIME = 0;
  await settles(detail.page.bindStatus(tap({ status: 9 })));
  // 注册后处于待审核（0）；管理员会话过期使这次状态变更没有生效。
  assert.equal(row.USER_STATUS, 0);
  assert.equal(detail.page.data.busy, false);
  assert.equal(detail.page.data.reason, '保留尚未提交的处理说明');
  assert.equal(detail.events.length, 0);
  const unread = f.page('user/detail/admin_user_detail.js');
  await settles(unread.page.onLoad({ id }));
  assert.equal(unread.page.data.loading, false);
  assert.match(unread.page.data.error, /管理员/);
  assert.equal(unread.page.data.user, null);
  assert.equal(f.redirects.length, 2);
  assert.ok(f.redirects.every(url => url.endsWith('/admin/index/login/admin_login')));
});

test('registration binds the invite immediately and every later review decision rewrites the invite status', async () => {
  const f = requestFixture();
  f.table('user').set('inviter-doc', { _id: 'inviter-doc', _pid: 'crun', USER_MINI_OPENID: 'inviter-openid', USER_NAME: '邀请人',
    USER_STATUS: 1, USER_MOBILE: '13900000002', USER_FORMS: [] });
  f.store.set(null, 'invite', f.store.key('crun', 'invite-code', 'inviter-openid'), { _pid: 'crun', INV_ID: 'inviter-doc',
    INV_KIND: 'code', INV_USER_ID: 'inviter-openid', INV_USER_NAME: '邀请人', INV_CODE: 'ABC234', INV_STATUS: 0,
    INV_ACCEPT_USER_ID: '', INV_ADD_TIME: Date.now() });
  const invites = new (f.service('invite_service'))();

  await f.passport.wechatIdentityLogin('sample-user-openid');
  await f.passport.register('sample-user-openid', { name: '被邀请人', mobile: '13900000003', pic: 'cloud://test/avatar.png',
    inviteCode: 'abc234',
    agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: [{ mark: 'sex', val: '男' }, { mark: 'college', val: '计算机学院' }, { mark: 'sub', val: '软件工程' },
      { mark: 'studentId', val: '20240002' }, { mark: 'studentCard', val: ['cloud://test/card.png'] },
      { mark: 'disclaimer', val: true }, { mark: 'campus', title: '校区', val: '育才校区' }] });

  const acceptId = f.store.key('crun', 'invite-accept', 'sample-user-openid');
  const accept = f.table('invite').get(acceptId);
  assert.ok(accept, '注册时就必须把邀请关系写下来，而不是等客户端事后补');
  assert.equal(accept.INV_USER_ID, 'inviter-openid');
  assert.equal(accept.INV_STATUS, 0, '注册一律待审核，绑定关系先记 0，不计入已注册');
  assert.equal((await invites.getMyInviteStat('inviter-openid')).accepted, 0);

  const userId = f.store.key('crun', 'user', 'sample-user-openid');
  // 待审核：绑定关系先记 0，不计入已注册。
  f.table('user').get(userId).USER_STATUS = 0;
  await invites.syncAcceptedStatus('sample-user-openid', 0);
  assert.equal(f.table('invite').get(acceptId).INV_STATUS, 0);
  assert.equal(JSON.stringify(await invites.getMyInviteStat('inviter-openid')), JSON.stringify({ total: 1, accepted: 0, used: 0, rewarded: 0, pending: 1 }));

  const detail = f.page('user/detail/admin_user_detail.js');
  await detail.page.onLoad({ id: userId });
  await detail.page.bindStatus(tap({ status: 1 }));
  assert.equal(f.table('invite').get(acceptId).INV_STATUS, 1, '审核通过即为邀请成功');
  detail.page.bindReason({ detail: { value: '学生证不清晰' } });
  await detail.page.bindStatus(tap({ status: 8 }));
  assert.equal(f.table('invite').get(acceptId).INV_STATUS, 2, '审核不通过不再计入邀请');
});

const profileForms = [{ mark: 'sex', val: '男' }, { mark: 'college', val: '计算机学院' }, { mark: 'sub', val: '软件工程' },
  { mark: 'studentId', val: '20240003' }, { mark: 'studentCard', val: ['cloud://test/card.png'] },
  { mark: 'disclaimer', val: true }, { mark: 'campus', title: '校区', val: '育才校区' }];
async function inviterCode(f, openid = 'inviter-openid') {
  f.table('user').set(openid + '-doc', { _id: openid + '-doc', _pid: 'crun', USER_MINI_OPENID: openid, USER_NAME: openid,
    USER_STATUS: 1, USER_MOBILE: '13900000009', USER_FORMS: [] });
  return (await new (f.service('invite_service'))().getOrCreateMyInviteCode(openid)).code;
}

test('a wrong invite code at registration never blocks the profile; the reason is returned separately', async () => {
  const f = requestFixture(), invites = new (f.service('invite_service'))();
  await inviterCode(f);
  await f.passport.wechatIdentityLogin('sample-user-openid');
  const result = await f.passport.register('sample-user-openid', { name: '填错码的人', mobile: '13900000004', pic: 'cloud://test/avatar.png',
    inviteCode: 'zzzzzz', agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: profileForms });
  // 邀请码属于已注册用户的权益，测试先把账号置为审核通过。
  f.table('user').get(f.store.key('crun', 'user', 'sample-user-openid')).USER_STATUS = 1;
  assert.equal(result.token.profileComplete, true, '资料照常保存');
  assert.equal(result.invite.accepted, false);
  assert.match(result.invite.reason, /邀请码无效/);
  assert.equal(f.table('invite').get(f.store.key('crun', 'invite-accept', 'sample-user-openid')), undefined);
  const info = await invites.getMyInviteInfo('sample-user-openid');
  assert.equal(info.bound, false);
  assert.match(info.code, /^[A-Z0-9]{6}$/, '资料页能拿到自己的邀请码');
});

test('a valid code typed at registration binds; the profile page then reports it as bound and read-only', async () => {
  const f = requestFixture(), invites = new (f.service('invite_service'))();
  const code = await inviterCode(f);
  await f.passport.wechatIdentityLogin('sample-user-openid');
  const result = await f.passport.register('sample-user-openid', { name: '填对码的人', mobile: '13900000005', pic: 'cloud://test/avatar.png',
    inviteCode: code.toLowerCase(), agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: profileForms });
  assert.equal(result.invite.accepted, true);
  assert.equal(result.invite.reason, '');
  const info = await invites.getMyInviteInfo('sample-user-openid');
  assert.equal(info.bound, true);
  assert.equal(info.boundCode, code);
});

test('editing the profile later can bind a code once; own code, bad code and a second bind are refused', async () => {
  const f = requestFixture(), invites = new (f.service('invite_service'))();
  const first = await inviterCode(f, 'inviter-openid'), second = await inviterCode(f, 'inviter2-openid');
  const { token } = await registered(f, true);
  const own = (await invites.getMyInviteInfo(token.id)).code;
  assert.equal((await invites.getMyInviteInfo(token.id)).bound, false);
  assert.match((await invites.acceptInvite(token.id, own)).reason, /不能使用自己的邀请码/);
  assert.match((await invites.acceptInvite(token.id, 'zzzzzz')).reason, /邀请码无效/);
  assert.equal((await invites.getMyInviteInfo(token.id)).bound, false, '失败不会留下绑定');
  assert.equal((await invites.acceptInvite(token.id, first)).accepted, true);
  const again = await invites.acceptInvite(token.id, second);
  assert.equal(again.alreadyAccepted, true);
  assert.equal(again.inviter, 'inviter-openid', '只能绑一次，仍是第一个邀请人');
  assert.equal((await invites.getMyInviteInfo(token.id)).boundCode, first);
});
