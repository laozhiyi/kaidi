/**
 * Notes: passport模块控制器
 * Date: 2021-03-15 19:20:00 
 * Ver : CCMiniCloud Framework 2.0.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 */

const BaseProjectController = require('./base_project_controller.js');
const PassportService = require('../service/passport_service.js');
const contentCheck = require('../../../framework/validate/content_check.js');
const profileRules = require('../service/profile_rules.js');
const store = require('../service/operation_store.js');

class PassportController extends BaseProjectController {

 async logout() {
  this.validateData({});
  return new (require('../service/account_service.js'))().logout(this._userId, this._token);
 }

 async cancelAccount() {
  this.validateData({});
  return new (require('../service/account_service.js'))().requestCancellation(this._userId, this._token);
 }

 async wechatIdentityLogin() {
  this.validateData({});
  return new PassportService().wechatIdentityLogin(this._userId);
 }

 async saveWechatProfile() {
  const input = this.validateData({
   name: 'must|string|min:1|max:30|name=昵称',
   pic: 'must|string|min:1|max:500|name=头像'
  });
  await store.limit('crun', this._userId, 'profile_audit', 10, 60000);
  await contentCheck.trackCloudImages([input.pic]);
  await contentCheck.checkTextMultiClient({ 昵称: input.name }, { scene: 1, byField: true });
  return new PassportService().saveWechatProfile(this._userId, input);
 }

 async _checkProfileContent(input) {
  input.forms = profileRules.withoutStudentCard(input.forms);
  const error = profileRules.validationError(input);
  if (error) this.AppError(error);
  await store.limit('crun', this._userId, 'profile_audit', 10, 60000);
  await contentCheck.trackCloudImages([input.pic]);
  await contentCheck.checkTextMultiClient(profileRules.textForAudit(input), { scene: 1, byField: true });
 }

 async wechatLogin() {
  const input = this.validateData({ code: 'must|string|min:1|max:200|name=微信手机号授权' });
  return new PassportService().wechatLogin(this._userId, input);
 }

 async verifyProfilePhone() {
  const input = this.validateData({ code: 'must|string|min:1|max:200|name=微信手机号授权' });
  return new PassportService().verifyProfilePhone(this._userId, input);
 }

	/** 激活客服邀请码（工作人员免学生注册） */
	async redeemStaffInvite() {
		const input = this.validateData({
			code: 'must|string|min:6|max:12|name=邀请码',
			name: 'string|min:1|max:20|name=客服称呼'
		});
		return new PassportService().redeemStaffInvite(this._userId, input.code, input.name);
	}

	/** 取得我的用户信息 */
	async getMyDetail() {
		let service = new PassportService();
		return await service.getMyDetail(this._userId);
	}

	/** 获取手机号码 */
	async getPhone() {

		// 数据校验
		let rules = {
			cloudID: 'must|string|min:1|max:200|name=cloudID',
		};

		// 取得数据
		let input = this.validateData(rules);


		let service = new PassportService();
		return await service.getPhone(input.cloudID);
	}


	/** 注册 */
	async register() {
		// 数据校验
		let rules = {
			name: 'must|string|min:1|max:30|name=昵称',
			mobile: 'must|mobile|name=手机',
			pic: 'must|string|name=头像',
			forms: 'array|name=表单',
            agreements: 'object|name=协议确认',
			inviteCode: 'string|max:6|name=邀请码',
			status: 'int|default=1'
		};

		// 取得数据
		let input = this.validateData(rules);

		// 内容审核
		await this._checkProfileContent(input);

		let service = new PassportService();
		return await service.register(this._userId, input);
	}
	
	/** 修改用户资料 */
	async editBase() {
		// 数据校验
		let rules = {
			name: 'must|string|min:1|max:30|name=昵称',
			mobile: 'must|mobile|name=手机',
			pic: 'must|string|name=头像',
			forms: 'array|name=表单',
            agreements: 'object|name=协议确认',
		};

		// 取得数据
		let input = this.validateData(rules);

		// 内容审核
		await this._checkProfileContent(input);

		let service = new PassportService();
		return await service.editBase(this._userId, input);
	}

	/** 登录 */
	async login() {
		// 数据校验
		let rules = {};

		// 取得数据
		let input = this.validateData(rules);

		let service = new PassportService();
		return await service.login(this._userId);
	}

}

module.exports = PassportController;
