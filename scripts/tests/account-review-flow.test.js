'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('../test-support/operations-fixture.cjs');

const superAdmin = { _id: 'admin-s', ADMIN_TYPE: 1, ADMIN_ROLE: 'super', ADMIN_NAME: '超级管理员' };

// 审核结果要写进消息中心：停用用户据此知道为什么不能用，待审核用户据此跟进。
test('账号状态调整写入消息中心，处理说明原文带给用户', async () => {
  const f = fixture();
  f.user('pending', { USER_STATUS: 0 });
  f.user('rider', { USER_STATUS: 1 });
  const users = new (f.load('admin/admin_user_service.js'))();
  await users.statusUser('pending', 8, '学生证照片不清晰，请重新上传');
  const messages = [...f.table('notification').values()].filter(row => row.userId === 'pending');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].review, true);
  assert.equal(messages[0].title, '审核未通过');
  assert.match(messages[0].content, /学生证照片不清晰，请重新上传/);
  assert.equal(messages[0].read, false);
  // 通知只写给被调整的账号本人。
  assert.equal([...f.table('notification').values()].filter(row => row.userId === 'rider').length, 0);
});

test('审核通过、停用与恢复都会通知用户，并带上各自的说明', async () => {
  const f = fixture();
  f.user('target', { USER_STATUS: 0 });
  const users = new (f.load('admin/admin_user_service.js'))();
  await users.statusUser('target', 1, '资料核验通过');
  await users.statusUser('target', 9, '多次违规，暂停服务');
  const titles = [...f.table('notification').values()]
    .filter(row => row.userId === 'target')
    .map(row => row.title);
  assert.deepEqual(titles, ['审核已通过', '账号已停用']);
  const stopped = [...f.table('notification').values()].find(row => row.title === '账号已停用');
  assert.match(stopped.content, /多次违规，暂停服务/);
});

test('停用账号可以重新填写资料提交，提交后回到待审核等待复核', async () => {
  const f = fixture();
  f.user('blocked', { USER_STATUS: 9 });
  const passport = new (f.load('passport_service.js'))();
  const forms = [
    { mark: 'sex', val: '男' }, { mark: 'college', val: '计算机学院' }, { mark: 'sub', val: '软件工程' },
    { mark: 'studentId', val: '20240001' }, { mark: 'studentCard', val: ['cloud://test/student-card.png'] },
    { mark: 'disclaimer', val: true }, { mark: 'campus', val: '育才校区' },
  ];
  const input = { name: '同学', mobile: '13912345678', pic: 'cloud://fixture/avatar', forms,
    agreements: { accepted: true, userVersion: '2026-11-27', privacyVersion: '2026-11-27' } };
  const result = await passport.editBase('blocked', input);
  assert.equal(result.token.status, 0);
  assert.equal(f.table('user').get('blocked').USER_STATUS, 0);
  await passport.editBase('blocked', { ...input, name: '再次保存' });
  assert.equal(f.table('user').get('blocked').USER_STATUS, 0, '重复保存不能绕过停用复审');
  // 首次注册接口不接受停用账号，只有资料编辑能走复审通道。
  f.user('blocked-again', { USER_STATUS: 9 });
  await assert.rejects(passport.register('blocked-again', input), /停用/);
});

test('普通账号不上传学生证也能完成注册并默认审核通过', async () => {
  const f = fixture();
  const passport = new (f.load('passport_service.js'))();
  await passport.wechatIdentityLogin('newcomer');
  const forms = [
    { mark: 'sex', val: '女' }, { mark: 'college', val: '计算机学院' }, { mark: 'sub', val: '软件工程' },
    { mark: 'studentId', val: '20240002' },
    { mark: 'disclaimer', val: true }, { mark: 'campus', val: '育才校区' },
  ];
  const result = await passport.register('newcomer', { name: '同学', mobile: '13987654321', pic: 'cloud://fixture/avatar', forms,
    agreements: { accepted: true, userVersion: '2026-11-27', privacyVersion: '2026-11-27' } });
  assert.equal(result.token.status, 1);
  const created = [...f.table('user').values()].find(row => row.USER_MINI_OPENID === 'newcomer');
  assert.equal(created.USER_STATUS, 1);
});
