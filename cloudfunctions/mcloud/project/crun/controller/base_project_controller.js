/**
 * Notes: 本业务基本控制器
 * Date: 2021-03-15 19:20:00 
 * Ver : CCMiniCloud Framework 2.0.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 */

const BaseController = require('../../../framework/platform/controller/base_controller.js');
const BaseProjectService = require('../service/base_project_service.js');

class BaseProjectController extends BaseController {

	// TODO
	async initSetup() {
		let service = new BaseProjectService();
		await service.initSetup();
  const publicRoutes = ['passport/login','passport/wechat_identity_login','passport/wechat_login','passport/register','passport/phone','passport/my_detail','passport/edit_base','home/setup_get','home/list','news/list','news/view','news/featured','mail/view','mail/list','fav/order_stats','operations/config','check/img'];
  // 在线客服是「遇到问题的人」的兜底通道：只要求微信登录，不要求补全学生资料或通过审核，
  // 因此绕过 mail_service._user，由 customer_service_service 自行做停用校验。
  const accountRoutes = ['passport/wechat_profile', 'passport/verify_profile_phone', 'passport/logout', 'passport/cancel', 'passport/staff_invite_redeem',
   'customer_service/chat', 'customer_service/send', 'customer_service/badge',
   // 积分账户由 point_service 校验，是否能接单与兑换无关。
   'point/my', 'point/items', 'point/redeem', 'point/vouchers', 'point/use'];
  if(this._route !== 'tenant/catalog' && !publicRoutes.includes(this._route) && !accountRoutes.includes(this._route)) await new (require('../service/mail_service.js'))()._user(this._userId);
	}
}

module.exports = BaseProjectController;
