const Dialog = require('../../../../../../helper/dialog_helper.js');
const UI = require('../../../../biz/admin_console_biz.js');
const Admin = require('../../../../../../comm/biz/admin_biz.js');
const cloudHelper = require('../../../../../../helper/cloud_helper.js');
Page({
  data: { groups: [
    { title: '业务设置', items: [
      { key: 'tenants', title: '学校与校区', desc: '学校目录、地点配置与管理员授权', icon: 'icon-location', platformOnly: true },
      { key: 'service', title: '服务范围与营业时间', desc: '开放状态、服务校区、营业时间', icon: 'icon-location' },
      { key: 'pricing', title: '价格与结算说明', desc: '大小件参考价、件数上限、结算规则', icon: 'icon-moneybag' },
      { key: 'rules', title: '接单与履约规则', desc: '接单数量、配送时效、加急与注册审核', icon: 'icon-settings' }
    ] },
    { title: '内容与客服', items: [
      { key: 'news', title: '公告管理', desc: '发布公告、编辑内容、调整展示', icon: 'icon-notice' },
      { key: 'chats', title: '客服会话', desc: '查看咨询并回复用户', icon: 'icon-message', serviceAllowed: true },
      { key: 'feedback', title: '意见反馈', desc: '核实问题、回复用户并结案', icon: 'icon-notice', serviceAllowed: true },
      { key: 'invite', title: '客服邀请码', desc: '一次性开通客服权限，2 小时内有效', icon: 'icon-friendadd' },
      { key: 'about', title: '关于与说明', desc: '小程序介绍与内容设置', icon: 'icon-info' },
      { key: 'aftersales', title: '云速取-反馈群', desc: '更换微信群二维码和加群说明', icon: 'icon-group' },
      { key: 'qr', title: '小程序码', desc: '获取小程序推广入口', icon: 'icon-qr_code' }
    ] },
    { title: '数据与系统', items: [
      { key: 'analytics', title: '数据统计', desc: '订单状态、履约与运营待办', icon: 'icon-rank' },
      { key: 'export', title: '订单导出', desc: '按日期和订单状态生成报表', icon: 'icon-down' },
      { key: 'monitor', title: '系统维护', desc: '过期订单、超时提醒与通知处理', icon: 'icon-repair' }
    ] },
    { title: '账号与权限', items: [
      { key: 'managers', title: '管理员账号', desc: '初始账号密码登录与停用', icon: 'icon-group', platformOnly: true, passwordOnly: true },
      { key: 'logs', title: '操作日志', desc: '查询管理操作记录', icon: 'icon-footprint' },
      { key: 'password', title: '修改我的密码', desc: '更新当前管理员登录密码', icon: 'icon-lock', passwordOnly: true }
    ] }
  ] },
  onLoad() {
    if (!UI.start(this)) return;
    if (Admin.isServiceAdmin()) {
      // 客服只保留会话入口，避免出现点了就被接口拦住的分组。
      const groups = this.data.groups
        .map(group => ({ ...group, items: group.items.filter(item => item.serviceAllowed) }))
        .filter(group => group.items.length);
      this.setData({ groups });
    }
  },
  onShow() { UI.authorize(this); },
  bindNavigate(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'invite') return this.bindInvite();
    return UI.go(key);
  },
  // 客服平时也用微信登录，邀请码只在第一次开通时用一次。
  async bindInvite() {
    if (!await UI.confirm('生成客服邀请码', '邀请码一次性使用、2 小时内有效。把码发给客服，让他打开「后台登录 → 客服开通」输入一次，之后就能直接微信登录。')) return;
    wx.showLoading({ title: '生成中', mask: true });
    try {
      const res = await cloudHelper.callCloudSumbit('admin/customer_service_invite', { hours: 2 }, { hint: false });
      const data = res && res.data;
      if (!data || !data.code) throw new Error('邀请码生成失败，请稍后重试');
      // 顺手做一张带码的小程序码：客服扫码直接落到开通页，连这 8 位都不用输
      const qrUrl = await this._inviteQr(data.code);
      wx.hideLoading();
      Dialog.showModal({
        title: '客服邀请码',
        content: data.code + '\n有效期至 ' + data.expiresAt
          + (qrUrl ? '\n点「二维码」可以直接转发给客服，扫码即进开通页' : ''),
        confirmText: qrUrl ? '二维码' : '复制',
        cancelText: qrUrl ? '复制邀请码' : '',
        showCancel: !!qrUrl,
        success: result => {
          if (qrUrl && result.confirm) wx.previewImage({ urls: [qrUrl], current: qrUrl });
          else if ((!qrUrl && result.confirm) || (qrUrl && result.cancel)) wx.setClipboardData({ data: data.code });
        }
      });
    } catch (error) {
      wx.hideLoading();
      Dialog.showModal({ title: '生成失败', content: (error && (error.msg || error.message)) || '网络异常，请重试', showCancel: false });
    }
  },
  // 二维码只是锦上添花：没发布、openapi 不可用时退回纯文本邀请码，不挡住开通。
  async _inviteQr(code) {
    try {
      const res = await cloudHelper.callCloudSumbit('admin/setup_qr',
        { path: 'projects/crun/pages/admin/index/login/admin_login', sc: code }, { hint: false });
      return (res && res.data) || '';
    } catch (error) {
      return '';
    }
  },
  async bindLogout() {
    if (!await UI.confirm('退出后台登录', '退出后需重新登录，用户端仍可正常使用。')) return;
    Admin.clearAdminToken();
    wx.reLaunch({ url: '/projects/crun/pages/my/index/my_index' });
  }
});
