const Dialog = require('../../../../../helper/dialog_helper.js');
const Guide = require('../../../biz/form_guide_biz.js');
const ProfileBiz = require('../../../biz/profile_biz.js');
const Address = require('../../../biz/address_biz.js');
const Deadline = require('../../../biz/deadline_biz.js');
const MailUI = require('../../../biz/mail_ui_biz.js');
const Ops = require('../../../biz/operations_biz.js');
const pageHelper = require('../../../../../helper/page_helper.js');
const cloudHelper = require('../../../../../helper/cloud_helper.js');
const contentCheckHelper = require('../../../../../helper/content_check_helper.js');
const MailBiz = require('../../../biz/mail_biz.js');
const validate = require('../../../../../helper/validate.js');
const PublicBiz = require('../../../../../comm/biz/public_biz.js');
const ProjectBiz = require('../../../biz/project_biz.js');
const PassportBiz = require('../../../../../comm/biz/passport_biz.js');

// 展示与提交费用使用服务端配置，不在配置失败时套用本地价格。
// 与价格档对应的预估重量(kg)，仅用于表单中"预估重量"字段
const MAIL_WEIGHTS = [1, 3, 5];
const Plugins = require('../../../biz/order_plugins.js');
const SERVICE_NAMES = Plugins.names;
// 「参考」弹窗内容，仅用于页面展示，不进入订单数据。
const SIZE_GUIDE = [
	{ mark: 'small', title: '小件 · 起步价', size: '长宽高相加不超过 40cm，重量 3kg 以内。',
		examples: '标准快递文件袋、手机盒、一包衣服、一本书、一支洗面奶、一盒面膜。',
		scene: '单手就能轻松拿着走回宿舍，甚至可以揣进背包里。' },
	{ mark: 'medium', title: '中件 · 标准价', size: '长宽高相加在 40cm - 80cm 之间，重量 3kg - 10kg。',
		examples: '标准鞋盒、一台笔记本电脑包装箱、一整箱抽纸（12卷装）、一箱牛奶（12盒装）、一袋猫砂。',
		scene: '需要双手抱着，或者需要找个大塑料袋拎着，步行稍微有点重，骑自行车可以放在车筐或踏板上。' },
	{ mark: 'large', title: '大件 · 加价件（可在每件包裹里自定义价格）', size: '任何一边超过 50cm，或长宽高相加超过 80cm，重量 10kg 以上。',
		examples: '大号整理箱、小型家电（微波炉、小洗衣机）、整箱矿泉水（24瓶）、大号毛绒玩具、组装家具包裹。' },
];

// 跑腿费下限（元），与云端 order_plugins/parcel.js 的 MIN_FEE 一致，页面上写明「1元起步」。
// 每件价格最多两位小数，整数最多 5 位（云端每件和整单合计都不超过 10000 元，含上楼费）：输入时去掉开头的 0 和多余小数点；
// 离开输入框时自动补全两位小数，清空则恢复参考价。
const MIN_FEE = 1;
const MAX_FEE = 10000;
// 与云端 order_plugins/parcel.js 一致：每单最多 10 张取件截图，每件取件码最多 200 字。
const MAX_PROOF_IMAGES = 10;
const MAX_CODE_LENGTH = 200;
function feeInput(raw) {
	const text = String(raw == null ? '' : raw).replace(/[^\d.]/g, '').replace(/^[0.]+/, '');
	const dot = text.indexOf('.');
	const whole = (dot < 0 ? text : text.slice(0, dot)).slice(0, 5);
	return dot < 0 ? whole : whole + '.' + text.slice(dot + 1).replace(/\./g, '').slice(0, 2);
}
function feeComplete(value, fallback) {
	const text = feeInput(value);
	return text ? Number(text).toFixed(2) : String(fallback || '');
}

// 订单里保存的上楼费；只有快递代取且选了「需要送上楼」才有值，老订单与非快递代取为 0。
function serviceTypeTip(obj) { const tip = Number(obj && obj.tip); return (obj && (obj.serviceType || 'take') === 'take' && obj.upstairs === true) && Number.isFinite(tip) && tip > 0 ? Math.round(tip * 100) / 100 : 0; }

