'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, A, B, C, tenant } = require('../test-support/tenant-services.cjs');
const APPID = 'wx3d8dc6fb0e764ec7';
const mobile = '13912345678';
const profile = (scope = A) => ({ name: '新同学', mobile, pic: 'cloud://test/avatar.png', agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: [
  { mark: 'sex', val: '女' }, { mark: 'college', val: '计算机学院' },
  { mark: 'sub', val: '软件工程' }, { mark: 'studentId', val: '202400000001' }, { mark: 'disclaimer', val: true }, { mark: 'campus', val: scope.campusName }
] });
const readyUser = () => ({ USER_MINI_OPENID: 'new-user', USER_STATUS: 1, USER_NAME: '新同学',
  USER_MOBILE: mobile, USER_MOBILE_VERIFIED: true, USER_PROFILE_COMPLETE: true,
  USER_PIC: 'cloud://test/avatar.png', USER_FORMS: profile().forms });
async function setup(options) {
  // Existing cases cover the retained phone flow; identity cases opt out.
  const f = fixture({ phoneLoginEnabled: true, ...options }); await f.setup();
  f.cloud.getWXContext = () => ({ OPENID: 'new-user', APPID });
  f.phoneCalls = [];
  f.cloud.openapi.phonenumber = { async getPhoneNumber(input) {
    f.phoneCalls.push(input);
    return { errCode: 0, errMsg: 'openapi.phonenumber.getPhoneNumber:ok', phoneInfo: {
      phoneNumber: mobile, purePhoneNumber: mobile, countryCode: '86', watermark: { timestamp: 1789980000, appid: APPID }
    } };
  } };
  f.passport = () => new (f.service('passport_service'))();
  f.row = (scope = A, id = 'new-user') => tenant.run(scope, () => f.table('user').get(f.store.schoolKey('crun', 'user', id)));
  f.putUser = (data = readyUser()) => f.put(A, 'user', tenant.run(A, () => f.store.schoolKey('crun', 'user', 'new-user')), data);
  return f;
}

test('profile student IDs reject existing school peers, preserve self ownership and release changed IDs', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await f.putUser();
  const number = '202400000001';
  await f.put(B, 'user', 'existing-student', { USER_MINI_OPENID: 'existing-student', USER_OBJ: { studentId: number } });
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', profile())), /学号.*已登记/);
  const input = profile(); input.forms.find(item => item.mark === 'studentId').val = '202400000002';
  await tenant.run(A, () => f.passport().editBase('new-user', input));
  await tenant.run(A, () => f.passport().editBase('new-user', input));
  const key = value => tenant.run(A, () => f.store.schoolKey('crun', 'studentId', value));
  assert.equal(f.table('identity_unique').get(key('202400000002')).userId, 'new-user');
  input.forms.find(item => item.mark === 'studentId').val = '202400000003';
  await tenant.run(A, () => f.passport().editBase('new-user', input));
  assert.equal(f.table('identity_unique').get(key('202400000002')), undefined);
  assert.equal(f.table('identity_unique').get(key('202400000003')).userId, 'new-user');
});

test('student ID locks reject another owner and remain isolated between schools', async () => {
  const f = await setup({ phoneLoginEnabled: false }); await f.putUser();
  const key = tenant.run(A, () => f.store.schoolKey('crun', 'studentId', '202400000001'));
  await f.put(A, 'identity_unique', key, { userId: 'another-user' });
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', profile())), /学号.*已登记/);
  await f.put(C, 'user', tenant.run(C, () => f.store.schoolKey('crun', 'user', 'new-user')), { ...readyUser(), USER_FORMS: profile(C).forms });
  await tenant.run(C, () => f.passport().editBase('new-user', profile(C)));
  assert.equal(f.row(C).USER_PROFILE_COMPLETE, true);
});

test('WeChat nickname and avatar save independently and survive later identity login', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  const owners = f.table('identity_unique').size;
  const saved = await tenant.run(A, () => f.passport().saveWechatProfile('new-user', {
    name: '微信昵称', pic: 'cloud://test/wechat-avatar.jpg', mobile, agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: profile().forms, USER_STATUS: 1, USER_PROFILE_COMPLETE: true
  }));
  assert.equal(saved.token.name, '微信昵称'); assert.equal(saved.token.pic, 'cloud://test/wechat-avatar.jpg');
  assert.equal(saved.token.status, 0); assert.equal(saved.token.profileComplete, false); assert.equal(saved.token.phoneVerified, false);
  assert.equal(f.row().USER_MOBILE, ''); assert.deepEqual(JSON.parse(JSON.stringify(f.row().USER_FORMS)), []);
  assert.equal(f.table('identity_unique').size, owners); assert.equal(f.phoneCalls.length, 0);
  const login = await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  assert.equal(login.user.USER_NAME, '微信昵称'); assert.equal(login.user.USER_PIC, 'cloud://test/wechat-avatar.jpg');
  await assert.rejects(tenant.run(A, () => new (f.service('mail_service'))()._user('new-user')));
});

