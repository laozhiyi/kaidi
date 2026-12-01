'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, tick, deferred } = require('../test-support/notification-client-harness.cjs');
const event = id => ({ currentTarget: { dataset: { id } } });
const callsFor = (h, route) => h.calls.filter(call => call.route === route);

test('all entry badges share one request and one 60 second timer, and backgrounding stops polling', async () => {
  const h = harness(), api = h.notifications(), a = [], b = [];
  const stopA = api.subscribe(value => a.push(value)), stopB = api.subscribe(value => b.push(value));
  await tick(); assert.equal(callsFor(h, 'operations/summary').length, 1);
  assert.equal(a.at(-1).badge, '3'); assert.equal(b.at(-1).badge, '3');
  assert.equal(h.timers.size, 1); assert.equal([...h.timers.values()][0].delay, 60000);
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 108 };
  await h.fireTimer(); assert.equal(a.at(-1).badge, '99+');
  api.pause(); assert.equal(h.timers.size, 0);
  api.resume(); await tick(); assert.equal(h.timers.size, 1);
  stopA(); stopB(); assert.equal(h.timers.size, 0);
});

test('failed refresh retains the last confirmed count and a late response cannot leak another identity', async () => {
  const h = harness(), api = h.notifications(); await api.refresh(true);
  h.responses['operations/summary'] = () => { throw Error('offline'); };
  await api.refresh(true); assert.equal(api.snapshot().unreadCount, 3); assert.equal(api.snapshot().error, true);
  const pending = deferred(); h.responses['operations/summary'] = () => pending.promise;
  const old = api.refresh(true);
  h.setUser(''); h.responses['news/featured'] = { featuredNews: null }; await api.refresh(true);
  assert.equal(api.snapshot().unreadCount, 0); assert.equal(api.snapshot().featuredNews, null);
  pending.resolve({ ...h.summary, unreadCount: 99 }); await old;
  assert.equal(api.snapshot().unreadCount, 0); assert.equal(api.snapshot().featuredNews, null);
});

test('read acknowledgements coalesce and a stale count cannot overwrite the refreshed badge', async () => {
  const h = harness(), api = h.notifications(); await api.refresh(true);
  const oldCount = deferred(), ack = deferred(); h.responses['operations/summary'] = () => oldCount.promise;
  const stale = api.refresh(true);
  h.responses['operations/read'] = () => ack.promise;
  const first = api.markRead('news', 'news'), second = api.markRead('news', 'news');
  assert.equal(callsFor(h, 'operations/read').length, 1);
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 2 };
  ack.resolve({ ok: true }); await Promise.all([first, second]);
  oldCount.resolve(h.summary); await stale;
  assert.equal(api.snapshot().unreadCount, 2);
  await api.markRead('news', 'news'); assert.equal(callsFor(h, 'operations/read').length, 1);
});

test('acknowledgements completed in the background refresh only after returning to the app', async () => {
  for (const route of ['operations/read', 'operations/read_all']) {
    const h = harness(), api = h.notifications(), ack = deferred();
    const stop = api.subscribe(() => {}); await tick();
    h.responses[route] = () => ack.promise;
    const pending = route === 'operations/read' ? api.markRead('news', 'news') : api.markAllRead();
    api.pause();
    h.responses['operations/summary'] = { ...h.summary, unreadCount: 2 };
    ack.resolve({ ok: true }); await pending;
    assert.equal(callsFor(h, 'operations/summary').length, 1);
    assert.equal(h.timers.size, 0);
    api.resume(); await tick();
    assert.equal(callsFor(h, 'operations/summary').length, 2);
    assert.equal(api.snapshot().unreadCount, 2);
    stop(); assert.equal(h.timers.size, 0);
  }
});

test('failed reads retain unread state and can be retried', async () => {
  const h = harness(), api = h.notifications(); await api.refresh(true);
  h.responses['operations/read'] = () => { throw Error('offline'); };
  await assert.rejects(api.markRead('news', 'news'), /offline/);
  assert.equal(api.snapshot().unreadCount, 3);
  h.responses['operations/read'] = { ok: true }; h.responses['operations/summary'] = { ...h.summary, unreadCount: 2 };
  await api.markRead('news', 'news'); assert.equal(api.snapshot().unreadCount, 2);
  assert.equal(callsFor(h, 'operations/read').length, 2);
});

