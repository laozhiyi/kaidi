const Dialog = require('../../../../../helper/dialog_helper.js');
const MailUI = require('../../../biz/mail_ui_biz.js');
const Ops = require('../../../biz/operations_biz.js');
const Favorites = require('../../../biz/order_fav_biz.js');
const OrderSync = require('../../../biz/order_sync_biz.js');
// 接单详情页：浏览全部待接订单的详情
const pageHelper = require('../../../../../helper/page_helper.js');
const cloudHelper = require('../../../../../helper/cloud_helper.js');
const ProjectBiz = require('../../../biz/project_biz.js');
const PassportBiz = require('../../../../../comm/biz/passport_biz.js');
const SettlementGate = require('../../../biz/settlement_gate_biz.js');
function invalidateOrderLists() {
 if (!wx.removeStorageSync) return;
 for (const key of ['order-mail-take', 'order-mail-mine']) wx.removeStorageSync(key.toUpperCase() + '_LIST');
}
function replaceOrNavigate(url) {
 if (typeof wx.redirectTo === 'function') wx.redirectTo({ url, fail: () => wx.navigateTo({ url }) });
 else wx.navigateTo({ url });
}

Page({
	data: {
		isLoad: null, // null=加载中, true=已加载, false=加载失败, 'notexist'=不存在
		id: '',
		serviceOpen: require('../../../biz/customer_service_biz.js').OPEN,
		mail: null,
        detailUI: null, accepting: false, favoriteBusy: false, favoriteSyncError: false,

		// 接单人是否能看到取件码（仅接单成功后可见）
		isAcceptant: false,
		errorMessage: '',
	},

	onLoad: async function (options) {
		ProjectBiz.initPage(this);
		this._visible = true;
		const id = (options && options.id) || '';
		if (!id) {
			this.setData({ isLoad: 'notexist', mail: null });
			return;
		}
		this.setData({ id });
		await this._loadDetail();
	},

	onShow: function () {
		this._visible = true;
		if (this._stopOrderSync) this._stopOrderSync();
		this._stopOrderSync = PassportBiz.getUserId() ? OrderSync.subscribe(() => this._loadDetail({ silent: true })) : null;
		if (this._wasHidden) { this._wasHidden = false; return this._loadDetail(); }
	},
 onHide: function () { this._visible = false; this._wasHidden = true; this._seq = (this._seq || 0) + 1; if (this._favoriteWatcher) this._favoriteWatcher.stop(); this._favoriteWatcher = null; if (this._stopOrderSync) this._stopOrderSync(); this._stopOrderSync = null; },
 onUnload: function () { this._unloaded = true; this.onHide(); },

	onPullDownRefresh: async function () {
		await this._loadDetail();
		wx.stopPullDownRefresh();
	},

	_loadDetail: async function (options = {}) {
		if (options.silent && (this._accepting || this.data.favoriteBusy)) return;
		if (!this.data.id) { this.setData({ isLoad: 'notexist', mail: null }); return; }
		this.setData({ ...(this.data.mail ? {} : { isLoad: null }), errorMessage: '' });
		const seq = this._seq = (this._seq || 0) + 1;
		try {
			const res = await cloudHelper.callCloudSumbit('mail/view', { id: this.data.id }, { hint: false });
			if (!this._visible || seq !== this._seq) return;
			const mail = res && res.data ? res.data : null;
			if (!mail || !mail._id) {
				this.setData({ isLoad: 'notexist', mail: null });
				return;
			}

			// 兼容：MAIL_OBJ 中读取业务字段；个别字段模型冗余在 mail 顶层
			const obj = mail.MAIL_OBJ || {};
			const endTimestamp = Number(mail.MAIL_END_TIME || 0);
			const imgUrls = mail.MAIL_MEDIA && mail.MAIL_MEDIA.pickup || [];
			const merged = {
				_id: mail._id,
				MAIL_ID: mail.MAIL_ID,
				MAIL_STATUS: mail.MAIL_STATUS,
				MAIL_FAV_CNT: Number(mail.MAIL_FAV_CNT) || 0,
				MAIL_IS_FAV: !!mail.MAIL_IS_FAV,
				MAIL_CAN_FAV: !!mail.MAIL_CAN_FAV,
				MAIL_PAY_STATUS: Number(mail.MAIL_PAY_STATUS || 0),
				MAIL_TOTAL_FEE: Number(mail.MAIL_TOTAL_FEE || 0),
				endTimestamp,
				MAIL_END_TIME: mail.end2 || obj.end || '',
				MAIL_EXPECT_TIME: mail.MAIL_EXPECT_TIME || 0,
				MAIL_ADD_TIME: mail.MAIL_ADD_TIME,
				MAIL_OBJ: obj,
                MAIL_MEDIA: mail.MAIL_MEDIA || {},
                MAIL_MEDIA_ERROR: mail.MAIL_MEDIA_ERROR || '',
                MAIL_DELIVERY_PROOF: mail.MAIL_DELIVERY_PROOF || null,
                MAIL_EXCEPTION: mail.MAIL_EXCEPTION || null,
                MAIL_GOODS_PURCHASE: mail.MAIL_GOODS_PURCHASE || null,
                MAIL_PAYMENT_MODE: mail.MAIL_PAYMENT_MODE,
                MAIL_EARNINGS_STATUS: mail.MAIL_EARNINGS_STATUS,
                overdue: !!mail.overdue,
				MAIL_CATE_NAME: mail.MAIL_CATE_NAME || '',
				MAIL_USER_NAME: mail.MAIL_USER_NAME || obj.poster || '匿名用户',
				posterPic: obj.posterPic || '',
				poster: obj.poster || '匿名用户',
				tel: obj.tel || '',
				address1: obj.address1 || '',
				address2: obj.address2 || '',
				code: obj.code || '',
				desc: obj.desc || '',
				price: obj.price || '',
				rider: obj.rider || '',
				urgent: !!obj.urgent,
				imgUrl: imgUrls[0] || '',
				imgUrls,
				mediaError: mail.MAIL_MEDIA_ERROR || '',
				small: obj.small || 0,
				medium: obj.medium || 0,
				large: obj.large || 0,
				viewCnt: mail.MAIL_VIEW_CNT || 0,
				acceptUser: mail.acceptUser || null,
				statusDesc: mail.status || '',
				myaccept: !!mail.myaccept,
				mypost: !!mail.mypost,
				// 是否展示取件码：仅接单成功后可见
				canSeeCode: !!(mail.mypost || mail.myaccept),
				canAccept: !mail.mypost
					&& Number(mail.MAIL_STATUS) === 0
					&& (mail.MAIL_PAYMENT_MODE === 'offline' || (mail.MAIL_PAYMENT_MODE === 'wechat' || mail.MAIL_PAYMENT_MODE === 'adapay') && mail.MAIL_PAY_STATUS === 1)
					&& Number.isFinite(endTimestamp) && endTimestamp > Date.now(),
			};

			this.setData({ mail: merged, detailUI: MailUI.detail(mail), isLoad: true });
			this._startFavoriteSync();
		} catch (err) {
			if (!this._visible || seq !== this._seq) return;
			console.error('[mail_detail]', err);
			this.setData({ isLoad: this.data.mail ? true : false, errorMessage: err && (err.msg || err.message) || '加载失败，请检查网络后重试' });
			return { ok: false };
		}
	},

 bindReload() { return this._loadDetail(); },
 _startFavoriteSync() {
  if (this._favoriteWatcher) this._favoriteWatcher.stop();
  this._favoriteWatcher = Favorites.watch(() => [this.data.id], rows => this._applyFavoriteStats(rows), () => this.setData({ favoriteSyncError: true }));
  return this._favoriteWatcher.refresh();
 },
 _applyFavoriteStats(rows) {
  if (!this._visible || !this.data.mail) return;
  const stat = rows.find(row => row.id === this.data.id);
  if (stat) this.setData({ 'mail.MAIL_FAV_CNT': stat.count, 'mail.MAIL_IS_FAV': !!stat.isFav, 'mail.MAIL_CAN_FAV': !!stat.available, 'mail.canAccept': !!stat.available, favoriteSyncError: false });
 },
 async bindFavoriteTap() {
  const mail = this.data.mail;
  if (!mail || this.data.favoriteBusy || (!mail.MAIL_IS_FAV && !mail.MAIL_CAN_FAV)) return;
  this.setData({ favoriteBusy: true });
  if (this._favoriteWatcher) this._favoriteWatcher.invalidate();
  try {
   if (!await PassportBiz.loginMustCancelWin(this) || !this._visible) return;
   const result = await Favorites.setFavorite(this.data.id, !mail.MAIL_IS_FAV);
   if (this._favoriteWatcher) this._favoriteWatcher.invalidate();
   if (this._visible) { this._applyFavoriteStats([result]); pageHelper.showSuccToast(result.isFav ? '已收藏订单' : '已取消收藏'); }
  } catch (error) { if (this._visible) Ops.error(error); }
  finally { if (!this._unloaded) this.setData({ favoriteBusy: false }); }
 },
 bindBackOrders() { if (typeof wx.setStorageSync === 'function') wx.setStorageSync('crun-order-tab', 0); wx.switchTab({ url: '/projects/crun/pages/order/index/order_index' }); },
 bindServiceHelpTap() { const mail = this.data.mail; require('../../../biz/customer_service_biz.js').openCustomerService(mail && (mail.mypost || mail.myaccept) ? this.data.id : ''); },
 bindCopyOrderTap() { const mail = this.data.mail; if (mail) wx.setClipboardData({ data: String(mail.MAIL_ID || mail._id) }); },
 bindNoticeTap() { if(this.data.mail && (this.data.mail.MAIL_PAYMENT_MODE === 'wechat' || this.data.mail.MAIL_PAYMENT_MODE === 'adapay')) return Dialog.showModal({title:'微信支付说明',content:'跑腿费已通过平台微信支付收取，请勿重复向发布者收取跑腿费。',showCancel:false}); Dialog.showModal({ title: '结算核对说明', content: '本单结算方式待核对，请通过「我的 · 意见反馈」核对支付与退款记录，勿重复向对方转账。', showCancel: false, confirmText: '我知道了' }); },
 bindManageTap() { if (this.data.detailUI && this.data.detailUI.participant) replaceOrNavigate('../my_detail/mail_my_detail?id=' + encodeURIComponent(this.data.id)); },
 // 价格协商与跨驿站改址按钮只在「我的订单详情」中渲染；公共详情页统一转去处理。
 bindPriceRespond() { return this.bindManageTap(); },
 bindPaySupplementTap() { return this.bindManageTap(); },
 bindModifyRespond() { return this.bindManageTap(); },
 bindRequestLocationTap() { return this.bindManageTap(); },
 bindConfirmGoodsPaymentTap() { return this.bindManageTap(); },
 bindOpenPriceSheet() { return this.bindManageTap(); },
 bindPanel() { return this.bindManageTap(); },
 async bindAcceptTap() {
  const mail = this.data.mail;
  if (this.data.isLoad !== true || !mail || !mail._id || !mail.canAccept || this._accepting) return;
  if (mail.endTimestamp && mail.endTimestamp <= Date.now()) { await this._loadDetail(); return; }
  this._accepting = true;
  this.setData({ accepting: true, acceptProgress: '正在检查接单资格，请稍候…' });
  if (typeof console.info === 'function') console.info('[order-accept]', { entry: 'detail', stage: 'started' });
  let loading = false;
  try {
   if (!await PassportBiz.loginMustCancelWin(this, { action: 'accept' }) || !this._visible) {
    if (typeof console.info === 'function') console.info('[order-accept]', { entry: 'detail', stage: 'login_stopped', visible: !!this._visible });
    return;
   }
   if (!await SettlementGate.ensureSettlement(mail) || !this._visible) {
    if (typeof console.info === 'function') console.info('[order-accept]', { entry: 'detail', stage: 'qualification_stopped', visible: !!this._visible });
    return;
   }
   const confirm = await pageHelper.showConfirm(mail.MAIL_PAYMENT_MODE === 'wechat'
    ? '请按订单要求取件或购买。订单完成后，请留意微信收款通知，并在订单详情于截止前确认收款。是否接单？'
    : '确认接单后请按订单要求尽快取件或购买，是否继续？');
   if (!confirm || !this._visible) return;
   this.setData({ acceptProgress: '正在提交接单，请稍候…' });
   if (typeof console.info === 'function') console.info('[order-accept]', { entry: 'detail', stage: 'submitting' });
   wx.showLoading({ title: '接单中，请稍候', mask: true }); loading = true;
   const result = await Ops.command('mail/accept', { id: mail._id });
   wx.hideLoading(); loading = false;
   if (result && result.id) {
    invalidateOrderLists();
    if (this._visible) {
     this.setData({ 'mail.canAccept': false });
     pageHelper.showSuccToast('接单成功');
     wx.redirectTo({ url: pageHelper.fmtURLByPID('/pages/mail/my_detail/mail_my_detail?id=' + mail._id) });
    } else if (this.data.mail) this.data.mail.canAccept = false;
   } else if (this._visible) { pageHelper.showNoneToast('订单状态已变化，请刷新后查看'); await this._loadDetail(); }
  } catch (err) { if (loading) { wx.hideLoading(); loading = false; } if (this._visible) { Ops.error(err); await this._loadDetail(); } }
  finally { if (loading) wx.hideLoading(); this._accepting = false; if (this._visible) this.setData({ accepting: false, acceptProgress: '' }); else { this.data.accepting = false; this.data.acceptProgress = ''; } }
 },
 bindUpdateProofTap() {
  if (!this._visible || this.data.isLoad !== true || this.data.errorMessage || this.data.accepting || !this.data.detailUI || !this.data.detailUI.canUpdateProof) return;
  replaceOrNavigate('../my_detail/mail_my_detail?id=' + encodeURIComponent(this.data.id) + '&panel=update_proof');
 },
 bindCallTap() { const ui = this.data.detailUI; if (ui && ui.participant && ui.phone) wx.makePhoneCall({ phoneNumber: String(ui.phone) }); },
 bindCopySecondaryContactTap() { const ui = this.data.detailUI; if (ui && ui.secondaryContact) wx.setClipboardData({ data: ui.secondaryContact }); },
 bindCopyCodeTap(e) { const mail = this.data.mail; if (!mail || !mail.canSeeCode) return; const index = e && e.currentTarget.dataset.index; const item = index != null && this.data.detailUI && this.data.detailUI.pickupItems[index]; const code = index != null ? item && item.code : mail.code; if (code) wx.setClipboardData({ data: String(code) }); },
 bindPreviewEvidence(e) {
  const url = e.currentTarget.dataset.url, media = this.data.mail && this.data.mail.MAIL_MEDIA;
  if (media && [...(media.priceProof || []), ...(media.correctedPickup || [])].includes(url)) wx.previewImage({ current:url, urls:[url] });
 },
 bindPreviewImageTap(e) { const mail = this.data.mail; if (!mail || !mail.canSeeCode) return; const { url, group } = e.currentTarget.dataset; const urls = mail.MAIL_MEDIA && mail.MAIL_MEDIA[group] || []; if (url && urls.includes(url)) wx.previewImage({ urls, current: url }); },

	url: function (e) {
		pageHelper.url(e, this);
	},
});