test('saving only WeChat details preserves contact data and every review status', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  for (const status of [0, 1, 8]) {
    await f.putUser({ ...readyUser(), USER_STATUS: status });
    const saved = await tenant.run(A, () => f.passport().saveWechatProfile('new-user', { name: '新昵称', pic: 'cloud://test/new.jpg' }));
    assert.equal(saved.token.status, status); assert.equal(saved.token.profileComplete, true);
    assert.equal(f.row().USER_MOBILE, mobile); assert.equal(f.row().USER_MOBILE_VERIFIED, true);
    assert.deepEqual(JSON.parse(JSON.stringify(f.row().USER_FORMS)), profile().forms);
  }
});

test('WeChat detail saving rejects missing, disabled, or concurrently deleted accounts', async () => {
  const f = await setup({ phoneLoginEnabled: false }), input = { name: '微信昵称', pic: 'cloud://test/avatar.jpg' };
  await assert.rejects(tenant.run(A, () => f.passport().saveWechatProfile('new-user', input)), /微信.*登录|账号/);
  assert.equal(f.row(), undefined);
  await f.putUser({ ...readyUser(), USER_STATUS: 9 });
  await assert.rejects(tenant.run(A, () => f.passport().saveWechatProfile('new-user', input)), /停用|禁用/);
  await f.putUser();
  const transaction = f.store.transaction;
  f.store.transaction = async callback => {
    f.table('user').delete(tenant.run(A, () => f.store.schoolKey('crun', 'user', 'new-user')));
    return transaction(callback);
  };
  await assert.rejects(tenant.run(A, () => f.passport().saveWechatProfile('new-user', input)), /登录|账号/);
  assert.equal(f.row(), undefined);
});

test('failed phone exchanges retain only the numeric provider error in diagnostics', async () => {
  const logs = [], f = await setup({ console: { log() {}, info() {}, error() {}, warn: (...args) => logs.push(args) } });
  const secret = 'private-phone-code';
  f.cloud.openapi.phonenumber.getPhoneNumber = async () => {
    throw { errCode: 40029, errMsg: 'invalid code ' + secret, phoneNumber: mobile, openid: 'private-openid' };
  };
  await assert.rejects(tenant.run(A, () => f.passport().wechatLogin('new-user', { code: secret })), /授权失败/);
  assert.equal(f.row(), undefined);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].stage, 'phone_exchange_failure');
  assert.equal(logs[0][1].errCode, 40029);
  const text = JSON.stringify(logs);
  for (const value of [secret, mobile, 'private-openid']) assert.ok(!text.includes(value));
});

test('hand-entered registration cannot claim a verified WeChat phone or active account', async () => {
  const f = await setup();
  await assert.rejects(tenant.run(A, () => f.passport().register('new-user', {
    ...profile(), status: 1, mobileVerified: true, USER_MOBILE_VERIFIED: true
  })), /微信|授权/);
  assert.equal(f.row(), undefined);
});

for (const phoneLoginEnabled of [false, true]) {
  test('profile submission cannot create a user even when the old manual flag is enabled: phone=' + phoneLoginEnabled, async () => {
    const f = await setup({ phoneLoginEnabled, allowManualRegistration: true });
    const usersBefore = f.table('user').size, phoneOwnersBefore = f.table('identity_unique').size;
    await assert.rejects(tenant.run(A, () => f.passport().register('new-user', {
      ...profile(), userId: 'forged-user', USER_MINI_OPENID: 'forged-user', mobileVerified: true
    })), /微信.*登录/);
    assert.equal(f.row(), undefined);
    assert.equal(f.table('user').size, usersBefore);
    assert.equal(f.table('identity_unique').size, phoneOwnersBefore);
    assert.equal(f.phoneCalls.length, 0);
  });
}

test('editing a verified profile preserves the verified phone and updates login details', async () => {
  const f = await setup(); await f.putUser();
  const result = await tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), name: '新昵称' }));
  assert.equal(f.row().USER_MOBILE_VERIFIED, true);
  assert.equal(f.row().USER_NAME, '新昵称');
  assert.equal(result.token.phoneVerified, true);
  assert.equal(result.token.profileComplete, true);
});

test('a direct profile edit cannot replace the phone with an unverified number', async () => {
  const f = await setup(); await f.putUser();
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), mobile: '13987654321' })), /授权|手机号/);
  assert.equal(f.row().USER_MOBILE, mobile);
  assert.equal(f.row().USER_MOBILE_VERIFIED, true);
});

for (const mark of ['sex', 'college', 'sub', 'campus']) {
  test('server requires the registration field ' + mark + ' even when the page is bypassed', async () => {
    const f = await setup(); await f.putUser(); const input = profile();
    const previous = structuredClone(f.row().USER_FORMS);
    input.forms = input.forms.filter(item => item.mark !== mark);
    await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', input)), /性别|学院|专业|校区|资料/);
    assert.deepEqual(f.row().USER_FORMS, previous);
  });
}

