/**
 * Notes: 云操作类库
 * Ver : CCMiniCloud Framework 2.3.1 ALL RIGHTS RESERVED BY cclinux0730 (wechat)
 * Date: 2020-11-14 07:48:00 
 */

const Dialog = require('./dialog_helper.js');
const helper = require('./helper.js');
const dataHelper = require('./data_helper.js');
const cacheHelper = require('./cache_helper.js');
const constants = require('../comm/constants.js');
const contentCheckHelper = require('../helper/content_check_helper.js');
const pageHelper = require('../helper/page_helper.js');
const timeHelper = require('../helper/time_helper.js');
const setting = require('../setting/setting.js');
const Tenant = require('../projects/crun/biz/tenant_biz.js');

const CODE = {
	SUCC: 200,
	SVR: 500, //服务器错误  
	LOGIC: 1600, //逻辑错误 
	DATA: 1301, // 数据校验错误 
	HEADER: 1302, // header 校验错误  

	ADMIN_ERROR: 2401, //管理员错误
	WORK_ERROR: 2501 //陪练员错误
};

const readRequests = new Map();
let readEpoch = 0;
let sessionEpoch = 0;
const sessionListeners = new Set();
const loggedOutKey = constants.CACHE_LOGGED_OUT || 'CACHE_LOGGED_OUT';
function invalidateSessionRequests(reason) {
 sessionEpoch++; invalidateReadRequests();
 for (const listener of sessionListeners) { try { listener(reason); } catch (_) {} }
}
const staleSession = () => Object.assign(new Error('登录状态已更新，已忽略旧请求'), { code: 2301, staleSession: true });
let loadingCount = 0, barLoadingCount = 0;
function isReadRoute(route) {
	return /(?:\/|_)(list|detail|view|summary|stats|stat|records|context|featured|get|is_fav|my_code|chat)$/.test(route)
		|| ['tenant/catalog', 'admin/tenant_directory', 'passport/login', 'operations/feed', 'operations/config', 'operations/notifications', 'admin/home', 'admin/operations_config', 'admin/operations_order', 'admin/operations_orders', 'admin/operations_overview'].includes(route);
}
function stableKey(value) {
	if (Array.isArray(value)) return '[' + value.map(stableKey).join(',') + ']';
	if (value && typeof value === 'object') return '{' + Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => JSON.stringify(key) + ':' + stableKey(value[key])).join(',') + '}';
	return JSON.stringify(value);
}
function invalidateReadRequests() { readEpoch++; readRequests.clear(); }
Tenant.subscribe(invalidateReadRequests);
function ensureScope({ allowDisabled = false } = {}) {
 return Tenant.ensure(async () => {
  const response = await callCloudOnce({ route: 'tenant/catalog', token: '', PID: pageHelper.getPID(), params: {} }, { hint: false });
  return response.data;
 }, { allowDisabled });
}

function callCloudSumbitAsync(route, params = {}, options) {
	if (!helper.isDefined(options)) options = {
		hint: false
	}
	if (!helper.isDefined(options.hint)) options.hint = false;
	return callCloud(route, params, options)
}

async function callCloudSumbit(route, params = {}, options = { title: '提交中...' }) {
	if (!helper.isDefined(options)) options = {
		title: '提交中..'
	}
	if (!helper.isDefined(options.title)) options.title = '提交中..';
	return await callCloud(route, params, options);
}

async function callCloudData(route, params = {}, options) {
	if (!helper.isDefined(options)) options = {
		title: '加载中..'
	}

	if (!helper.isDefined(options.title)) options.title = '加载中..';
	let result = await callCloud(route, params, options).catch(err => {
		return null;
	});

	if (result && helper.isDefined(result.data)) {
		result = result.data;
		if (Array.isArray(result)) {
			// 数组处理
		} else if (result && typeof result === 'object' && Object.keys(result).length == 0) {
			result = null; //对象处理
		}

	}
	return result;
}

