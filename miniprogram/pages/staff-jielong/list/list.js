const { request, ensureLogin } = require('../../../utils/request');
const { describeStaffError, isLoggedOutError, presentActivityCard } = require('../../../utils/staff-jielong');

const SCOPES = [
  { id: 'active', label: '进行中', recommended: true },
  { id: 'ended', label: '已结束' },
];

const EMPTY_TEXT = {
  active: '暂无进行中的接龙，点击「发起接龙」创建一个',
  ended: '暂无已结束的接龙',
};

Page({
  data: {
    loading: true,
    error: '',
    needLogin: false,
    needVerify: false,
    staff: null,
    scopes: SCOPES.map((scope) => Object.assign({}, scope, { count: 0 })),
    scopeActive: 0,
    activeScope: 'active',
    activities: [],
    counts: { active: 0, ended: 0, all: 0 },
    emptyText: EMPTY_TEXT.active,
  },

  onLoad() {
    this._loaded = false;
  },

  onShow() {
    this._loaded = true;
    return this.load();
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

  async load() {
    this.setData({ error: '' });
    try {
      await ensureLogin();
      const me = await request('/api/staff/me');
      if (!me || !me.isStaff) {
        this.setData({
          loading: false,
          staff: null,
          needLogin: false,
          needVerify: true,
          error: '仅员工可使用',
          activities: [],
        });
        return;
      }
      getApp().globalData.staff = me.staff || null;
      const data = await request(`/api/staff/jielong/activities?status=${this.data.activeScope}`);
      this.applyData(data, me.staff);
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, error: '', activities: [] });
        return;
      }
      const message = describeStaffError(error);
      this.setData({
        loading: false,
        needLogin: false,
        error: message,
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
      });
    }
  },

  applyData(data, staff) {
    const counts = Object.assign({ active: 0, ended: 0, all: 0 }, (data && data.counts) || {});
    const scopes = SCOPES.map((scope) => Object.assign({}, scope, { count: counts[scope.id] || 0 }));
    const activeScope = SCOPES.some((scope) => scope.id === this.data.activeScope) ? this.data.activeScope : 'active';
    const scopeActive = Math.max(0, SCOPES.findIndex((scope) => scope.id === activeScope));
    const activities = ((data && data.activities) || []).map(presentActivityCard);
    this.setData({
      loading: false,
      error: '',
      needLogin: false,
      needVerify: false,
      staff: staff || this.data.staff || null,
      counts,
      scopes,
      activeScope,
      scopeActive,
      activities,
      emptyText: EMPTY_TEXT[activeScope] || EMPTY_TEXT.active,
    });
  },

  pickScope(e) {
    const index = Number(e.currentTarget.dataset.index);
    const scope = this.data.scopes[index];
    if (!scope || scope.id === this.data.activeScope) return Promise.resolve();
    this.setData({ activeScope: scope.id, scopeActive: index, loading: true });
    return this.load();
  },

  openCreate() {
    wx.navigateTo({
      url: '/pages/staff-jielong/create/create',
      fail: () => wx.redirectTo({ url: '/pages/staff-jielong/create/create' }),
    });
  },

  openDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const url = `/pages/staff-jielong/detail/detail?id=${encodeURIComponent(id)}`;
    wx.navigateTo({ url, fail: () => wx.redirectTo({ url }) });
  },
});
