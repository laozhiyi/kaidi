'use strict';
const Base = require('./base_project_service.js');
const store = require('./operation_store.js');
const Mail = require('./mail_service.js');
const Operations = require('./operations_service.js');
const reputation = require('./reputation_rules.js');
const time = require('../../../framework/utils/time_util.js');

class ReputationService extends Base {
  async _overduePenalties(userId) {
    const db = store.database(), cmd = db.command, pid = this.getProjectId();
    const rows = [];
    let after = '';
    for (;;) {
      const where = { _pid: pid, MAIL_ADMIN_DELETED: cmd.neq(true) };
      const participant = cmd.or([
        { MAIL_ACCEPT_USER_ID: userId, MAIL_OVERDUE_PENALTY: cmd.exists(true) },
        { MAIL_OVERDUE_PENALTY_RIDERS: cmd.in([userId]) }
      ]);
      if (after) where._id = cmd.gt(after);
      const res = await db.collection(store.collection('mail')).where(cmd.and([where, participant])).field({ _id: true, MAIL_ACCEPT_USER_ID: true, MAIL_OVERDUE_PENALTY: true, MAIL_OVERDUE_PENALTY_HISTORY: true }).orderBy('_id', 'asc').limit(100).get();
      for (const row of res.data) {
        const current = row.MAIL_OVERDUE_PENALTY;
        const penalties = (row.MAIL_OVERDUE_PENALTY_HISTORY || []).concat(current && row.MAIL_ACCEPT_USER_ID === userId ? [current] : []);
        for (const penalty of penalties) {
          if ((penalty.riderId || row.MAIL_ACCEPT_USER_ID) === userId && Number(penalty.deduct) > 0) rows.push({ _id: row._id, ...penalty });
        }
      }
      if (res.data.length < 100) break;
      after = res.data[res.data.length - 1]._id;
    }
    return rows;
  }
  async _adminFeedbacks(userId) {
    const db = store.database(), cmd = db.command, pid = this.getProjectId();
    const rows = [];
    let after = '';
    for (;;) {
      const where = { _pid: pid, FB_TARGET_USER_ID: userId, FB_STATUS: 1, FB_REVIEW_SCORE: cmd.in([1, 2, 3, 4, 5]) };
      if (after) where._id = cmd.gt(after);
      const res = await db.collection(store.collection('feedback')).where(where)
        .field({ _id: true, FB_REVIEW_SCORE: true, FB_ORDER_ID: true, FB_REVIEW_REASON: true, FB_REPLY: true, FB_REVIEW_TIME: true })
        .orderBy('_id', 'asc').limit(100).get();
      rows.push(...res.data);
      if (rows.length > 10000) this.AppError('历史信誉记录过多，请联系管理员核对');
      if (res.data.length < 100) break;
      after = res.data[res.data.length - 1]._id;
    }
    return rows;
  }
  async summary(userId) {
    await new Mail()._user(userId);
    const db = store.database(), pid = this.getProjectId();
    // Derive totals from the effective source records: retries, later replies and
    // rating corrections cannot increment the score a second time.
    const [counts, penalties] = await Promise.all([
      Promise.all([1, 2, 3, 4, 5].map(async score => {
        const [reviews, admin] = await Promise.all([
          db.collection(store.collection('order_review')).where({ _pid: pid, REVIEW_TO_USER_ID: userId, REVIEW_SCORE: score }).count(),
          db.collection(store.collection('feedback')).where({ _pid: pid, FB_TARGET_USER_ID: userId, FB_STATUS: 1, FB_REVIEW_SCORE: score }).count()
        ]);
        return [reviews.total, admin.total];
      })),
      this._overduePenalties(userId)
    ]);
    const overdueDeduct = penalties.reduce((sum, item) => sum + Number(item.deduct || 0), 0);
    return { ...reputation.summarize(counts.map(row => row[0]), counts.map(row => row[1]), overdueDeduct, penalties.length), updatedAt: Date.now() };
  }
  async records(userId, { source = 'review', page = 1, size = 20 } = {}) {
    await new Mail()._user(userId);
    if (!['review', 'admin'].includes(source)) this.AppError('信誉记录类型无效');
    page = Number(page); size = Number(size);
    if (!Number.isInteger(page) || page < 1 || page > 500 || !Number.isInteger(size) || size < 1 || size > 50) this.AppError('分页参数无效');
    const isReview = source === 'review', scoreField = isReview ? 'REVIEW_SCORE' : 'FB_REVIEW_SCORE';
    if (isReview) {
      const where = { REVIEW_TO_USER_ID: userId, [scoreField]: store.database().command.in([1, 2, 3, 4, 5]) };
      const result = await new Operations().list('order_review', where, page, 'REVIEW_ADD_TIME', size);
      result.list = result.list.map(row => ({
        _id: row._id, source, score: row.REVIEW_SCORE, points: reputation.points(row.REVIEW_SCORE),
        name: row.REVIEW_FROM_NAME || '订单参与者', role: row.REVIEW_FROM_ROLE || '',
        orderId: row.REVIEW_ORDER_ID, content: row.REVIEW_CONTENT || '',
        time: time.timestamp2Time(row.REVIEW_ADD_TIME, 'Y-M-D h:m')
      }));
      return result;
    }
    const [fbRows, penalties] = await Promise.all([
      this._adminFeedbacks(userId),
      this._overduePenalties(userId)
    ]);
    const combined = fbRows.map(row => ({
      _id: row._id, source: 'admin', score: row.FB_REVIEW_SCORE, points: reputation.points(row.FB_REVIEW_SCORE),
      name: '管理员审核', role: '', orderId: row.FB_ORDER_ID,
      content: row.FB_REVIEW_REASON || row.FB_REPLY || '',
      at: Number(row.FB_REVIEW_TIME) || 0,
      time: time.timestamp2Time(row.FB_REVIEW_TIME, 'Y-M-D h:m')
    })).concat(penalties.map(item => ({
      _id: 'overdue:' + item._id + ':' + (item.at || 0), source: 'admin', score: 0, points: -Number(item.deduct),
      name: '管理员超时核验', role: '超时扣分', orderId: item._id,
      content: item.reason || '', at: Number(item.at) || 0,
      time: time.timestamp2Time(item.at, 'Y-M-D h:m')
    }))).sort((a, b) => b.at - a.at || (a._id < b._id ? 1 : a._id > b._id ? -1 : 0));
    const total = combined.length;
    const start = (page - 1) * size;
    const list = combined.slice(start, start + size).map(({ at, ...rest }) => rest);
    return { list, page, size, total, count: Math.ceil(total / size), hasMore: start + size < total };
  }
}
module.exports = ReputationService;