async function callCloud(route, params = {}, options = {}) {
	options = options || {};
	if (typeof route !== 'string' || !route) return Promise.reject(new Error('请求地址无效'));
	const dialogPage = Dialog.currentPage() || null;
 const userRequest = !route.startsWith('admin/') && !route.startsWith('work/') && route !== 'tenant/catalog';
 const globalAccount = route === 'passport/logout' || route === 'passport/cancel';
 const epoch = sessionEpoch;
 const current = () => !userRequest || options.ignoreSessionChange === true || epoch === sessionEpoch;
 params = JSON.parse(JSON.stringify(params));
 const admin = route.startsWith('admin/');
 const scope = route === 'tenant/catalog' || globalAccount ? null : options.scope || (admin ? Tenant.snapshot() : Tenant.publicSnapshot()) || await ensureScope({ allowDisabled: admin });
 let token = '';
 const cache = cacheHelper.get(route.startsWith('admin/') ? constants.CACHE_ADMIN : route.startsWith('work/') ? constants.CACHE_WORK : constants.CACHE_TOKEN);
 if (!current()) throw staleSession();
 if (cache) token = route.startsWith('admin/') || route.startsWith('work/') ? cache.token || '' : wx.getStorageSync(loggedOutKey) === true ? '' : cache.sessionToken || '';
 if (options.authToken !== undefined && route === 'passport/logout') token = options.authToken;
 if (scope && Tenant.key(scope) !== Tenant.key()) throw Object.assign(new Error('校区已切换，请重新操作'), { code: 1600, staleScope: true });
 const scopeGeneration = Tenant.generation();
	const data = { route, token, PID: pageHelper.getPID(), params, ...(scope ? { scope: { schoolId: scope.schoolId, campusId: scope.campusId } } : {}) };
	const key = isReadRoute(route) && options.dedupe !== false ? readEpoch + ':' + stableKey(data) : '';
	let request = key && readRequests.get(key);
	if (!request) {
  const unlock = isReadRoute(route) || route === 'tenant/catalog' || globalAccount ? () => {} : Tenant.lock();
		request = callCloudOnce(data, { ...options, isSessionCurrent: current, dialogPage }).finally(unlock);
		if (key) {
			readRequests.set(key, request);
			const clear = () => { if (readRequests.get(key) === request) readRequests.delete(key); };
			request.then(clear, clear);
		}
	}
	// Callers decorate their DTOs. Sharing a mutable result would corrupt a
	// concurrent page's data even when sharing the network request is safe.
	return request.then(result => {
  if (!current()) throw staleSession();
  if (scope && (scopeGeneration !== Tenant.generation() || Tenant.key(scope) !== Tenant.key())) throw Object.assign(new Error('校区已切换，已忽略旧响应'), { code: 1600, staleScope: true });
  return JSON.parse(JSON.stringify(result));
 });
}

