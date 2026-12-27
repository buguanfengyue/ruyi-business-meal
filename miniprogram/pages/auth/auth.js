const { request, login: wxLogin } = require('../../utils/request');
const { toast, displayNickname, isDefaultNickname } = require('../../utils/format');
const { currentAvatar, saveAvatar, persistAvatar } = require('../../utils/avatar');
const { getPrivacySetting, describePhoneFailure } = require('../../utils/wechat-auth');

Page({
  data: {
    loading: false,
    savingNick: false,
    message: '',
    user: null,
    loggedIn: false,
    memberText: '普通用户',
    nicknameText: 'Guest',
    showSync: false,
    nickname: '',
    avatarUrl: '',
    privacyShow: false,
    privacyContractName: '',
    privacyNeedAuth: false,
  },

  onLoad() {
    this.refreshPrivacySetting();
    const app = getApp();
    if (app.globalData.token && app.globalData.user && !wx.getStorageSync('ruyiLoggedOut')) {
      this.present(app.globalData.user, '已登录');
      // 不再首次强制弹出补资料：资料同步入口已隐藏（恢复时在此调用 askSyncProfile）。
    }
  },

  onShow() { this.refreshPrivacySetting(); },

  async refreshPrivacySetting() {
    const setting = await getPrivacySetting();
    if (!setting) return;
    this.setData({
      privacyContractName: setting.contractName,
      privacyNeedAuth: setting.needAuthorization,
    });
  },

  // 由 app.js 的 wx.onNeedPrivacyAuthorization 转交过来。
  handlePrivacyRequest(resolve) {
    this._privacyResolve = resolve;
    this.setData({ privacyShow: true });
  },

  onPrivacyAgree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this.setData({ privacyShow: false, privacyNeedAuth: false });
    if (resolve) resolve({ buttonId: 'privacy-agree-btn', event: 'agree' });
    this.refreshPrivacySetting();
  },

  onPrivacyDisagree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this.setData({ privacyShow: false, message: '未同意《用户隐私保护指引》，暂时无法获取手机号' });
    if (resolve) resolve({ event: 'disagree' });
  },

  hasWechatProfile(user) {
    const nick = String(user && user.nickname || '').trim();
    return Boolean(user && user.phone && nick && !isDefaultNickname(nick));
  },

  present(user, message) {
    if (!user) return;
    const member = user && user.member && user.member.name ? user.member.name : '普通用户';
    const avatarUrl = currentAvatar() || this.data.avatarUrl || '';
    this.setData({
      loggedIn: true,
      user,
      memberText: member,
      message: message || '',
      avatarUrl,
      nickname: this.hasWechatProfile(user) ? (user.nickname || '') : '',
      nicknameText: displayNickname(user.nickname, 'Guest'),
    });
  },

  async login() {
    this.setData({ loading: true, message: '' });
    try {
      const data = await wxLogin();
      this.setData({ loading: false });
      this.present(data.user, '快速登录成功');
      toast('登录成功');
    } catch (error) {
      this.setData({ loading: false, message: error.message || '登录失败' });
    }
  },

  askSyncProfile() {
    if (!this.data.loggedIn) return;
    wx.showModal({
      title: '同步基本信息',
      content: '将通过授权弹窗获取头像、昵称和手机号，需您逐项确认后才会写入账户。是否继续？',
      confirmText: '去授权',
      cancelText: '暂不',
      success: ({ confirm }) => {
        if (!confirm) {
          this.setData({ showSync: false, message: '已取消同步，可稍后再次授权' });
          return;
        }
        this.setData({ showSync: true, message: '请在下方完成授权确认' });
      },
    });
  },

  async onChooseAvatar(e) {
    const tempPath = e.detail && e.detail.avatarUrl;
    if (!tempPath) return toast('未获得头像');
    const avatarUrl = await persistAvatar(tempPath);
    saveAvatar(avatarUrl);
    this.setData({ avatarUrl });
    toast('头像已更新');
  },

  onNickname(e) { this.setData({ nickname: e.detail.value }); },

  async confirmNickname() {
    const nickname = String(this.data.nickname || '').trim();
    if (!nickname) return toast('请先通过昵称组件填写');
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: '确认昵称',
        content: `将使用昵称「${nickname}」作为账户名称，是否确认？`,
        confirmText: '确认',
        cancelText: '取消',
        success: ({ confirm }) => resolve(confirm),
      });
    });
    if (!ok) return;
    this.setData({ savingNick: true, message: '' });
    try {
      const data = await request('/api/session/register', { method: 'POST', data: { nickname } });
      getApp().setUser(data.user);
      this.setData({ savingNick: false });
      this.present(data.user, '昵称已确认保存');
      toast('昵称已更新');
    } catch (error) {
      this.setData({ savingNick: false, message: error.message || '保存昵称失败' });
    }
  },

  async onGetPhoneNumber(event) {
    const detail = event.detail || {};
    const code = detail.code;
    if (!code) {
      let reason = detail.errMsg || '未返回 code';
      try { reason = await describePhoneFailure(detail); } catch (e) { /* 保留基础原因 */ }
      this.setData({ message: `手机号授权未完成：${reason}` });
      this.refreshPrivacySetting();
      return;
    }
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: '确认绑定手机号',
        content: '已获得手机号授权，确认写入账户基本信息？',
        confirmText: '确认绑定',
        cancelText: '取消',
        success: ({ confirm }) => resolve(confirm),
      });
    });
    if (!ok) {
      this.setData({ message: '已取消绑定手机号' });
      return;
    }
    try {
      const data = await request('/api/auth/phone', { method: 'POST', data: { code } });
      if (!data || !data.user) throw new Error('手机号绑定结果异常，请重试');
      getApp().setUser(data.user);
      this.present(data.user, '手机号已确认绑定');
      toast('手机号已绑定');
      if (this.hasWechatProfile(data.user)) this.setData({ showSync: false });
    } catch (error) {
      this.setData({ message: error.message || '手机号绑定失败' });
    }
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },
});