test('announcements are marked read only after successful detail rendering', async () => {
  const h = harness(), page = h.page('news/detail/news_detail');
  page.onLoad({ id: 'news' }); h.options.deferRender = true; await page.onShow();
  assert.equal(callsFor(h, 'operations/read').length, 0);
  h.render(); await tick();
  assert.deepEqual(callsFor(h, 'operations/read')[0].params, { id: 'news', kind: 'news' });
  page.onHide();
});

test('missing, failed and hidden announcement details never clear unread state', async () => {
  for (const result of [null, () => { throw Error('offline'); }]) {
    const h = harness(), page = h.page('news/detail/news_detail');
    h.responses['news/view'] = result; page.onLoad({ id: 'news' }); await page.onShow(); await tick();
    assert.equal(callsFor(h, 'operations/read').length, 0);
  }
  const h = harness(), pending = deferred(), page = h.page('news/detail/news_detail');
  h.responses['news/view'] = () => pending.promise; page.onLoad({ id: 'news' }); const load = page.onShow(); page.onHide();
  pending.resolve({ _id: 'news' }); await load;
  assert.equal(callsFor(h, 'operations/read').length, 0); assert.equal(page.data.news, null);
});

for (const [route, endpoint] of [
  ['mail/my_detail/mail_my_detail', 'mail/view'], ['feedback/detail/feedback_detail', 'feedback/my_detail'], ['my/reputation/my_reputation', 'reputation/summary']
]) {
  test(route + ' acknowledges the clicked message after rendering, but not on a failed load', async () => {
    const h = harness(), page = h.page(route); h.options.deferRender = true;
    page.onLoad({ id: 'detail', notificationId: 'notice' }); await page.onShow();
    assert.equal(callsFor(h, 'operations/read').length, 0);
    h.render(); await tick(); assert.equal(callsFor(h, 'operations/read')[0].params.id, 'notice');
    const bad = harness(), failed = bad.page(route); bad.responses[endpoint] = null;
    failed.onLoad({ id: 'detail', notificationId: 'notice' }); await failed.onShow();
    assert.equal(callsFor(bad, 'operations/read').length, 0);
  });
}

test('消息列表不自动已读，打开消息全文后已读，查看关联回复失败仍保留全文', async () => {
  const h = harness(), page = h.page('operations/operations');
  h.responses['operations/notifications'] = { list: [{ _id: 'notice', feedbackId: 'fb?1', orderId: 'order', read: false, content: '完整处理结果' }], hasMore: false };
  page.onLoad(); await page.onShow(); assert.equal(callsFor(h, 'operations/read').length, 0);
  await page.bindRead(event('notice'));
  assert.equal(h.navigation.length,0);assert.equal(page.data.messageDetail.content,'完整处理结果');
  assert.equal(callsFor(h,'operations/read').length,1);assert.equal(page.data.list[0].read,true);
  h.options.navigationFails = true; await page.bindViewRelated();
  assert.match(h.navigation.at(-1).url, /feedback_detail\?id=fb%3F1&notificationId=notice$/);
  assert.equal(page.data.messageDetail.content,'完整处理结果');assert.match(page.data.relatedHint,/暂时无法打开/);
  assert.equal(page.data.relatedLoading,false);page.onHide();
});

test('长消息原样展示，渲染后才标记已读，重复点击只打开一次', async () => {
  const h = harness(), page = h.page('operations/operations'); h.options.deferRender = true;
  const content='第一段完整处理说明\n'+'用户修改期望送达时间，骑手未同意，订单已取消。'.repeat(80);
  page._visible = true; page.setData({ list: [{ _id: 'notice', read: false, title: '处理通知', content }] });
  const first = page.bindRead(event('notice')); await page.bindRead(event('notice'));
  assert.equal(page.data.messageDetail.content,content);assert.equal(h.renders.length,1);
  assert.equal(callsFor(h,'operations/read').length,0);h.render();await first;
  assert.equal(page.data.list[0].read,true);assert.equal(callsFor(h,'operations/read').length,1);
});

test('取消后不可访问的订单不影响消息全文，未读过滤移除列表项仍保留打开的消息', async () => {
  const h=harness(),page=h.page('operations/operations');page._visible=true;
  const item={_id:'cancelled',kind:'notification',key:'notification:cancelled',orderId:'gone-order',read:false,title:'订单已取消',content:'完整取消原因及退款说明'};
  page.setData({list:[item],unreadOnly:true});await page.bindRead(event('cancelled'));
  assert.equal(page.data.list.length,0);assert.equal(page.data.messageDetail.content,item.content);
  h.responses['mail/view']=null;await page.bindViewRelated();
  assert.equal(h.navigation.length,0);assert.equal(page.data.relatedUnavailable,true);assert.match(page.data.relatedHint,/仍保留/);
  assert.equal(page.data.messageDetail.content,item.content);await page.bindViewRelated();
  assert.equal(callsFor(h,'mail/view').length,1);
  page.bindCloseMessage();assert.equal(page.data.messageDetail,null);
});

