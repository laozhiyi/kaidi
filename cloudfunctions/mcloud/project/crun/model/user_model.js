/**
 * Notes: 用户实体
 * Ver : CCMiniCloud Framework 2.0.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 * Date: 2020-10-14 19:20:00 
 */


const BaseProjectModel = require('./base_project_model.js');
class UserModel extends BaseProjectModel { }

// 集合名
UserModel.CL = BaseProjectModel.C('user');

UserModel.DB_STRUCTURE = {
	_pid: 'string|true',
	USER_ID: 'string|true',

	USER_MINI_OPENID: 'string|true|comment=小程序openid',
	USER_STATUS: 'int|true|default=1|comment=状态 0=待审核,1=正常,8=审核未过,9=禁用',
	USER_REVIEW_REQUIRED: 'bool|false|default=false|comment=停用复审需人工处理',
	USER_CHECK_REASON: 'string|false|comment=审核未过的理由',
	USER_ROLE: 'string|false|default=|comment=后台角色 super=超级管理员,admin=管理员,service=客服,空=无',
	USER_ROLE_TIME: 'int|false|default=0|comment=角色授权时间',
	USER_ROLE_BY: 'string|false|comment=授权操作人',

	USER_NAME: 'string|false|comment=姓名',
	USER_MOBILE: 'string|false|comment=联系电话',
 USER_MOBILE_VERIFIED: 'bool|false|default=false',
 USER_PROFILE_COMPLETE: 'bool|false|default=false|comment=已完成首次资料补全',
	USER_PIC: 'string|false|comment=头像',
	USER_PAY_PIC: 'string|false|comment=收款码',

	USER_FORMS: 'array|true|default=[]',
	USER_OBJ: 'object|true|default={}',
	USER_AGREEMENTS: 'object|false|default={}',
	USER_AGREEMENT_HISTORY: 'array|false|default=[]',

	USER_LOGIN_CNT: 'int|true|default=0|comment=登陆次数',
	USER_LOGIN_TIME: 'int|false|comment=最近登录时间',


	USER_ADD_TIME: 'int|true',
	USER_ADD_IP: 'string|false',

	USER_EDIT_TIME: 'int|true',
	USER_EDIT_IP: 'string|false',
}

// 字段前缀
UserModel.FIELD_PREFIX = "USER_";

/**
 * 状态 0=待审核,1=正常,2=审核未过,9=禁用
 */
UserModel.STATUS = {
	UNUSE: 0,
	COMM: 1,
	UNCHECK: 8,
	FORBID: 9
};

UserModel.STATUS_DESC = {
	UNUSE: '待审核',
	COMM: '正常',
	UNCHECK: '未通过审核',
	FORBID: '禁用'
};


module.exports = UserModel;
