const Dialog = require('../../../../../helper/dialog_helper.js');
const MailUI = require('../../../biz/mail_ui_biz.js');
const Ops = require('../../../biz/operations_biz.js');
const ProjectBiz = require('../../../biz/project_biz.js');
const PassportBiz = require('../../../../../comm/biz/passport_biz.js');
const Notifications = require('../../../biz/notification_biz.js');
const OrderSync = require('../../../biz/order_sync_biz.js');
const Tenant = require('../../../biz/tenant_biz.js');
function invalidateOrderLists() {
 if (!wx.removeStorageSync) return;
 for (const key of ['order-mail-take', 'order-mail-mine', 'order-mail-posted', 'order-mail-done']) wx.removeStorageSync(key.toUpperCase() + '_LIST');
}
// Historical records can contain numeric strings or invalid legacy timestamps.
function historyTime(value) {
 const numeric = typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value);
 const at = numeric ? Number(value) : typeof value === 'string' ? Date.parse(value) : NaN;
 const date = new Date(at + 8 * 3600000);
 return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace('T', ' ') : '时间未知';
}
Page({
 data:{id:'',serviceOpen:require('../../../biz/customer_service_biz.js').OPEN,mail:null,detailUI:null,loading:true,error:false,errorMessage:'',notFound:false,configError:false,confirmGate:false,confirmCountdown:0,busy:false,panel:'',note:'',images:[],imagePreviews:{},video:'',videoPreview:'',deliveryMode:'place',cancelReasons:['临时有变动','信息填错重新下','等待时间过长','面单信息不符且联系不上'],releaseReasons:['临时有事无法配送','取件距离较远','联系不上对方'],overdueReason:'',overdueChips:['驿站排队/找件耗时较长','天气或路况原因延误','联系收件人确认位置耗时','同时配送多单延误'],isDeliverOverdue:false,config:null,pickupGate:false,payConfirmVisible:false,payConfirmSummary:null,priceSheet:false,priceValue:'',priceReason:'',priceReasons:['实际是中件','实际是大件','包裹超重','体积过大']},
 onLoad(options = {}) {
  ProjectBiz.initPage(this);
  this._openPanelAfterLoad = ['pickup', 'deliver', 'update_proof'].includes(options.panel) ? options.panel : '';
  this._confirmAfterLoad = options.action === 'confirm';
  this._notificationId = options.notificationId || '';
  this._linkScope = options.schoolId || options.campusId ? {schoolId:options.schoolId,campusId:options.campusId} : null;
  this.setData({ id: typeof options.id === 'string' ? options.id.trim() : '' });
 },
 onShow() {
  this._visible = true;
  if (!this._linkScope) this._startOrderSync();
  return this.load();
 },
 _updateSupplementTimer(active) {
  if (!active && this._supplementTimer) {
   clearInterval(this._supplementTimer);
   this._supplementTimer = null;
  }
  if (!active || this._supplementTimer) return;
  this._supplementTimer = setInterval(() => {
   if (!this._visible || !this.data.mail) return;
   const price = MailUI.priceAdjust(this.data.mail);
   if (this.data.detailUI && price.countdown !== this.data.detailUI.priceAdjust.countdown) {
    this.setData({ 'detailUI.priceAdjust': price });
    if (price.remaining === 0 && !this.data.busy) this.load({ silent: true });
   }
  }, 1000);
 },
 _startOrderSync() {
  if (this._stopOrderSync) this._stopOrderSync();
  this._stopOrderSync = OrderSync.subscribe(() => this.load({ silent: true }));
 },
 onHide() {
  this._updateSupplementTimer(false);
  this._visible = false; this._seq = (this._seq || 0) + 1; this._clearConfirmTimer();  this._confirming = false; this.setData({ confirmGate: false, confirmCountdown: 0, pickupGate: false });
  if (this._stopOrderSync) this._stopOrderSync(); this._stopOrderSync = null;
 },
 onUnload() { this.onHide(); },
 async onPullDownRefresh() { try { await this.load(); } finally { wx.stopPullDownRefresh(); } },
 async _loadConfig(seq) {
  try {
   const config = await Ops.get('operations/config',{orderId:this.data.id});
   if (!config || typeof config !== 'object' || !config.paymentMode) throw new Error('配置未返回');
   if (!this._visible || seq !== this._seq) return;
   this.setData({ config, configError: false });
  } catch (e) {
   if (this._visible && seq === this._seq) this.setData({ configError: true });
  }
 },
 async load(options = {}) {
  if (options.silent && (this.data.busy || this._confirming)) return;
  if (!this.data.id) {
   this.setData({ mail: null, loading: false, error: true, notFound: true, errorMessage: '缺少订单编号，请返回订单列表重新进入' });
   return;
  }
  const seq = this._seq = (this._seq || 0) + 1;
  this.setData({ loading: !this.data.mail, error: false, errorMessage: '', notFound: false });
  try {
   if (this._linkScope) {
    // A subscription may be opened while another campus is saved locally.
    // Validate the link against the directory before any order/config reads.
    const directory = await Tenant.directory(() => Ops.get('tenant/catalog'), true);
    if (!this._visible || seq !== this._seq) return;
    const campus = directory?.campuses.find(row=>row.schoolId===this._linkScope.schoolId&&row.campusId===this._linkScope.campusId);
    Tenant.select(this._linkScope, {reload:false, ...(campus?.enabled===false ? {allowDisabled:true} : {})});
    this._linkScope = null;
    this._startOrderSync();
   }
   // Subscription/config is optional: a failed or slow request must not block the order.
   if (!options.silent || !this.data.config) this._loadConfig(seq);
   const mail = await Ops.get('mail/view', { id: this.data.id });
   if (!this._visible || seq !== this._seq) return;
   if (!mail || !mail._id) {
    this.setData({ mail: null, loading: false, error: true, notFound: true, errorMessage: '订单不存在或已删除' });
    return;
   }
   mail.history = (Array.isArray(mail.MAIL_HISTORY) ? mail.MAIL_HISTORY : [])
    .filter(x => x && typeof x === 'object').map(x => ({ ...x, time: historyTime(x.at) }));
   const detailUI = MailUI.detail(mail);
   this._updateSupplementTimer(!!(detailUI.priceAdjust && detailUI.priceAdjust.remaining > 0));
   this.setData({ mail, detailUI, loading: false, earnings: null, ...(this.data.panel === 'update_proof' && !detailUI.canUpdateProof ? { panel: '' } : {}) }, () => {
    if (!this._visible || seq !== this._seq) return;
    if (mail.myaccept && mail.MAIL_PAYMENT_MODE === 'wechat' && mail.MAIL_STATUS === 9) this._loadEarnings(seq);
    if (this._notificationId) Notifications.markRead(this._notificationId).catch(() => {});
    if (this._confirmAfterLoad) {
     this._confirmAfterLoad = false;
     this.bindReceiptTap();
    } else if (this._openPanelAfterLoad) {
     const action = this._openPanelAfterLoad;
     this._openPanelAfterLoad = '';
     if (action === 'update_proof') {
      if (detailUI.canUpdateProof) this.bindUpdateProofTap();
      else Dialog.showModal({ title: '暂不能更新凭证', content: '仅接单骑手可在发布者确认收货前更新送达凭证，请查看当前订单进度。', showCancel: false, confirmText: '我知道了' });
     } else if (this.data.detailUI.primary === action) this.bindPanel({ currentTarget: { dataset: { action } } });
     else Dialog.showModal({ title: '请查看当前订单进度', content: '订单状态已变化，当前无需提交凭证。', showCancel: false, confirmText: '我知道了' });
    } else if (this._overduePrompted !== mail.MAIL_ACCEPT_TIME && !this.data.panel && !this.data.priceSheet && detailUI.canExplainOverdue && !detailUI.overdueDelivery) {
     this._overduePrompted = mail.MAIL_ACCEPT_TIME;
     this.bindPanel({ currentTarget: { dataset: { action: 'overdue_reason' } } });
    }
   });
  } catch (e) {
   console.error('[mail_my_detail] load', e);
   if (this._visible && seq === this._seq) this.setData({ error: true, loading: false,
    errorMessage: e && (e.msg || e.message) || '订单加载失败，请检查网络后重试' });
   return { ok: false };
  }
 },
 _buildPayConfirmSummary() {
  const mail = this.data.mail || {}, obj = mail.MAIL_OBJ || {}, ui = this.data.detailUI || {};
  const rows = [
   { label: '服务类型', value: (ui.serviceName || obj.title || '快递代取') + (obj.campus ? ' · ' + obj.campus : '') }
  ];
  if (ui.serviceType === 'buy') {
   if (obj.goods) rows.push({ label: '购买商品', value: String(obj.goods) + (obj.buyQuantity ? ' × ' + obj.buyQuantity : '') });
   if (obj.address1) rows.push({ label: '购买地点', value: obj.address1 });
  } else {
   const parcels = Array.isArray(ui.pickupItems) && ui.pickupItems.length
    ? ui.pickupItems.map((it, idx) => (idx + 1) + '. ' + (it.label || '包裹') + '｜' + (it.pickupPoint || obj.address1 || '') + (it.code ? '（码:' + it.code + '）' : (it.images && it.images.length ? '（' + it.images.length + '张截图）' : ''))).join('\n')
    : (obj.address1 || '待补充') + (obj.code ? '（码:' + obj.code + '）' : '');
   rows.push({ label: '包裹与取件', value: parcels });
  }
  rows.push({ label: '送达地址', value: ui.deliveryAddress || obj.address2 || '待补充' });
  if (ui.requirementText) rows.push({ label: '配送要求', value: ui.requirementText });
  rows.push({ label: '联系人', value: String(obj.poster || '') + ' ' + String(obj.tel || '') + (obj.tel2 ? ' / ' + obj.tel2 : '') });
  if (ui.endAt) rows.push({ label: '接单截止', value: ui.endAt });
  if (obj.desc) rows.push({ label: '备注说明', value: String(obj.desc) });
  return { rows, totalText: ui.fee || '0.00', tipNote: ui.tipText || '' };
 },
 bindPayTap() {
  if (this.data.busy || !this.data.mail || !this.data.detailUI) return;
  this.setData({ payConfirmVisible: true, payConfirmSummary: this._buildPayConfirmSummary() });
 },
 bindCancelPayConfirm() {
  if (!this.data.busy) this.setData({ payConfirmVisible: false, payConfirmSummary: null });
 },
 async bindConfirmPay() {
  if(this.data.busy)return;
  this.setData({payConfirmVisible:false,payConfirmSummary:null,busy:true});
  try {await require('../../../biz/payment_biz.js').pay(this.data.id);wx.showToast({title:'支付成功，已发布',icon:'none'});}
  catch(error){Ops.error(error);}
  finally{this.setData({busy:false});await this.load();}
 },
 bindReload() { return this.load(); },
 bindBackOrders() { if (typeof wx.setStorageSync === 'function') wx.setStorageSync('crun-order-tab', 0); wx.switchTab({ url: '/projects/crun/pages/order/index/order_index' }); },
 bindServiceHelpTap() { require('../../../biz/customer_service_biz.js').openCustomerService(this.data.id); },
 bindCopyOrderTap() { const mail = this.data.mail; if (mail) wx.setClipboardData({ data: String(mail.MAIL_ID || mail._id) }); },
 bindNoticeTap() { if(this.data.mail && (this.data.mail.MAIL_PAYMENT_MODE === 'wechat' || this.data.mail.MAIL_PAYMENT_MODE === 'adapay')) return Dialog.showModal({title:'微信支付说明',content:require('../../../biz/payment_biz.js').PAY_NOTICE,showCancel:false}); Dialog.showModal({ title: '结算核对说明', content: '本单结算方式待核对，请通过「我的 · 意见反馈」核对支付与退款记录，勿重复向对方转账。', showCancel: false, confirmText: '我知道了' }); },
 bindEditTap() { if (this.data.detailUI && this.data.detailUI.primary === 'edit') wx.navigateTo({ url: '../add/mail_add?id=' + this.data.id }); },
 bindCallTap() { const ui = this.data.detailUI; if (ui && ui.participant && ui.phone) wx.makePhoneCall({ phoneNumber: String(ui.phone) }); },
 bindCopySecondaryContactTap() { const ui = this.data.detailUI; if (ui && ui.secondaryContact) wx.setClipboardData({ data: ui.secondaryContact }); },
 bindCopyCodeTap(e) { const mail = this.data.mail; if (!mail || !(mail.mypost || mail.myaccept)) return; const index = e && e.currentTarget.dataset.index; const item = index != null && this.data.detailUI && this.data.detailUI.pickupItems[index]; const code = index != null ? item && item.code : mail.MAIL_OBJ && mail.MAIL_OBJ.code; if (code) wx.setClipboardData({ data: String(code) }); },
 bindPreviewImageTap(e) { const mail = this.data.mail; if (!mail || !(mail.mypost || mail.myaccept)) return; const { url, group } = e.currentTarget.dataset; const urls = mail.MAIL_MEDIA && mail.MAIL_MEDIA[group] || []; if (url && urls.includes(url)) wx.previewImage({ urls, current: url }); },
 bindFeedbackTap() { wx.navigateTo({ url: '../../feedback/index/feedback_index?orderId=' + this.data.id }); },
 bindSubscription() { Ops.subscribe(this.data.config || {}); },
 bindReceiptTap() {
  const ui = this.data.detailUI;
  if (!this._visible || !ui || this.data.busy || this.data.loading || this.data.error || this._confirming) return;
  if (!ui.receipt.canConfirm) {
   Dialog.showModal({ title: '暂不能确认收货', content: ui.receipt.hint, showCancel: false, confirmText: '我知道了' });
   return;
  }
  return this.bindConfirm({ currentTarget: { dataset: { action: 'confirm' } } });
 },
 bindPrimaryAction() {
  if (this.data.busy || this.data.loading || this.data.error || !this.data.detailUI) return;
  const action = this.data.detailUI.primary;
  if (action === 'pickup' && this.data.detailUI.priceAdjust && this.data.detailUI.priceAdjust.awaitingPayment) return;
  if (action === 'pay') return this.bindPayTap();
  if (action === 'edit') return this.bindEditTap();
  // 已完成只是状态展示，按钮已置灰，不再提供评价入口。
  if (action === 'done') return;
  if (action === 'remind') return this.bindRemindTap();
  if (action === 'resolve_exception') return this.bindResolveExceptionTap();
  if (['pickup', 'deliver', 'confirm'].includes(action)) return this.bindConfirm({ currentTarget: { dataset: { action } } });
  if (action === 'contact') return this.bindCallTap();
  this.bindBackOrders();
 },
 // 已送达待确认：只提醒发布人，不暴露发布人联系方式。
 async bindRemindTap() {
  const ui = this.data.detailUI;
  if (!this._visible || !ui || this.data.busy || this.data.loading || this.data.error || this._reminding) return;
  this._reminding = true; this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this)) return;
   const result = await Ops.command('mail/remind', { id: this.data.id });
   if (this._visible && result?.remindedAt) this.setData({ 'detailUI.remindedAt': MailUI.time(result.remindedAt) });
   wx.showToast({ title: '已提醒发布人确认收货', icon: 'none' });
  } catch (e) { if (this._visible) Ops.error(e); }
  finally { this._reminding = false; if (this._visible) this.setData({ busy: false }); }
 },
 bindRequestLocationTap() {
  if (this.data.detailUI?.canRequestLocation) return this._priceCommand('mail/request_delivery_location', { id:this.data.id }, '已请求骑手补充位置');
 },
 async _loadEarnings(seq) {
  try {
   const earnings = await Ops.get('mail/earnings_confirm_package',{id:this.data.id});
   if (this._visible && seq === this._seq) this.setData({ earnings:{ ...earnings, deadlineText:MailUI.time(earnings.deadline) } });
  } catch (error) { if (this._visible && seq === this._seq) this.setData({ earnings:{error:true} }); }
 },
 async bindReceiveEarnings() {
  if (!this._visible || this.data.busy || !this.data.earnings?.confirm) return;
  this.setData({ busy:true });
  try {
   await require('../../../biz/merchant_transfer_biz.js').requestMerchantTransfer(this.data.earnings.confirm);
   if (this._visible) await this.load();
  } catch (error) { if (this._visible) Ops.error(error); }
  finally { if (!this._unloaded) this.setData({ busy:false }); }
 },
 async bindReissueEarnings() {
  const attempt=this.data.earnings?.retryAttempt;
  if (!this._visible || this.data.busy || !attempt) return;
  this.setData({ busy:true });
  try {
   await Ops.get('mail/earnings_reissue',{id:this.data.id,attempt});
   if (this._visible) { await this.load(); wx.showToast({title:'已提交重办'}); }
  } catch (error) { if (this._visible) Ops.error(error); }
  finally { if (!this._unloaded) this.setData({ busy:false }); }
 },
 async bindConfirmGoodsPaymentTap() {
  if (!this._visible || this.data.busy || !this.data.detailUI?.canConfirmGoodsPayment) return;
  const modal = await new Promise(resolve=>Dialog.showModal({title:'确认已收到商品款',content:'请确认实际已收到 ¥'+this.data.detailUI.goodsAmount+'。确认后订单可继续完结。',success:resolve,fail:()=>resolve({})}));
  if (modal.confirm && this._visible) return this._priceCommand('mail/confirm_goods_payment',{id:this.data.id},'已确认收到商品款');
 },
 bindMoreTap() {
  const ui = this.data.detailUI;
  if (!ui || !ui.participant || this.data.busy || this.data.loading || this.data.error) return;
  const choices = [];
  if (ui.canCorrectPickup) choices.push({ label: ui.correctionPending ? '重新取件并补传面单' : '记录退回错件', action: 'correct_pickup' });
  if (ui.canModifyInfo) choices.push({ label: '修改订单信息', action: 'modify' });
  if (ui.canResolveException) choices.push({ label: '处理异常订单', action: 'resolve_exception' });
  if (ui.canRelease) choices.push({ label: this.data.mail && this.data.mail.myaccept ? '释放订单（个人原因）' : '释放订单（重新上架）', action: 'release_reason' });
  if (ui.canCancel) choices.push({ label: this.data.mail && this.data.mail.myaccept ? '取消订单（面单不符/联系不上）' : '取消订单', action: 'cancel' });
  if (this.data.config && this.data.config.templateId) choices.push({ label: '订阅订单提醒', action: 'subscribe' });
  choices.push({ label: '意见反馈', action: 'feedback' });
  Dialog.showActionSheet({ itemList: choices.map(x => x.label), success: result => {
   if (this.data.busy || this.data.loading || this.data.error) return;
   const item = choices[result.tapIndex]; if (!item) return;
   if (item.action === 'modify') wx.navigateTo({ url: '../add/mail_add?id=' + encodeURIComponent(this.data.id) + '&mode=modify' });
   else if (item.action === 'resolve_exception') this.bindResolveExceptionTap();
   else if (item.action === 'correct_pickup') this.bindCorrectPickup();
   else if (item.action === 'release_reason') this.bindPanel({ currentTarget: { dataset: { action: 'release_reason' } } });
   else if (item.action === 'cancel') {
    if (ui.cancelRequiresReason) this.bindPanel({ currentTarget: { dataset: { action: 'cancel_reason' } } });
    else this.bindConfirm({ currentTarget: { dataset: { action: 'cancel' } } });
   }
   else if (item.action === 'subscribe') this.bindSubscription();
   else if (item.action === 'feedback') this.bindFeedbackTap();
  } });
 },
 bindCorrectPickup() {
  const ui = this.data.detailUI;
  if (!ui || !ui.canCorrectPickup || this.data.busy) return;
  if (ui.correctionPending) {
   wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['camera','album'], success: async result => {
    const image = (result.tempFiles || [])[0];
    if (image && this._visible) await this.perform('correct_pickup', image.tempFilePath);
   } });
  } else {
   Dialog.showModal({ title:'记录退回错件', content:'请确认已经把错件放回驿站。', success: result => {
    if (result.confirm && this._visible) this.perform('correct_pickup');
   } });
  }
 },
 bindPreviewEvidence(e) {
  const url = e.currentTarget.dataset.url;
  if (url) wx.previewImage({ current:url, urls:[url] });
 },
 bindUpdateProofTap() { if (this._visible) return this.bindPanel({ currentTarget: { dataset: { action: 'update_proof' } } }); },
 bindResolveExceptionTap() {
  const ui = this.data.detailUI;
  if (!this._visible || !ui || !ui.canResolveException || this.data.busy || this.data.loading || this.data.error || this._performing) return;
  const itemList = ['恢复订单流程'];
  if (ui.canCancel) itemList.push('取消订单');
  Dialog.showActionSheet({ itemList, success: result => {
   const resolution = result && result.tapIndex === 0 ? 'resume' : result && result.tapIndex === 1 && ui.canCancel ? 'cancel' : '';
   if (!resolution || !this._visible) return;
   const resume = resolution === 'resume';
   Dialog.showModal({
    title: resume ? '恢复订单流程' : '取消异常订单',
    content: resume ? '恢复后订单将回到异常前的状态，双方继续按原流程履约。确定恢复吗？' : '取消后订单将结束，已付款订单按支付规则进入退款处理。确定取消吗？',
    confirmText: resume ? '确定恢复' : '确定取消',
    success: modal => { if (modal.confirm && this._visible) this._resolveException(resolution); }
   });
  } });
 },
 async _resolveException(resolution) {
  const ui = this.data.detailUI;
  if (!this._visible || !ui || !ui.canResolveException || (!['resume', 'cancel'].includes(resolution) || resolution === 'cancel' && !ui.canCancel) || this.data.busy || this.data.loading || this.data.error || this._performing) return;
  this._performing = true; this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this) || !this._visible) return;
   await Ops.command('mail/resolve_exception', { id: this.data.id, resolution });
   invalidateOrderLists();
   if (this._visible) { await this.load(); wx.showToast({ title: resolution === 'resume' ? '订单流程已恢复' : '订单已取消' }); }
  } catch (e) { if (this._visible) { Ops.error(e); await this.load(); } }
  finally { this._performing = false; if (this._visible) this.setData({ busy: false }); else this.data.busy = false; }
 },
 bindPanel(e) {
  const action = e.currentTarget.dataset.action, ui = this.data.detailUI;
  const allowed = action === 'pickup' && ui && ui.primary === 'pickup'
   || action === 'deliver' && ui && ui.primary === 'deliver'
   || action === 'update_proof' && ui && ui.canUpdateProof
   || action === 'buy_receipt' && ui && ui.canAddGoodsReceipt
   || action === 'cancel_reason' && ui && ui.canCancel && ui.cancelRequiresReason
   || action === 'release_reason' && ui && ui.canRelease
   || action === 'overdue_reason' && ui && ui.canExplainOverdue;
  if (!ui || this.data.busy || this.data.loading || this.data.error || !allowed) return;
  if (action === 'pickup' && ui.priceAdjust && ui.priceAdjust.awaitingPayment) return;
  const proof = action === 'update_proof' && this.data.mail && this.data.mail.MAIL_DELIVERY_PROOF;
  const images = proof && Array.isArray(proof.images) ? proof.images.slice() : [];
  const previews = proof && this.data.mail.MAIL_MEDIA && this.data.mail.MAIL_MEDIA.proof || [];
  const proofVideo = proof && this.data.mail.MAIL_MEDIA && this.data.mail.MAIL_MEDIA.proofVideo && this.data.mail.MAIL_MEDIA.proofVideo[0] || '';
  const isDeliverOverdue = action === 'deliver' && !!(this.data.mail && this.data.mail.MAIL_DUE_TIME > 0 && Date.now() > Number(this.data.mail.MAIL_DUE_TIME));
  const savedOverdueReason = this.data.mail && this.data.mail.MAIL_OVERDUE_DELIVERY && this.data.mail.MAIL_OVERDUE_DELIVERY.reason || '';
  this.setData({ panel: action, note: proof && proof.note || '', images, imagePreviews: Object.fromEntries(images.map((id, index) => [id, previews[index] || ''])),
   building: proof?.location?.building || '', floor: proof?.location?.floor || '', landmark: proof?.location?.landmark || '', goodsPaid:'',
   overdueDate: '', overdueTime: '', video: proof && proof.video || '', videoPreview: proofVideo, deliveryMode: proof && proof.mode === 'face' ? 'face' : 'place', overdueReason: (isDeliverOverdue || action === 'overdue_reason') ? savedOverdueReason : '', isDeliverOverdue });
 },
 bindStopProp() {},
 bindClosePanel() { if (!this.data.busy) this.setData({ panel: '', video: '', videoPreview: '', overdueReason: '', isDeliverOverdue: false }); },
 bindNote(e) { if (!this.data.busy) this.setData({ note: e.detail.value }); },
 bindGoodsPaid(e) { if (!this.data.busy) this.setData({ goodsPaid:e.detail.value }); },
 bindDeliveryLocation(e) {
  const field = e.currentTarget.dataset.field;
  if (!this.data.busy && ['building','floor','landmark'].includes(field)) this.setData({ [field]:e.detail.value });
 },
 bindOverdueReasonInput(e) { if (!this.data.busy) this.setData({ overdueReason: e.detail.value }); },
 bindOverdueDate(e) { if (!this.data.busy) this.setData({ overdueDate: e.detail.value }); },
 bindOverdueTime(e) { if (!this.data.busy) this.setData({ overdueTime: e.detail.value }); },
 bindOverdueChip(e) { if (!this.data.busy) this.setData({ overdueReason: e.currentTarget.dataset.reason }); },
 bindReasonChip(e) { if (!this.data.busy) this.setData({ note: e.currentTarget.dataset.reason }); },
 // 两种送达方式：放置指定位置需要凭证照片，当面交付由发布人确认收货。
 bindDeliveryMode(e) { if (this.data.busy) return; const mode = e.currentTarget.dataset.mode === 'face' ? 'face' : 'place'; this.setData({ deliveryMode: mode }); },
 // 凭证：照片与视频二选一，共用同一个「添加凭证」入口，避免两个重复的相机图标打架。
 bindAddProof() {
  if (this.data.busy || !this.data.panel) return;
  this._openProofSourceSheet();
 },
 _openProofSourceSheet() {
  if (this.data.busy || !this.data.panel) return;
  const choices = [{ label: '拍照', source: 'camera', media: 'image' }, { label: '从相册选择照片', source: 'album', media: 'image' },
    { label: '录制 15 秒视频', source: 'camera', media: 'video' }, { label: '从相册选择视频', source: 'album', media: 'video' }];
  Dialog.showActionSheet({ itemList: choices.map(x => x.label), success: r => {
   const item = choices[r.tapIndex];
   if (!item || this.data.busy || !this.data.panel) return;
   if (item.media === 'image') return this._pickPhotos(item.source);
   if (this.data.images.length) {
    Dialog.showModal({ title: '改用视频凭证', content: '照片和视频只能选一种，添加视频会清空已选的 ' + this.data.images.length + ' 张照片。', confirmText: '改用视频', cancelText: '取消', success: m => {
     if (!m.confirm || this.data.busy || !this.data.panel) return;
     this._pickVideo(item.source);
    } });
    return;
   }
   this._pickVideo(item.source);
  } });
 },
 _pickPhotos(source) {
  if (this.data.busy || !this.data.panel) return;
  const remain = 10 - this.data.images.length;
  if (remain <= 0) return;
  const panel = this.data.panel;
  wx.chooseMedia({ count: remain, mediaType: ['image'], sizeType: ['compressed'], sourceType: [source || 'album'], success: async r => {
   if (this.data.busy || this.data.panel !== panel) return;
   const paths = (r.tempFiles || []).map(file => file.tempFilePath).filter(Boolean);
   if (!paths.length) return;
   if (this.data.video) {
    this.setData({ busy:true });
    try {
     const images = await Ops.upload(paths,this.data.id);
     if (this._visible && this.data.panel === panel) this.setData({ images, imagePreviews:Object.fromEntries(images.map((id, index) => [id,paths[index]])), video:'', videoPreview:'' });
    } catch (e) { if (this._visible) Ops.error(e); }
    finally { this.setData({ busy:false }); }
   } else this.setData({ images: this.data.images.concat(paths).slice(0, 10) });
  } });
 },
 _pickVideo(source) {
  if (this.data.busy || !this.data.panel) return;
  wx.chooseMedia({ count: 1, mediaType: ['video'], maxDuration: 15, camera: 'back', sourceType: [source || 'album'], success: async r => {
   const file = (r.tempFiles || [])[0];
   if (!file || !file.tempFilePath || this.data.busy || !this.data.panel) return;
   if (Number(file.duration || 0) > 16) return wx.showToast({ title: '视频不能超过15秒', icon: 'none' });
   if (Number(file.size || 0) > 20 * 1024 * 1024) return wx.showToast({ title: '视频不能超过20MB', icon: 'none' });
   if (!this.data.images.length) {
    this.setData({ video: file.tempFilePath, videoPreview: file.tempFilePath });
    return;
   }
   const panel = this.data.panel;
   this.setData({ busy:true });
   try {
    const [video] = await Ops.uploadVideo([file.tempFilePath],this.data.id);
    if (video && this._visible && this.data.panel === panel) this.setData({ video, videoPreview:file.tempFilePath, images:[], imagePreviews:{} });
   } catch (e) { if (this._visible) Ops.error(e); }
   finally { this.setData({ busy:false }); }
  } });
 },
 bindImages(source) { return this._pickPhotos(typeof source === 'string' ? source : ''); },
 bindRemoveImage(e) { if (this.data.busy) return; this.setData({ images: this.data.images.filter((_, i) => i !== Number(e.currentTarget.dataset.index)) }); },
 // 每条凭证最多1段视频，时长不超过15秒。
 bindVideo(source) { return this._pickVideo(typeof source === 'string' ? source : ''); },
 bindRemoveVideo() { if (!this.data.busy) this.setData({ video: '', videoPreview: '' }); },
 bindPreviewVideo() { const src = this.data.videoPreview || this.data.video; if (src) wx.previewMedia({ sources: [{ url: src, type: 'video' }] }); },
 async bindConfirm(e) {
  const action = e.currentTarget.dataset.action, ui = this.data.detailUI;
  if (!ui || this.data.busy || this.data.loading || this.data.error || this._confirming || !(['pickup', 'deliver', 'confirm'].includes(action) && ui.primary === action || action === 'cancel' && ui.canCancel)) return;
  this._confirming = true;
  try {
   const prompts = {
    pickup: { title: '确认已取件', content: '确认已经取齐或购齐本单所有物品吗？接下来请上传凭证（照片或视频），提交后进入配送中。', confirmText: '上传凭证' },
    deliver: { title: '确认已送达', content: '确认已将本单所有包裹送到收件地址吗？接下来选择送达方式并提交凭证，提交后通知发布者确认收货。', confirmText: '提交凭证' },
    confirm: { title: '确认收货', content: '请先核对包裹、数量和外观是否无误。确认后将触发报酬分账；银行卡不会立即到账，可结算款项按账户安排在次日或下一个工作日分批打款，实际到账以支付机构和银行处理为准。' },
    cancel: { title: '取消订单', content: '发布者可在取件前取消，不收违约金。取消后订单关闭、不重新上架，已支付金额将申请原路退回，到账以支付机构和银行处理为准。确定取消吗？' }
   };
   const result = await new Promise(resolve => Dialog.showModal({ ...prompts[action], success: resolve, fail: () => resolve({ confirm: false }) }));
   if (!result.confirm || !this._visible) return;
   if (action === 'confirm') return this._startConfirmGate();
   if (action === 'deliver' || action === 'pickup') return this.bindPanel({ currentTarget: { dataset: { action } } });
   await this.perform(action);
  } finally { if (!this.data.confirmGate) this._confirming = false; }
 },
 _clearConfirmTimer() { if (this._confirmTimer) { clearInterval(this._confirmTimer); this._confirmTimer = null; } },
 _startConfirmGate() {
  this._clearConfirmTimer();
  this.setData({ confirmGate: true, confirmCountdown: 5 });
  this._confirmTimer = setInterval(() => {
   const left = Math.max(0, Number(this.data.confirmCountdown || 0) - 1);
   this.setData({ confirmCountdown: left });
   if (!left) this._clearConfirmTimer();
  }, 1000);
 },
 bindGateCancel() { this._clearConfirmTimer(); this._confirming = false; this.setData({ confirmGate: false, confirmCountdown: 0 }); },
 async bindGateConfirm() {
  if (!this._visible || !this.data.confirmGate || this.data.confirmCountdown > 0 || this.data.busy) return;
  this._clearConfirmTimer(); this.setData({ confirmGate: false });
  try { await this.perform('confirm'); } finally { this._confirming = false; }
 },
 async bindSubmitPanel() {
  if (!this.data.panel || this.data.busy || this.data.pickupGate) return;
 if (this.data.panel === 'pickup' && this.data.detailUI.priceAdjust && this.data.detailUI.priceAdjust.awaitingPayment) return;
 const placeProof = this.data.deliveryMode !== 'face';
 const deliveryPanel = ['deliver', 'update_proof'].includes(this.data.panel);
 // 放置指定位置必须有说明与凭证；当面交付由发布人确认收货，凭证与说明都可以留空。
 // 凭证为照片与视频二选一，二者有其一即可提交。
 const needsProof = this.data.panel === 'pickup' || deliveryPanel && placeProof;
 const needsLocation = placeProof && (this.data.panel === 'deliver' || this.data.panel === 'update_proof' && this.data.mail?.MAIL_DELIVERY_PROOF?.location);
 const needsNote = ['cancel_reason', 'release_reason'].includes(this.data.panel) || deliveryPanel && placeProof && !needsLocation;
 const hasProof = this.data.images.length > 0 || !!this.data.video;
 const goodsPanel = this.data.panel === 'buy_receipt' || this.data.panel === 'pickup' && this.data.detailUI?.serviceType === 'buy';
 if (goodsPanel && (!/^\d{1,5}(?:\.\d{1,2})?$/.test(this.data.goodsPaid) || !(Number(this.data.goodsPaid)>0 && Number(this.data.goodsPaid)<=10000) || !this.data.images.length || this.data.video)) {
  Ops.error(new Error('请填写实际商品款并上传小票照片')); return;
 }
 if (needsLocation && ['building','floor','landmark'].some(key=>!String(this.data[key] || '').trim())) {
  Ops.error(new Error('请填写楼栋、楼层和具体参照物')); return;
 }
 if (needsNote && !this.data.note.trim()) {
  const msg = this.data.panel === 'cancel_reason' ? '请填写取消原因' : this.data.panel === 'release_reason' ? '请填写释放理由' : '请填写送达位置与物品情况';
  Ops.error(new Error(msg)); return;
 }
 if (this.data.panel === 'overdue_reason') {
  if (!String(this.data.overdueReason || '').trim()) { Ops.error(new Error('请填写超时理由')); return; }
  if (!this.data.overdueDate || !this.data.overdueTime) { Ops.error(new Error('请选择新的预计到达日期和时间')); return; }
  await this.perform('overdue_reason'); return;
 }
 if (this.data.panel === 'deliver') this._checkDeliverDeadline();
 if (this.data.panel === 'deliver' && this.data.isDeliverOverdue && !String(this.data.overdueReason || '').trim()) {
  Ops.error(new Error('订单已超时，请填写超时送达理由')); return;
 }
 if (needsProof && !hasProof) { Ops.error(new Error(this.data.panel === 'pickup' ? '取件请上传至少1张凭证照片或1段视频' : '请至少上传1张凭证照片或1段视频，或改为当面交付')); return; }
  // 快递代取：手动确认包裹大小与价格后才提交取件凭证。
  if (this.data.panel === 'pickup' && this.data.detailUI && this.data.detailUI.serviceType === 'take') return this._startPickupGate();
  await this.perform(this.data.panel);
 },
 _checkDeliverDeadline() {
  const deadline = Number(this.data.mail && this.data.mail.MAIL_DUE_TIME);
  if (!(deadline > 0 && Date.now() > deadline)) return false;
  if (!this.data.isDeliverOverdue) this.setData({ isDeliverOverdue: true, overdueReason: this.data.overdueReason || this.data.detailUI.overdueDelivery && this.data.detailUI.overdueDelivery.reason || '' });
  return true;
 },
 _startPickupGate() { this.setData({ pickupGate: true }); },
 bindPickupGateCancel() {
  if (!this.data.pickupGate || this.data.busy) return;
  this.setData({ pickupGate: false });
 },
 async bindPickupGateConfirm() {
  if (!this._visible || !this.data.pickupGate || this.data.busy || this.data.panel !== 'pickup') return;
  this.setData({ pickupGate: false });
  await this.perform('pickup');
 },
 // 公共详情页的「前往处理」入口；本页已就地展示调价操作，无需跳转。
 bindManageTap() {},
 bindOpenPriceSheet() {
  const ui = this.data.detailUI;
  if (!ui || !ui.priceAdjust || !ui.priceAdjust.canPropose || this.data.busy) return;
  this.setData({ priceSheet: true, priceValue: '', priceReason: '', priceImage: '', priceVideo: '' });
 },
 bindClosePriceSheet() { if (!this.data.busy) this.setData({ priceSheet: false }); },
 bindPriceInput(e) { this.setData({ priceValue: String(e.detail.value || '').trim() }); },
 bindPriceReasonInput(e) { this.setData({ priceReason: e.detail.value }); },
 bindPriceReasonChip(e) { if (!this.data.busy) this.setData({ priceReason: e.currentTarget.dataset.reason }); },
 bindPriceEvidence() {
  if (this.data.busy || !this.data.priceSheet) return;
  wx.chooseMedia({ count:1, mediaType:['image','video'], maxDuration:15, sourceType:['camera','album'], success: result => {
   const file = (result.tempFiles || [])[0];
   if (!file || !file.tempFilePath || this.data.busy || !this.data.priceSheet) return;
   if (file.fileType === 'video' || result.type === 'video') {
    if (Number(file.duration) > 16 || Number(file.size) > 20 * 1024 * 1024) return wx.showToast({ title:'视频最长15秒，最大20MB', icon:'none' });
    this.setData({ priceVideo:file.tempFilePath, priceImage:'' });
   } else this.setData({ priceImage:file.tempFilePath, priceVideo:'' });
  } });
 },
 bindRemovePriceEvidence() { if (!this.data.busy) this.setData({ priceImage:'', priceVideo:'' }); },
 async bindSubmitPrice() {
  const ui = this.data.detailUI;
  if (this.data.busy || this._performing || !ui || !ui.priceAdjust || !ui.priceAdjust.canPropose) return;
  const price = this.data.priceValue, reason = String(this.data.priceReason || '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(price)) return Ops.error(new Error('请填写有效的新费用（最多两位小数）'));
  if (Number(price) <= Number(ui.fee)) return Ops.error(new Error('新费用须高于当前费用 ¥' + ui.fee));
  if (!reason) return Ops.error(new Error('请填写调价理由'));
  await this._priceCommand('mail/price_propose', { id: this.data.id, price, reason }, '已发送给发布人', () => this.setData({ priceSheet: false }));
 },
 async bindPriceRespond(e) {
  const decision = e.currentTarget.dataset.decision, ui = this.data.detailUI, mail = this.data.mail;
  const canDo = ui && ui.priceAdjust && (ui.priceAdjust.canRespond || decision === 'reject' && ui.priceAdjust.canCancelSupplement);
  if (!['agree', 'reject'].includes(decision) || !canDo || this.data.busy) return;
  const isAdapay = mail && mail.MAIL_PAYMENT_MODE === 'adapay';
  const content = decision === 'agree'
   ? (isAdapay ? '同意后需另付一笔补差价 ¥' + ui.priceAdjust.delta + '（两笔合并显示在本单），确定同意并支付吗？' : '同意后本单费用将由 ¥' + ui.priceAdjust.from + ' 调整为 ¥' + ui.priceAdjust.to + '，确定同意吗？')
   : '拒绝后本单仍按 ¥' + ui.priceAdjust.from + ' 计费，确定拒绝吗？';
  const result = await new Promise(resolve => Dialog.showModal({ title: decision === 'agree' ? '同意调价' : '拒绝调价', content, success: resolve, fail: () => resolve({ confirm: false }) }));
  if (!result.confirm || !this._visible) return;
  if (this._performing) return;
  this._performing = true; this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this)) return;
   const res = await Ops.command('mail/price_respond', { id: this.data.id, decision, quote:ui.priceAdjust.quote });
   invalidateOrderLists();
   if (decision === 'agree' && isAdapay && res && res.requiresPayment) {
    try {
     await require('../../../biz/payment_biz.js').paySupplement(this.data.id, res.payNo || '');
     if (this._visible) wx.showToast({ title: '补差价支付成功' });
    } catch (payErr) {
     if (this._visible) Ops.error(payErr);
    }
    if (this._visible) await this.load();
    return;
   }
   if (this._visible) { await this.load(); wx.showToast({ title: decision === 'agree' ? '已同意调价' : '已拒绝调价' }); }
  } catch (err) { if (this._visible) { Ops.error(err); await this.load(); } }
  finally { this._performing = false; if (this._visible) this.setData({ busy: false }); else this.data.busy = false; }
 },
 async bindPaySupplementTap() {
  const ui = this.data.detailUI;
  if (!ui || !ui.priceAdjust || !ui.priceAdjust.canPaySupplement || this.data.busy || this._performing) return;
  this._performing = true; this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this)) return;
   await require('../../../biz/payment_biz.js').paySupplement(this.data.id, ui.priceAdjust.payNo || '');
   invalidateOrderLists();
   if (this._visible) { await this.load(); wx.showToast({ title: '补差价支付成功' }); }
  } catch (err) { if (this._visible) { Ops.error(err); await this.load(); } }
  finally { this._performing = false; if (this._visible) this.setData({ busy: false }); else this.data.busy = false; }
 },
 async _priceCommand(route, params, toast, done) {
  if (this._performing) return;
  this._performing = true; this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this)) return;
   if (route === 'mail/price_propose') {
    if (this.data.priceImage) params.images = await Ops.upload([this.data.priceImage]);
    if (this.data.priceVideo) params.videos = await Ops.uploadVideo([this.data.priceVideo]);
   }
   await Ops.command(route, params);
   invalidateOrderLists();
   if (this._visible) { if (done) done(); await this.load(); wx.showToast({ title: toast }); }
  } catch (e) { if (this._visible) { Ops.error(e); await this.load(); } }
  finally { this._performing = false; if (this._visible) this.setData({ busy: false }); else this.data.busy = false; }
 },
 async bindModifyRespond(e) {
  const decision = e.currentTarget.dataset.decision, ui = this.data.detailUI;
  if (!['agree', 'reject'].includes(decision) || !ui || !ui.modifyRequest || !ui.modifyRequest.canRespond || this.data.busy) return;
  const agree = decision === 'agree';
  const content = agree
   ? '同意后按新要求继续配送。' + (ui.modifyRequest.timeChanged ? '\n原送达：' + ui.modifyRequest.oldExpect + '\n新送达：' + ui.modifyRequest.newExpect : '') + '\n确定同意吗？'
   : '不同意将释放本单及接单名额；如接单截止已过，订单取消并退款。确定不同意吗？';
  const result = await new Promise(resolve => Dialog.showModal({ title: agree ? '同意修改订单' : '不同意并释放订单', content, success: resolve, fail: () => resolve({ confirm: false }) }));
  if (!result.confirm || !this._visible) return;
  await this._priceCommand('mail/modify_respond', { id: this.data.id, decision, application:ui.modifyRequest.id }, agree ? '已同意修改订单' : '已拒绝修改申请');
 },
 async perform(action, correctionImage = '') {
  const ui = this.data.detailUI;
  if (this.data.busy || this.data.loading || this.data.error || !this.data.mail || !ui || this._performing) return;
  const allowed = ['pickup', 'deliver', 'confirm'].includes(action) && ui.primary === action
   && !(action === 'pickup' && ui.priceAdjust && ui.priceAdjust.awaitingPayment)
   || action === 'update_proof' && this._visible && ui.canUpdateProof
   || action === 'buy_receipt' && this._visible && ui.canAddGoodsReceipt
   || (action === 'cancel' || action === 'cancel_reason') && ui.canCancel
   || action === 'release_reason' && ui.canRelease
   || action === 'overdue_reason' && ui.canExplainOverdue
   || action === 'correct_pickup' && ui.canCorrectPickup;
  if (!allowed) return;
  // Acquire the lock before awaiting login; repeated taps must not create parallel uploads.
  this._performing = true;
  this.setData({ busy: true });
  try {
   if (!await PassportBiz.loginMustCancelWin(this)) return;
   const params = { id: this.data.id };
   if (action === 'cancel_reason' || action === 'release_reason') params.note = this.data.note.trim();
   if (action === 'overdue_reason') {
    params.reason = String(this.data.overdueReason || '').trim();
    params.eta = this.data.overdueDate + ' ' + this.data.overdueTime;
   }
   if (action === 'correct_pickup') {
    params.step = correctionImage ? 'repick' : 'return';
    params.images = correctionImage ? await Ops.upload([correctionImage],this.data.id) : [];
   }
   if (action === 'pickup' || action === 'buy_receipt') {
    params.note = this.data.note.trim();
    params.images = await Ops.upload(this.data.images,this.data.id);
    if (ui.serviceType === 'buy') params.goodsPaid = this.data.goodsPaid;
    if (action === 'pickup') params.videos = await Ops.uploadVideo(this.data.video ? [this.data.video] : [],this.data.id);
   }
   if (action === 'deliver' || action === 'update_proof') {
    params.note = this.data.note.trim();
    params.images = await Ops.upload(this.data.images,this.data.id);
    params.mode = this.data.deliveryMode === 'face' ? 'face' : 'place';
    if (params.mode === 'place' && this.data.building) {
     for (const key of ['building','floor','landmark']) params[key] = this.data[key].trim();
    }
    params.videos = await Ops.uploadVideo(this.data.video ? [this.data.video] : [],this.data.id);
    if (action === 'deliver' && this._checkDeliverDeadline()) {
     params.overdueReason = String(this.data.overdueReason || '').trim();
     if (!params.overdueReason) throw new Error('订单已超时，请填写超时送达理由');
    }
   }
   const route = { correct_pickup: 'mail/correct_pickup', pickup: 'mail/pickup', buy_receipt:'mail/buy_receipt', deliver: 'mail/deliver', update_proof: 'mail/update_proof', confirm: 'mail/finish', cancel: 'mail/cancel', cancel_reason: 'mail/cancel', release_reason: 'mail/release', overdue_reason: 'mail/overdue_reason' }[action];
   await Ops.command(route, params);
   invalidateOrderLists();
   if (this._visible) { this.setData({ panel: '' }); await this.load(); wx.showToast({ title: action === 'update_proof' ? '凭证已更新' : action === 'release_reason' ? '订单已释放' : action === 'overdue_reason' ? '已提交超时说明并通知发布者' : '操作成功' }); }
  } catch (e) {
   if (this._visible) {
    if (action === 'deliver' && /超时送达理由/.test(e.msg || e.message || '')) this.setData({ isDeliverOverdue:true });
    Ops.error(e);
    await this.load();
   }
  }
  finally { this._performing = false; if (this._visible) this.setData({ busy: false }); else this.data.busy = false; }
 }
});
