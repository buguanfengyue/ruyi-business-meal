const { request, ensureLogin } = require('../../utils/request');
const { maskPhone, toast, displayNickname, isDefaultNickname } = require('../../utils/format');
const { currentAvatar, saveAvatar, persistAvatar } = require('../../utils/avatar');
const { getPrivacySetting, describePhoneFailure } = require('../../utils/wechat-auth');

Page({
  data: {
    user: getApp().globalData.user || null,
    displayName: '用户',
    phoneText: '',
    rows: [],
    loggedOut: false,
    error: '',
    showProfile: false,
    nickname: '',
    savingNick: false,
    avatarUrl: wx.getStorageSync('ruyiAvatar') || '',
    memberName: '会员中心',
    storePhone: getApp().globalData.storePhone,
    privacyShow: false,
    privacyContractName: '',
    phoneBound: Boolean((getApp().globalData.user || {}).phone),
  },

  onShow() {
    this.load();
    this.refreshPrivacySetting();
  },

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
    this.setData({ privacyShow: false });
    if (resolve) resolve({ event: 'disagree' });
    toast('未同意隐私保护指引，无法获取手机号');
  },

  async load() {
    this.setData({ error: '', avatarUrl: wx.getStorageSync('ruyiAvatar') || this.data.avatarUrl || '' });
    try {
      await ensureLogin();
      let { user } = await request('/api/me');
      if (!user) {
        // 会话已失效（接口返回 user:null）：重新登录一次再取，避免 present(null) 抛错白屏。
        await ensureLogin({ force: true });
        ({ user } = await request('/api/me'));
      }
      if (!user) throw new Error('账户数据暂时无法加载，请稍后重试');
      getApp().setUser(user);
      this.present(user);
      this.setData({ loggedOut: false });
    } catch (error) {
      if (error.code === 'LOGGED_OUT') {
        this.setData({
          loggedOut: true,
          user: null,
          phoneText: '未登录',
          phoneBound: false,
          rows: [],
          memberName: '会员中心',
        });
        return;
      }
      this.setData({ error: error.message || '网络异常' });
      toast(error.message);
    }
  },

  present(user) {
    if (!user) return;
    this.setData({
      user,
      displayName: displayNickname(user.nickname),
      phoneText: maskPhone(user.phone),
      phoneBound: Boolean(user.phone),
      memberName: (user.member && user.member.name) || '会员中心',
      storePhone: getApp().globalData.storePhone,
      avatarUrl: wx.getStorageSync('ruyiAvatar') || this.data.avatarUrl || '',
      rows: [
        { title: '我的积分', value: `${user.points || 0}分`, url: '/pages/points/points', icon: '/images/ui/points.png' },
        { title: '历史订单', value: '', url: '/pages/order-history/order-history', icon: '/images/empty/orders.png' },
        { title: '我的券包', value: user.availableCoupons ? `${user.availableCoupons}张可用` : '', url: '/pages/coupons/coupons', icon: '/images/ui/quan.png' },
        { title: '我的地址', value: '', url: '/pages/addresses/addresses', icon: '/images/ui/location.png' },
        { title: '骑手端', value: '实时配送', url: '/pages/rider/rider', icon: '/images/ui/location.png' },
        { title: '员工接龙', value: '固定格式接龙', url: '/pages/staff-jielong/verify/verify', icon: '/images/ui/invite.png' },
        // 暂时隐藏「同步资料」入口，恢复时取消注释：
        // { title: '基本信息', value: user.phone ? '已授权' : '待同步', url: '', action: 'sync', icon: '/images/ui/phone.png' },
      ],
    });
  },

  go(e) {
    const { url, tab, action } = e.currentTarget.dataset;
    if (action === 'sync') return this.tapProfile();
    if (tab) wx.switchTab({ url });
    else wx.navigateTo({ url });
  },

  goAuth() { wx.navigateTo({ url: '/pages/auth/auth' }); },

  callStore() { getApp().callStore(); },

  tapProfile() {
    if (this.data.loggedOut || !this.data.user) return this.goAuth();
    wx.showModal({
      title: '同步基本信息',
      content: '将通过授权弹窗获取头像、昵称和手机号，需您逐项确认后才会写入账户。是否继续？',
      confirmText: '去授权',
      cancelText: '暂不',
      success: ({ confirm }) => {
        if (!confirm) return;
        this.setData({
          showProfile: true,
          nickname: !isDefaultNickname(this.data.user.nickname)
            ? this.data.user.nickname
            : '',
          avatarUrl: wx.getStorageSync('ruyiAvatar') || this.data.avatarUrl || '',
        });
      },
    });
  },

  onNickname(e) { this.setData({ nickname: e.detail.value }); },
  skipProfile() { this.setData({ showProfile: false }); },
  noop() {},

  async onChooseAvatar(e) {
    const tempPath = e.detail && e.detail.avatarUrl;
    if (!tempPath) return toast('未获得头像');
    const avatarUrl = await persistAvatar(tempPath);
    saveAvatar(avatarUrl);
    this.setData({ avatarUrl });
    toast('头像已更新');
  },

  async confirmNickname() {
    const nickname = this.data.nickname.trim();
    if (!nickname) return toast('请通过昵称组件填写');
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
    this.setData({ savingNick: true });
    try {
      const data = await request('/api/session/register', { method: 'POST', data: { nickname } });
      getApp().setUser(data.user);
      this.present(data.user);
      this.setData({ savingNick: false });
      toast('昵称已更新');
    } catch (error) {
      this.setData({ savingNick: false });
      toast(error.message);
    }
  },

  async onGetPhoneNumber(event) {
    const detail = event.detail || {};
    const code = detail.code;
    if (!code) {
      let reason = detail.errMsg || '未返回 code';
      try { reason = await describePhoneFailure(detail); } catch (e) { /* 保留基础原因 */ }
      wx.showModal({ title: '手机号授权未完成', content: reason, showCancel: false, confirmText: '知道了' });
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
    if (!ok) return;
    try {
      const data = await request('/api/auth/phone', { method: 'POST', data: { code } });
      if (!data || !data.user) throw new Error('手机号绑定结果异常，请重试');
      getApp().setUser(data.user);
      this.present(data.user);
      this.setData({ showProfile: false });
      toast('手机号已绑定');
    } catch (error) {
      toast(error.message || '手机号绑定失败');
    }
  },
});
