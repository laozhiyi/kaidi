/**
 * Notes: 云函数业务主逻辑
 * Ver : CCMiniCloud Framework 2.8.1 ALL RIGHTS RESERVED BY cclinUX0730 (wechat)
 * Date: 2020-09-05 04:00:00 
 */
const util = require('../utils/util.js');
const cloudBase = require('../cloud/cloud_base.js');
const timeUtil = require('../utils/time_util.js');
const appUtil = require('./app_util.js');
const appCode = require('./app_code.js');
const appOther = require('./app_other.js');
const config = require('../../config/config.js');
global.PID = 'unknown';

const closedCampusRoutes = new Set([
 'mail/view','mail/list','mail/pickup','mail/deliver','mail/update_proof','mail/correct_pickup',
 'mail/overdue_reason','mail/request_delivery_location','mail/remind','mail/finish',
 'mail/exception','mail/resolve_exception','mail/cancel','mail/buy_receipt','mail/confirm_goods_payment',
 'mail/payment_status','mail/earnings_confirm_package','mail/earnings_reissue',
 'feedback/insert','feedback/my_list','feedback/my_detail','operations/config','operations/recover'
]);

async function app(event, context) { 

	// 非标业务处理
	let {
		eventX,
		isOther
	} = appOther.handlerOther(event);
	event = eventX;

	// 取得openid
	const cloud = cloudBase.getCloud();
	const wxContext = cloud.getWXContext();
	let r = '';
	let PID = '';
	try {

		if (!util.isDefined(event.route)) {
			showEvent(event);
			console.error('Route Not Defined');
			return appUtil.handlerSvrErr();
		}

		r = event.route.toLowerCase();
		if (!r.includes('/')) {
			showEvent(event);
			console.error('Route Format error[' + r + ']');
			return appUtil.handlerSvrErr();
		}

		PID = typeof event.PID === 'string' ? event.PID.trim() : '';
		if (PID !== 'crun') return appUtil.handlerSvrErr();
		if (!PID) {
			showEvent(event);
			console.error('PID Is NULL]');
			return appUtil.handlerSvrErr();
		}
		global.PID = PID;

		// 路由不存在
		const routes = require('project/' + PID + '/public/route.js');
		if (!util.isDefined(routes[r])) {
			showEvent(event);
			console.error('Route [' + r + '] Is Not Exist');
			return appUtil.handlerSvrErr();
		}

		let routesArr = routes[r].split('@');

		let controllerName = routesArr[0];
		let actionName = routesArr[1];

		// 事前处理
		if (actionName.includes('#')) {
			let actionNameArr = actionName.split('#');
			actionName = actionNameArr[0];
			if (actionNameArr[1] && config.IS_DEMO) {
				console.log('### APP Before = ' + actionNameArr[1]);
				return beforeApp(actionNameArr[1]);
			}
		}

		console.log('');
		console.log('');
		let time = timeUtil.time('Y-M-D h:m:s');
		let timeTicks = timeUtil.time();
		let openId = wxContext.OPENID;

		console.log('▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤▤');
		console.log('request metadata', {route:r});

		// Production identity always comes from trusted WX context, never a debug token.

		if (!openId && r != 'job/timer') {
			console.error('OPENID is unfined');
			return appUtil.handlerSvrErr();
		}

  await new (require('../../project/crun/service/base_project_service.js'))().initSetup();
  const tenant = require('../tenancy/tenant_context.js');
  const TenantService = require('../../project/crun/service/tenant_service.js');
  const globalAccount = r === 'passport/logout' || r === 'passport/cancel';
  const adminRoute = r.startsWith('admin/');
  const scope = r === 'tenant/catalog' || globalAccount ? null : await new TenantService().resolve(event.scope, {allowDisabled:adminRoute || closedCampusRoutes.has(r)});
  if (!adminRoute && scope?.school?.enabled === false) throw new (require('./app_error.js'))('学校已停用，请重新选择');
		// 引入逻辑controller 
		controllerName = controllerName.toLowerCase().trim();
		const ControllerClass = require('project/'+PID +'/controller/' + controllerName + '.js');
		const controller = new ControllerClass(r, PID + '^^^' + openId, event);
 
		// 调用方法    
  const execute = () => require('../../project/crun/service/account_service.js').runRequest(r, PID + '^^^' + openId, event.token, async userId => {
   controller._userId = userId;
   await controller['initSetup'](); return controller[actionName]();
  });
		let result = await (scope ? tenant.run(scope, execute) : globalAccount ? tenant.system(execute) : execute());

		// 返回值处理
		if (isOther) {
			// 非标处理
			return result;
		} else {
			if (!result)
				result = appUtil.handlerSucc(r); // 无数据返回
			else
				result = appUtil.handlerData(result, r); // 有数据返回
		}


		console.log('------');
		time = timeUtil.time('Y-M-D h:m:s');
		timeTicks = timeUtil.time() - timeTicks;
		console.log('request metadata', {route:r});
		console.log('▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦');
		console.log('');
		console.log('');

		return result;


	} catch (ex) {
		const log = cloud.logger();

		console.log('------');
		time = timeUtil.time('Y-M-D h:m:s');
		console.error(`【${time}】【Return Base↗↗↗】\n【↗Route = ${r}】\Exception MSG = ${ex.message}, CODE=${ex.code}`);

		// 系统级错误定位调试
		if (config.TEST_MODE && ex.name != 'AppError') throw ex;

		console.log('▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦▦');
		console.log('');
		console.log('');

		if (ex.name == 'AppError') {
			log.warn({
				route: r,
				errCode: ex.code,
				errMsg: ex.message
			});
			// 自定义error处理
			return appUtil.handlerAppErr(ex.message, ex.code);
		} else {
			//console.log(ex); 
			log.error({
				route: r,
				errCode: ex.code,
				errMsg: ex.message,
				errStack: ex.stack
			});


			// 系统error
			return { ...appUtil.handlerSvrErr(), ...(ex.retryable === true ? { retryable: true } : {}) };
		}
	}
}

// 事前处理
function beforeApp(method) {
	switch (method) {
		case 'demo': {
			return appUtil.handlerAppErr('本系统仅为用户体验演示，后台提交的操作均不生效！如有需要请联系作者微信cclinux0730', appCode.LOGIC);
		}
	}
	console.error('事前处理, Method Not Find = ' + method);
}

// 展示当前输入数据
function showEvent(event) {
	console.log('invalid request');
}

module.exports = {
	app
}