function callCloudOnce(data, options) {
	const showError = notice => Dialog.showModal(notice, options.dialogPage);

	let title = '加载中';
	let hint = true;

	// 标题
	if (helper.isDefined(options) && helper.isDefined(options.title))
		title = options.title;

	if (helper.isDefined(options) && helper.isDefined(options.hint))
		hint = options.hint;

	if (hint) {
		if (title == 'bar') { if (barLoadingCount++ === 0) wx.showNavigationBarLoading(); }
		else { loadingCount++; wx.showLoading({ title, mask: !isReadRoute(data.route) }); }
	}

	return new Promise(function (resolve, reject) {
		let settled = false, timer = null;
		const finish = (error, result) => {
			if (settled) return;
			settled = true;
			if (timer !== null) clearTimeout(timer);
			if (hint) {
				if (title === 'bar') { if (--barLoadingCount === 0) wx.hideNavigationBarLoading(); }
				else if (--loadingCount === 0) wx.hideLoading();
			}
			if (error) reject(error); else resolve(result);
		};
		const timeout = Math.min(60000, Math.max(1000, Number(options.timeoutMs) || 20000));
		if (typeof setTimeout === 'function') timer = setTimeout(() => finish({ msg: '网络响应超时，请检查操作结果后重试', retryable: true, errMsg: 'request timeout' }), timeout);
		const callbacks = {
			name: 'mcloud',
			data,
			success: function (res) {
				if (settled) return;
    if (options.isSessionCurrent && !options.isSessionCurrent()) { finish(staleSession()); return; }
				if (!res || !res.result || typeof res.result.code !== 'number') {
					finish({ msg: '服务响应不完整，请重试', retryable: true }); return;
				}
    if (res.result.code === 2301) {
     wx.setStorageSync(loggedOutKey, true);
     cacheHelper.remove(constants.CACHE_TOKEN);
     invalidateSessionRequests('expired');
     finish(res.result); return;
    }
				if (res.result.code == CODE.LOGIC || res.result.code == CODE.DATA) {
					console.log(res)
					// 逻辑错误&数据校验错误 
					if (hint) {
						showError({
							title: '温馨提示',
							content: res.result.msg,
							showCancel: false
						});
					}

					finish(res.result);
					return;
				} else if (res.result.code == CODE.ADMIN_ERROR) {
					// 后台登录错误
					wx.reLaunch({
						url: pageHelper.fmtURLByPID('/pages/admin/index/login/admin_login'),
					});
					// A login redirect must also release the caller's loading/submission state.
					finish(res.result);
					return;

				} else if (res.result.code == CODE.WORK_ERROR) {
					// 服务者登录错误
					wx.reLaunch({
						url: pageHelper.fmtURLByPID('/pages/work/index/login/work_login'),
					});
					finish(res.result);
					return;
				}
				else if (res.result.code != CODE.SUCC) {
					if (hint) {
						showError({
							title: '温馨提示',
							content: '系统开小差了，请稍后重试',
							showCancel: false
						});
					}
					finish(res.result);
					return;
				}

				if (!isReadRoute(data.route)) invalidateReadRequests();
				finish(null, res.result);
			},
			fail: function (err) {
				if (settled) return;
    if (options.isSessionCurrent && !options.isSessionCurrent()) { finish(staleSession()); return; }
				if (hint) {
					console.log(err)
					if (err && err.errMsg && err.errMsg.includes('-501000') && err.errMsg.includes('Environment not found')) {
						showError({
							title: '',
							content: '未找到云环境ID，请按手册检查前端配置文件setting.js的配置项【CLOUD_ID】或咨询作者微信cclinux0730',
							showCancel: false
						});

					} else if (err && err.errMsg && err.errMsg.includes('-501000') && err.errMsg.includes('FunctionName')) {
						showError({
							title: '',
							content: '云函数未创建或者未上传，请参考手册或咨询作者微信cclinux0730',
							showCancel: false
						});

					} else if (err && err.errMsg && err.errMsg.includes('-501000') && err.errMsg.includes('performed in the current function state')) {
						showError({
							title: '',
							content: '云函数正在上传中或者上传有误，请稍候',
							showCancel: false
						});
					} else
						showError({
							title: '',
							content: '网络故障，请稍后重试',
							showCancel: false
						});
				}
				const failure = err && err.result || {
					msg: '网络连接异常，请稍后重试',
					errCode: err && err.errCode,
					errMsg: err && err.errMsg
				};
				if (!failure.code && /timeout|timed out|network|socket|econn|time.limit|temporarily|service.unavailable|超时|网络/i.test(String(err && (err.errMsg || err.message) || ''))) failure.retryable = true;
				finish(failure);
				return;
			},
			complete: function () {}
		};
		try { wx.cloud.callFunction(callbacks); }
		catch (error) { callbacks.fail(error); }
	});
}

