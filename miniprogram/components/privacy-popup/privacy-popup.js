/**
 * 微信隐私授权弹窗。
 *
 * 微信规定：getPhoneNumber 等隐私接口在调用前，必须先让用户同意
 * 《用户隐私保护指引》。没有同意时接口会以 errno 112 失败，而且不会自己弹窗，
 * 表现为「点了没反应」。
 *
 * 用法：页面把 wx.onNeedPrivacyAuthorization 传回来的 resolve 存起来（见
 * handlePrivacyRequest），然后 show=true。用户点「同意并继续」时，button 的
 * open-type="agreePrivacyAuthorization" 会触发 bindagreeprivacyauthorization，
 * 这里再通知页面调用 resolve({ event: 'agree', buttonId })，被挂起的原生接口
 * 才会继续执行。
 */
Component({
  properties: {
    show: { type: Boolean, value: false },
    contractName: { type: String, value: '' },
  },

  methods: {
    noop() {},

    openContract() {
      if (typeof wx.openPrivacyContract !== 'function') {
        wx.showToast({ title: '当前基础库不支持查看，请升级微信', icon: 'none' });
        return;
      }
      wx.openPrivacyContract({
        fail: () => wx.showToast({ title: '暂时打不开隐私指引', icon: 'none' }),
      });
    },

    onAgree() {
      this.triggerEvent('agree');
    },

    onDisagree() {
      this.triggerEvent('disagree');
    },
  },
});