test('订单查看预检保持权限边界；网络失败可重试，取消订单仍可由参与者主动查看',async()=>{
 const h=harness(),page=h.page('operations/operations');page._visible=true;
 page.setData({list:[{_id:'notice',orderId:'order',content:'订单通知',read:true}]});
 await page.bindRead(event('notice'));
 h.responses['mail/view']=()=>{throw Error('offline');};await page.bindViewRelated();
 assert.equal(page.data.relatedUnavailable,false);assert.equal(page.data.relatedLoading,false);assert.equal(h.navigation.length,0);
 h.responses['mail/view']={_id:'order',MAIL_STATUS:99,mypost:true};await page.bindViewRelated();
 assert.match(h.navigation.at(-1).url,/mail_my_detail\?id=order/);
 page.bindCloseMessage();await page.bindRead(event('notice'));
 h.responses['mail/view']={_id:'order',MAIL_STATUS:0,mypost:false,myaccept:false};
 const count=h.navigation.length;await page.bindViewRelated();assert.equal(h.navigation.length,count);assert.equal(page.data.relatedUnavailable,true);
});

test('已读失败仍可读全文并重试；页面隐藏前未渲染的消息不会标记已读',async()=>{
 const h=harness(),page=h.page('operations/operations');page._visible=true;
 page.setData({list:[{_id:'notice',read:false,content:'完整内容'}]});
 h.responses['operations/read']=()=>{throw Error('offline');};await page.bindRead(event('notice'));
 assert.equal(page.data.messageDetail.content,'完整内容');assert.equal(page.data.list[0].read,false);
 page.bindCloseMessage();h.responses['operations/read']={ok:true};await page.bindRead(event('notice'));
 assert.equal(page.data.list[0].read,true);
 page.bindCloseMessage();h.options.deferRender=true;
 page.setData({list:[{_id:'other',read:false,content:'尚未渲染'}]});const pending=page.bindRead(event('other'));
 page.onHide();h.render();await pending;assert.equal(callsFor(h,'operations/read').length,2);assert.equal(page.data.messageDetail,null);
});

test('unread filter rejects stale list responses and pagination carries the server cursor', async () => {
  const h = harness(), page = h.page('operations/operations'), old = deferred();
  h.responses['operations/notifications'] = params => params.unreadOnly
    ? { list: [{ _id: params.page === 1 ? 'unread' : 'next', read: false }], hasMore: params.page === 1,
      nextCursor: { createdAt: 1, id: 'unread', kind: 'notification' } } : old.promise;
  page.onLoad(); const initial = page.onShow(); await tick(); await page.bindUnreadFilter();
  old.resolve({ list: [{ _id: 'stale' }], hasMore: false }); await initial;
  assert.equal(page.data.list[0]._id, 'unread');
  await page.bindMore(); assert.equal(page.data.list[1]._id, 'next');
  assert.equal(callsFor(h, 'operations/notifications').at(-1).params.cursor.id, 'unread');
  page.onHide();
});

test('mark all waits for the server, coalesces taps and retains failed state', async () => {
  const h = harness(), page = h.page('operations/operations'), pending = deferred();
  page.onLoad(); await page.onShow(); await tick();
  h.responses['operations/read_all'] = () => pending.promise;
  const first = page.bindReadAll(); await page.bindReadAll();
  assert.equal(callsFor(h, 'operations/read_all').length, 1); assert.equal(page.data.unreadCount, 3);
  pending.reject(Error('offline')); await first;
  assert.equal(page.data.unreadCount, 3); assert.equal(page.data.markingAll, false);
  h.responses['operations/read_all'] = { ok: true }; h.responses['operations/summary'] = { ...h.summary, unreadCount: 0 };
  await page.bindReadAll(); assert.equal(page.data.unreadCount, 0); page.onHide();
});

