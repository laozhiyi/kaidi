'use strict';
const Base = require('./base_project_service.js');
const store = require('./operation_store.js');
const Catalog = require('./news_catalog_service.js');
const UserModel = require('../model/user_model.js');

const PAGE_SIZE = 20;
const NEWS_FIELDS = { _id: true, NEWS_TITLE: true, NEWS_DESC: true, NEWS_ADD_TIME: true, NEWS_EDIT_TIME: true, NEWS_ORDER: true };
const MESSAGE_FIELDS = { _id: true, title: true, content: true, action: true, createdAt: true, read: true, orderId: true, feedbackId: true, reputation: true, chat: true, review: true };
const compare = (a, b) => b.createdAt - a.createdAt || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0);

class NotificationService extends Base {
  _query(name, where) {
    return store.database().collection(store.collection(name)).where({ ...where, _pid: this.getProjectId() });
  }

  // Walk every page of small metadata records; the SDK's default limit must not truncate unread counts.
  async _scan(name, where, fields) {
    const rows = [], cmd = store.database().command;
    let after = '';
    for (;;) {
      const result = await this._query(name, { ...where, ...(after ? { _id: cmd.gt(after) } : {}) })
        .field(fields).orderBy('_id', 'asc').limit(100).get();
      rows.push(...result.data);
      if (rows.length > 10000) this.AppError('待处理消息过多，请分批阅读后重试');
      if (result.data.length < 100) return rows;
      after = result.data[result.data.length - 1]._id;
    }
  }

  _news(row, read = null) {
    return { _id: row._id, key: 'news:' + row._id, kind: 'news', newsId: row._id,
      title: row.NEWS_TITLE || '校园公告', content: row.NEWS_DESC || '',
      createdAt: Number(row.NEWS_ADD_TIME) || 0, updatedAt: Number(row.NEWS_EDIT_TIME) || 0,
      important: row.NEWS_ORDER === 0, order: Number(row.NEWS_ORDER), read };
  }

  _message(row) {
    return { _id: row._id, key: 'notification:' + row._id, kind: 'notification',
      title: row.title || '系统通知', content: row.content || '', action: row.action || '', createdAt: Number(row.createdAt) || 0,
      read: row.read === true, orderId: row.orderId || '', feedbackId: row.feedbackId || '', reputation: row.reputation === true,
      chat: row.chat === true, review: row.review === true };
  }

  async featured() {
    const result = await this._query('news', { NEWS_STATUS: 1 }).field(NEWS_FIELDS)
      .orderBy('NEWS_ORDER', 'asc').orderBy('NEWS_ADD_TIME', 'desc').orderBy('_id', 'desc').limit(1).get();
    return { featuredNews: result.data.length ? this._news(result.data[0]) : null };
  }

  async readNewsIds(userId, ids) {
    if (!userId || ids && !ids.length) return new Set();
    const where = { userId };
    if (ids) where.newsId = store.database().command.in(ids);
    const rows = await this._scan('news_read', where, { _id: true, newsId: true });
    return new Set(rows.map(row => row.newsId));
  }

  async _newsFor(userId) {
    const {entries,readIds}=await new Catalog().forUser(userId);
    return entries.map(row=>this._news(row,readIds.has(row._id)));
  }

  // 消息中心对所有已登录账号开放：待审核与停用账号也要能看到审核结论和处理说明，
  // 否则停用用户无从得知原因，也无法跟进复审。
  async _reader(userId) {
    if (!userId) this.AppError('请先登录');
    const user = await UserModel.getOne({ USER_MINI_OPENID: userId });
    if (!user) this.AppError('请先登录');
    return user;
  }

  async summary(userId) {
    await this._reader(userId);
    const cmd = store.database().command;
    const [news, unread, latest, unreadPersonal] = await Promise.all([
      this._newsFor(userId), this._query('notification', { userId, read: cmd.neq(true) }).count(),
      this._query('notification', { userId }).field(MESSAGE_FIELDS).orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(1).get(),
      this._query('notification', { userId, read: cmd.neq(true) }).field(MESSAGE_FIELDS).orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(5).get()
    ]);
    const ordered = news.slice().sort((a, b) => a.order - b.order || compare(a, b));
    const newsUnread = news.filter(row => !row.read).length;
    const featuredNews = ordered.find(row => row.important && !row.read) || ordered.find(row => !row.read) || ordered[0] || null;
    const unreadAlerts = unreadPersonal.data.map(row => this._message(row))
      .concat(ordered.filter(row => !row.read).slice(0, 3))
      .sort(compare)
      .slice(0, 5);
    return { unreadCount: unread.total + newsUnread, newsUnread, personalUnread: unread.total, featuredNews, unreadAlerts,
      signature: store.key(news.map(row => [row._id, row.updatedAt, row.order, row.read]), unread.total,
        latest.data.map(row => [row._id, row.read, row.createdAt]),
        unreadAlerts.map(row => [row.key, row.createdAt])) };
  }

