const { request, login: wxLogin } = require('../../utils/request');
const { toast } = require('../../utils/format');

Page({
  data: {
    loading: false,
    message: '',
    user: null,
    loggedIn: false,
    memberText: '普通用户',
  },

  onLoad() {
    const app = getApp();
    if (app.globalData.token && app.globalData.user && !wx.getStorageSync('ruyiLoggedOut')) {
      this.present(app.globalData.user, '已登录');
    }
  },

  present(user, message) {
    const member = user && user.member && user.member.name ? user.member.name : '普通用户';
    this.setData({
      loggedIn: true,
      user,
      memberText: member,
      message: message || '',
    });
  },

  async login() {
    this.setData({ loading: true, message: '' });
    try {
      const data = await wxLogin();
      this.setData({ loading: false });
      this.present(data.user, '微信快速登录成功');
      toast('登录成功');
    } catch (error) {
      this.setData({ loading: false, message: error.message || '微信登录失败' });
    }
  },

  async onGetPhoneNumber(event) {
    const code = event.detail && event.detail.code;
    if (!code) {
      this.setData({ message: '未获得手机号授权，请重试' });
      return;
    }
    try {
      const data = await request('/api/auth/phone', { method: 'POST', data: { code } });
      getApp().setUser(data.user);
      this.present(data.user, '微信手机号绑定成功');
      toast('手机号已绑定');
    } catch (error) {
      this.setData({ message: error.message || '手机号绑定失败' });
    }
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },
});
