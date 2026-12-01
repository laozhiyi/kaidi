const Dialog = require('../../../../helper/dialog_helper.js');
const Notifications = require('../../biz/notification_biz.js');
const Ops = require('../../biz/operations_biz.js');

const OVERDUE_CHIPS = ['驿站排队较久', '包裹较大寻找耗时', '天气原因耽搁', '联系收件人耗时'];

function currentPage() {
  if (typeof getCurrentPages !== 'function') return null;
  const pages = getCurrentPages();
  return pages && pages.length ? pages[pages.length - 1] : null;
}
function suppressed(page) {
  const route = page && page.route || '';
  return route === 'projects/crun/pages/operations/operations' || route.startsWith('projects/crun/pages/admin/');
}
function samePageTarget(page, url) {
  if (!page || !url) return false;
  const [targetRoute, query] = url.split('?');
  if ('/' + (page.route || '') !== targetRoute) return false;
  const targetId = (query || '').split('&').map(s => s.split('=')).find(([k]) => k === 'id');
  if (!targetId) return true;
  const currentId = page.data && page.data.id || page.options && page.options.id || '';
  return String(currentId) === decodeURIComponent(targetId[1] || '');
}

Component({
  data: {
    visible: false,
    item: null,
    category: '',
    moreCount: 0,
    stackCount: 0,
    swipeX: 0,
    swipeOpacity: 1,
    swiping: false,
    isOverdue: false,
    overdueReason: '',
    overdueDate: '',
    overdueTime: '',
    overdueChips: OVERDUE_CHIPS,
    submitting: false
  },
  lifetimes: {
    attached() { this._start(); },
    detached() { this._stop(); }
  },
  pageLifetimes: {
    show() { this._start(); },
    hide() { this._stop(); }
  },
  methods: {
    _start() {
      this._stop();
      const page = currentPage();
      if (suppressed(page)) return;
      this._unsubscribe = Notifications.subscribe(summary => {
        if (suppressed(currentPage())) {
          if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
          if (this.data.visible) this.setData({ visible: false, item: null, category: '', moreCount: 0, stackCount: 0, swipeX: 0, swipeOpacity: 1, swiping: false, isOverdue: false, overdueReason: '', submitting: false });
          return;
        }
        const item = summary && summary.activePopup || null;
        const isOverdue = !!(item && item.action === 'overdue' && item.orderId);
        const sameItem = !!(this.data.item && item && this.data.item.key === item.key);
        const moreCount = Number(summary && summary.popupMoreCount) || 0;
        if (!sameItem) {
          if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
          this._swipeMoved = false;
          this._swipeAxis = '';
        }
        this.setData({
          ...(!sameItem ? { overdueDate:'', overdueTime:'' } : {}),
          visible: !!item,
          item,
          category: item ? Notifications.categoryOf(item) : '',
          moreCount,
          stackCount: Math.min(2, moreCount),
          swipeX: sameItem ? this.data.swipeX : 0,
          swipeOpacity: sameItem ? this.data.swipeOpacity : 1,
          swiping: sameItem ? this.data.swiping : false,
          isOverdue,
          overdueReason: sameItem ? this.data.overdueReason : ''
        });
      });
    },
    _stop() {
      if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
      this._swipeMoved = false;
      this._swipeAxis = '';
      if (this._unsubscribe) this._unsubscribe();
      this._unsubscribe = null;
      if (this.data.visible) this.setData({ visible: false, item: null, category: '', moreCount: 0, stackCount: 0, swipeX: 0, swipeOpacity: 1, swiping: false, isOverdue: false, overdueReason: '', submitting: false });
    },
    bindStopProp() {},
    bindTouchStart(e) {
      if (this.data.isOverdue || !this.data.visible || !e || !e.touches || !e.touches[0]) return;
      this._touchStartX = e.touches[0].clientX;
      this._touchStartY = e.touches[0].clientY;
      this._swipeAxis = '';
      this._swipeMoved = false;
    },
    bindTouchMove(e) {
      if (this.data.isOverdue || !this.data.visible || !e || !e.touches || !e.touches[0]) return;
      const dx = e.touches[0].clientX - (this._touchStartX || 0);
      const dy = e.touches[0].clientY - (this._touchStartY || 0);
      if (!this._swipeAxis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        this._swipeAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
      if (this._swipeAxis !== 'x') return;
      this._swipeMoved = true;
      const opacity = Math.max(0.25, Number((1 - Math.abs(dx) / 260).toFixed(2)));
      this.setData({ swipeX: dx, swipeOpacity: opacity, swiping: true });
    },
    bindTouchEnd() {
      if (this._swipeAxis !== 'x') return;
      const movedX = this.data.swipeX;
      this._swipeMoved = false;
      this._swipeAxis = '';
      if (Math.abs(movedX) >= 65) {
        const item = this.data.item;
        const dir = movedX >= 0 ? 1 : -1;
        this.setData({ swipeX: dir * 360, swipeOpacity: 0, swiping: false });
        if (this._dismissTimer) clearTimeout(this._dismissTimer);
        this._dismissTimer = setTimeout(() => {
          this._dismissTimer = null;
          this.setData({ swipeX: 0, swipeOpacity: 1, swiping: false });
          if (item && item.key) Notifications.dismissPopup(item.key);
        }, 160);
      } else {
        this.setData({ swipeX: 0, swipeOpacity: 1, swiping: false });
      }
    },
    bindTouchCancel() {
      this._swipeMoved = false;
      this._swipeAxis = '';
      if (this.data.swipeX !== 0 || this.data.swiping) this.setData({ swipeX: 0, swipeOpacity: 1, swiping: false });
    },
    bindOverdueInput(e) {
      if (!this.data.submitting) this.setData({ overdueReason: e.detail.value });
    },
    bindOverdueChip(e) {
      if (!this.data.submitting) this.setData({ overdueReason: e.currentTarget.dataset.reason || '' });
    },
    bindOverdueDate(e) { if (!this.data.submitting) this.setData({ overdueDate:e.detail.value }); },
    bindOverdueTime(e) { if (!this.data.submitting) this.setData({ overdueTime:e.detail.value }); },
    async bindSubmitOverdue() {
      const item = this.data.item;
      if (!item || !item.orderId || this.data.submitting) return;
      const reason = String(this.data.overdueReason || '').trim();
      if (!reason) {
        wx.showToast({ title: '请先填写超时理由', icon: 'none' });
        return;
      }
      const { overdueDate, overdueTime } = this.data;
      if (!overdueDate || !overdueTime) {
        wx.showToast({ title:'请选择新的预计到达日期和时间', icon:'none' });
        return;
      }
      this.setData({ submitting: true });
      try {
        await Ops.command('mail/overdue_reason', { id: item.orderId, reason, eta:overdueDate + ' ' + overdueTime });
        Notifications.dismissPopup(item.key);
        Notifications.markRead(item._id, item.kind || 'notification').catch(() => {});
        this.setData({ submitting: false, overdueReason: '' });
        wx.showToast({ title: '已提交超时说明并通知发布者', icon: 'none' });
      } catch (err) {
        this.setData({ submitting: false });
        Ops.error(err);
        if (err && /仅履约中的接单骑手可提交超时说明|当前订单尚未超时/.test(err.message || '')) {
          Notifications.dismissPopup(item.key);
          Notifications.markRead(item._id, item.kind || 'notification').catch(() => {});
        }
      }
    },
    bindClose() {
      if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
      const item = this.data.item;
      if (item && item.key) Notifications.dismissPopup(item.key);
      else Notifications.dismissAllPopups();
    },
    bindCloseAll() {
      if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
      Notifications.dismissAllPopups();
    },
    bindOpenCenter() {
      if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
      Notifications.dismissAllPopups();
      wx.navigateTo({
        url: '/projects/crun/pages/operations/operations',
        fail: () => wx.showToast({ title: '页面打开失败，请重试', icon: 'none' })
      });
    },
    bindOpen() {
      if (this._swipeMoved) { this._swipeMoved = false; return; }
      const item = this.data.item;
      if (!item) return;
      if (this._dismissTimer) { clearTimeout(this._dismissTimer); this._dismissTimer = null; }
      Notifications.dismissPopup(item.key);
      const url = Notifications.messageUrl(item);
      if (!url) {
        Dialog.showModal({
          title: item.title || '系统通知',
          content: item.content || '暂无补充内容',
          showCancel: false,
          confirmText: '我知道了',
          success: () => { Notifications.markRead(item._id, item.kind || 'notification').catch(() => {}); }
        });
        return;
      }
      if (samePageTarget(currentPage(), url)) {
        Notifications.markRead(item._id, item.kind || 'notification').catch(() => {});
        return;
      }
      wx.navigateTo({
        url,
        fail: () => wx.showToast({ title: '页面打开失败，请重试', icon: 'none' })
      });
    }
  }
});
