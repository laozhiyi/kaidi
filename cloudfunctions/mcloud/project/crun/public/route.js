/**
 * Notes: 路由配置文件
  * Ver : CCMiniCloud Framework 2.0.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 * User: CC
 * Date: 2020-10-14 07:00:00
 */

module.exports = {
 'settlement/accept':'settlement_controller@accept',
 'settlement/status':'settlement_controller@status',
 'settlement/open':'settlement_controller@open',
 'settlement/change':'settlement_controller@change',
 'mail/payment_prepare':'mail_controller@preparePayment',
 'mail/payment_status':'mail_controller@paymentStatus',
 'mail/earnings_authorization_prepare':'mail_controller@prepareEarningsAuthorization',
 'mail/earnings_authorization_confirm':'mail_controller@confirmEarningsAuthorization',
 'mail/earnings_confirm_package':'mail_controller@earningsConfirmPackage',
 'mail/earnings_reissue':'mail_controller@reissueEarnings',
 'tenant/catalog': 'tenant_controller@catalog',
 'admin/tenant_directory': 'admin/admin_tenant_controller@directory',
 'admin/tenant_campus_detail': 'admin/admin_tenant_controller@campusDetail',
 'admin/tenant_account_detail': 'admin/admin_tenant_controller@accountDetail',
 'admin/tenant_school_save': 'admin/admin_tenant_controller@saveSchool',
 'admin/tenant_campus_save': 'admin/admin_tenant_controller@saveCampus',
 'admin/tenant_grant': 'admin/admin_tenant_controller@grantAdmin',
'admin/operations_hold':'admin/admin_operations_controller@hold',
'admin/operations_overdue_penalty':'admin/admin_operations_controller@overduePenalty',
"mail/deliver":"mail_controller@deliverMail",
"mail/overdue_reason":"mail_controller@explainOverdue",
"mail/correct_pickup":"mail_controller@correctPickup",
"mail/update_proof":"mail_controller@updateDeliveryProof",
"mail/request_delivery_location":"mail_controller@requestDeliveryLocation",
"mail/remind":"mail_controller@remindReceipt",
"mail/buy_receipt":"mail_controller@buyReceipt",
"mail/confirm_goods_payment":"mail_controller@confirmGoodsPayment",
"mail/price_propose":"mail_controller@proposePrice",
"mail/price_respond":"mail_controller@respondPrice",
"mail/price_pay_prepare":"mail_controller@prepareSupplementPayment",
"mail/price_pay_status":"mail_controller@supplementPaymentStatus",
"mail/release":"mail_controller@releaseMail",
"mail/modify":"mail_controller@modifyMail",
"mail/modify_respond":"mail_controller@respondModify",
"mail/exception":"mail_controller@exceptionMail",
"mail/resolve_exception":"mail_controller@resolveException",
"operations/config":"operations_controller@getConfig",
"operations/feed":"operations_controller@feed",
"operations/notifications":"operations_controller@notifications",
"operations/summary":"operations_controller@notificationSummary",
"operations/read":"operations_controller@markRead",
"operations/read_all":"operations_controller@markAllRead",
"operations/subscribe":"operations_controller@subscribe",
"operations/recover":"operations_controller@recover",
"admin/operations_recover":"admin/admin_operations_controller@recover",
"admin/operations_config":"admin/admin_operations_controller@getConfig",
"admin/operations_config_save":"admin/admin_operations_controller@saveConfig",
"admin/operations_orders":"admin/admin_operations_controller@orders",
"admin/operations_order":"admin/admin_operations_controller@orderDetail",
	"admin/operations_delete_order":"admin/admin_operations_controller@deleteOrder",
"admin/operations_resolve":"admin/admin_operations_controller@resolve",
"admin/operations_overview":"admin/admin_operations_controller@overview",
"admin/operations_maintain":"admin/admin_operations_controller@maintain",
"admin/feedback_detail":"admin/admin_feedback_controller@getAdminFeedbackDetail",
	'home/setup_get': 'home_controller@getSetup',

	'passport/login': 'passport_controller@login',
 'passport/logout': 'passport_controller@logout',
 'passport/cancel': 'passport_controller@cancelAccount',
 'passport/wechat_identity_login': 'passport_controller@wechatIdentityLogin',
 'passport/wechat_profile': 'passport_controller@saveWechatProfile',
 'passport/wechat_login': 'passport_controller@wechatLogin',
 'passport/verify_profile_phone': 'passport_controller@verifyProfilePhone',
	'passport/phone': 'passport_controller@getPhone',
	'passport/my_detail': 'passport_controller@getMyDetail',
	'passport/register': 'passport_controller@register',
	'passport/edit_base': 'passport_controller@editBase',
	'passport/staff_invite_redeem': 'passport_controller@redeemStaffInvite',
	'check/img': 'check_controller@checkImg',

	// 收藏
	'fav/update': 'fav_controller@updateFav',
	'fav/del': 'fav_controller@delFav',
	'fav/is_fav': 'fav_controller@isFav',
	'fav/my_list': 'fav_controller@getMyFavList',
	'fav/order_stats': 'fav_controller@orderStats',

	'admin/home': 'admin/admin_home_controller@adminHome',
	'admin/clear_vouch': 'admin/admin_home_controller@clearVouchData',

	'admin/login': 'admin/admin_mgr_controller@adminLogin',
	'admin/wechat_login': 'admin/admin_mgr_controller@wechatLogin',
	'admin/mgr_list': 'admin/admin_mgr_controller@getMgrList',
	'admin/mgr_insert': 'admin/admin_mgr_controller@insertMgr#demo',
	'admin/mgr_del': 'admin/admin_mgr_controller@delMgr#demo',
	'admin/mgr_detail': 'admin/admin_mgr_controller@getMgrDetail',
	'admin/mgr_edit': 'admin/admin_mgr_controller@editMgr#demo',
	'admin/mgr_status': 'admin/admin_mgr_controller@statusMgr#demo',
	'admin/mgr_pwd': 'admin/admin_mgr_controller@pwdMgr#demo',
	'admin/log_list': 'admin/admin_mgr_controller@getLogList',
	'admin/log_clear': 'admin/admin_mgr_controller@clearLog#demo',

	'admin/setup_set': 'admin/admin_setup_controller@setSetup#demo',
	'admin/setup_set_content': 'admin/admin_setup_controller@setContentSetup#demo',
	'admin/setup_qr': 'admin/admin_setup_controller@genMiniQr',

	// 用户
	'admin/user_list': 'admin/admin_user_controller@getUserList',
	'admin/user_detail': 'admin/admin_user_controller@getUserDetail',
	'admin/user_del': 'admin/admin_user_controller@delUser#demo',
	'admin/user_status': 'admin/admin_user_controller@statusUser#demo',
	'admin/user_role': 'admin/admin_user_controller@userRole#demo',
	'admin/user_leave': 'admin/admin_user_controller@userLeave#demo',
	'admin/user_point_grant': 'admin/admin_user_controller@pointGrant#demo',

	'admin/user_data_get': 'admin/admin_user_controller@userDataGet',
	'admin/user_data_export': 'admin/admin_user_controller@userDataExport',
	'admin/user_data_del': 'admin/admin_user_controller@userDataDel',


	// 内容  
	'home/list': 'home_controller@getHomeList',
	'news/list': 'news_controller@getNewsList',
	'news/view': 'news_controller@viewNews',
	'news/featured': 'news_controller@featured',

	'admin/news_list': 'admin/admin_news_controller@getAdminNewsList',
	'admin/news_insert': 'admin/admin_news_controller@insertNews#demo',
	'admin/news_detail': 'admin/admin_news_controller@getNewsDetail',
	'admin/news_edit': 'admin/admin_news_controller@editNews#demo',
	'admin/news_update_forms': 'admin/admin_news_controller@updateNewsForms#demo',
	'admin/news_update_pic': 'admin/admin_news_controller@updateNewsPic#demo',
	'admin/news_update_content': 'admin/admin_news_controller@updateNewsContent#demo',
	'admin/news_del': 'admin/admin_news_controller@delNews#demo',
	'admin/news_sort': 'admin/admin_news_controller@sortNews#demo',
	'admin/news_status': 'admin/admin_news_controller@statusNews#demo',



	// 快递代取
	'mail/list': 'mail_controller@getMailList',
	'mail/insert': 'mail_controller@insertMail',
	'mail/edit': 'mail_controller@editMail',
	'mail/status': 'mail_controller@statusMail',
	'mail/update_forms': 'mail_controller@updateMailForms',
	'mail/del': 'mail_controller@delMail',
	'mail/view': 'mail_controller@viewMail',
	'mail/accept': 'mail_controller@acceptMail',
	'mail/pickup': 'mail_controller@pickupMail',
	'mail/cancel': 'mail_controller@cancelMail',
	'mail/finish': 'mail_controller@finishMail',
	'mail/detail': 'mail_controller@getMailDetail',

	'admin/mail_detail': 'admin/admin_mail_controller@getAdminMailDetail',
	'admin/mail_data_get': 'admin/admin_mail_controller@mailDataGet',
	'admin/mail_data_export': 'admin/admin_mail_controller@mailDataExport',
	'admin/mail_data_del': 'admin/admin_mail_controller@mailDataDel',

	// ========== 支付模块 ==========
	'pay/query': 'pay_controller@queryPay',

	// ========== 在线客服（全校共享客服池） ==========
	'customer_service/chat': 'customer_service_controller@getChat',
	'customer_service/send': 'customer_service_controller@sendMessage',
	'customer_service/badge': 'customer_service_controller@badge',

	// ========== 后台在线客服 ==========
	'admin/customer_service_sessions': 'admin/admin_customer_service_controller@sessions',
	'admin/customer_service_chat': 'admin/admin_customer_service_controller@chat',
	'admin/customer_service_reply': 'admin/admin_customer_service_controller@reply#demo',
	'admin/customer_service_badge': 'admin/admin_customer_service_controller@badge',
	'admin/customer_service_invite': 'admin/admin_customer_service_controller@inviteCreate#demo',

	// ========== 订单评价 ==========
	'review/insert': 'review_controller@insert',
	'review/my_list': 'review_controller@myList',
	'review/context': 'review_controller@context',
	'reputation/summary': 'reputation_controller@summary',
	'reputation/records': 'reputation_controller@records',

	// ========== 反馈投诉 ==========
	'feedback/insert': 'feedback_controller@insertFeedback',
	'feedback/my_list': 'feedback_controller@getMyFeedbackList',
	'feedback/my_detail': 'feedback_controller@getMyFeedbackDetail',

	// ========== 邀请好友 ==========
	'invite/my_code': 'invite_controller@getMyInviteCode',
	'invite/my_info': 'invite_controller@getMyInviteInfo',
	'invite/my_qrcode': 'invite_controller@getMyInviteQr',
	'invite/my_list': 'invite_controller@getMyInviteList',
	'invite/my_stat': 'invite_controller@getMyInviteStat',
	'invite/accept': 'invite_controller@acceptInvite',

	// ========== 积分 ==========
	'point/my': 'point_controller@my',
	'point/items': 'point_controller@items',
	'point/redeem': 'point_controller@redeem',
	'point/vouchers': 'point_controller@vouchers',
	'point/use': 'point_controller@use',

	// ========== 后台反馈管理 ==========
	'admin/feedback_list': 'admin/admin_feedback_controller@getAdminFeedbackList',
	'admin/feedback_reply': 'admin/admin_feedback_controller@replyFeedback#demo',
	'admin/feedback_status': 'admin/admin_feedback_controller@statusFeedback#demo',
	'admin/feedback_del': 'admin/admin_feedback_controller@delFeedback#demo',

}
