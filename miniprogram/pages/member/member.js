const { request } = require('../../utils/request');
const { money } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');

const CARD_THEMES = [
  { image: '/images/vip/silver.jpg', tone: 'silver', accent: '#c0c6ce' },
  { image: '/images/vip/gold.jpg', tone: 'gold', accent: '#e0b45a' },
  { image: '/images/vip/diamond.jpg', tone: 'diamond', accent: '#7ec8ff' },
];

Page({
  data: { loading: true, levels: [], current: 0, member: null, phoneBound: false, pointsRule: '', view: null, needLogin: false, error: '' },

  onShow() { return this.load(); },

  async load() {
    const firstLoad = !this._loadedOnce;
    if (firstLoad) this.setData({ loading: true, error: '' });
    else this.setData({ error: '' });
    try {
      const data = await request('/api/membership');
      const { member } = data;
      const levels = data.levels.map((l, i) => {
        const theme = CARD_THEMES[i] || CARD_THEMES[0];
        return Object.assign({}, l, {
          cardImage: theme.image,
          tone: theme.tone,
          accent: theme.accent,
          stateText: member.level === l.level ? '当前等级' : member.level > l.level ? '已达到该等级' : '未达到该等级',
          footText: member.level >= l.level ? '已开通此VIP特权' : '暂未开通此VIP特权',
          reached: member.level >= l.level,
          gapText: money(Math.max(0, l.minSpent - member.totalSpent)),
        });
      });
      const current = firstLoad || this.data.needLogin || this.data.error
        ? Math.max(0, member.level - 1)
        : this.data.current;
      this._loadedOnce = true;
      this.setData({ loading: false, needLogin: false, error: '', levels, member, phoneBound: data.phoneBound, pointsRule: data.pointsRule, spentText: money(member.totalSpent), current });
      this.pick(current);
    } catch (error) {
      if (isLoggedOutError(error)) {
        this._loadedOnce = false;
        this.setData({ loading: false, needLogin: true, error: '' });
        return;
      }
      this.setData({ loading: false, error: error.message || '网络异常，请重试' });
    }
  },

  goAuth() { goLogin(); },
  pick(index) { this.setData({ current: index, view: this.data.levels[index] }); },
  onSwipe(e) { this.pick(e.detail.current); },

  showRule(e) {
    const level = this.data.levels[e.currentTarget.dataset.index];
    wx.showModal({ title: `${level.name}升级说明`, content: level.rule, showCancel: false });
  },

  bindPhone() { wx.navigateTo({ url: '/pages/auth/auth' }); },
});