test('active status alone does not permit business access with an incomplete or unverified profile', async () => {
  const f = await setup();
  for (const changed of [{ USER_FORMS: [] }, { USER_MOBILE_VERIFIED: false }, { USER_PROFILE_COMPLETE: false }]) {
    await f.putUser({ ...readyUser(), ...changed });
    await assert.rejects(tenant.run(A, () => new (f.service('mail_service'))()._user('new-user')), /微信|资料|补全/);
  }
});

test('order transactions recheck profile readiness after the initial user check', async () => {
  const f = await setup(); await f.putUser();
  await tenant.run(A, async () => {
    const mail = new (f.service('mail_service'))(), user = await mail._user('new-user');
    await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false });
    await assert.rejects(f.store.transaction(tx => mail._actor(tx, { user, userId: 'new-user' })), /微信|资料|补全/);
  });
});

test('WeChat phone login creates one incomplete account and only completed registration enables business', async () => {
  const f = await setup();
  const login = await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'one-use-code', mobile: '13987654321' }));
  assert.equal(login.token.id, 'new-user');
  assert.equal(login.token.phoneVerified, true);
  assert.equal(login.token.profileComplete, false);
  assert.equal(login.user.USER_MOBILE, mobile);
  assert.deepEqual(JSON.parse(JSON.stringify(f.phoneCalls)), [{ code: 'one-use-code' }]);
  assert.equal(f.row().USER_MOBILE_VERIFIED, true);
  await assert.rejects(tenant.run(A, () => new (f.service('mail_service'))()._user('new-user')));
  const result = await tenant.run(A, () => f.passport().register('new-user', profile()));
  // 完整资料保存后默认通过，业务仍校验手机号和协议。
  assert.equal(result.token.status, 1); assert.equal(result.token.profileComplete, true);
  assert.equal((await tenant.run(A, () => new (f.service('mail_service'))()._user('new-user', { allowPending: true }))).USER_MOBILE, mobile);
  const repeated = await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'new-code' }));
  assert.equal(repeated.token.profileComplete, true);
  assert.equal(f.row().USER_NAME, '新同学');
  assert.equal([...f.table('user').values()].filter(row => row.USER_MINI_OPENID === 'new-user').length, 1);
});

test('first profile completion obeys the current school review rule and ignores client status', async () => {
  const f = await setup();
  await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'before-policy-change' }));
  f.table('school').get(A.schoolId).registrationReview = true;
  const result = await tenant.run(A, () => f.passport().register('new-user', { ...profile(), status: 1 }));
  assert.equal(result.token.status, 1); assert.equal(result.token.profileComplete, true);
  assert.equal((await tenant.run(A, () => new (f.service('mail_service'))()._user('new-user'))).USER_STATUS, 1);
});

test('phone ownership is exclusive across campuses of a school and isolated between schools', async () => {
  const f = await setup();
  const results = await Promise.allSettled([
    tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'a-code' })),
    tenant.run(B, () => f.passport().wechatLogin('second-user', { code: 'b-code' }))
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /登记|绑定/);
  const otherSchool = await tenant.run(C, () => f.passport().wechatLogin('second-user', { code: 'c-code' }));
  assert.equal(otherSchool.token.phoneVerified, true);
});

test('failed, expired, mismatched-app and malformed phone authorizations create no account', async () => {
  for (const response of [
    { errCode: 40029 },
    { errCode: 0, phoneInfo: { purePhoneNumber: mobile, countryCode: '86', watermark: { appid: 'other-app' } } },
    { errCode: 0, phoneInfo: { purePhoneNumber: '123', countryCode: '86', watermark: { appid: APPID } } },
    { errCode: 0, phoneInfo: { purePhoneNumber: mobile, countryCode: '86' } }
  ]) {
    const f = await setup(); f.cloud.openapi.phonenumber.getPhoneNumber = async () => response;
    await assert.rejects(tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'bad-code' })), /微信|授权|手机号/);
    assert.equal(f.row(), undefined);
  }
  const f = await setup();
  f.cloud.openapi.phonenumber.getPhoneNumber = async () => { throw Object.assign(Error('platform failure'), { errCode: 48001 }); };
  await assert.rejects(tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'no-permission' })), /微信|授权|手机号/);
  assert.equal(f.row(), undefined);
});

test('authorization cannot revive a disabled account or bypass rejected registration', async () => {
  const f = await setup(); await f.putUser({ ...readyUser(), USER_STATUS: 9 });
  await assert.rejects(tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'disabled' })), /停用|禁用/);
  assert.equal(f.phoneCalls.length, 0);
  await f.putUser({ ...readyUser(), USER_STATUS: 8 });
  const login = await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'rejected' }));
  assert.equal(login.token.status, 8);
  const saved = await tenant.run(A, () => f.passport().editBase('new-user', profile()));
  assert.equal(saved.token.status, 1);
});

test('successful phone rebinding rejects a stale profile save and releases only its own old phone', async () => {
  const f = await setup(); await f.putUser();
  await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'verify-original' }));
  const phoneResult = f.cloud.openapi.phonenumber.getPhoneNumber;
  f.cloud.openapi.phonenumber.getPhoneNumber = async input => {
    const result = await phoneResult(input); result.phoneInfo.purePhoneNumber = '13987654321'; result.phoneInfo.phoneNumber = '13987654321'; return result;
  };
  await tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'bind-new-number' }));
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', profile())), /授权|手机号/);
  assert.equal(f.row().USER_MOBILE, '13987654321');
  assert.equal(f.row().USER_MOBILE_VERIFIED, true);
  assert.equal(tenant.run(A, () => f.table('identity_unique').has(f.store.schoolKey('crun', 'phone', mobile))), false);
});

