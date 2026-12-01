/**
 * Notes: 后台管理模块业务逻辑
 * Ver : CCMiniCloud Framework 2.0.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 * Date: 2020-11-14 07:48:00 
 */

const Dialog = require('../../helper/dialog_helper.js');
const BaseBiz = require('./base_biz.js');
const cacheHelper = require('../../helper/cache_helper.js');
const cloudHelper = require('../../helper/cloud_helper.js');
const pageHelper = require('../../helper/page_helper.js');
const constants = require('../constants.js');
const setting = require('../../setting/setting.js');

class AdminBiz extends BaseBiz {

	// 文章内容
	static setContentDesc(that) {
		let contentDesc = '未填写';
		let content = that.data.formContent;
		let imgCnt = 0;
		let textCnt = 0;
		for (let k = 0; k < content.length; k++) {
			if (content[k].type == 'img') imgCnt++;
			if (content[k].type == 'text') textCnt++;
		}

		if (imgCnt || textCnt) {
			contentDesc = textCnt + '段文字，' + imgCnt + '张图片';
		}
		that.setData({
			contentDesc
		});
	}

	static async adminLogin(that, name, pwd) {
		name = typeof name === 'string' ? name.trim() : '';
		if (!name || name.length > 30) {
			wx.showToast({
				title: '请输入正确的管理员账号',
				icon: 'none'
			});
			return false;
		}
		if (typeof pwd !== 'string' || !pwd) {
			wx.showToast({ title: '请输入登录密码', icon: 'none' });
			return false;
		}

		let params = {
			name,
			pwd
		};
		let opt = {
			title: '登录中'
		};

		try {
			const res = await cloudHelper.callCloudSumbit('admin/login', params, opt);
			if (!res || !res.data || !res.data.name || typeof res.data.token !== 'string' || !res.data.token) {
				wx.showToast({ title: '登录未完成，请重新登录', icon: 'none' });
				return false;
			}
			cacheHelper.set(constants.CACHE_ADMIN, res.data, constants.ADMIN_TOKEN_EXPIRE);
			wx.reLaunch({ url: pageHelper.fmtURLByPID('/pages/admin/index/home/admin_home') });
			return true;
		} catch (e) {
			return false;
		}

	}


	/**
	 * 微信登录后台：只允许已授权超级管理员/管理员/客服的用户进入
	 */
	static async wechatLogin(that) {
		try {
			const res = await cloudHelper.callCloudSumbit('admin/wechat_login', {}, { title: '微信登录中', hint: false });
			if (!AdminBiz.applySession(res && res.data)) {
				wx.showToast({ title: '微信登录未完成，请重试', icon: 'none' });
				return false;
			}
			return true;
		} catch (e) {
			wx.showToast({ title: (e && (e.msg || e.message)) || '微信登录失败，请稍后重试', icon: 'none', duration: 3000 });
			return false;
		}
	}

	/**
	 * 落库后台会话并直接进工作台。
	 * 微信登录和客服邀请码兑换都返回同样的结构，走同一条落地路径，
	 * 避免两处各写一遍缓存与跳转、其中一处漏改。
	 */
	static applySession(data) {
		if (!data || !data.name || typeof data.token !== 'string' || !data.token) return false;
		cacheHelper.set(constants.CACHE_ADMIN, data, constants.ADMIN_TOKEN_EXPIRE);
		wx.reLaunch({ url: pageHelper.fmtURLByPID('/pages/admin/index/home/admin_home') });
		return true;
	}

	/**
	 * 清空管理员登录
	 */
	static clearAdminToken() {
		cacheHelper.remove(constants.CACHE_ADMIN);
	}

	/**
	 * 获取管理员信息
	 */
	static getAdminToken() {
		return cacheHelper.get(constants.CACHE_ADMIN);
	}

	/**
	 * 获取管理员电话
	 */
	static getAdminName() {
		let admin = cacheHelper.get(constants.CACHE_ADMIN);
		if (!admin) return '';
		return admin.name;
	}

	/**
	 * 是否初始管理员（安装时创建的初始号，唯一能调整超管的人）
	 */
	static isRootAdmin() {
		return this.getAdminRole() === 'root';
	}

	/**
	 * 是否超级管理员（含初始管理员）
	 */
	static isSuperAdmin() {
		return ['root', 'super'].includes(this.getAdminRole());
	}