module.exports = {
	data: {
		isLoad: false,
		serviceType: 'take', serviceName: '快递代取', serviceForm:'parcel-fields',
		serviceState: { kind: 'loading', canPublish: false }, serviceOpen: require('../../../biz/customer_service_biz.js').OPEN, campusIndex: 0,
		packageTypes: [
			{ mark: 'small', label: '小件', price: '2.00', count: 0 },
			{ mark: 'medium', label: '中件', price: '4.00', count: 0 },
			{ mark: 'large', label: '大件', price: '8.00', count: 0 },
		],
		totalCount: 0,
		totalFee: '0.00',
        customPrice: '',
		urgent: false,
		riderGender: 'any',
		upstairs: false,
		tip: 0,
		tipInput: '',
		tipError: '',
		payTotal: '0.00',
		sizeGuide: SIZE_GUIDE,
		sizeGuideMark: '',
		sizeGuideItem: null,
	expectLead: 0,
	endAtInput: '',
	payConfirmVisible: false,
	payConfirmSummary: null,
	config:null,campuses:[],campus:'',configError:false,loadError:'',pageLoading:false,submitting:false,hasPendingSubmission:false,lockPricing:false,modifyMode:false,modifyStatus:0,lockPickup:false,modifyCrossStation:false,modifyNeedsConfirmation:false,modifyTimeChanged:false,releaseEndAt:'',
		proofImages: [], proofPreview:{}, packageItems: [], profileContacts: [], profileAddresses: [], contactPickerVisible: false, addressPickerVisible: false,
		mailValues: {
			code: '',
			address2: '',
			poster: '',
			tel: '',
			tel2: '',
			desc: '',
		},
		packagePickupVisible: false, packagePickupId: '', packagePickupNumber: 0, packagePickupDraft: '', packagePickupError: '',
		pickupStations: Address.PICKUP_STATIONS,
		profileAddressIndex: -1, profileContactIndex: -1,
	},

	_defaultEndAt: function (now = Date.now(), preset = '2h') {
		const minute = Deadline.MINUTE;
		let target = now + 120 * minute;
		if (preset === '30m') target = now + 30 * minute;
		else if (preset === '1h') target = now + 60 * minute;
		else if (preset === 'tonight') {
			const today = Deadline.format(now).slice(0, 10);
			const night = Date.parse(today + 'T22:00:00+08:00');
			target = night > now + 10 * minute ? night : night + 86400000;
		}
		target = Math.ceil(target / minute) * minute;
		return Deadline.format(target);
	},
	/** 代取/代送初始 0 件由用户自选；代买没有件数选择器，内部固定 1 件用于承载购买地点与跑腿费。 */
	_initialCount: function (serviceType) {
		return serviceType === 'buy' ? 1 : 0;
	},

	onLoad: async function (options) {
		ProjectBiz.initPage(this);
		if (!options || !options.embedded) { if (!await PassportBiz.loginForPublish(this, 'back')) return; }

		// 编辑模式：带上 id 参数时，从云端拉取原订单回填表单
		const editId = (options && options.id) || '';
		const modifyMode = !!(options && options.mode === 'modify');
		const serviceType = options && SERVICE_NAMES[options.service] ? options.service : 'take';
		// 代取/代送的包裹由用户自选，初始 0 件；代买没有件数选择器，固定按 1 件内部计费。
		const initialCount = this._initialCount(serviceType);
		const initialTypes = this.data.packageTypes.map((x, i) => ({ ...x, count: i === 0 ? initialCount : 0 }));
		this.setData({ editId, modifyMode, serviceType, serviceName: SERVICE_NAMES[serviceType], serviceForm:Plugins.get(serviceType).form,
			packageTypes: initialTypes, totalCount: initialCount, totalFee: initialCount ? initialTypes[0].price : '0.00' });

		const formData = MailBiz.initFormData();
		// The client validator expects the category id in string form.
		formData.formCateId = String(formData.formCateId || '');
		// Keep the shared field definitions, but code and screenshot are an either/or pair here.
		formData.fields = formData.fields.map((field) => {
			const copy = Object.assign({}, field, { ext: Object.assign({}, field.ext || {}) });
			if (copy.mark === 'code') copy.must = false;
            if (copy.mark === 'img') copy.max = 10;
            if (copy.mark === 'price') copy.title = '跑腿费用(元)';
			return copy;
		});
		formData.fields.push(
			{ mark: 'small', title: '小件数量', type: 'int', must: false },
			{ mark: 'medium', title: '中件数量', type: 'int', must: false },
			{ mark: 'large', title: '大件数量', type: 'int', must: false },
			{ mark: 'urgent', title: '加急订单', type: 'switch', must: false },
			{ mark: 'riderGender', title: '骑手性别', type: 'text', must: false },
			{ mark: 'upstairs', title: '送上楼', type: 'switch', must: false }
		);
		formData.formForms = [
			{ mark: 'title', title: '任务名称', type: 'text', val: SERVICE_NAMES[serviceType] },
			{ mark: 'num', title: '快递件数', type: 'int', val: String(initialCount) },
			{ mark: 'weight', title: '预估重量(kg)', type: 'int', val: '1' },
			{ mark: 'price', title: '代取费用(元)', type: 'digit', val: initialCount ? '2.00' : '0.00' },
			{ mark: 'code', title: '取件码', type: 'textarea', val: '' },
			{ mark: 'img', title: '相关图片', type: 'image', val: [] },
			{ mark: 'address2', title: '收件地址', type: 'textarea', val: '' },
			{ mark: 'poster', title: '联系人', type: 'text', val: '' },
			{ mark: 'tel', title: '手机号', type: 'mobile', val: '' },
			{ mark: 'tel2', title: '第二联系方式', type: 'text', val: '' },
			{ mark: 'desc', title: '备注', type: 'textarea', val: '' },
			{ mark: 'small', title: '小件数量', type: 'int', val: String(initialCount) },
			{ mark: 'medium', title: '中件数量', type: 'int', val: '0' },
			{ mark: 'large', title: '大件数量', type: 'int', val: '0' },
			{ mark: 'urgent', title: '加急订单', type: 'switch', val: false },
			{ mark: 'riderGender', title: '骑手性别', type: 'text', val: 'any' },
			{ mark: 'upstairs', title: '送上楼', type: 'switch', val: false },
		];

		this.setData(Object.assign(formData, {
			isLoad: false,
			formEnd: '',
			endAtInput: this._defaultEndAt(Date.now(), '2h'),
		}));

		// 动态设置导航栏标题
		if (!options || !options.embedded) wx.setNavigationBarTitle({ title: modifyMode ? '修改订单信息' : (editId ? '编辑' : '发布') + this.data.serviceName });

		this._formReady = true;
		this._refreshPendingSubmission();
		await Promise.all([this._loadProfileDefaults(), this.bindRetryLoad()]);
 },
 async _loadProfileDefaults() {
  const version = this._profileLoadVersion = (this._profileLoadVersion || 0) + 1;
  try {
   if (!PassportBiz.getToken()) return;
   const user = await cloudHelper.callCloudData('passport/my_detail', {}, { hint: false });
   if (!user || version !== this._profileLoadVersion) return;
   const profile = ProfileBiz.readProfile(user);
   this._profileCampus = profile.campus;
   this._registeredMobile = String(user.USER_MOBILE || '').trim();
   this._profileDefaults = { address2: profile.address2, poster: profile.poster, tel: this._registeredMobile, tel2: profile.tel2 };
   this._setFormVal('tel', this._registeredMobile);
   this.setData({ profileContacts: profile.contacts, profileAddresses: profile.addresses });
   if (!this.data.editId) {
    Object.keys(this._profileDefaults).forEach(mark => {
     if (!this._profileEdited || !this._profileEdited[mark]) this._setFormVal(mark, this._profileDefaults[mark]);
    });
    if (!this._campusEdited && this.data.campuses.includes(profile.campus)) this.setData({ campus: profile.campus, campusIndex: this.data.campuses.indexOf(profile.campus) });
   }
  } catch (e) { console.warn('[mail_add] profile defaults unavailable', e); }
 },
 async bindRetryLoad() {
  if (!this._formReady || this._loadingPage || this._submitting) return;
  this._loadingPage = true;
  this.setData({ pageLoading: true, configError: false, loadError: '' });
  try {
   const config = await Ops.get('operations/config');
   if (config && config.paymentMode === 'unavailable' && !this.data.editId) {
    throw new Error('微信支付配置未通过校验，请联系管理员');
   }
   const prices = config && [config.smallPrice, config.mediumPrice, config.largePrice];
   if (!config || typeof config.enabled !== 'boolean' || !['offline','wechat','adapay','unavailable'].includes(config.paymentMode)
    || !prices.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100)
    || !Number.isInteger(config.maxPackages) || config.maxPackages < 1
    || !Array.isArray(config.campuses) || !config.campuses.length
    || config.campuses.some(x => typeof x !== 'string' || !x.trim())) {
    throw new Error('运营配置不完整，请联系管理员检查价格与服务校区');
   }
   this._prices = prices;
   if (config.locations) {
    this.setData({ pickupStations: config.locations.pickupStations || [] });
    if (Address.configure) Address.configure(config.locations);
   }
   this.setData({ serviceState: MailUI.service(config) });
   const preferredCampus = !this._campusEdited && this._profileCampus && config.campuses.includes(this._profileCampus) ? this._profileCampus : this.data.campus;
   this.setData({ config, campuses: config.campuses,
    campus: config.campuses.includes(preferredCampus) ? preferredCampus : config.campuses[0],
    campusIndex: Math.max(0, config.campuses.indexOf(preferredCampus)),
    expectLead: this._expectLead(config, this.data.urgent) });
   if (!this.data.editId && !this._endAtEdited && !this._defaultDeadlineConfigured) {
    this.setData({ endAtInput: this._defaultEndAt(Date.now(), '2h') });
   }
   this._defaultDeadlineConfigured = true;
   if (this.data.mailValues) {
    ['address2','poster','tel','tel2'].forEach(mark => { if ((!this._profileEdited || !this._profileEdited[mark]) && this._profileDefaults && !this.data.mailValues[mark] && this._profileDefaults[mark]) this._setFormVal(mark, this._profileDefaults[mark]); });
   }
   if (this.data.editId && !this._editLoaded) {
    await this._loadForEdit(this.data.editId);
    this._editLoaded = true;
   }
   this.setData({ packageTypes: this.data.packageTypes.map((x, i) => ({ ...x, price: prices[i].toFixed(2) })) }); this._syncPackageItems(this.data.packageItems); this._refreshFee();
   this.setData({ isLoad: true });
  } catch (e) {
   console.error('[mail_add] load', e);
   this.setData({ configError: true, loadError: e && (e.msg || e.message) || '加载失败，请稍后重试' });
  } finally {
   this._loadingPage = false;
   this.setData({ pageLoading: false });
  }
 },
  async onShow() {
   this._refreshPendingSubmission();
   if (this.data.config) this.setData({ serviceState: MailUI.service(this.data.config) });
   if (!this._formReady) return;
   await this._loadProfileDefaults();
   const picker = this._profilePickerAfterReturn;
   this._profilePickerAfterReturn = '';
   if (picker === 'address') this.bindChooseProfileAddress();
   if (picker === 'contact') this.bindChooseProfileContact();
  },
 bindCampusChange(e) { const campusIndex = Number(e.detail.value); this._campusEdited = true; this.setData({ campusIndex, campus: this.data.campuses[campusIndex] }); },
 bindServiceHelpTap() { require('../../../biz/customer_service_biz.js').openCustomerService(); },
 bindSettlementTap() { Dialog.showModal({ title: (this.data.config.paymentMode === 'wechat' || this.data.config.paymentMode === 'adapay') ? '微信支付说明' : '结算说明', content: (this.data.config.paymentMode === 'wechat' || this.data.config.paymentMode === 'adapay') ? require('../../../biz/payment_biz.js').PAY_NOTICE : this.data.config.offlineNotice, showCancel: false, confirmText: '我知道了' }); },
 _packageRows(previous = this.data.packageItems, types = this.data.packageTypes) {
  const rows = [], old = Array.isArray(previous) ? previous : [], used = new Set();
  for (const type of types) {
   for (let i = 0; i < type.count; i++) {
    const index = old.findIndex((row, at) => row && row.type === type.mark && !used.has(at));
    const prior = index >= 0 ? old[index] : null;
    if (prior) used.add(index);
    let id = prior && prior.id;
    if (!id || rows.some(row => row.id === id)) {
     do { this._packageSequence = (this._packageSequence || 0) + 1; id = 'parcel-' + this._packageSequence; }
     while (old.some(row => row && row.id === id) || rows.some(row => row.id === id));
    }
    rows.push({ type: type.mark, price: type.price, code: '', note: '', images: [], pickupPoint: '', ...prior, id, label: type.label, referencePrice: type.price });
   }
  }
  return rows;
 },
 _syncPackageItems(previous) {
  const rows = this._packageRows(previous);
  this.setData({ packageItems: rows }); this._setFormVal('packages', rows);
  if (this.data.packagePickupVisible) {
   const index = rows.findIndex(row => row.id === this.data.packagePickupId);
   if (index < 0) this.bindClosePackagePickup();
   else this.setData({ packagePickupNumber: index + 1 });
  }
 },
 _refreshFee(){const reference=this.data.packageTypes.reduce((sum,x,i)=>sum+x.count*this._prices[i],0);const total=this.data.packageItems.length ? this.data.packageItems.reduce((sum,x)=>sum+(Number(x.price)||0),0) : reference;const referencePrice=reference.toFixed(2);this.setData({totalFee:total.toFixed(2),payTotal:((Math.round(total*100)+(this.data.serviceType==='take'&&this.data.upstairs?Math.round((Number(this.data.tip)||0)*100):0)+(Number(this._paidSupplementCents)||0))/100).toFixed(2),referencePrice});this._setFormVal('price',total.toFixed(2));},
 bindPackageItemInput(e){const index=Number(e.currentTarget.dataset.index);const mark=e.currentTarget.dataset.mark;if(mark==='price'&&this.data.lockPricing)return;if(mark==='pickupPoint'&&this.data.lockPickup)return;Guide.clear(this, this.data.serviceType === 'buy' ? 'purchase' : 'parcel-' + (this.data.packageItems[index] || {}).id);const value=mark==='price'?feeInput(e.detail.value):e.detail.value;let items=this.data.packageItems.map((item,i)=>i===index?{...item,[mark]:value}:item); if(mark==='code' && String(e.detail.value || '').trim() && items[index] && items[index].images && items[index].images.length){ items[index]=Object.assign({},items[index],{images:[],imagePreviews:[]}); } this.setData({packageItems:items});this._setFormVal('packages',items);if(mark==='pickupPoint')this._refreshModifyCross();if(mark==='price'){this._refreshFee();return value;}},
 bindPackagePriceBlur(e){if(this.data.lockPricing)return;const index=Number(e.currentTarget.dataset.index);const item=this.data.packageItems[index];if(!item)return;const value=feeComplete(e.detail.value,item.referencePrice);if(value===item.price)return value;const items=this.data.packageItems.map((x,i)=>i===index?{...x,price:value}:x);this.setData({packageItems:items});this._setFormVal('packages',items);this._refreshFee();return value;},
 bindCustomPrice(e){const value=String(e.detail.value||'').replace(/[^0-9.]/g,'');this.setData({customPrice:value});this._setFormVal('price',value);},

 /** 编辑模式：拉取原订单数据回填 */
	_loadForEdit: async function (id) {
		try {

			const res = await cloudHelper.callCloudSumbit('mail/view', { id }, { hint: false });

			const mail = res && res.data ? res.data : null;
			if (!mail || !mail._id) {
				throw new Error('订单不存在或已删除');
			}

			if (!mail.mypost || ![0, 1, 4].includes(mail.MAIL_STATUS)) throw new Error('该订单不可编辑，请返回订单详情');
			const modifyMode = [1, 4].includes(mail.MAIL_STATUS);
			if (modifyMode && mail.MAIL_MODIFY_REQUEST && mail.MAIL_MODIFY_REQUEST.status === 'pending') {
				throw new Error('已有待骑手确认的订单修改申请，请等待骑手处理或返回订单详情');
			}
			const modifyStatus = modifyMode ? mail.MAIL_STATUS : 0;
			const lockPickup = modifyStatus === 4;
			const lockPricing = modifyMode || mail.MAIL_PAYMENT_MODE !== 'offline';
			const obj = mail.MAIL_OBJ || {};
			const serviceType = SERVICE_NAMES[obj.serviceType] ? obj.serviceType : 'take';
			this.setData({ serviceType, serviceName: SERVICE_NAMES[serviceType], serviceForm:Plugins.get(serviceType).form });
			if (!this.data.embedded) wx.setNavigationBarTitle({ title: modifyMode ? '修改订单信息' : '编辑' + SERVICE_NAMES[serviceType] });
			const address2 = Address.orderAddress(mail);
			this.setData({campus:obj.campus||this.data.campus,campusIndex:Math.max(0,this.data.campuses.indexOf(obj.campus||this.data.campus))});
			const storedForms = Array.isArray(mail.MAIL_FORMS) ? mail.MAIL_FORMS : [];
			const findStoredFormVal = (mark, def) => {
				for (let k = 0; k < storedForms.length; k++) {
					if (storedForms[k].mark === mark) return storedForms[k].val;
				}
				return def;
			};

			// 回填：件数选择器
			const small = Number(obj.small != null ? obj.small : findStoredFormVal('small', 0)) || 0;
			const medium = Number(obj.medium != null ? obj.medium : findStoredFormVal('medium', 0)) || 0;
			const large = Number(obj.large != null ? obj.large : findStoredFormVal('large', 0)) || 0;
			const packageValue = Array.isArray(obj.packages) ? obj.packages : findStoredFormVal('packages', []);
			const storedPackages = Array.isArray(packageValue) ? packageValue : [];
			const packageTypes = [
				{ mark: 'small', label: '小件', price: '2.00', count: small },
				{ mark: 'medium', label: '中件', price: '4.00', count: medium },
				{ mark: 'large', label: '大件', price: '8.00', count: large },
			];
			// 件数至少 1（如果数据库里全是 0，兜底成 1 件小件）
			if (small + medium + large === 0) {
				packageTypes[0].count = 1;
			}

			// 回填：表单引擎的 formForms
			const findFormVal = (mark, def) => {
				return findStoredFormVal(mark, def);
			};

			const formForms = [
				{ mark: 'title', title: '快递名称', type: 'text', val: findFormVal('title', '快递代取') },
				{ mark: 'num', title: '快递件数', type: 'int', val: String(findFormVal('num', small + medium + large || 1)) },
				{ mark: 'weight', title: '预估重量(kg)', type: 'int', val: String(findFormVal('weight', 1)) },
				{ mark: 'price', title: '打赏金额(元)', type: 'digit', val: String(obj.price || findFormVal('price', '2.00')) },
				{ mark: 'code', title: '取件码', type: 'textarea', val: String(obj.code || findFormVal('code', '')) },
				{ mark: 'img', title: '相关图片', type: 'image', val: Array.isArray(findFormVal('img', [])) ? findFormVal('img', []) : [] },
				{ mark: 'address2', title: '收件地址', type: 'textarea', val: address2 },
				{ mark: 'poster', title: '联系人', type: 'text', val: String(obj.poster || findFormVal('poster', '')) },
				{ mark: 'tel', title: '手机号', type: 'mobile', val: String(obj.tel || findFormVal('tel', '')) },
				{ mark: 'tel2', title: '第二联系方式', type: 'text', val: String(obj.tel2 || findFormVal('tel2', '')) },
				{ mark: 'desc', title: '备注', type: 'textarea', val: String(obj.desc || findFormVal('desc', '')) },
				{ mark: 'small', title: '小件数量', type: 'int', val: String(packageTypes[0].count) },
				{ mark: 'medium', title: '中件数量', type: 'int', val: String(packageTypes[1].count) },
				{ mark: 'large', title: '大件数量', type: 'int', val: String(packageTypes[2].count) },
				{ mark: 'urgent', title: '加急订单', type: 'switch', val: !!obj.urgent },
				{ mark: 'riderGender', title: '骑手性别', type: 'text', val: this._riderGender(obj.riderGender) },
				{ mark: 'upstairs', title: '送上楼', type: 'switch', val: obj.upstairs === true },
			];

			// 原始文件 ID 用于编辑提交；预览使用鉴权后生成的临时地址。
			let proofImages = [];
			if (Array.isArray(obj.imgUrls)) proofImages = obj.imgUrls.filter(Boolean);
			else if (Array.isArray(obj.imgUrl)) proofImages = obj.imgUrl.filter(Boolean);
			else if (obj.imgUrl) proofImages = [obj.imgUrl];
			const proofPreview = Object.fromEntries(proofImages.map((id, i) => [id, (mail.MAIL_MEDIA && mail.MAIL_MEDIA.pickup && mail.MAIL_MEDIA.pickup[i]) || '']));
			// 逐件截图的临时地址由服务端按 packages 顺序下发，索引与 packageItems 一致。
			const packagePreviews = (mail.MAIL_MEDIA && Array.isArray(mail.MAIL_MEDIA.packages)) ? mail.MAIL_MEDIA.packages : [];
			const imageForm = formForms.find((item) => item.mark === 'img');
			if (imageForm && proofImages.length) imageForm.val = proofImages;

			// 回填：联系人信息
			const mailValues = {
				goods: obj.goods || '', buyQuantity: obj.buyQuantity || '', goodsBudget: obj.goodsBudget == null ? '' : String(obj.goodsBudget),
				code: String(obj.code || ''),
				address2,
				poster: String(obj.poster || ''),
				tel: String(obj.tel || ''),
				tel2: String(obj.tel2 || ''),
				desc: String(obj.desc || ''),
			};

			// 回填：接单截止时间
			const endAtInput = mail.end2 || (Number(mail.MAIL_END_TIME) > 0 ? Deadline.format(Number(mail.MAIL_END_TIME)) : this._defaultEndAt());
			const formEnd = String(findFormVal('formEnd', '') || '') || (Number(mail.MAIL_EXPECT_START) > 0 && Number(mail.MAIL_EXPECT_TIME) > 0
				? Deadline.format(Number(mail.MAIL_EXPECT_START)) + ' ~ ' + Deadline.format(Number(mail.MAIL_EXPECT_TIME)) : '');

			this._modifyOldFormEnd = formEnd;
			// 回填：分类
			const formCateId = String(mail.MAIL_CATE_ID || this.data.formCateId || '');

			// 总价 = 件数档位价求和（若有补差价则原单金额按基础费用核对，展示合计含已付补差价）
			// 暂停新增上楼费；仅保留历史已支付订单的费用。
			const storedTip = serviceTypeTip(obj);
			const tip = lockPricing && serviceType === 'take' ? Math.max(0,Number(obj.tip)||0) : 0;
			this._paidSupplementCents = Array.isArray(mail.MAIL_SUPPLEMENT_PAYMENTS)
				? mail.MAIL_SUPPLEMENT_PAYMENTS.filter(x => x && ['paid', 'settled'].includes(x.status)).reduce((sum, x) => sum + Number(x.amount || 0), 0)
				: 0;
			const baseYuan = lockPricing && Number(mail.MAIL_BASE_FEE) > 0 ? Number(mail.MAIL_BASE_FEE) / 100 : Number(obj.price != null ? obj.price : findFormVal('price', '2.00'));
			const payTotal = String((Number.isFinite(baseYuan) ? baseYuan : Number(findFormVal('price', '2.00'))) - (lockPricing ? 0 : storedTip));
			const totalFee = tip ? ((Math.round(Number(payTotal) * 100) - Math.round(tip * 100)) / 100).toFixed(2) : payTotal;
			const totalCount = (small + medium + large) || 1;
			// Older orders stored one pickup point for the whole order; migrate it into each parcel when editing.
			const legacyPickup = String(obj.address1 || findFormVal('address1', ''));
			this._modifyHasPackages = storedPackages.length > 0;
			this._modifyOldPoints = storedPackages.length
				? storedPackages.map(item => String(item && item.pickupPoint || obj.address1 || '').trim()).filter(Boolean)
				: [legacyPickup.trim()].filter(Boolean);
			const packageItems = this._packageRows(Array.isArray(storedPackages) ? storedPackages : [], packageTypes)
				.map((item, index) => {
					const legacy = !storedPackages.length && index === 0;
					const images = legacy ? (mailValues.code ? [] : proofImages) : (Array.isArray(item.images) ? item.images : []);
					const previews = (Array.isArray(packagePreviews[index]) && packagePreviews[index].length)
						? packagePreviews[index]
						: (legacy ? images.map((id) => proofPreview[id] || id) : []);
					return { ...item, pickupPoint: item.pickupPoint || legacyPickup, ...(legacy ? { code: mailValues.code } : {}), images, imagePreviews: previews };
				});

			this.setData({
				packageTypes,
                packageItems,
				mailValues,
				formForms,
				proofImages,
    proofPreview,
				formEnd,
				endAtInput,
				formCateId,
				totalCount,
				totalFee,
				urgent: !!obj.urgent,
				riderGender: this._riderGender(obj.riderGender),
				upstairs: obj.upstairs === true,
				tip,
				tipInput: tip ? String(tip) : '',
				tipError: '',
				payTotal: Number(payTotal).toFixed(2),
                customPrice: totalFee,
				moreRequirements: !!obj.desc,
				lockPricing,
				modifyMode,
				modifyStatus,
				lockPickup,
				modifyCrossStation: false,
                modifyNeedsConfirmation: false, modifyTimeChanged: false, releaseEndAt: '',
			}, () => {
				// form-show 没有对 forms 属性做自动重载；编辑模式下显式刷新，避免提交时仍使用默认值。
				if (this._registeredMobile !== undefined) this._setFormVal('tel', this._registeredMobile);
				const form = this.selectComponent('#cmpt-form');
				if (form && typeof form.reload === 'function') form.reload();
			});
		} catch (err) {
			console.error('[mail_add] load for edit', err);
			throw err;
		}
	},

	onPullDownRefresh: async function () {
		await this.bindRetryLoad();
		wx.stopPullDownRefresh();
	},

	url: function (e) {
		pageHelper.url(e, this);
	},

	_setFormVal: function (mark, val) {
    if (mark === 'tel' && this._registeredMobile !== undefined) val = this._registeredMobile;
    Guide.clear(this, mark);
    if (mark === 'packages') {
     const field = this.data.guideField || '';
     if (field === 'packages') Guide.clear(this);
    }
		const form = this.selectComponent('#cmpt-form');
		if (form) form.setOneFormVal(mark, val);
		if (this.data.formForms) this.setData({ formForms: this.data.formForms.map(item => item.mark === mark ? { ...item, val } : item) });
		this.setData({ ['mailValues.' + mark]: val });
	},

	_getFormVal: function (forms, mark) {
		for (let k = 0; k < forms.length; k++) {
			if (forms[k].mark === mark) return forms[k].val;
		}
		return '';
	},

	bindOpenSizeGuide: function (e) {
		const mark = e.currentTarget.dataset.mark;
		const item = (this.data.sizeGuide || []).find(guide => guide.mark === mark);
		if (!item) return;
		this.setData({ sizeGuideMark: item.mark, sizeGuideItem: item });
	},

	bindCloseSizeGuide: function () {
		this.setData({ sizeGuideMark: '', sizeGuideItem: null });
	},

	bindPackageTap: function (e) {
		if (this.data.lockPricing) return;
		const index = Number(e.currentTarget.dataset.index);
		const step = Number(e.currentTarget.dataset.step);
		const packages = this.data.packageTypes.slice();
		const nextCount = Math.max(0, packages[index].count + step);
		const currentTotal = packages.reduce((sum, item) => sum + item.count, 0);
		if (step < 0 && packages[index].count <= 0) return;
 if(step>0 && currentTotal>=this.data.config.maxPackages){wx.showToast({title:'已达到每单件数上限',icon:'none'});return;}
		packages[index] = Object.assign({}, packages[index], { count: nextCount });

		let totalCount = 0;
		let totalFee = 0;
		let totalWeight = 0;
		for (let k = 0; k < packages.length; k++) {
			totalCount += packages[k].count;
			totalFee += packages[k].count * this._prices[k];
			totalWeight += packages[k].count * MAIL_WEIGHTS[k];
		}
		this.setData({
			packageTypes: packages,
			totalCount,
			totalFee: totalFee.toFixed(2),
		});
		this._setFormVal('num', String(totalCount));
		this._setFormVal('weight', String(Math.max(1, totalWeight)));
		this._setFormVal('small', String(packages[0].count));
		this._setFormVal('medium', String(packages[1].count));
		this._setFormVal('large', String(packages[2].count));
        this._syncPackageItems(this.data.packageItems);
		this._refreshFee();
	},

	bindMailInput: function (e) {
		const mark = e.currentTarget.dataset.mark;
		if (mark === 'tel') return;
		const value = e.detail.value;
		this._profileEdited = this._profileEdited || {};
		this._profileEdited[mark] = true;
		this._setFormVal(mark, value);
	},

	bindUploadImageTap: function () {
		const left = 10 - this.data.proofImages.length;
		if (left <= 0) {
			wx.showToast({ title: '最多上传10张截图', icon: 'none' });
			return;
		}
		wx.chooseMedia({
			count: left,
			mediaType: ['image'],
			sizeType: ['compressed'],
			sourceType: ['album', 'camera'],
			success: (res) => {
				const selected = [];
				for (let k = 0; k < res.tempFiles.length; k++) {
					const file = res.tempFiles[k];
					if (!contentCheckHelper.imgTypeCheck(file.tempFilePath)) {
						wx.showToast({ title: '只能上传jpg、jpeg或png图片', icon: 'none' });
						continue;
					}
					if (!contentCheckHelper.imgSizeCheck(file.size, 1024 * 1000 * 10)) {
						wx.showToast({ title: '单张图片不能超过10M', icon: 'none' });
						continue;
					}
					selected.push(file.tempFilePath);
				}
				const images = this.data.proofImages.concat(selected).slice(0, 10);
				this.setData({ proofImages: images });
				this._setFormVal('img', images);
			},
		});
	},

	bindPreviewImage: function (e) {
		wx.previewImage({
			urls: this.data.proofImages.map(x=>this.data.proofPreview[x]||x),
			current: this.data.proofPreview[this.data.proofImages[Number(e.currentTarget.dataset.index)]] || this.data.proofImages[Number(e.currentTarget.dataset.index)],
		});
	},

	bindRemoveImage: function (e) {
		const images = this.data.proofImages.slice();
		images.splice(Number(e.currentTarget.dataset.index), 1);
		this.setData({ proofImages: images });
		this._setFormVal('img', images);
	},


  bindChooseProfileAddress() {
   if (this.data.submitting) return;
   if (wx.hideKeyboard) wx.hideKeyboard();
   const list = this.data.profileAddresses || [];
   const match = list.findIndex(item => Address.formatAddress(item) === this.data.mailValues.address2);
   const fallback = list.findIndex(item => item.isDefault);
   this.setData({ addressPickerVisible: true, contactPickerVisible: false, profileAddressIndex: match >= 0 ? match : fallback });
  },
  bindChooseProfileContact() {
   if (this.data.submitting) return;
   if (wx.hideKeyboard) wx.hideKeyboard();
   const list = this.data.profileContacts || [];
   const match = list.findIndex(item => item.name === this.data.mailValues.poster && item.phone === this.data.mailValues.tel);
   const fallback = list.findIndex(item => item.isDefault);
   this.setData({ contactPickerVisible: true, addressPickerVisible: false, profileContactIndex: match >= 0 ? match : fallback });
  },
  bindCloseProfilePicker() { this.setData({ addressPickerVisible: false, contactPickerVisible: false }); },
  bindSelectProfileAddress(e) {
   const index = Number(e.currentTarget.dataset.index);
   if (Number.isInteger(index) && this.data.profileAddresses[index]) this.setData({ profileAddressIndex: index });
  },
  bindSelectProfileContact(e) {
   const index = Number(e.currentTarget.dataset.index);
   if (Number.isInteger(index) && this.data.profileContacts[index]) this.setData({ profileContactIndex: index });
  },
  bindConfirmProfilePicker() {
   this._profileEdited = this._profileEdited || {};
   if (this.data.addressPickerVisible) {
    const item = this.data.profileAddresses[this.data.profileAddressIndex];
    if (!item) return;
    this._profileEdited.address2 = true;
    this._setFormVal('address2', Address.formatAddress(item));
    // 常用地址的补充信息带入订单补充说明；已包含时不重复追加。
    const note = String(item.note || '').trim();
    if (note) {
     const desc = String(this.data.mailValues.desc || '').trim();
     if (!desc.includes(note)) this._setFormVal('desc', (desc ? desc + '\n' : '') + note);
    }
   } else {
    const item = this.data.profileContacts[this.data.profileContactIndex];
    if (!item) return;
    this._profileEdited.poster = true;
    this._setFormVal('poster', item.name);
    this._setFormVal('tel', this._registeredMobile || this.data.mailValues.tel);
   }
   this.bindCloseProfilePicker();
  },
  bindManageProfilePicker() {
   const kind = this.data.addressPickerVisible ? 'address' : 'contact';
   this._profilePickerAfterReturn = kind;
   this.bindCloseProfilePicker();
   wx.navigateTo({ url: kind === 'address' ? '/projects/crun/pages/my/address/address' : '/projects/crun/pages/my/contact/contact' });
  },
  // 点击截图区域：还没有截图时直接选图；已有截图时弹出「查看 / 更换 / 删除」。
  bindPackageImageTap(e) {
   const index = Number(e.currentTarget.dataset.index);
   const current = this.data.packageItems[index];
   if (!current) return;
   if (current.images && current.images.length) return this._openPackageImageActions(index);
   if (this.data.submitting) return;
   if (String(current.code || '').trim()) { wx.showToast({ title: '取件码和截图二选一', icon: 'none' }); return; }
   this._choosePackageImage(index);
  },
  _openPackageImageActions(index) {
   if (this.data.submitting) return;
   Dialog.showActionSheet({
    itemList: ['查看截图', '更换截图', '删除截图'],
    success: (res) => {
     if (res.tapIndex === 0) this.bindPackagePreviewImage({ currentTarget: { dataset: { index } } });
     else if (res.tapIndex === 1) this._choosePackageImage(index);
     else if (res.tapIndex === 2) this.bindPackageImageRemove({ currentTarget: { dataset: { index } } });
    },
    fail: () => {},
   });
  },
  // 只有本地临时文件预览时才直接取 images；编辑回填的是云文件 ID，需用服务端签发的临时地址。
  _packageImageUrls(item) {
   if (!item) return [];
   if (Array.isArray(item.imagePreviews) && item.imagePreviews.length) return item.imagePreviews;
   return Array.isArray(item.images) ? item.images : [];
  },
  // 云端每单最多保存 10 张取件截图（含旧版整单截图），超出时在选图前就拦下，避免上传后才被拒绝。
  _proofImageCount(exceptIndex = -1) {
   const general = Array.isArray(this.data.proofImages) ? this.data.proofImages.length : 0;
   return (this.data.packageItems || []).reduce((sum, item, i) => sum + (i === exceptIndex || !item || !Array.isArray(item.images) ? 0 : item.images.length), general);
  },
  _choosePackageImage(index) {
   if (this.data.submitting) return;
   if (this._proofImageCount(index) >= MAX_PROOF_IMAGES) { wx.showToast({ title: '每单最多上传' + MAX_PROOF_IMAGES + '张截图，其余包裹请填写取件码', icon: 'none' }); return; }
   wx.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'], success: res => {
    const file = res.tempFiles && res.tempFiles[0];
    if (!file) return;
    if(!contentCheckHelper.imgTypeCheck(file.tempFilePath) || !contentCheckHelper.imgSizeCheck(file.size, 1024*1000*10)){ wx.showToast({title:'图片格式或大小不符合要求',icon:'none'}); return; }
    const items = this.data.packageItems.slice();
    items[index] = Object.assign({}, items[index], { images: [file.tempFilePath], imagePreviews: [], code:'' });
    this.setData({ packageItems: items });
    Guide.clear(this, 'parcel-' + (items[index] || {}).id);
    this._setFormVal('packages', items);
   } });
  },
  bindPackagePreviewImage(e) {
   const index = Number(e.currentTarget.dataset.index);
   const urls = this._packageImageUrls(this.data.packageItems[index]);
   if (!urls.length) { wx.showToast({ title: '截图还在上传，请稍后查看', icon: 'none' }); return; }
   const open = (list) => wx.previewImage({ urls: list, current: list[0] });
   // 编辑回填的历史截图是云文件 ID，预览前先换成临时地址。
   const cloudIds = urls.filter(url => typeof url === 'string' && url.startsWith('cloud://'));
   if (!cloudIds.length || !wx.cloud || !wx.cloud.getTempFileURL) return open(urls);
   wx.cloud.getTempFileURL({ fileList: cloudIds, success: res => {
    const map = new Map((res.fileList || []).map(x => [x.fileID, x.tempFileURL]));
    open(urls.map(url => map.get(url) || url).filter(Boolean));
   }, fail: () => wx.showToast({ title: '截图暂时无法查看，请稍后重试', icon: 'none' }) });
  },
  bindPackageImageRemove(e) {
   const index = Number(e.currentTarget.dataset.index);
   const item = this.data.packageItems[index];
   if (!item || !item.images || !item.images.length || this.data.submitting) return;
   Dialog.showModal({
    title: '删除截图',
    content: '删除后可以重新上传，或改用取件码。确定删除这张截图吗？',
    confirmText: '删除', confirmColor: '#E34D59',
    success: res => {
     if (!res.confirm) return;
     const items = this.data.packageItems.slice();
     items[index] = Object.assign({}, items[index], { images: [], imagePreviews: [] });
     this.setData({ packageItems: items });
     Guide.clear(this, 'parcel-' + (items[index] || {}).id);
     this._setFormVal('packages', items);
     wx.showToast({ title: '已删除截图', icon: 'none' });
    },
   });
  },

	// 期待送达时间至少要留出配送时长，否则骑手接到单也赶不及。
	_expectLead: function (config, urgent) {
		const minutes = config ? Number(urgent ? config.urgentMinutes : config.deliveryMinutes) : 0;
		return Number.isFinite(minutes) && minutes > 0 ? minutes * 60000 : 0;
	},

	_riderGender: function (value) {
		return ['any', 'male', 'female'].includes(value) ? value : 'any';
	},

	bindUrgentChange: function (e) {
		const urgent = !!e.detail.value;
		this.setData({ urgent, expectLead: this._expectLead(this.data.config, urgent) });
		this._setFormVal('urgent', urgent);
	},

	bindRiderGenderTap: function (e) {
		if (this.data.modifyMode || this.data.submitting) return;
		const riderGender = this._riderGender(e.currentTarget.dataset.value);
		this.setData({ riderGender });
		this._setFormVal('riderGender', riderGender);
	},

	// 上楼费暂不开放，兼容旧事件时也不新增收费；历史已付金额保持不变。
	bindTipInput: function () {
		if (this.data.lockPricing) return;
		this.setData({ tip: 0, tipInput: '', tipError: '' });
		this._refreshFee();
	},

	bindUpstairsTap: function (e) {
		if (this.data.submitting) return;
		const upstairs = e.currentTarget.dataset.value === 'true';
		if (this.data.modifyMode || this.data.lockPricing) { this.setData({upstairs}); this._setFormVal('upstairs',upstairs); return; }
		// 不需要送上楼时上楼费必须为 0，避免残留金额被计入总价。
		this.setData({ upstairs, tip: 0, tipInput: '', tipError: '' });
		this._setFormVal('upstairs', upstairs);
		this._refreshFee();
	},

	bindEndSelect: function (e) {
        if (this.data.lockPickup || this.data.submitting) return;
		this._endEdited = true;
		Guide.clear(this, 'deadline');
		const patch = { formEnd: e.detail, formEndFocus: '' };
		const range = Deadline.parseRange(e.detail);
		// Only adjust the suggested cutoff; never overwrite an explicitly chosen cutoff.
		if (range && !this._endAtEdited && !this.data.modifyMode) patch.endAtInput = Deadline.format(Deadline.parse(Deadline.text(range.end)) - 10 * Deadline.MINUTE);
		this.setData(patch);
        this._refreshModifyCross();
	},

    bindReleaseEndSelect(e) { if (!this.data.submitting) this.setData({ releaseEndAt: e.detail }); },
	bindEndAtSelect: function (e) {
		this._endAtEdited = true;
		Guide.clear(this, 'deadline');
		this.setData({ endAtInput: e.detail, formEndFocus: '' });
	},

	bindOpenPackagePickup(e) {
  if (this.data.submitting || this.data.lockPickup) return;
  const index = this.data.packageItems.findIndex(item => item.id === e.currentTarget.dataset.id);
  if (index < 0) return;
  if (wx.hideKeyboard) wx.hideKeyboard();
  this.setData({ packagePickupVisible: true, packagePickupId: this.data.packageItems[index].id, packagePickupNumber: index + 1,
   packagePickupDraft: this.data.packageItems[index].pickupPoint || '', packagePickupError: '' });
 },
 bindClosePackagePickup() {
  this.setData({ packagePickupVisible: false, packagePickupId: '', packagePickupNumber: 0, packagePickupDraft: '', packagePickupError: '' });
 },
 bindSelectPackagePickup(e) {
  if (!this.data.packagePickupVisible || this.data.submitting) return;
  const { phase, name } = e.currentTarget.dataset;
  // 用当前渲染出来的取件点校验：配置里的取件点与内置默认表不一致时，
  // 旧实现只放行两边都存在的项（例如只剩「京东」能点）。
  const groups = Array.isArray(this.data.pickupStations) && this.data.pickupStations.length
   ? this.data.pickupStations : Address.PICKUP_STATIONS;
  const group = groups.find(item => item && item.name === phase);
  if (!group || !Array.isArray(group.list) || !group.list.includes(name)) return;
  this.setData({ packagePickupDraft: phase + ' · ' + name, packagePickupError: '' });
 },
 bindPackagePickupInput(e) { this.setData({ packagePickupDraft: e.detail.value, packagePickupError: '' }); },
 bindConfirmPackagePickup() {
  if (!this.data.packagePickupVisible || this.data.submitting) return;
  const pickupPoint = String(this.data.packagePickupDraft || '').trim();
  if (!pickupPoint || pickupPoint.length > 100) { this.setData({ packagePickupError: this.data.serviceType === 'buy' ? '请填写购买地点，最多100字' : '请选择或填写取件点，最多100字' }); return; }
  const index = this.data.packageItems.findIndex(item => item.id === this.data.packagePickupId);
  if (index < 0) { this.bindClosePackagePickup(); return; }
  const items = this.data.packageItems.map((item, at) => at === index ? { ...item, pickupPoint } : item);
  Guide.clear(this, 'parcel-' + this.data.packagePickupId);
  this.setData({ packageItems: items }); this._setFormVal('packages', items);
  this._refreshModifyCross();
  this.bindClosePackagePickup();
 },
 _refreshModifyCross() {
  if (!this.data.modifyMode || this.data.modifyStatus !== 1) {
   this.setData({ modifyCrossStation: false, modifyNeedsConfirmation: false, modifyTimeChanged: false });
   return;
  }
  const nextPoints = (this.data.packageItems || []).map(item => String(item && item.pickupPoint || '').trim()).filter(Boolean);
  const stations = Array.isArray(this.data.pickupStations) && this.data.pickupStations.length ? this.data.pickupStations : Address.PICKUP_STATIONS;
  const cross = !!(Address && typeof Address.isCrossStationPickup === 'function' && Address.isCrossStationPickup(this._modifyOldPoints || [], nextPoints, stations));
  const before=Deadline.parseRange(this._modifyOldFormEnd), after=Deadline.parseRange(this.data.formEnd);
  const timeChanged = !!after && (!before || Deadline.parse(Deadline.text(before.start)) !== Deadline.parse(Deadline.text(after.start)) || Deadline.parse(Deadline.text(before.end)) !== Deadline.parse(Deadline.text(after.end)));
  this.setData({ modifyCrossStation: cross, modifyTimeChanged: timeChanged, modifyNeedsConfirmation: cross || timeChanged });
 },

	bindStopProp: function () {},
	_refreshPendingSubmission() {
		const route = this.data.modifyMode ? 'mail/modify' : this.data.editId ? 'mail/edit' : 'mail/insert';
		this.setData({ hasPendingSubmission: !!Ops.pendingCommand(route, { id: this.data.editId || '' }) });
	},
	async bindRecoverSubmission() {
		if (this._submitting) return;
		this._submitting = true; this.setData({ submitting: true });
		try {
			if (!await PassportBiz.loginForPublish(this, 'cancel')) return;
			const route = this.data.modifyMode ? 'mail/modify' : this.data.editId ? 'mail/edit' : 'mail/insert';
			const result = await Ops.recoverCommand(route, { id: this.data.editId || '' });
			this._refreshPendingSubmission();
			if (result.state === 'committed') {
				const id = result.result._id || result.result.id;
				Dialog.showModal({ title: '上次提交已保存', content: '请查看该订单后再继续，当前填写的内容会保留。', confirmText: '查看订单', cancelText: '留在此页',
					success: res => { if (res.confirm) wx.navigateTo({ url: pageHelper.fmtURLByPID('/pages/mail/my_detail/mail_my_detail?id=' + encodeURIComponent(id)) }); } });
			} else Dialog.showModal({ title: '上次提交未保存', content: '已停止上次未完成的提交，可以继续提交当前内容。', showCancel: false });
		} catch (e) { Ops.error(e); }
		finally { this._submitting = false; this.setData({ submitting: false }); }
	},

	resetAfterPublish: function () {
		const endAtInput = this._defaultEndAt(Date.now(), '2h');
		this._valuableAck = false;
		this._endEdited = false;
		this._endAtEdited = false;
		this._payConfirmed = false;
		this._paidSupplementCents = 0;
		const old = this.data.mailValues || {};
		const campus = this.data.campus || '';
		const mailValues = { code: '', address2: old.address2 || '', poster: old.poster || '', tel: old.tel || '', tel2: '', desc: '' };
		const initialCount = this._initialCount(this.data.serviceType);
		const firstPrice = this.data.packageTypes && this.data.packageTypes[0] ? this.data.packageTypes[0].price : '2.00';
		const values = { title: this.data.serviceName, num: String(initialCount), weight: '1', price: initialCount ? firstPrice : '0.00', code: '', img: [], address2: mailValues.address2, poster: mailValues.poster, tel: mailValues.tel, tel2: mailValues.tel2, desc: '', small: String(initialCount), medium: '0', large: '0', urgent: false, riderGender: 'any', upstairs: false, campus, formEnd: '', packages: [] };
		const resetValue = item => Object.prototype.hasOwnProperty.call(values, item.mark) ? values[item.mark] : (item.type === 'image' ? [] : item.type === 'switch' ? false : '');
		// Reset the parent snapshot too: subsequent property updates must not restore the previous order.
		this.setData({ formForms: (this.data.formForms || []).map(item => ({ ...item, val: resetValue(item) })) });
		const form = this.selectComponent('#cmpt-form');
		if (form && form.data && Array.isArray(form.data.forms) && typeof form.setOneFormVal === 'function') {
			form.data.forms.forEach(item => form.setOneFormVal(item.mark, resetValue(item)));
		}
		// These flags protect this order's draft, not all future orders on the home page.
		this._profileEdited = {};
		const packageTypes = (this.data.packageTypes || []).map((item, index) => Object.assign({}, item, { count: index === 0 ? initialCount : 0 }));
		Guide.clear(this);
		this.setData({ editId: '', mailId: '', lockPricing: false, formEnd: '', formEndFocus: '', endAtInput, payConfirmVisible: false, payConfirmSummary: null, mailValues, proofImages: [], proofPreview: {}, packageItems: [], packageTypes, totalCount: initialCount, totalFee: initialCount ? firstPrice : '0.00', urgent: false, riderGender: 'any', upstairs: false, tip: 0, tipInput: '', tipError: '', campus, campusIndex: Math.max(0, (this.data.campuses || []).indexOf(campus)) });
		this._syncPackageItems([]);
		this._setFormVal('title', this.data.serviceName);
		this.bindClosePackagePickup();
		this.bindCloseSizeGuide();
		this._refreshFee();
	},
	_clearOrderCaches: function () {
		PublicBiz.removeCacheList('admin-mail-list');
		PublicBiz.removeCacheList('mail-list');
		PublicBiz.removeCacheList('order-mail-take');
		PublicBiz.removeCacheList('order-mail-posted');
		PublicBiz.removeCacheList('order-mail-mine');
		PublicBiz.removeCacheList('order-mail-done');
	},
	_showMailList: function () {
		this._clearOrderCaches();
		if (this.data.embedded) { this.triggerEvent('published', { id: this.data.mailId, service: this.data.serviceType }); return; }
		const mailId = this.data.mailId;
		if (this.data.editId && typeof getCurrentPages === 'function' && typeof wx.navigateBack === 'function') {
			const pages = getCurrentPages() || [];
			const prevRoute = String(pages.length >= 2 && pages[pages.length - 2] && pages[pages.length - 2].route || '').replace(/^\//, '');
			if (prevRoute === 'projects/crun/pages/mail/my_detail/mail_my_detail') {
				wx.navigateBack();
				return;
			}
		}
		// 跳到「我的订单详情」页，方便发布者继续查看
		if (mailId) {
			const detailUrl = pageHelper.fmtURLByPID('/pages/mail/my_detail/mail_my_detail?id=' + encodeURIComponent(mailId));
			if (typeof wx.redirectTo === 'function') wx.redirectTo({ url: detailUrl, fail: () => wx.navigateTo({ url: detailUrl }) });
			else wx.navigateTo({ url: detailUrl });
		} else {
			wx.navigateBack();
		}
	},

	_submitWithoutPayment: function () {
		pageHelper.showSuccToast('发布成功', 2000, () => this._showMailList());
	},


  _uploadPackageImages: async function (items) {
   const rows = Array.isArray(items) ? JSON.parse(JSON.stringify(items)) : [];
   for (const row of rows) {
    // imagePreviews 只是本地的预览地址，不写进订单数据。
    delete row.imagePreviews;
    if (row.images && row.images.length) row.images = await Ops.upload(row.images); else row.images = [];
   }
   return rows;
  },
 _validateVisibleFields() {
  const packages = Array.isArray(this.data.packageItems) ? this.data.packageItems : [];
  if (!packages.length) throw Guide.invalid('packages', '请至少选择1件包裹');
  if (!this.data.modifyMode && this.data.serviceType === 'buy') Plugins.get('buy').validate(this.data.mailValues || {});
  for (let index = 0; index < packages.length; index++) {
   const item = packages[index], field = this.data.serviceType === 'buy' ? 'purchase' : 'parcel-' + item.id;
   if (!String(item.pickupPoint || '').trim()) throw Guide.invalid(field, this.data.serviceType === 'buy' ? '请填写购买地点' : '请填写第' + (index + 1) + '件包裹的取件点');
   if (!this.data.modifyMode && (!/^\d+(?:\.\d{1,2})?$/.test(String(item.price)) || Number(item.price) < MIN_FEE || Number(item.price) > MAX_FEE)) throw Guide.invalid(field, '请填写' + (this.data.serviceType === 'buy' ? '本单' : '第' + (index + 1) + '件包裹的') + '跑腿费，金额须在1至10000元之间，最多两位小数');
   if (this.data.serviceType === 'take' && !String(item.code || '').trim() && !(item.images && item.images.length)) throw Guide.invalid(field, '请填写第' + (index + 1) + '件包裹的取件码，或上传取件码截图');
   if (String(item.code || '').trim().length > MAX_CODE_LENGTH) throw Guide.invalid(field, '第' + (index + 1) + '件包裹的取件码最多' + MAX_CODE_LENGTH + '字，请只保留取件码');
  }
  if (!this.data.modifyMode) {
   // 云端按「各件跑腿费 + 上楼费」核对整单合计，超出时定位到让合计超限的那一件。
   const tipCents = this.data.serviceType === 'take' && this.data.upstairs ? Math.round((Number(this.data.tip) || 0) * 100) : 0;
   let runningCents = tipCents;
   const overFee = packages.findIndex(item => (runningCents += Math.round(Number(item.price) * 100)) > MAX_FEE * 100);
   if (overFee >= 0) throw Guide.invalid(this.data.serviceType === 'buy' ? 'purchase' : 'parcel-' + packages[overFee].id, '本单合计（各件跑腿费' + (tipCents ? '加上楼费' : '') + '）不能超过' + MAX_FEE + '元，请调整第' + (overFee + 1) + '件包裹的跑腿费');
  }
  if (this._proofImageCount() > MAX_PROOF_IMAGES) {
   let seen = Array.isArray(this.data.proofImages) ? this.data.proofImages.length : 0;
   const over = packages.findIndex(item => (seen += item && Array.isArray(item.images) ? item.images.length : 0) > MAX_PROOF_IMAGES);
   throw Guide.invalid(over >= 0 ? 'parcel-' + packages[over].id : 'packages', '每单最多上传' + MAX_PROOF_IMAGES + '张取件截图，请把第' + (over + 1) + '件及之后多出的包裹改为填写取件码');
  }
  const values = this.data.mailValues || {};
  if (!String(values.address2 || '').trim()) throw Guide.invalid('address2', '请填写送达地址');
  if (!this.data.modifyMode && this.data.serviceType === 'take' && this.data.tipError) throw Guide.invalid('tip', this.data.tipError);
  if (!String(values.poster || '').trim()) throw Guide.invalid('poster', '请填写联系人');
  if (!/^1[3-9]\d{9}$/.test(String(values.tel || '').trim())) throw Guide.invalid('tel', '请填写正确的11位手机号');
  if (!this.data.modifyMode) {
   if (String(this.data.endAtInput || '').trim()) {
    const endTs = Deadline.parse(this.data.endAtInput);
    if (!Number.isFinite(endTs)) throw Guide.invalid('deadline', '请选择完整的接单截止时间');
    if (endTs <= Date.now()) throw Guide.invalid('deadline', '接单截止时间须在未来');
    if (endTs > Date.now() + 7 * Deadline.DAY) throw Guide.invalid('deadline', '接单截止时间须在未来7天内');
   } else if (!String(this.data.formEnd || '').trim()) {
    throw Guide.invalid('deadline', '请选择接单截止时间');
   }
   if (String(this.data.formEnd || '').trim()) {
    const range = Deadline.parseRange(this.data.formEnd);
    const reason = range ? Deadline.validate(range, Date.now(), this.data.expectLead || 0) : '请选择完整的送达时间段';
    if (reason) throw Guide.invalid('deadline', reason);
    if (String(this.data.endAtInput || '').trim() && Deadline.parse(this.data.endAtInput) > Deadline.parse(Deadline.text(range.end))) {
     throw Guide.invalid('deadline', '接单截止时间不能晚于最晚送达时间，请调整时间');
    }
   }
  }
  if (this.data.modifyMode && this._endEdited && !this.data.lockPickup) {
   const range=Deadline.parseRange(this.data.formEnd);
   const reason=range ? Deadline.validate(range,Date.now(),0) : '请选择完整的期望送达时间段';
   if(reason)throw Guide.invalid('deadline',reason);
  }
  if (this.data.modifyMode && this.data.modifyNeedsConfirmation && this.data.releaseEndAt) {
   const cutoff=Deadline.parse(this.data.releaseEndAt), range=Deadline.parseRange(this.data.formEnd);
   if (!Number.isFinite(cutoff) || cutoff <= Date.now() || cutoff > Date.now()+7*Deadline.DAY) throw Guide.invalid('deadline','释放后接单截止时间须在未来7天内');
   if (range && cutoff > Deadline.parse(Deadline.text(range.end))) throw Guide.invalid('deadline','接单截止时间不能晚于最晚送达时间');
  }
 },
 _buildPayConfirmSummary() {
  const values = this.data.mailValues || {};
  const packages = Array.isArray(this.data.packageItems) ? this.data.packageItems : [];
  const serviceType = this.data.serviceType || 'take';
  const rows = [
   { label: '服务类型', value: (this.data.serviceName || '快递代取') + (this.data.campus ? ' · ' + this.data.campus : '') }
  ];
  if (serviceType === 'buy') {
   if (values.goods) rows.push({ label: '购买商品', value: String(values.goods) + (values.buyQuantity ? ' × ' + values.buyQuantity : '') });
   if (packages[0] && packages[0].pickupPoint) rows.push({ label: '购买地点', value: packages[0].pickupPoint });
   if (values.goodsBudget) rows.push({ label: '预估商品款', value: '¥' + values.goodsBudget + '（线下另付）' });
  } else {
   const pkgSummary = packages.map((item, idx) => {
    const proof = serviceType === 'take' ? (item.code ? '码:' + item.code : (item.images && item.images.length ? item.images.length + '张截图' : '未填凭证')) : '';
    return (idx + 1) + '. ' + (item.label || '包裹') + '｜' + (item.pickupPoint || '') + (proof ? '（' + proof + '）' : '');
   }).join('\n');
   rows.push({ label: '包裹与取件', value: pkgSummary });
  }
  rows.push({ label: '送达地址', value: String(values.address2 || '') });
  if (serviceType === 'take') {
   const genderText = this.data.riderGender === 'male' ? '仅限男生' : this.data.riderGender === 'female' ? '仅限女生' : '性别不限';
   const upstairsText = this.data.upstairs
    ? '需送上楼'
    : '不上楼';
   rows.push({ label: '配送要求', value: genderText + ' · ' + upstairsText });
  }
  rows.push({ label: '联系人', value: String(values.poster || '') + ' ' + String(values.tel || '') + (values.tel2 ? ' / ' + values.tel2 : '') });
  const endTs = Deadline.parse(this.data.endAtInput);
  if (this.data.formEnd) rows.push({ label: '预期送达', value: this.data.formEnd });
  rows.push({ label: '接单截止', value: Number.isFinite(endTs) ? Deadline.label(endTs) + '（' + this.data.endAtInput + '）' : (this.data.endAtInput || this.data.formEnd || '') });
  if (String(values.desc || '').trim()) rows.push({ label: '备注说明', value: String(values.desc).trim() });
  return {
   rows,
   totalText: String(this.data.payTotal || this.data.totalFee || '0.00'),
   tipNote: ''
  };
 },
 bindCancelPayConfirm() {
  if (!this.data.submitting) this.setData({ payConfirmVisible: false, payConfirmSummary: null });
 },
 bindConfirmPaySubmit() {
  if (this.data.submitting) return;
  this.setData({ payConfirmVisible: false });
  this._payConfirmed = true;
  return this.bindFormSubmit();
 },
 bindFormSubmit: async function () {
  const serviceState = MailUI.service(this.data.config);
  this.setData({ serviceState });
  if (!this.data.editId && this.data.config && this.data.config.enabled === true && !serviceState.canPublish) { Ops.error(new Error(serviceState.description)); return; }
  if (!this.data.config || this.data.configError || this.data.pageLoading || (this.data.config.enabled !== true && !this.data.editId)) { Ops.error(new Error('请先加载有效运营配置，并确认服务已开放')); return; }
  if(this._submitting || !this.data.config)return;
  try { this._validateVisibleFields(); } catch (error) { Guide.show(this, error.formField, error.message); return; }
  Guide.clear(this);
  // 发单前明确告知贵重物品风险：已经看过提醒，后续只能协助配合调查。
  if (!this.data.editId && !this._valuableAck) {
   if (this._valuableAsking) return;
   this._valuableAsking = true;
   const agreed = await new Promise(resolve => Dialog.showModal({
    title: '贵重物品提醒',
    content: '请勿在包裹中夹带现金、首饰、证件、数码产品等贵重物品。你已知晓该提醒，若因贵重物品产生丢失、损坏或纠纷，平台仅协助配合调查，不承担赔付责任。',
    confirmText: '我已知晓', cancelText: '再想想',
    success: res => resolve(!!res.confirm), fail: () => resolve(false)
   }));
   this._valuableAsking = false;
   if (!agreed) return;
   this._valuableAck = true;
  }
  if (!this.data.editId && !this._endAtEdited && !String(this.data.formEnd || '').trim()) {
   const freshEndAt = this._defaultEndAt(Date.now(), '2h');
   if (freshEndAt !== this.data.endAtInput) this.setData({ endAtInput: freshEndAt });
  }
  const onlinePay = !this.data.editId && ['wechat', 'adapay'].includes(this.data.config && this.data.config.paymentMode);
  if (onlinePay && !this._payConfirmed) {
   this.setData({ payConfirmVisible: true, payConfirmSummary: this._buildPayConfirmSummary() });
   return;
  }
  this._payConfirmed = false;
  this._submitting=true;this.setData({submitting:true});
  try {
   if(!await PassportBiz.loginForPublish(this, 'cancel'))return;
   if (this.data.modifyMode) {
    wx.showLoading({ title: '上传并保存中', mask: true });
    const values = this.data.mailValues || {};
    const address2 = String(values.address2 || '').trim();
    const addressPhase = Address.phaseOf({ detail: address2 });
    const packageRows = await this._uploadPackageImages((Array.isArray(this.data.packageItems) ? this.data.packageItems : []).map(({ _used, ...item }) => item));
    const params = {
     id: this.data.editId,
     address2,
     ...(addressPhase ? { addressPhase } : {}),
     poster: String(values.poster || '').trim(),
     tel: String(values.tel || '').trim(),
     tel2: String(values.tel2 || '').trim(),
     desc: String(values.desc || '').trim()
    };
    if (this.data.serviceType === 'take') {
     params.upstairs=this.data.upstairs === true;
    }
    if (!this.data.lockPickup && String(this.data.formEnd || '').trim()) params.formEnd=this.data.formEnd;
    if (this.data.modifyNeedsConfirmation && this.data.releaseEndAt) params.releaseEndAt=this.data.releaseEndAt;
    if (this._modifyHasPackages) {
     params.packages = packageRows.map(item => ({
      pickupPoint: String(item.pickupPoint || '').trim(),
      code: String(item.code || '').trim(),
      note: String(item.note || '').trim(),
      images: Array.isArray(item.images) ? item.images : []
     }));
    } else {
     const first = packageRows[0] || {};
     if (this.data.modifyStatus === 1) params.address1 = String(first.pickupPoint || '').trim();
     if (this.data.serviceType === 'take') {
      params.code = String(first.code || '').trim();
      params.img = Array.isArray(first.images) ? first.images : [];
     }
    }
    const result = await Ops.command('mail/modify', params);
    this.setData({ mailId: this.data.editId });
    wx.hideLoading();
    this._clearOrderCaches();
    pageHelper.showSuccToast(result && result.mode === 'pending_rider' ? '已提交给骑手确认' : '订单信息已修改', 1500, () => this._showMailList());
    return;
   }
   const packages = Array.isArray(this.data.packageItems) ? this.data.packageItems : [];
   if (!packages.length) throw new Error('请至少选择1件包裹');
   if (this.data.serviceType === 'take' && this.data.tipError) throw new Error(this.data.tipError);
   const missingPickup = packages.findIndex(item => !String(item.pickupPoint || '').trim());
   if (missingPickup >= 0) throw new Error(this.data.serviceType === 'buy' ? '请填写购买地点' : '请填写第' + (missingPickup + 1) + '件包裹的取件点');
   if (packages.some(item => !/^\d+(?:\.\d{1,2})?$/.test(String(item.price)) || Number(item.price) < MIN_FEE || Number(item.price) > 10000)) throw new Error('跑腿费填写有误，请重新填写');
   const plugin=Plugins.get(this.data.serviceType); plugin.validate(this.data.mailValues || {});
   // 兼容仅传入 formEnd 的旧入口：停留久了按当前时间重算一次。
   if (!this.data.editId && String(this.data.formEnd || '').trim() && !String(this.data.endAtInput || '').trim() && !this._endEdited) {
    const fresh = Deadline.rangeText(Deadline.defaultRange(Date.now(), this.data.expectLead));
    if (fresh !== this.data.formEnd) this.setData({ formEnd: fresh });
   }
   let data=validate.check(this.data,MailBiz.CHECK_FORM,this);if(!data)return;
   const form=this.selectComponent('#cmpt-form');if(!form)return;
   // Sync the complete visible address before validating the hidden form snapshot.
   const address2 = String(this.data.mailValues && this.data.mailValues.address2 || '').trim();
   const addressPhase = Address.phaseOf({ detail: address2 });
   if (typeof form.setOneFormVal === 'function') form.setOneFormVal('address2',address2);
   const current=form.getForms(true);if(!current)return;
   wx.showLoading({title:'上传并保存中',mask:true});
   const hasPackageProof = this.data.serviceType === 'take' && packages.some(item => item.code || item.images && item.images.length);
   const forms=JSON.parse(JSON.stringify(current)).filter(x=>!['campus','formEnd','endAt','packages','address1','address2','addressPhase','serviceType','goods','buyQuantity','goodsBudget','title','code','img','riderGender','upstairs'].includes(x.mark) && (!hasPackageProof || !['code','img'].includes(x.mark)));
   forms.push({mark:'serviceType',title:'服务类型',type:'text',val:this.data.serviceType});
   // 配送要求只属于快递代取；代送、代买不提交这两个字段。
   if(this.data.serviceType === 'take'){
    forms.push({mark:'riderGender',title:'骑手性别',type:'text',val:this._riderGender(this.data.riderGender)});
    forms.push({mark:'upstairs',title:'送上楼',type:'switch',val:this.data.upstairs === true});
    forms.push({mark:'tip',title:'上楼费',type:'text',val:this.data.upstairs && this.data.tip ? Number(this.data.tip).toFixed(2) : '0'});
   }
   forms.push({mark:'title',title:'任务名称',type:'text',val:this.data.serviceName});
   for (const mark of plugin.extraFields) forms.push({mark,title:mark,type:'text',val:this.data.mailValues[mark]});
   // Submit the visible destination directly even if the component still returns an older value.
   forms.push({mark:'address2',title:'收件地址',type:'textarea',val:address2});
   if(addressPhase)forms.push({mark:'addressPhase',title:'所在地点',type:'text',val:addressPhase});
    const packageRows = await this._uploadPackageImages((Array.isArray(this.data.packageItems) ? this.data.packageItems : []).map(({_used,...item})=>item));
    forms.push({mark:'packages',title:'逐件凭证',type:'json',val:packageRows});
   for(const item of forms)if(item.type==='image')item.val=await Ops.upload(item.val||[]);
   forms.push({mark:'campus',title:'校区',type:'text',val:this.data.campus});
   if (String(this.data.endAtInput || '').trim()) {
    forms.push({mark:'endAt',title:'接单截止时间',type:'date',val:this.data.endAtInput});
   }
   if (data.end || this.data.formEnd) {
    forms.push({mark:'formEnd',title:'期待送达时间',type:'date',val:data.end || this.data.formEnd});
   }
   // 接单截止由服务端按最晚送达前 10 分钟生成。
   const params={forms,cateId:data.cateId,price:String(this.data.totalFee)};if(this.data.editId)params.id=this.data.editId;
   const result=await Ops.command(this.data.editId?'mail/edit':'mail/insert',params);
   this.setData({mailId:result._id||result.id});wx.hideLoading();this._clearOrderCaches();
   if (!this.data.editId && (result.paymentMode === 'wechat' || result.paymentMode === 'adapay')) {
    const id=result._id || result.id;
    try { await require('../../../biz/payment_biz.js').pay(id); pageHelper.showSuccToast('支付成功，订单已发布'); }
    catch(error) { Ops.error(error); }
    this._clearOrderCaches();
    const detailUrl=pageHelper.fmtURLByPID('/pages/mail/my_detail/mail_my_detail?id='+encodeURIComponent(id));
    if (this.data.embedded) {
     this.resetAfterPublish();
     wx.navigateTo({url:detailUrl});
    } else if (typeof wx.redirectTo === 'function') {
     wx.redirectTo({url:detailUrl,fail:()=>wx.navigateTo({url:detailUrl})});
    } else {
     wx.navigateTo({url:detailUrl});
    }
   } else if (this.data.editId && this.data.lockPricing) {
    pageHelper.showSuccToast('订单信息已更新', 1500, () => this._showMailList());
   } else Dialog.showModal({title:this.data.editId?'保存成功':'发布成功',content:this.data.config.offlineNotice,showCancel:false,success:()=>this._showMailList()});
  }catch(e){wx.hideLoading();if(e.formField) Guide.show(this,e.formField,e.message); else Ops.error(e);}finally{this._submitting=false;this.setData({submitting:false});this._refreshPendingSubmission();}
 },
};