test('profile completion after WeChat login leaves the phone unverified and permits publishing', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  const result = await tenant.run(A, () => f.passport().register('new-user', {
    ...profile(), userId: 'forged-user', USER_MINI_OPENID: 'forged-user', mobileVerified: true, USER_MOBILE_VERIFIED: true
  }));
  assert.equal(result.token.id, 'new-user');
  assert.equal(result.token.status, 1);
  assert.equal(result.token.phoneVerified, false);
  assert.equal(result.token.allowManualRegistration, true);
  assert.equal(result.token.profileComplete, true);
  assert.equal(f.row().USER_MOBILE_VERIFIED, false);
  assert.equal(f.row().USER_MINI_OPENID, 'new-user');
  assert.equal(f.phoneCalls.length, 0);
  const detail = await tenant.run(A, () => f.passport().getMyDetail('new-user'));
  assert.equal(detail.allowManualRegistration, true);
  const order = await tenant.run(A, () => new (f.service('mail_service'))().insertMail('new-user', { agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: f.forms().map(x=>x.mark==='tel'?{...x,val:mobile}:x), requestId: 'manual_publish_0001' }));
  assert.equal(f.table('mail').get(order._id).MAIL_USER_ID, 'new-user');
});

test('public configuration advertises only the server-selected manual registration policy', async () => {
  const f = await setup({ allowManualRegistration: true });
  const service = new (f.service('operations_service'))();
  assert.equal((await tenant.run(A, () => service.config('new-user'))).allowManualRegistration, true);
  f.load('config/config.js').ALLOW_MANUAL_REGISTRATION = false;
  assert.equal((await tenant.run(A, () => service.config('new-user'))).allowManualRegistration, false);
});

test('existing unverified profiles can be completed and edited without native authorization', async () => {
  const f = await setup({ allowManualRegistration: true });
  await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false, USER_PROFILE_COMPLETE: false, USER_STATUS: 0 });
  const result = await tenant.run(A, () => f.passport().register('new-user', profile()));
  // 完整资料保存后默认通过。
  assert.equal(result.token.status, 1);
  const edited = await tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), name: '手填昵称', mobile: '13987654321' }));
  assert.equal(edited.token.phoneVerified, false);
  assert.equal(f.row().USER_NAME, '手填昵称');
  assert.equal(f.row().USER_MOBILE, '13987654321');
  assert.equal(tenant.run(A, () => f.table('identity_unique').has(f.store.schoolKey('crun', 'phone', mobile))), false);
  assert.equal(f.phoneCalls.length, 0);
});

test('profile completion after WeChat login obeys school review and disabled or rejected account states', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  f.table('school').get(A.schoolId).registrationReview = true;
  const registered = await tenant.run(A, () => f.passport().register('new-user', { ...profile(), status: 1 }));
  assert.equal(registered.token.status, 1);
  assert.equal((await tenant.run(A, () => new (f.service('mail_service'))()._user('new-user'))).USER_STATUS, 1);
  f.table('school').get(A.schoolId).registrationReview = false;
  const pending = await tenant.run(A, () => f.passport().editBase('new-user', profile()));
  assert.equal(pending.token.status, 1, 'saving a complete ordinary profile automatically approves it');
  await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false, USER_STATUS: 8 });
  assert.equal((await tenant.run(A, () => f.passport().editBase('new-user', profile()))).token.status, 1);
  await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false, USER_STATUS: 9 });
  await assert.rejects(tenant.run(A, () => f.passport().register('new-user', profile())), /停用|禁用/);
  // 停用账号可以重新提交资料，提交后回到待审核，等管理员复核。
  const resubmitted = await tenant.run(A, () => f.passport().editBase('new-user', profile()));
  assert.equal(resubmitted.token.status, 0);
});

test('profile completion retains required fields and rejects users who have not logged in', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await assert.rejects(tenant.run(A, () => f.passport().register('', profile())), /登录/);
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', profile())), /登录/);
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  const before = structuredClone(f.row());
  for (const change of [{ mobile: '123' }, { agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: [] }, { pic: '' }, { name: '' }]) {
    await assert.rejects(tenant.run(A, () => f.passport().register('new-user', { ...profile(), ...change })), /手机|资料|性别|头像|昵称/);
    assert.deepEqual(f.row(), before);
  }
});