async function dataList(that, listName, route, params, options, isReverse = false) {
	options = options || {};
	params = { ...params };
	const old = that.data[listName], page = Number(params.page) || 1;
	if (page > 1 && (!old || old.hasMore === false || old.hasMore === undefined && page > old.count)) return { applied: false };
	const states = that._cloudListStates || (that._cloudListStates = {});
	const state = states[listName] || (states[listName] = { version: 0 });
	const version = ++state.version;
	const current = () => version === state.version && !that._detached && that._pageVisible !== false && (!options.isCurrent || options.isCurrent());
	if (!helper.isDefined(params.isTotal)) params.isTotal = route === 'mail/list' ? page === 1 && !options.silent : true;
	params.oldTotal = old && old.total || 0;
	if (page > 1 && old.nextCursor) params.cursor = old.nextCursor;
	try {
		const res = await callCloud(route, params, options);
		if (!current()) return { applied: false };
		const next = res && res.data;
		if (!next || !Array.isArray(next.list) || Number(next.page) !== page) throw new Error('列表响应不完整，请重试');
		const previous = that.data[listName];
		if (page > 1 && (!previous || page !== previous.page + 1)) return { applied: false };
		const rows = page === 1 ? next.list : isReverse ? next.list.concat(previous.list) : previous.list.concat(next.list);
		const ids = new Set();
		next.list = rows.filter(row => { if (!row._id) return true; if (ids.has(row._id)) return false; ids.add(row._id); return true; });
		next.error = false;
		that.setData({ [listName]: next });
		return { applied: true, ok: true };
	} catch (error) {
		if (!current()) return { applied: false };
		const previous = that.data[listName];
		that.setData({ [listName]: { ...(previous || { page: 1, size: params.size || 20, list: [], total: 0, count: 0 }),
			error: true, errorMessage: error.msg || error.message || '加载失败，请重试' } });
		return { applied: true, ok: false, error };
	}
}

async function getTempFileURLOne(fileID) {
	if (!fileID) return '';

	let result = await wx.cloud.getTempFileURL({
		fileList: [fileID],
	})
	if (result && result.fileList && result.fileList[0] && result.fileList[0].tempFileURL)
		return result.fileList[0].tempFileURL;
	return '';
}

async function transTempPics(imgList, dir, id, prefix = '') {
	if (setting.IS_DEMO) return imgList;

	if (prefix && !prefix.endsWith('_')) prefix += '_';
	if (!id) id = timeHelper.time('YMD');

	const failedIdx = []; // 记录上传失败的索引
	for (let i = 0; i < imgList.length; i++) {

		let filePath = imgList[i];
		if (!filePath) {
			failedIdx.push(i);
			continue;
		}
		if (typeof filePath === 'string' && filePath.startsWith('cloud://')) continue;

		let ext = (filePath.match(/\.[^.]+?$/) || ['.jpg'])[0];

		// 是否为临时文件
		if (filePath.includes('tmp') || filePath.includes('temp') || filePath.includes('wxfile')) {

			let rd = prefix + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
			let cloudPath = id ? dir + id + '/' + rd + ext : dir + rd + ext;

			const account = dir === 'user/' ? cacheHelper.get(constants.CACHE_TOKEN) : null;
			if (account && account.id && /^[a-f0-9]{32}$/.test(account.mediaGeneration || ''))
				cloudPath = 'private/' + account.id.split('^^^').pop() + '/' + account.mediaGeneration + '/profile/' + rd + ext;
			else if (pageHelper.getPID())
				cloudPath = pageHelper.getPID() + '/' + cloudPath;


			try {
				let res = await wx.cloud.uploadFile({
					cloudPath,
					filePath: filePath, // 文件路径
				});
				imgList[i] = res.fileID;
			} catch (error) {
				// Keep the original path so a retry cannot silently lose this image.
				console.error('[transTempPics] 图片上传失败:', error, 'path=', filePath);
				failedIdx.push(i);
			}
		}
	}

	if (failedIdx.length > 0) {
		// 抛出错误让调用方感知并提示用户
		throw new Error(`有 ${failedIdx.length} 张图片上传失败，请检查网络后重试`);
	}

	return imgList;
}

