const Ops = require('./operations_biz.js');
const Passport = require('../../../comm/biz/passport_biz.js');

const POLL_MS = 60000;
const DISMISSED_PREFIX = 'crun-popup-dismissed:';
const DISMISSED_LIMIT = 100;
const listeners = new Set(), reading = new Map(), acknowledged = new Set();
const empty = () => ({ unreadCount: 0, newsUnread: 0, personalUnread: 0, badge: '', featuredNews: null, unreadAlerts: [], popupQueue: [], activePopup: null, popupMoreCount: 0, loaded: false, error: false, signature: '' });
let identity = '', state = empty(), active = true, timer = null, request = null, generation = 0, lastFetch = 0, dismissed = new Set();
const ignore = () => {};

function categoryOf(item) {
  if (!item) return '系统通知';
  if (item.newsId || item.kind === 'news') return '校园公告';
  if (item.review) return '审核通知';
  if (item.reputation) return '信誉分通知';
  if (item.feedbackId) return '申诉处理';
  if (item.action === 'overdue') return '超时提醒';
  if (item.orderId) return '订单动态';
  if (item.chat) return '客服回复';
  return '系统通知';
}
function alertKey(item) {
  if (!item || !item._id) return '';
  return item.key || (item.kind || (item.newsId ? 'news' : 'notification')) + ':' + item._id;
}
function loadDismissed(marker) {
  if (!marker || !wx.getStorageSync) return new Set();
  try {
    const raw = wx.getStorageSync(DISMISSED_PREFIX + marker);
    return Array.isArray(raw) ? new Set(raw.filter(x => typeof x === 'string')) : new Set();
  } catch (_) { return new Set(); }
}
function saveDismissed() {
  if (!identity || !wx.setStorageSync) return;
  try {
    const entries = [...dismissed].slice(-DISMISSED_LIMIT);
    dismissed = new Set(entries);
    wx.setStorageSync(DISMISSED_PREFIX + identity, entries);
  } catch (_) {}
}
function buildPopups(rawAlerts, userId) {
  if (!userId || !Array.isArray(rawAlerts)) return { popupQueue: [], activePopup: null, popupMoreCount: 0 };
  const queue = rawAlerts.filter(item => {
    const k = alertKey(item);
    if (!k) return false;
    const kind = item.kind || (item.newsId ? 'news' : 'notification');
    return !dismissed.has(k) && !acknowledged.has(userId + ':' + kind + ':' + item._id);
  }).map(item => ({ ...item, key: alertKey(item), category: categoryOf(item) }))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  return { popupQueue: queue, activePopup: queue[0] || null, popupMoreCount: Math.max(0, queue.length - 1) };
}
function emit() { for (const listener of listeners) listener({ ...state }); }
function syncIdentity() {
  const current = Passport.getUserId();
  const ready = Passport.isLogin();
  const marker = current + ':' + ready + ':' + (Ops.scopeKey ? Ops.scopeKey() : '');
  if (marker !== identity) {
    identity = marker; state = empty(); lastFetch = 0; generation++; request = null; acknowledged.clear();
    dismissed = ready ? loadDismissed(marker) : new Set();
    emit();
  }
  return ready ? current : '';
}
function stopTimer() { if (timer !== null) clearTimeout(timer); timer = null; }
if (Passport.onSessionChange) Passport.onSessionChange(() => { generation++; request = null; syncIdentity(); });
if (Ops.onOrderChanged) Ops.onOrderChanged(() => {
  if (active && listeners.size && syncIdentity()) refresh(true).catch(ignore);
});
function schedule() {
  stopTimer();
  if (active && listeners.size) timer = setTimeout(() => {
    timer = null;
    refresh(true).finally(schedule);
  }, POLL_MS);
}