	/**
	 * 当前后台角色：root / super / admin / service / ''
	 */
	static getAdminRole() {
		let admin = cacheHelper.get(constants.CACHE_ADMIN);
		if (!admin) return '';
		if (admin.root === true) return 'root';
		// 兼容升级前的会话缓存：账号密码登录的平台超管就是初始管理员。
		if (admin.root === undefined && admin.type == 1 && admin.wechat !== true && admin.platform === true) return 'root';
		if (admin.role === 'super' || admin.role === 'admin' || admin.role === 'service') return admin.role;
		return admin.type == 1 ? 'super' : 'admin';
	}

	static getAdminRoleLabel() {
		return ({ root: '初始管理员', super: '超级管理员', admin: '管理员', service: '客服' })[this.getAdminRole()] || '';
	}

	/** 客服：不能授权角色、不能审核用户、不能删除订单 */
	static isServiceAdmin() {
		return this.getAdminRole() === 'service';
	}

	/** 初始管理员与超级管理员可以授予/取消管理员权限 */
	static canGrantAdmin() {
		return ['root', 'super'].includes(this.getAdminRole());
	}

	/** 初始管理员、超级管理员与管理员可以授予/取消客服权限 */
	static canGrantService() {
		return ['root', 'super', 'admin'].includes(this.getAdminRole());
	}

	/**
	 * 能否调整「当前角色为 role」的账号。与后端 Roles.canManage 完全一致：
	 * 只有初始管理员能管超管，超管之间互不可改，管理员只能管客服。
	 */
	static canManageRole(role) {
		const me = this.getAdminRole();
		if (me === 'root') return true;
		if (me === 'super') return !['root', 'super'].includes(role);
		if (me !== 'admin') return false;
		return !['root', 'super', 'admin'].includes(role);
	}

	/** 能否把账号设成 role（空串表示取消后台权限）。 */
	static canGrantRole(role) {
		const me = this.getAdminRole();
		if (me === 'root') return true;
		if (me === 'super') return !role || ['admin', 'service'].includes(role);
		if (me !== 'admin') return false;
		return !role || role === 'service';
	}

	//  登录状态判定
	static isAdmin(that, isSuper = false) {
		wx.setNavigationBarColor({ //顶部
			backgroundColor: '#f3f5f9',
			frontColor: '#000000',
		});

		if (setting.IS_SUB) wx.hideHomeButton();

		let admin = cacheHelper.get(constants.CACHE_ADMIN);
		if (!admin) {
			Dialog.showModal({
				title: '',
				content: '登录已过期，请重新登录',
				showCancel: false,
				confirmText: '确定',
				success: res => {
					wx.reLaunch({
						url: pageHelper.fmtURLByPID('/pages/admin/index/login/admin_login'),
					});
					return false;
				}
			}, that);
			return false;

		}

		if (isSuper && admin.type != 1) {
			Dialog.showModal({
				title: '',
				content: '此功能需要超级管理员操作',
				showCancel: false,
				confirmText: '确定',
				success: res => {
					wx.reLaunch({
						url: pageHelper.fmtURLByPID('/pages/admin/index/home/admin_home'),
					});
					return false;
				}
			}, that);
			return false;
		}

		that.setData({
			isAdmin: true,
			isSuperAdmin: this.isSuperAdmin(),
			isRootAdmin: this.isRootAdmin(),
			isServiceAdmin: this.isServiceAdmin(),
			canGrantAdmin: this.canGrantAdmin(),
			canGrantService: this.canGrantService(),
			adminRoleLabel: this.getAdminRoleLabel(),
			isSchoolAdmin: this.isSchoolAdmin(),
			admin
		});
		return true;
	}
	static isSchoolAdmin() {
  const admin = this.getAdminToken();
		return !!(admin && admin.token);
 }

}

AdminBiz.CHECK_FORM_MGR_ADD = {
	type: 'formType|must|int|default=0|name=类型',
	name: 'formName|must|string|min:5|max:30|name=账号',
	desc: 'formDesc|must|string|max:30|name=姓名',
	phone: 'formPhone|string|len:11|name=手机',
	password: 'formPassword|must|string|name=密码',
};

AdminBiz.CHECK_FORM_MGR_EDIT = {
	type: 'formType|must|int|default=0|name=类型',
	name: 'formName|must|string|min:5|max:30|name=账号',
	desc: 'formDesc|must|string|max:30|name=姓名',
	phone: 'formPhone|string|len:11|name=手机',
	password: 'formPassword|string|name=新密码',
};

AdminBiz.CHECK_FORM_MGR_PWD = {
	oldPassword: 'formOldPassword|must|string|name=旧密码',
	password: 'formPassword|must|string|name=新密码',
	password2: 'formPassword2|must|string|name=新密码再次填写',
};


module.exports = AdminBiz;
