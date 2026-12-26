const { request, ensureLogin } = require('../../../utils/request');
const { formatTime, toast } = require('../../../utils/format');
const { FIXED_FORMAT_TEXT, describeStaffError, isLoggedOutError } = require('../../../utils/staff-jielong');

function defaultEntryText(entry, index) {
  const note = entry.note ? `（${entry.note}）` : '';
  return `${entry.seq || index + 1}. ${entry.name} ${entry.optionLabel} ${entry.quantity}份${note}`;
}

Page({
  data: {
    loading: true,
    error: '',
    actionError: '',
    needLogin: false,
    needVerify: false,
    id: '',
    activity: null,
    entries: [],
    summary: { totalPeople: 0, totalQuantity: 0, optionCounts: [] },
    myEntry: null,
    hasEntry: false,
    options: [],
    form: { name: '', optionIndex: 0, quantity: 1, note: '' },
    status: '',
    statusText: '',
    deadlineText: '',
    closed: false,
    closedAtText: '',
    canJoin: false,
    canClose: false,
    isCreator: false,
    creatorName: '',
    notice: '',
    recommendedIndex: 0,
    fixedFormatText: FIXED_FORMAT_TEXT,
    submitting: false,
    cancelling: false,
    closing: false,
  },

  onLoad(query) {
    this._loaded = false;
    this.id = (query && query.id) || '';
    this.setData({ id: this.id });
    return this.load();
  },

  onShow() {
    if (this.id && this._loaded) return this.load();
    return Promise.resolve();
  },

  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh());
  },

  retry() {
    return this.load();
  },

  goAuth() {
    wx.navigateTo({
      url: '/pages/auth/auth',
      fail: () => wx.redirectTo({ url: '/pages/auth/auth' }),
    });
  },

  goVerify() {
    wx.redirectTo({
      url: '/pages/staff-jielong/verify/verify',
      fail: () => wx.navigateTo({ url: '/pages/staff-jielong/verify/verify' }),
    });
  },

  goList() {
    wx.redirectTo({
      url: '/pages/staff-jielong/list/list',
      fail: () => wx.navigateTo({ url: '/pages/staff-jielong/list/list' }),
    });
  },

  async load() {
    if (!this.id) {
      this.setData({ loading: false, error: '接龙不存在或已删除' });
      return;
    }
    this.setData({ loading: true, error: '', actionError: '' });
    try {
      await ensureLogin();
      const data = await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}`);
      this._loaded = true;
      this.applyActivity(data && data.activity, data && data.staffName);
    } catch (error) {
      this._loaded = true;
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, error: '' });
        return;
      }
      const message = describeStaffError(error);
      this.setData({
        loading: false,
        needLogin: false,
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
        error: message,
      });
    }
  },

  applyActivity(activity, staffName) {
    if (!activity) {
      this.setData({ loading: false, error: '接龙不存在或已删除' });
      return;
    }
    const summary = activity.summary || { totalPeople: 0, totalQuantity: 0, optionCounts: [] };
    const options = (activity.options || []).map((option) => Object.assign({}, option, { selected: false }));
    const existing = activity.myEntry || null;
    const staff = getApp().globalData.staff || null;
    const user = getApp().globalData.user || null;
    const recommendedIndex = Number.isInteger(activity.recommendedIndex) ? activity.recommendedIndex : 0;

    let form;
    if (existing) {
      form = {
        name: existing.name,
        optionIndex: existing.optionIndex,
        quantity: existing.quantity,
        note: existing.note || '',
      };
    } else {
      const userNick = user && user.nickname && !['未授权', '微信用户'].includes(user.nickname) ? user.nickname : '';
      const fallbackName = staffName || (staff && staff.name) || userNick || '';
      form = {
        name: fallbackName,
        optionIndex: recommendedIndex,
        quantity: 1,
        note: '',
      };
    }
    if (!Number.isInteger(form.optionIndex) || form.optionIndex < 0 || form.optionIndex >= options.length) {
      form.optionIndex = recommendedIndex >= 0 && recommendedIndex < options.length ? recommendedIndex : 0;
    }
    for (const option of options) option.selected = option.index === form.optionIndex;

    const entries = (activity.entries || []).map((entry, index) => ({
      id: entry.id,
      seq: entry.seq || index + 1,
      name: entry.name,
      optionIndex: entry.optionIndex,
      optionLabel: entry.optionLabel,
      quantity: entry.quantity,
      note: entry.note || '',
      mine: Boolean(entry.mine),
      text: entry.text || defaultEntryText(entry, index),
    }));

    this.setData({
      loading: false,
      error: '',
      actionError: '',
      needLogin: false,
      needVerify: false,
      activity,
      entries,
      summary,
      myEntry: existing,
      hasEntry: Boolean(existing),
      options,
      form,
      fixedFormatText: activity.formatText || FIXED_FORMAT_TEXT,
      notice: activity.notice || '',
      recommendedIndex,
      canJoin: Boolean(activity.canJoin),
      canClose: Boolean(activity.canClose),
      isCreator: Boolean(activity.isCreator),
      creatorName: activity.creatorName || '',
      status: activity.status || '',
      statusText: activity.statusText || (activity.status === 'active' ? '进行中' : '已结束'),
      deadlineText: formatTime(activity.deadline),
      closed: Boolean(activity.closed),
      closedAtText: activity.closedAt ? formatTime(activity.closedAt) : '',
    });
  },

  onNameInput(e) {
    this.setData({ 'form.name': (e && e.detail && e.detail.value) || '', actionError: '' });
  },

  onNoteInput(e) {
    this.setData({ 'form.note': (e && e.detail && e.detail.value) || '', actionError: '' });
  },

  onQuantityInput(e) {
    const raw = String((e && e.detail && e.detail.value) || '').trim();
    if (raw === '') {
      this.setData({ 'form.quantity': 1, actionError: '' });
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const quantity = Math.min(99, Math.max(1, Math.floor(value)));
    this.setData({ 'form.quantity': quantity, actionError: '' });
  },

  stepQuantity(e) {
    if (!this.data.canJoin) {
      toast(this.data.closed ? '接龙已关闭' : '接龙已截止');
      return;
    }
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const current = Number(this.data.form.quantity) || 1;
    const quantity = Math.min(99, Math.max(1, current + delta));
    this.setData({ 'form.quantity': quantity, actionError: '' });
  },

  pickOption(e) {
    if (!this.data.canJoin) {
      toast(this.data.closed ? '接龙已关闭' : '接龙已截止');
      return;
    }
    const index = Number(e.currentTarget.dataset.index);
    if (!this.data.options.some((option) => option.index === index)) return;
    const options = this.data.options.map((option) => Object.assign({}, option, { selected: option.index === index }));
    this.setData({ 'form.optionIndex': index, options, actionError: '' });
  },

  async submitEntry() {
    if (this.data.submitting || !this.data.activity) return;
    if (!this.data.canJoin) {
      const message = this.data.closed ? '接龙已关闭，无法操作' : '接龙已截止，无法操作';
      this.setData({ actionError: message });
      toast(message);
      return;
    }
    const fail = (message) => {
      this.setData({ actionError: message });
      toast(message);
    };
    const form = this.data.form || {};
    const name = String(form.name || '').trim();
    const note = String(form.note || '').trim();
    const optionIndex = Number(form.optionIndex);
    const quantity = Number(form.quantity);
    if (!name) return fail('请填写姓名');
    if (name.length > 20) return fail('姓名不超过 20 个字符');
    if (/[\r\n]/.test(name)) return fail('姓名不能包含换行');
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= this.data.options.length) return fail('请选择套餐选项');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return fail('份数需为 1-99 的整数');
    if (note.length > 60) return fail('备注不超过 60 个字符');
    if (/[\r\n]/.test(note)) return fail('备注不能包含换行');

    this.setData({ submitting: true, actionError: '' });
    try {
      await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/entries`, {
        method: 'POST',
        data: { name, optionIndex, quantity, note },
      });
      toast(this.data.hasEntry ? '已修改接龙' : '接龙成功');
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({
        actionError: message,
        needLogin: isLoggedOutError(error),
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
      });
      toast(message);
      if (error.status === 409) await this.load();
    } finally {
      this.setData({ submitting: false });
    }
  },

  confirmModal(options) {
    return new Promise((resolve) => {
      wx.showModal({
        title: options.title,
        content: options.content,
        confirmText: options.confirmText || '确定',
        cancelText: options.cancelText || '取消',
        success: ({ confirm }) => resolve(Boolean(confirm)),
        fail: () => resolve(false),
      });
    });
  },

  async cancelEntry() {
    if (this.data.cancelling || !this.data.activity || !this.data.hasEntry) return;
    if (!this.data.canJoin) {
      const message = this.data.closed ? '接龙已关闭，无法取消' : '接龙已截止，无法取消';
      this.setData({ actionError: message });
      toast(message);
      return;
    }
    const confirmed = await this.confirmModal({
      title: '取消接龙',
      content: '确定取消你的接龙记录吗？',
      confirmText: '取消接龙',
      cancelText: '再想想',
    });
    if (!confirmed) return;
    this.setData({ cancelling: true, actionError: '' });
    try {
      await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/entries/mine`, { method: 'DELETE' });
      toast('已取消接龙');
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({ actionError: message });
      toast(message);
      if (error.status === 409 || error.status === 404) await this.load();
    } finally {
      this.setData({ cancelling: false });
    }
  },

  async closeActivity() {
    if (this.data.closing || !this.data.activity || !this.data.canClose) return;
    const confirmed = await this.confirmModal({
      title: '关闭接龙',
      content: '关闭后员工将无法新增、修改或取消接龙记录，是否继续？',
      confirmText: '关闭接龙',
      cancelText: '暂不',
    });
    if (!confirmed) return;
    this.setData({ closing: true, actionError: '' });
    try {
      await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/close`, { method: 'POST' });
      toast('接龙已关闭');
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({ actionError: message });
      toast(message);
    } finally {
      this.setData({ closing: false });
    }
  },
});