function refresh(force = false) {
  const userId = syncIdentity();
  if (request) return request;
  if (!force && state.loaded && Date.now() - lastFetch < 1000) return Promise.resolve({ ...state });
  const seq = ++generation;
  const pending = (async () => {
    try {
      const result = await Ops.get(userId ? 'operations/summary' : 'news/featured');
      if (!result || !Object.prototype.hasOwnProperty.call(result, 'featuredNews') ||
        userId && (!Number.isSafeInteger(result.unreadCount) || result.unreadCount < 0)) throw new Error('未读消息加载失败');
      if (seq !== generation || userId !== Passport.getUserId()) return { ...state };
      const count = userId ? result.unreadCount : 0;
      const unreadAlerts = userId && Array.isArray(result.unreadAlerts) ? result.unreadAlerts : [];
      state = { ...empty(), ...result, unreadCount: count, badge: count > 99 ? '99+' : count ? String(count) : '',
        unreadAlerts, ...buildPopups(unreadAlerts, userId), loaded: true, error: false };
      lastFetch = Date.now();
      emit();
    } catch (error) {
      // Keep the last confirmed count during a network failure; failure does not mean "all read".
      if (seq === generation && userId === Passport.getUserId()) { state = { ...state, error: true }; emit(); }
    } finally { if (seq === generation) request = null; }
    return { ...state };
  })();
  request = pending;
  return pending;
}

function subscribe(listener) {
  syncIdentity();
  listeners.add(listener);
  listener({ ...state });
  if (active) { refresh().catch(ignore); schedule(); }
  return () => { listeners.delete(listener); if (!listeners.size) stopTimer(); };
}
function pause() { active = false; stopTimer(); generation++; request = null; }
function resume() {
  active = true;
  if (listeners.size) refresh(true).catch(ignore);
  schedule();
}

async function afterWrite(userId) {
  if (userId !== Passport.getUserId()) return;
  // An earlier summary must never restore the count from before a successful read.
  generation++; request = null; lastFetch = 0;
  if (active) await refresh(true);
}
function dismissPopup(key) {
  const userId = syncIdentity();
  if (!userId || !key) return;
  dismissed.add(key);
  saveDismissed();
  state = { ...state, ...buildPopups(state.unreadAlerts, userId) };
  emit();
}
function dismissAllPopups() {
  const userId = syncIdentity();
  if (!userId || !state.popupQueue.length) return;
  for (const item of state.popupQueue) {
    const k = alertKey(item);
    if (k) dismissed.add(k);
  }
  saveDismissed();
  state = { ...state, popupQueue: [], activePopup: null, popupMoreCount: 0 };
  emit();
}
function markRead(id, kind = 'notification') {
  let userId = '';
  // Reading the session must never surface as a page error: callers sit inside
  // their detail-loading try blocks and only guard the returned promise.
  try { userId = syncIdentity(); } catch (_) { return Promise.resolve(false); }
  if (!userId || !id) return Promise.resolve(false);
  const key = userId + ':' + kind + ':' + id;
  if (acknowledged.has(key)) return Promise.resolve(true);
  if (reading.has(key)) return reading.get(key);
  const pending = (async () => {
    try {
      await Ops.get('operations/read', { id, kind });
      if (userId === Passport.getUserId()) {
        acknowledged.add(key);
        dismissed.add(kind + ':' + id);
        saveDismissed();
        state = { ...state, ...buildPopups(state.unreadAlerts, userId) };
      }
      await afterWrite(userId);
      return true;
    } finally { reading.delete(key); }
  })();
  reading.set(key, pending);
  return pending;
}
async function markAllRead() {
  const userId = syncIdentity();
  if (!userId) return false;
  const shownKeys = state.popupQueue.map(alertKey).filter(Boolean);
  await Ops.get('operations/read_all');
  if (userId === Passport.getUserId()) {
    for (const k of shownKeys) dismissed.add(k);
    saveDismissed();
    state = { ...state, ...buildPopups(state.unreadAlerts, userId) };
  }
  await afterWrite(userId);
  return true;
}
function messageUrl(item) {
  if (item.newsId || item.kind === 'news') return '/projects/crun/pages/news/detail/news_detail?id=' + encodeURIComponent(item.newsId || item._id);
  const suffix = 'notificationId=' + encodeURIComponent(item._id);
  if (item.chat) return '/projects/crun/pages/customer_service/chat/customer_service_chat?' + suffix;
  if (item.reputation) return '/projects/crun/pages/my/reputation/my_reputation?' + suffix;
  if (item.feedbackId) return '/projects/crun/pages/feedback/detail/feedback_detail?id=' + encodeURIComponent(item.feedbackId) + '&' + suffix;
  if (item.orderId) return '/projects/crun/pages/mail/my_detail/mail_my_detail?id=' + encodeURIComponent(item.orderId) + '&' + suffix;
  return '';
}

module.exports = { subscribe, refresh, pause, resume, markRead, markAllRead, dismissPopup, dismissAllPopups, categoryOf, messageUrl, snapshot: () => { syncIdentity(); return { ...state }; } };