test('home, personal center and custom tab bar receive the same badge and home opens the actual announcement', async () => {
  const h = harness(), home = h.page('default/index/default_index'), my = h.page('my/index/my_index'), tab = h.page('custom-tab-bar/index');
  tab.watchMessages(); home.onLoad(); home.onShow(); my.onLoad(); await my.onShow(); await tick();
  assert.equal(home.data.messageBadge, '3'); assert.equal(my.data.messageBadge, '3'); assert.equal(tab.data.unreadCount, 3);
  home.bindNoticeTap(); assert.match(h.navigation.at(-1).url, /news_detail\?id=news$/);
  home.bindAllNews(); assert.match(h.navigation.at(-1).url, /news_index$/);
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 0 };
  await h.notifications().markRead('news', 'news');
  assert.equal(home.data.messageBadge, ''); assert.equal(my.data.messageBadge, ''); assert.equal(tab.data.unreadCount, 0);
  home.onHide(); my.onHide(); tab.stopMessages(); assert.equal(h.timers.size, 0);
});

test('message-popup stacks oldest alerts first, supports left/right swipe dismiss, single close and close-all', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const wxml = fs.readFileSync(path.join(__dirname, '../../miniprogram/projects/crun/cmpts/message_popup/message_popup.wxml'), 'utf8');
  for (const token of ['查看', '关闭', '全部关闭', 'bindTouchStart', 'bindTouchMove', 'bindTouchEnd', 'bindCloseAll']) {
    assert.ok(wxml.includes(token), 'expected ' + token + ' in message_popup.wxml');
  }
  assert.doesNotMatch(wxml, />×</);

  const h = harness(), popup = h.page('cmpts/message_popup/message_popup');
  const newerAlert = { _id: 'm1', key: 'notification:m1', kind: 'notification', orderId: 'ord1', title: '骑手申请取消', content: '原因：临时有事', createdAt: 2000 };
  const olderAlert = { _id: 'm2', key: 'notification:m2', kind: 'notification', feedbackId: 'fb1', title: '申诉处理结果', content: '已完成复核', createdAt: 1000 };
  const oldestThird = { _id: 'm3', key: 'notification:m3', kind: 'notification', chat: true, title: '客服回复了你', content: '请查看订单状态', createdAt: 500 };
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 3, unreadAlerts: [newerAlert, olderAlert, oldestThird] };
  popup.lifetimes.attached.call(popup);
  await tick();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'm3', 'oldest alert shown first');
  assert.equal(popup.data.category, '客服回复');
  assert.equal(popup.data.moreCount, 2);
  assert.equal(popup.data.stackCount, 2);

  // 关闭当前顶部条，叠放中的下一条（m2）顺位展示
  popup.bindClose();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'm2');
  assert.equal(popup.data.moreCount, 1);
  assert.equal(popup.data.stackCount, 1);

  // 短距离滑动松手回弹，不关闭当前弹窗
  popup.bindTouchStart({ touches: [{ clientX: 200, clientY: 50 }] });
  popup.bindTouchMove({ touches: [{ clientX: 180, clientY: 52 }] });
  popup.bindTouchEnd();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'm2');
  assert.equal(popup.data.swipeX, 0);

  // 左滑超过阈值后淡出并关闭当前弹窗，下一条 m1 自动露出
  popup.bindTouchStart({ touches: [{ clientX: 220, clientY: 50 }] });
  popup.bindTouchMove({ touches: [{ clientX: 120, clientY: 54 }] });
  assert.equal(popup.data.swiping, true);
  popup.bindTouchEnd();
  const swipeTimer = [...h.timers.entries()].find(([, t]) => t.delay === 160);
  assert.ok(swipeTimer);
  h.timers.delete(swipeTimer[0]);
  swipeTimer[1].fn();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'm1');
  assert.equal(popup.data.moreCount, 0);
  assert.equal(popup.data.stackCount, 0);

  // 点击【查看】打开对应页面并关闭当前弹窗
  popup.bindOpen();
  assert.equal(popup.data.visible, false);
  assert.match(h.navigation.at(-1).url, /mail_my_detail\?id=ord1&notificationId=m1$/);
  assert.equal(h.notifications().snapshot().unreadCount, 3);

  // 多条未读弹窗堆叠时支持右滑关闭，也支持【全部关闭】一键清屏且不消未读数
  const a1 = { _id: 'x1', key: 'notification:x1', kind: 'notification', orderId: 'ox1', title: '最早', content: '1', createdAt: 3000 };
  const a2 = { _id: 'x2', key: 'notification:x2', kind: 'notification', orderId: 'ox2', title: '较新', content: '2', createdAt: 4000 };
  const a3 = { _id: 'x3', key: 'notification:x3', kind: 'notification', orderId: 'ox3', title: '最新', content: '3', createdAt: 5000 };
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 6, unreadAlerts: [a3, a2, a1] };
  await h.notifications().refresh(true);
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'x1');
  assert.equal(popup.data.stackCount, 2);

  popup.bindTouchStart({ touches: [{ clientX: 80, clientY: 50 }] });
  popup.bindTouchMove({ touches: [{ clientX: 185, clientY: 52 }] });
  popup.bindTouchEnd();
  const rightSwipeTimer = [...h.timers.entries()].find(([, t]) => t.delay === 160);
  assert.ok(rightSwipeTimer);
  h.timers.delete(rightSwipeTimer[0]);
  rightSwipeTimer[1].fn();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.item._id, 'x2');

  popup.bindCloseAll();
  assert.equal(popup.data.visible, false);
  assert.equal(h.notifications().snapshot().unreadCount, 6);
  await h.notifications().refresh(true);
  assert.equal(popup.data.visible, false);

  popup.lifetimes.detached.call(popup);
  assert.equal(h.timers.size, 0);
});