  _cursor(value) {
    if (!value) return null;
    if (typeof value !== 'object' || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0 ||
      !['news', 'notification'].includes(value.kind) || typeof value.id !== 'string' || !/^[\w-]{1,128}$/.test(value.id)) {
      this.AppError('消息分页参数无效');
    }
    return { createdAt: value.createdAt, kind: value.kind, id: value.id, key: value.kind + ':' + value.id };
  }

  async list(userId, { page = 1, unreadOnly = false, cursor } = {}) {
    await this._reader(userId);
    if (!Number.isInteger(page) || page < 1 || page > 500 || typeof unreadOnly !== 'boolean') this.AppError('消息分页参数无效');
    cursor = this._cursor(cursor);
    const db = store.database(), cmd = db.command;
    const where = { userId, ...(unreadOnly ? { read: cmd.neq(true) } : {}) };
    const [allNews, total] = await Promise.all([this._newsFor(userId), this._query('notification', where).count()]);
    const news = allNews.filter(row => !unreadOnly || !row.read);
    const eligibleNews = cursor ? news.filter(row => compare(row, cursor) > 0) : news;
    const conditions = [{ ...where, _pid: this.getProjectId() }];
    if (cursor) {
      // Personal messages precede announcements in descending key order at the same timestamp.
      conditions.push(cursor.kind === 'news' ? { createdAt: cmd.lt(cursor.createdAt) } : cmd.or([
        { createdAt: cmd.lt(cursor.createdAt) }, { createdAt: cursor.createdAt, _id: cmd.lt(cursor.id) }
      ]));
    }
    const personal = [], needed = (cursor ? PAGE_SIZE : page * PAGE_SIZE) + 1;
    for (let offset = 0; offset < needed; offset += 100) {
      const take = Math.min(100, needed - offset);
      const result = await db.collection(store.collection('notification')).where(cmd.and(conditions)).field(MESSAGE_FIELDS)
        .orderBy('createdAt', 'desc').orderBy('_id', 'desc').skip(offset).limit(take).get();
      personal.push(...result.data.map(row => this._message(row)));
      if (result.data.length < take) break;
    }
    // Personal messages precede announcements with the same timestamp. Keep those announcements after a personal cursor.
    const merged = personal.concat(eligibleNews).sort(compare);
    const start = cursor ? 0 : (page - 1) * PAGE_SIZE;
    const list = merged.slice(start, start + PAGE_SIZE), last = list[list.length - 1];
    return { list, page, size: PAGE_SIZE, total: total.total + news.length, hasMore: merged.length > start + PAGE_SIZE,
      nextCursor: last ? { createdAt: last.createdAt, kind: last.kind, id: last._id } : null };
  }

  async markRead(userId, id, kind = 'notification') {
   const user = await this._reader(userId);
   if (!['news', 'notification'].includes(kind)) this.AppError('消息类型无效');
   return store.transaction(async tx => {
     // 已读只更新本人的消息记录，不涉及发单接单权限，因此停用与待审核账号也能标记。
     const current = await store.get(tx, 'user', user._id);
     if (!current || current.USER_MINI_OPENID !== userId || current._pid !== this.getProjectId()) this.AppError('用户状态已变更');
     const row = await store.get(tx, kind === 'news' ? 'news' : 'notification', id);
     if (!row || row._pid !== this.getProjectId() || (kind === 'news' ? row.NEWS_STATUS !== 1 : row.userId !== userId)) this.AppError('消息不存在或已撤下');
     if (kind === 'news') {
       const key = store.key(this.getProjectId(), userId, id);
       if (!await store.get(tx, 'news_read', key)) await store.set(tx, 'news_read', key, { _pid: this.getProjectId(), userId, newsId: id, readAt: Date.now() });
       await new Catalog().acknowledge(tx,userId,id);
     } else if (row.read !== true) await store.set(tx, 'notification', id, { ...row, read: true, readAt: Date.now() });
     return { ok: true };
   });
  }

  async markAllRead(userId) {
    await this._reader(userId);
    const cmd = store.database().command, pid = this.getProjectId();
    // Capture explicit IDs before writing: messages arriving during this action remain unread.
    const [news, messages] = await Promise.all([
      this._newsFor(userId), this._scan('notification', { userId, read: cmd.neq(true) }, { _id: true })
    ]);
    const unreadNews = news.filter(row => !row.read), readAt = Date.now();
    for (let i = 0; i < messages.length; i += 50) {
      await this._query('notification', { userId, _id: cmd.in(messages.slice(i, i + 50).map(row => row._id)) })
        .update({ data: { read: true, readAt } });
    }
    for (let i = 0; i < unreadNews.length; i += 20) {
      await Promise.all(unreadNews.slice(i, i + 20).map(row => this.markRead(userId,row._id,'news')));
    }
    return { ok: true };
  }
}
module.exports = NotificationService;