test('concurrent profile completions enforce school phone ownership for WeChat accounts', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  await tenant.run(B, () => f.passport().wechatIdentityLogin('second-user'));
  const competing = await Promise.allSettled([
    tenant.run(A, () => f.passport().register('new-user', profile(A))),
    tenant.run(B, () => f.passport().register('second-user', profile(B)))
  ]);
  assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(competing.find(result => result.status === 'rejected').reason.message, /登记/);
  await tenant.run(C, () => f.passport().wechatIdentityLogin('second-user'));
  const otherSchool = await tenant.run(C, () => f.passport().register('second-user', profile(C)));
  assert.equal(otherSchool.token.phoneVerified, false);
  const repeated = await Promise.all([
    tenant.run(C, () => f.passport().register('second-user', profile(C))),
    tenant.run(C, () => f.passport().register('second-user', profile(C)))
  ]);
  assert.equal(repeated.length, 2);
  assert.equal([...f.table('user').values()].filter(row => row.schoolId === C.schoolId && row.USER_MINI_OPENID === 'second-user').length, 1);
});

test('profile completion detects legacy phone owners even before the uniqueness index is seeded', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  await f.put(A, 'user', 'legacy-owner', { ...readyUser(), USER_MINI_OPENID: 'legacy-owner' });
  await assert.rejects(tenant.run(B, () => f.passport().register('new-user', profile(B))), /登记/);
  assert.equal(f.row().USER_MOBILE, '');
  assert.equal(f.row().USER_PROFILE_COMPLETE, false);
});

test('enabling manual registration never lets an already verified phone be replaced by typing', async () => {
  const f = await setup({ allowManualRegistration: true }); await f.putUser();
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), mobile: '13987654321' })), /授权|手机号/);
  assert.equal(f.row().USER_MOBILE_VERIFIED, true);
  assert.equal(f.row().USER_MOBILE, mobile);
});

test('restoring strict mode blocks manual accounts in login eligibility and in-flight business transactions', async () => {
  const f = await setup({ allowManualRegistration: true });
  await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
  await tenant.run(A, () => f.passport().register('new-user', profile()));
  await tenant.run(A, async () => {
    // 注册后处于待审核，按待审核规则取用户用于后续校验。
    const mail = new (f.service('mail_service'))(), user = await mail._user('new-user', { allowPending: true });
    f.load('config/config.js').ALLOW_MANUAL_REGISTRATION = false;
    assert.equal((await f.passport().login('new-user')).token.allowManualRegistration, false);
    assert.equal((await f.passport().getMyDetail('new-user')).allowManualRegistration, false);
    // 待审核账号在严格模式下先被状态或资料检查拦下，两种都算拦住。
    await assert.rejects(mail._user('new-user'), /微信|资料|审核/);
    await assert.rejects(f.store.transaction(tx => mail._actor(tx, { user, userId: 'new-user', allowPending: true })), /微信|资料|审核/);
    await assert.rejects(f.passport().register('another-user', { ...profile(), allowManualRegistration: true }), /微信|授权/);
    await assert.rejects(f.passport().editBase('new-user', profile()), /微信|授权/);
    await f.passport().wechatLogin('new-user', { code: 'now-authorized' });
    // 授权手机号后手机号已验证；账号仍待审核，按待审核规则读取。
    assert.equal((await mail._user('new-user', { allowPending: true })).USER_MOBILE_VERIFIED, true);
  });
});

for (const changed of [{ USER_STATUS: 9 }, { USER_MOBILE: '13987654321', USER_MOBILE_VERIFIED: true }]) {
  test('manual profile saves recheck concurrent account changes ' + JSON.stringify(changed), async () => {
    const f = await setup({ allowManualRegistration: true });
    await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false });
    const Config = f.service('operation_config_service'), getConfig = Config.prototype.getConfig;
    Config.prototype.getConfig = async function () {
      const result = await getConfig.call(this);
      await f.putUser({ ...readyUser(), USER_MOBILE_VERIFIED: false, ...changed });
      return result;
    };
    await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', profile())), /停用|手机号|授权/);
    for (const [field, value] of Object.entries(changed)) assert.equal(f.row()[field], value);
  });
}

test('identity login creates an account without calling phone services or granting business access', async () => {
  const f = await setup({ phoneLoginEnabled: false, allowManualRegistration: false });
  const result = await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user', {
    userId: 'forged-user', mobile, USER_STATUS: 1, USER_MOBILE_VERIFIED: true
  }));
  assert.equal(result.token.id, 'new-user');
  assert.equal(result.token.phoneVerified, false);
  assert.equal(result.token.profileComplete, false);
  assert.equal(result.token.status, 0);
  assert.equal(result.token.allowManualRegistration, true);
  assert.equal(result.user.USER_MOBILE || '', '');
  assert.equal(f.row().USER_MINI_OPENID, 'new-user');
  assert.equal(f.row().USER_MOBILE_VERIFIED, false);
  assert.equal(f.phoneCalls.length, 0);
  await assert.rejects(tenant.run(A, () => new (f.service('mail_service'))()._user('new-user')));
  const completed = await tenant.run(A, () => f.passport().register('new-user', profile()));
  // 完整资料保存后默认通过。
  assert.equal(completed.token.status, 1);
  assert.equal(completed.token.profileComplete, true);
  assert.equal(completed.token.phoneVerified, false);
  assert.equal((await tenant.run(A, () => new (f.service('mail_service'))()._user('new-user', { allowPending: true }))).USER_MOBILE, mobile);
  assert.equal(f.phoneCalls.length, 0);
});

