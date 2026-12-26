const { request, ensureLogin } = require('../../../utils/request');
const { toast } = require('../../../utils/format');
const {
  FIXED_FORMAT_TEXT,
  describeStaffError,
  isLoggedOutError,
  defaultDeadlineParts,
  toIsoDeadline,
  pickDefaultRecommendedIndex,
} = require('../../../utils/staff-jielong');

const MAX_OPTIONS = 10;

function syncRecommended(packages, recommendedIndex) {
  return (packages || []).map((item, index) => Object.assign({}, item, { recommended: index === recommendedIndex }));
}

Page({
  data: {
    title: '',
    date: '',
    time: '',
    deadlineText: '',
    notice: '',
    packages: [],
    recommendedIndex: -1,
    recommendedName: '',
    selectedCount: 0,
    loadingPackages: true,
    packageError: '',
    fixedFormatText: FIXED_FORMAT_TEXT,
    submitting: false,
    error: '',
    needLogin: false,
    needVerify: false,
  },

  onLoad() {
    const { date, time } = defaultDeadlineParts();
    this.setData({ date, time, deadlineText: `${date} ${time}` });
    return this.loadPackages();
  },

  retryPackages() {
    return this.loadPackages();
  },

  async loadPackages() {
    this.setData({ loadingPackages: true, packageError: '', needLogin: false, needVerify: false });
    try {
      await ensureLogin();
      const data = await request('/api/staff/jielong/packages');
      const source = (data && data.packages) || [];
      const packages = [];
      source.forEach((item, index) => {
        const name = String((item && item.name) || '').trim();
        if (!name) return;
        packages.push({
          id: item.id,
          name,
          categoryLabel: item.categoryLabel || '',
          selected: true,
          recommended: Boolean(item.recommended) || (Number.isInteger(data.recommendedIndex) && index === data.recommendedIndex),
        });
      });
      let recommendedIndex = packages.findIndex((item) => item.recommended);
      if (recommendedIndex < 0) recommendedIndex = packages.length ? pickDefaultRecommendedIndex(packages) : -1;
      this.applyPackages(packages, recommendedIndex);
      this.setData({ loadingPackages: false, packageError: '' });
    } catch (error) {
      const needLogin = isLoggedOutError(error);
      const message = describeStaffError(error);
      this.setData({
        loadingPackages: false,
        packages: [],
        recommendedIndex: -1,
        recommendedName: '',
        selectedCount: 0,
        packageError: needLogin ? '请先登录后查看真实套餐' : message,
        needLogin,
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
      });
    }
  },

  applyPackages(packages, recommendedIndex) {
    const list = Array.isArray(packages) ? packages : [];
    let rec = recommendedIndex;
    if (!Number.isInteger(rec) || rec < 0 || rec >= list.length) {
      rec = list.length ? Math.max(0, list.findIndex((item) => item.selected)) : -1;
    }
    const synced = list.length ? syncRecommended(list, rec) : [];
    this.setData({
      packages: synced,
      recommendedIndex: rec,
      recommendedName: synced[rec] ? synced[rec].name : '',
      selectedCount: synced.filter((item) => item.selected).length,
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

  togglePackage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const packages = (this.data.packages || []).slice();
    const target = packages[index];
    if (!target) return;
    const selectedCount = packages.filter((item) => item.selected).length;
    if (target.selected && selectedCount <= 1) {
      toast('至少保留 1 个套餐选项');
      this.setData({ error: '请至少选择 1 个套餐选项' });
      return;
    }
    if (!target.selected && selectedCount >= MAX_OPTIONS) {
      toast(`最多选择 ${MAX_OPTIONS} 个套餐选项`);
      return;
    }
    const next = packages.map((item, i) => (
      i === index ? Object.assign({}, item, { selected: !item.selected }) : Object.assign({}, item)
    ));
    let recommendedIndex = this.data.recommendedIndex;
    if (!next[recommendedIndex] || !next[recommendedIndex].selected) {
      recommendedIndex = next.findIndex((item) => item.selected);
    }
    this.applyPackages(next, recommendedIndex);
    this.setData({ error: '' });
  },

  pickRecommended(e) {
    const index = Number(e.currentTarget.dataset.index);
    const packages = (this.data.packages || []).slice();
    if (!packages[index]) return;
    if (!packages[index].selected) {
      const selectedCount = packages.filter((item) => item.selected).length;
      if (selectedCount >= MAX_OPTIONS) {
        toast(`最多选择 ${MAX_OPTIONS} 个套餐选项`);
        return;
      }
      packages[index] = Object.assign({}, packages[index], { selected: true });
    }
    this.applyPackages(packages, index);
    this.setData({ error: '' });
  },

  async submit() {
    if (this.data.submitting) return;
    this.setData({ error: '', needVerify: false, needLogin: false });
    const fail = (message) => {
      this.setData({ error: message });
      toast(message);
    };

    const title = String(this.data.title || '').trim();
    if (!title) return fail('请填写接龙标题');
    if (title.length > 40) return fail('标题不超过 40 个字符');
    if (/[\r\n]/.test(title)) return fail('标题不能包含换行');

    if (this.data.loadingPackages) return fail('真实套餐正在加载，请稍候');
    const selected = (this.data.packages || []).filter((item) => item.selected);
    if (!selected.length) return fail('请至少选择 1 个套餐选项');
    if (selected.length > MAX_OPTIONS) return fail(`选项最多 ${MAX_OPTIONS} 个`);
    const options = selected.map((item) => String(item.name || '').trim());
    if (options.some((name) => !name)) return fail('请选择真实套餐选项');
    if (options.some((name) => name.length > 20)) return fail('套餐名称超过 20 个字符');
    if (options.some((name) => /[\r\n]/.test(name))) return fail('套餐名称不能包含换行');
    const lower = options.map((name) => name.toLowerCase());
    if (new Set(lower).size !== lower.length) return fail('套餐选项不能重复');
    const recommendedIndex = Math.max(0, selected.findIndex((item) => item.recommended));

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