async function transRichEditorTempPics(content, dir, id, route) {

	let imgList = [];
	for (let k = 0; k < content.length; k++) {
		if (content[k].type == 'img') {
			imgList.push(content[k].val);
		}
	}

	// 图片上传到云空间
	imgList = await transTempPics(imgList, dir, id, 'rich');

	// 更新图片地址
	let imgIdx = 0;
	for (let k = 0; k < content.length; k++) {
		if (content[k].type == 'img') {
			content[k].val = imgList[imgIdx];
			imgIdx++;
		}
	}

	// 更新本记录的图片信息
	let params = {
		id,
		content
	}

	try {
		await callCloudSumbit(route, params);
		return content;
	} catch (e) {
		console.error(e);
		throw e;
	}
}

async function transCoverTempPics(imgList, dir, id, route) {
	// 图片上传到云空间
	imgList = await transTempPics(imgList, dir, id, 'cover');

	// 更新本记录的图片信息
	let params = {
		id,
		imgList: imgList
	}

	try {
		let res = await callCloudSumbit(route, params);
		return res.data.urls;
	} catch (err) {
		console.error(err);
		throw err;
	}
}

async function transFormsTempPics(forms, dir, id, route) {
	wx.showLoading({
		title: '提交中...',
		mask: true
	});

	let hasImageForms = [];
	try {
		for (let k = 0; k < forms.length; k++) {
			if (forms[k].type == 'image') {
				forms[k].val = await transTempPics(forms[k].val, dir, id, 'image');
				hasImageForms.push(forms[k]);
			}
			else if (forms[k].type == 'content') {
				let contentVal = forms[k].val;
				for (let j in contentVal) {
					if (contentVal[j].type == 'img') {
						let ret = await transTempPics([contentVal[j].val], dir, id, 'content');
						if (ret && ret.length > 0) {
							contentVal[j].val = ret[0];
						} else {
							// 上传失败：剔除该图
							contentVal[j].val = '';
						}
					}
				}
				// 过滤掉 val 为空的项
				contentVal = contentVal.filter(item => item.val);
				forms[k].val = contentVal;
				hasImageForms.push(forms[k]);
			}
		}

		if (hasImageForms.length == 0) return;

		let params = {
			id,
			hasImageForms
		}

		if (route) await callCloudSumbit(route, params);
	} catch (err) {
		console.error('[transFormsTempPics] 图片处理失败:', err);
		// 重新抛出，让调用方感知
		throw err;
	} finally {
		wx.hideLoading();
	}
}

async function transTempPicOne(img, dir, id, isCheck = true) {

	if (isCheck) {
		wx.showLoading({
			title: '图片校验中',
			mask: true
		});
		let check = await contentCheckHelper.imgCheck(img);
		wx.hideLoading();
		// imgCheck 只在明确命中风险时返回 false；null 表示校验服务不可用，
		// 不能把它当成违规拦下来，否则服务没开通的账号一张图都传不上去。
		if (check === false) {
			return pageHelper.showModal('图片未通过内容安全校验，请更换后再上传', '温馨提示');
		}
	}

	let imgList = [img];
	imgList = await transTempPics(imgList, dir, id);

	if (imgList.length == 0)
		return '';
	else {
		return imgList[0];
	}


}

module.exports = {
 invalidateSessionRequests,
 getSessionEpoch() { return sessionEpoch; },
 onSessionChange(listener) { sessionListeners.add(listener); return () => sessionListeners.delete(listener); },
 ensureScope,
 scopeSnapshot: Tenant.snapshot,
 scopeKey: Tenant.key,
 scopeLock: Tenant.lock,
 onScopeChange: Tenant.subscribe,
	CODE,
	invalidateReadRequests,
	dataList,
	callCloud,
	callCloudSumbit,
	callCloudData,
	callCloudSumbitAsync,
	transTempPics,
	transRichEditorTempPics,
	transCoverTempPics,
	transFormsTempPics,
	getTempFileURLOne,
	transTempPicOne
}