test('identity login remains idempotent across campuses and keeps schools isolated', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  await Promise.all([A, B, A].map(scope => tenant.run(scope, () => f.passport().wechatIdentityLogin('new-user'))));
  assert.equal([...f.table('user').values()].filter(row => row.schoolId === A.schoolId && row.USER_MINI_OPENID === 'new-user').length, 1);
  await tenant.run(C, () => f.passport().wechatIdentityLogin('new-user'));
  assert.equal([...f.table('user').values()].filter(row => row.USER_MINI_OPENID === 'new-user').length, 2);
  assert.equal(f.phoneCalls.length, 0);
});

test('identity login preserves existing verified and manual profiles and never approves review states', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  for (const verified of [true, false]) for (const status of [1, 0, 8]) {
    const original = { ...readyUser(), USER_MOBILE_VERIFIED: verified, USER_STATUS: status,
      USER_FORMS: [...profile().forms, { mark: 'contacts', val: [{ name: '原联系人', phone: mobile, isDefault: true }] }] };
    await f.putUser(original);
    const result = await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
    assert.equal(result.token.status, status);
    assert.equal(result.token.phoneVerified, verified);
    for (const field of ['USER_NAME', 'USER_MOBILE', 'USER_PIC', 'USER_FORMS', 'USER_STATUS']) {
      assert.deepEqual(JSON.parse(JSON.stringify(f.row()[field])), original[field]);
    }
  }
  await f.putUser({ ...readyUser(), USER_STATUS: 9 });
  await assert.rejects(tenant.run(A, () => f.passport().wechatIdentityLogin('new-user')), /停用|禁用/);
  assert.equal(f.row().USER_STATUS, 9);
  assert.equal(f.phoneCalls.length, 0);
});

test('silent login never creates accounts and explicit identity login requires a trusted identity', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  assert.equal((await tenant.run(A, () => f.passport().login('new-user'))).token, null);
  assert.equal(f.row(), undefined);
  await assert.rejects(tenant.run(A, () => f.passport().wechatIdentityLogin('')), /登录/);
  assert.equal(f.row(), undefined);
});

test('real identity route uses trusted OPENID without phone or profile audit permission', async () => {
  const f = await setup({ phoneLoginEnabled: false, allowManualRegistration: false });
  Object.assign(f.load('config/config.js'), { CLIENT_CHECK_CONTENT: true });
  let audits = 0;
  f.cloud.openapi.security = { async msgSecCheck() { audits++; throw Error('No content audit permission'); } };
  // Requests and the production validator share a realm in a cloud invocation.
  f.load('framework/validate/data_check.js').check = require('../../cloudfunctions/mcloud/framework/validate/data_check.js').check;
  const app = f.load('framework/core/application.js');
  const params = { userId: 'forged-user', OPENID: 'forged-openid', mobile, status: 1, USER_MOBILE_VERIFIED: true };
  const result = await app.app({ route: 'passport/wechat_identity_login', PID: 'crun', scope: A, params }, {});
  assert.equal(result.code, 200, result.msg);
  assert.equal(result.data.token.id, 'crun^^^new-user');
  assert.equal(result.data.token.status, 0);
  assert.equal(result.data.token.phoneLoginEnabled, false);
  assert.equal(result.data.user.USER_MOBILE, '');
  assert.equal(f.row(A, 'crun^^^new-user').USER_MINI_OPENID, 'crun^^^new-user');
  assert.equal(f.row(A, 'forged-user'), undefined);
  assert.equal(f.phoneCalls.length, 0);
  assert.equal(audits, 0);
  const size = f.table('user').size;
  f.cloud.getWXContext = () => ({ APPID });
  const missingIdentity = await app.app({ route: 'passport/wechat_identity_login', PID: 'crun', scope: A, params }, {});
  assert.notEqual(missingIdentity.code, 200);
  assert.equal(f.table('user').size, size);
});

test('disabled phone endpoints make no provider request and public policy permits manual contact details', async () => {
  const f = await setup({ phoneLoginEnabled: false, allowManualRegistration: false });
  let legacyCalls = 0;
  f.cloud.getOpenData = async () => { legacyCalls++; return { list: [{ data: { phoneNumber: mobile } }] }; };
  await assert.rejects(tenant.run(A, () => f.passport().wechatLogin('new-user', { code: 'unused' })), /停用|关闭/);
  await assert.rejects(f.passport().getPhone('unused-cloud-id'), /停用|关闭/);
  assert.equal(f.phoneCalls.length, 0);
  assert.equal(legacyCalls, 0);
  assert.equal(f.row(), undefined);
  const config = await tenant.run(A, () => new (f.service('operations_service'))().config('new-user'));
  assert.equal(config.phoneLoginEnabled, false);
  assert.equal(config.allowManualRegistration, true);
});

