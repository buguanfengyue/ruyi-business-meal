const { request, ensureLogin } = require('../../../utils/request');
const { toast } = require('../../../utils/format');
const {
  FIXED_FORMAT_TEXT,
  describeStaffError,
  isLoggedOutError,
  defaultDeadlineParts,
  toIsoDeadline,
} = require('../../../utils/staff-jielong');

const MAX_OPTIONS = 10;

function syncRecommended(options, recommendedIndex) {
  return options.map((option, index) => Object.assign({}, option, { recommended: index === recommendedIndex }));
}

Page({
  data: {
    title: '',
    date: '',
    time: '',
    deadlineText: '',
    notice: '',
    options: [],
    recommendedIndex: 0,
    nextKey: 2,
    fixedFormatText: FIXED_FORMAT_TEXT,
    submitting: false,
    error: '',
    needLogin: false,
    needVerify: false,
  },

  onLoad() {
    const { date, time } = defaultDeadlineParts();
    this.setData({
      date,
      time,
      deadlineText: `${date} ${time}`,
      options: [{ key: 1, label: '', recommended: true }],
      recommendedIndex: 0,
      nextKey: 2,
    });
  },

  onTitleInput(e) {
    this.setData({ title: (e && e.detail && e.detail.value) || '', error: '' });
  },

  onNoticeInput(e) {
    this.setData({ notice: (e && e.detail && e.detail.value) || '' });
  },

  onDateChange(e) {
    const date = (e && e.detail && e.detail.value) || '';
    this.setData({ date, deadlineText: `${date} ${this.data.time}` });
  },

  onTimeChange(e) {
    const time = (e && e.detail && e.detail.value) || '';
    this.setData({ time, deadlineText: `${this.data.date} ${time}` });
  },

  onOptionInput(e) {
    const index = Number(e.currentTarget.dataset.index);
    const options = this.data.options.slice();
    if (!options[index]) return;
    options[index] = Object.assign({}, options[index], { label: (e.detail && e.detail.value) || '' });
    this.setData({ options, error: '' });
  },

  addOption() {
    if (this.data.options.length >= MAX_OPTIONS) {
      toast(`最多添加 ${MAX_OPTIONS} 个选项`);
      return;
    }
    const options = this.data.options.slice();
    options.push({ key: this.data.nextKey, label: '', recommended: false });
    this.setData({ options, nextKey: this.data.nextKey + 1, error: '' });
  },

  removeOption(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (this.data.options.length <= 1) {
      toast('至少保留 1 个选项');
      return;
    }
    let recommendedIndex = this.data.recommendedIndex;
    const options = this.data.options.slice();
    options.splice(index, 1);
    if (recommendedIndex === index) recommendedIndex = 0;
    else if (recommendedIndex > index) recommendedIndex -= 1;
    if (recommendedIndex >= options.length) recommendedIndex = 0;
    this.setData({
      options: syncRecommended(options, recommendedIndex),
      recommendedIndex,
      error: '',
    });
  },

  pickRecommended(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!this.data.options[index]) return;
    this.setData({
      options: syncRecommended(this.data.options, index),
      recommendedIndex: index,
      error: '',
    });
  },

  async submit() {
    if (this.data.submitting) return;
    this.setData({ error: '', needVerify: false });
    const fail = (message) => {
      this.setData({ error: message });
      toast(message);
    };

    const title = String(this.data.title || '').trim();
    if (!title) return fail('请填写接龙标题');
    if (title.length > 40) return fail('标题不超过 40 个字符');
    if (/[\r\n]/.test(title)) return fail('标题不能包含换行');

    const rawOptions = this.data.options.map((option) => ({
      label: String(option.label || '').trim(),
      recommended: Boolean(option.recommended),
    })).filter((option) => option.label);
    if (!rawOptions.length) return fail('请至少填写 1 个套餐选项');
    if (rawOptions.length > MAX_OPTIONS) return fail(`选项最多 ${MAX_OPTIONS} 个`);
    if (rawOptions.some((option) => option.label.length > 20)) return fail('单个选项不超过 20 个字符');
    if (rawOptions.some((option) => /[\r\n]/.test(option.label))) return fail('选项不能包含换行');
    const lower = rawOptions.map((option) => option.label.toLowerCase());
    if (new Set(lower).size !== lower.length) return fail('套餐选项不能重复');
    const options = rawOptions.map((option) => option.label);
    const recommendedIndex = Math.max(0, rawOptions.findIndex((option) => option.recommended));

    const deadline = toIsoDeadline(this.data.date, this.data.time);
    if (!deadline) return fail('请选择截止时间');
    if (Date.parse(deadline) <= Date.now()) return fail('截止时间必须晚于当前时间');

    const notice = String(this.data.notice || '').trim();
    if (notice.length > 100) return fail('补充说明不超过 100 个字符');
    if (/[\r\n]/.test(notice)) return fail('补充说明不能包含换行');

    this.setData({ submitting: true });
    try {
      await ensureLogin();
      const data = await request('/api/staff/jielong/activities', {
        method: 'POST',
        data: { title, deadline, options, recommendedIndex, notice },
      });
      this.setData({ submitting: false });
      toast('接龙已创建');
      const id = data && data.activity && data.activity.id;
      const url = `/pages/staff-jielong/detail/detail?id=${encodeURIComponent(id || '')}`;
      wx.redirectTo({ url, fail: () => wx.navigateTo({ url }) });
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({
        submitting: false,
        error: message,
        needLogin: isLoggedOutError(error),
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
      });
      toast(message);
    }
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
});
