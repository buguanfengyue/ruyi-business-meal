const { request, ensureLogin } = require('../../../utils/request');
const { toast } = require('../../../utils/format');
const { describeStaffError, isLoggedOutError } = require('../../../utils/staff-jielong');

/**
 * 员工口令验证页（员工接龙入口）。
 * 进入时先查 /api/staff/me：已是员工直接进入接龙列表（同一微信无需重复输口令）；
 * 非员工填写员工口令，POST /api/staff/verify 通过后写入 staff_members 并进入列表。
 */
Page({
  data: {
    loading: true,
    needLogin: false,
    submitting: false,
    code: '',
    name: '',
    joinedAt: '',
    error: '',
    staff: null,
  },

  onLoad() {
    return this.load();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      await ensureLogin();
      const data = await request('/api/staff/me');
      if (data && data.isStaff) {
        getApp().globalData.staff = data.staff || null;
        this.setData({ loading: false, needLogin: false, error: '', staff: data.staff || null });
        this.goList();
        return;
      }
      const user = getApp().globalData.user || {};
      const nick = user.nickname && !['未授权', '微信用户'].includes(user.nickname) ? user.nickname : '';
      this.setData({
        loading: false,
        needLogin: false,
        staff: null,
        name: this.data.name || nick,
      });
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, error: '' });
        return;
      }
      this.setData({ loading: false, error: describeStaffError(error) });
    }
  },

  onCodeInput(e) {
    this.setData({ code: (e && e.detail && e.detail.value) || '', error: '' });
  },

  onNameInput(e) {
    this.setData({ name: (e && e.detail && e.detail.value) || '' });
  },

  onJoinedAtChange(e) {
    this.setData({ joinedAt: (e && e.detail && e.detail.value) || '' });
  },

  async submit() {
    if (this.data.submitting) return;
    const code = String(this.data.code || '').trim();
    if (!code) {
      this.setData({ error: '请输入员工口令' });
      toast('请输入员工口令');
      return;
    }
    this.setData({ submitting: true, error: '' });
    try {
      const data = await request('/api/staff/verify', {
        method: 'POST',
        data: {
          code,
          name: String(this.data.name || '').trim(),
          joinedAt: this.data.joinedAt || undefined,
        },
      });
      getApp().globalData.staff = data.staff || null;
      this.setData({ submitting: false, staff: data.staff || null, error: '' });
      toast('验证成功');
      this.goList();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({ submitting: false, error: message, needLogin: isLoggedOutError(error) });
      toast(message);
    }
  },

  goList() {
    wx.redirectTo({
      url: '/pages/staff-jielong/list/list',
      fail: () => wx.navigateTo({ url: '/pages/staff-jielong/list/list' }),
    });
  },

  goAuth() {
    wx.navigateTo({
      url: '/pages/auth/auth',
      fail: () => wx.redirectTo({ url: '/pages/auth/auth' }),
    });
  },
});