test('profile phone binding requires a session, supersedes manual claims and protects verified owners', async () => {
  const f = await setup({ profilePhoneRequired: true, allowManualRegistration: true });
  const Account = f.service('account_service');
  const bind = (id, token) => tenant.run(A, () => Account.runRequest('passport/verify_profile_phone', id, token,
    userId => f.passport().verifyProfilePhone(userId, { code: 'phone-code' })));
  const signIn = id => tenant.run(A, () => f.passport().wechatIdentityLogin(id));
  const config = await tenant.run(A, () => new (f.service('operations_service'))().config('new-user'));
  assert.equal(config.phoneLoginEnabled, false);
  assert.equal(config.allowManualRegistration, false);
  assert.equal(config.profilePhoneRequired, true);
  await assert.rejects(bind('new-user', ''), /登录/);
  assert.equal(f.phoneCalls.length, 0);
  await f.put(A, 'user', 'legacy-manual', { ...readyUser(), USER_MINI_OPENID: 'other', USER_MOBILE_VERIFIED: false });
  const phoneKey = tenant.run(A, () => f.store.schoolKey('crun', 'phone', mobile));
  await f.put(A, 'identity_unique', phoneKey, { userId: 'other' });
  const { token } = await signIn('new-user');
  const verified = await bind('new-user', token.sessionToken);
  assert.equal(verified.token.sessionToken, token.sessionToken);
  assert.equal(verified.token.profileComplete, false);
  assert.equal(verified.user.USER_MOBILE, mobile);
  assert.equal(f.table('identity_unique').get(phoneKey).userId, 'new-user');
  assert.equal(f.table('identity_unique').get(phoneKey).verified, true);
  const { token: second } = await signIn('second-user');
  await assert.rejects(bind('second-user', second.sessionToken), /其他账号/);

  // An older verified record remains protected even without a binding index.
  f.table('identity_unique').delete(phoneKey);
  await assert.rejects(bind('second-user', second.sessionToken), /其他账号/);

  let finish, started;
  const requestStarted = new Promise(resolve => { started = resolve; });
  f.cloud.openapi.phonenumber.getPhoneNumber = () => new Promise(resolve => { finish = resolve; started(); });
  const late = bind('new-user', token.sessionToken);
  await requestStarted;
  await tenant.run(A, () => new Account().logout('new-user', token.sessionToken));
  finish({ phoneInfo: { purePhoneNumber: '13812345678', countryCode: '86', watermark: { appid: APPID } } });
  await assert.rejects(late, /登录已失效/);
  assert.equal(f.row().USER_MOBILE, mobile);
});

test('a new account can verify its phone through the cloud route before completing its profile', async () => {
  const f = await setup({ profilePhoneRequired: true });
  f.load('framework/validate/data_check.js').check = require('../../cloudfunctions/mcloud/framework/validate/data_check.js').check;
  const app = f.load('framework/core/application.js');
  const call = (route, token, params = {}) => app.app({ route, token, PID: 'crun', scope: A, params }, {});
  const { data: { token } } = await call('passport/wechat_identity_login');
  const result = await call('passport/verify_profile_phone', token.sessionToken, { code: 'phone-code', userId: 'somebody-else' });
  assert.equal(result.code, 200, result.msg);
  assert.equal(result.data.token.id, 'crun^^^new-user');
  assert.equal(result.data.token.sessionToken, token.sessionToken);
  assert.equal(result.data.user.USER_MOBILE, mobile);
  assert.equal(result.data.token.profileComplete, false);
});