test('message-popup is suppressed on message center and admin pages, and marks read in place on matching detail page', async () => {
  const h = harness();
  const alert = { _id: 'm9', key: 'notification:m9', kind: 'notification', orderId: 'ord9', title: '骑手已释放订单', content: '原因：临时有课', createdAt: 5000 };
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 1, unreadAlerts: [alert] };

  h.setCurrentPages([{ route: 'projects/crun/pages/operations/operations' }]);
  const onCenter = h.page('cmpts/message_popup/message_popup');
  onCenter.lifetimes.attached.call(onCenter);
  await tick();
  assert.equal(onCenter.data.visible, false);
  onCenter.lifetimes.detached.call(onCenter);

  h.setCurrentPages([{ route: 'projects/crun/pages/admin/orders/detail/admin_order_detail' }]);
  const onAdmin = h.page('cmpts/message_popup/message_popup');
  onAdmin.lifetimes.attached.call(onAdmin);
  await tick();
  assert.equal(onAdmin.data.visible, false);
  onAdmin.lifetimes.detached.call(onAdmin);

  h.setCurrentPages([{ route: 'projects/crun/pages/mail/my_detail/mail_my_detail', data: { id: 'ord9' } }]);
  const onSameOrder = h.page('cmpts/message_popup/message_popup');
  onSameOrder.lifetimes.attached.call(onSameOrder);
  await tick();
  assert.equal(onSameOrder.data.visible, true);
  onSameOrder.bindOpen();
  await tick();
  assert.equal(h.navigation.length, 0);
  assert.deepEqual(callsFor(h, 'operations/read')[0].params, { id: 'm9', kind: 'notification' });
  onSameOrder.lifetimes.detached.call(onSameOrder);
  assert.equal(h.timers.size, 0);
});

test('message-popup shows direct overdue explanation dialog for overdue notifications and submits reason to poster', async () => {
  const h = harness();
  h.setUser('rider');
  const overdueAlert = {
    _id: 'od1', key: 'notification:od1', kind: 'notification', orderId: 'ord_od', action: 'overdue',
    title: '订单配送已超时', content: '订单已超过预计送达时间，请尽快取件或送达；超时送达须填写理由', createdAt: 6000
  };
  h.responses['operations/summary'] = { ...h.summary, unreadCount: 1, unreadAlerts: [overdueAlert] };
  h.responses['mail/overdue_reason'] = { ok: true };

  const popup = h.page('cmpts/message_popup/message_popup');
  popup.lifetimes.attached.call(popup);
  await tick();
  assert.equal(popup.data.visible, true);
  assert.equal(popup.data.isOverdue, true);
  assert.equal(popup.data.category, '超时提醒');

  await popup.bindSubmitOverdue();
  assert.equal(callsFor(h, 'mail/overdue_reason').length, 0);
  assert.match(h.toasts.at(-1).title, /填写超时理由/);

  popup.bindOverdueChip({ currentTarget: { dataset: { reason: '驿站排队较久' } } });
  assert.equal(popup.data.overdueReason, '驿站排队较久');
  popup.bindOverdueDate({ detail: { value:'2026-12-02' } });
  popup.bindOverdueTime({ detail: { value:'12:20' } });
  await popup.bindSubmitOverdue();
  await tick();

  assert.equal(callsFor(h, 'mail/overdue_reason').length, 1);
  assert.deepEqual(callsFor(h, 'mail/overdue_reason')[0].params, { id: 'ord_od', reason: '驿站排队较久', eta:'2026-12-02 12:20' });
  assert.deepEqual(callsFor(h, 'operations/read')[0].params, { id: 'od1', kind: 'notification' });
  assert.equal(popup.data.visible, false);

  popup.lifetimes.detached.call(popup);
  assert.equal(h.timers.size, 0);
});
