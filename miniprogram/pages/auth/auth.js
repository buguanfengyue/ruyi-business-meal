const { request, login: wxLogin } = require('../../utils/request');
const { toast } = require('../../utils/format');

Page({
  data: {
    loading: false,
    savingNick: false,
    message: '',
    user: null,
    loggedIn: false,
    nickname: '',
  },

  onLoad() {
    const app = getApp();
    if (app.globalData.token && app.globalData.user) {
      this.setData({
        loggedIn: true,
        user: app.globalData.user,
        nickname: app.globalData.user.nickname === '微信用户' || app.globalData.user.nickname === '未授权'
          ? ''
          : (app.globalData.user.nickname || ''),
      });
    }
  },

  async login() {
    this.setData({ loading: true, message: '' });
    try {
      const data = await wxLogin();
      this.setData({
        loading: false,
        loggedIn: true,
        user: data.user,
        nickname: data.user.nickname === '微信用户' || data.user.nickname === '未授权' ? '' : (data.user.nickname || ''),
        message: '微信登录成功，已自动注册',
      });
    } catch (error) {
      this.setData({ loading: false, message: error.message || '微信登录失败' });
    }
  },

  onNickname(e) { this.setData({ nickname: e.detail.value }); },

  async saveNickname() {
    const nickname = String(this.data.nickname || '').trim();
    if (!nickname) {
      this.setData({ message: '请通过微信昵称组件填写' });
      return;
    }
    this.setData({ savingNick: true, message: '' });
    try {
      const data = await request('/api/session/register', { method: 'POST', data: { nickname } });
      getApp().setUser(data.user);
      this.setData({ savingNick: false, user: data.user, message: '昵称已更新' });
    } catch (error) {
      this.setData({ savingNick: false, message: error.message || '保存昵称失败' });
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
      this.setData({ user: data.user, message: '微信手机号绑定成功' });
      toast('手机号已绑定');
    } catch (error) {
      this.setData({ message: error.message || '手机号绑定失败' });
    }
  },
});