test('both profile save routes validate current fields and retire legacy card data safely', async () => {
  const f = await setup({ profilePhoneRequired: true });
  const Account = f.service('account_service');
  const cloudConfig = f.load('config/config.js');
  const { CLIENT_CHECK_CONTENT, ADMIN_CHECK_CONTENT } = cloudConfig;
  cloudConfig.CLIENT_CHECK_CONTENT = cloudConfig.ADMIN_CHECK_CONTENT = false;
  try {
    const { token } = await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
    const call = (method, input) => tenant.run(A, () => Account.runRequest('passport/' + method, 'new-user', token.sessionToken,
      userId => f.passport()[method](userId, input)));
    const input = profile();
    const owned = 'cloud://' + cloudConfig.CLOUD_ID + '/private/new-user/' + token.mediaGeneration + '/';
    input.pic = owned + 'avatar.jpg';
    await assert.rejects(call('editBase', input), /手机号/);
    await call('verifyProfilePhone', { code: 'phone-code' });
    const incomplete = { ...input, agreements:{accepted:true,userVersion:'2026-11-27',privacyVersion:'2026-11-27'},forms: input.forms.filter(item => item.mark !== 'studentId') };
    for (const method of ['register', 'editBase']) await assert.rejects(call(method, incomplete), /学号/);
    const forged = owned + 'new-card.jpg';
    const outdated = { ...input, forms: [...input.forms, { mark: 'studentCard', val: [forged] }] };
    f.cloud.downloadFile = async () => assert.fail('retired file fields must not be audited');
    const saved = await call('register', outdated);
    assert.equal(saved.token.profileComplete, true);
    assert.equal(saved.token.status, 1);
    assert.ok(!f.row().USER_FORMS.some(item => item.mark === 'studentCard'));

    const archived = 'cloud://' + cloudConfig.CLOUD_ID + '/private-evidence/new-user/' + token.mediaGeneration + '/legacy.jpg';
    const other = archived.replace('/new-user/', '/another-user/');
    f.row().USER_FORMS.push({ mark: 'studentCard', val: [archived, other] });
    f.row().USER_OBJ.studentCard = [archived, other];
    const read = await tenant.run(A, () => f.passport().getMyDetail('new-user'));
    assert.ok(!JSON.stringify(read).includes('studentCard'));
    const changedId = { ...outdated, forms: outdated.forms.map(item => item.mark === 'studentId' ? { ...item, val: '202400009999' } : item) };
    assert.equal((await call('editBase', changedId)).token.status, 1);
    assert.equal(f.row().USER_FORMS.find(item => item.mark === 'studentId').val, '202400009999');
    assert.ok(!JSON.stringify(f.row().USER_FORMS).includes('studentCard'));
    assert.ok(!Object.hasOwn(f.row().USER_OBJ, 'studentCard'));
    const tracked = [...f.table('account_media').values()].map(item => item.fileID);
    assert.ok(tracked.includes(archived));
    assert.ok(!tracked.includes(other) && !tracked.includes(forged));
    await assert.rejects(call('editBase', { ...changedId, mobile: '13812345678' }), /手机号已变化/);
    // 修改昵称保留正常账号状态。
    assert.equal((await call('editBase', { ...changedId, name: '新昵称' })).token.status, 1);

    const deleted = [];
    f.cloud.deleteFile = async ({ fileList }) => {
      deleted.push(...fileList);
      return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) };
    };
    const account = new Account();
    await account.requestCancellation('new-user', token.sessionToken);
    [...f.table('account_session').values()].find(row => row.userId === 'new-user').cancelAt = Date.now() - 1;
    assert.equal((await account.finalize('new-user')).complete, true);
    assert.ok(deleted.includes(archived));
    assert.ok(!deleted.includes(other) && !deleted.includes(forged));
  } finally {
    Object.assign(cloudConfig, { CLIENT_CHECK_CONTENT, ADMIN_CHECK_CONTENT });
  }
});

test('registration and profile edits require 8, 10 or 12 digits and a valid student ID year', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  const passport = f.passport();
  const input = profile();
  const withStudentId = val => ({
    ...input, forms: input.forms.map(item => item.mark === 'studentId' ? { ...item, val } : item)
  });
  const save = (method, val) => tenant.run(A, () => passport[method]('new-user', withStudentId(val)));
  await tenant.run(A, () => passport.wechatIdentityLogin('new-user'));
  const currentYear = new Date().getFullYear();
  const invalidIds = ['', '19991234', '2024A001', '202400', '2024001', '202400001', '20240000001', '2024000000001', `${currentYear + 1}0001`];
  const error = { message: '学号/工号错误' };
  for (const val of invalidIds) await assert.rejects(save('register', val), error);
  assert.equal((await save('register', '202412301047')).token.profileComplete, true);
  for (const val of invalidIds) await assert.rejects(save('editBase', val), error);
  const storedId = () => f.row().USER_FORMS.find(item => item.mark === 'studentId').val;
  assert.equal(storedId(), '202412301047');
  for (const val of ['2000123456', '20240001', `${currentYear}0001`, '202412301047']) {
    assert.equal((await save('editBase', val)).token.profileComplete, true);
    assert.equal(storedId(), val);
  }
});

test('existing profiles can still log in with a legacy student ID or no student ID', async () => {
  const f = await setup({ phoneLoginEnabled: false });
  for (const legacy of ['012345678901', 'S20241234', '']) {
    const forms = profile().forms.flatMap(item => item.mark !== 'studentId' ? [item] : legacy ? [{ ...item, val: legacy }] : []);
    await f.putUser({ ...readyUser(), USER_FORMS: forms });
    const result = await tenant.run(A, () => f.passport().wechatIdentityLogin('new-user'));
    assert.equal(result.token.profileComplete, true);
    assert.equal(result.user.USER_FORMS.find(item => item.mark === 'studentId')?.val || '', legacy);
  }
});

test('basic mode can update a verified contact number without falsely preserving verification', async () => {
  const f = await setup({ phoneLoginEnabled: false, allowManualRegistration: false });
  await f.putUser();
  const unchanged = await tenant.run(A, () => f.passport().editBase('new-user', profile()));
  assert.equal(unchanged.token.phoneVerified, true);
  const changed = await tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), mobile: '13987654321' }));
  assert.equal(changed.token.phoneVerified, false);
  assert.equal(changed.token.profileComplete, true);
  assert.equal(f.row().USER_MOBILE, '13987654321');
  assert.equal(f.row().USER_MOBILE_VERIFIED, false);
  assert.equal(tenant.run(A, () => f.table('identity_unique').has(f.store.schoolKey('crun', 'phone', mobile))), false);
  await assert.rejects(tenant.run(A, () => f.passport().editBase('new-user', { ...profile(), mobile: '13800000000' })), /登记/);
  assert.equal(f.phoneCalls.length, 0);
});
