const { request } = require('../../utils/request');
const { money, formatDateTime, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');
const { ORDER_MODULES, goModule } = require('../../utils/modules');

const TABS = [{ id: 'available', label: '可使用' }, { id: 'used', label: '已使用' }, { id: 'unavailable', label: '不可用' }, { id: 'gifted', label: '已赠送' }];

Page({
  data: {
    modules: ORDER_MODULES,
    moduleActive: 'coupons',
    tabs: TABS,
    tab: 'available',
    all: [],
    list: [],
    loading: true,
    open: {},
    redeeming: false,
    code: '',
    giftCode: '',
    needLogin: false,
    error: '',
    showGiftPick: false,
    giftOptions: [],
  },

  onLoad(query) {
    // Keep claim code until redeem succeeds so logout mid-flow does not drop it.
    if (query.claim) this.claimCode = query.claim;
  },

  async onShow() {
    await this.load();
    if (this.claimCode && !this.data.needLogin) {
      await this.redeem(this.claimCode);
    }
  },

  async load() {
    try {
      const data = await request('/api/coupons');
      const all = data.coupons.map((c) => Object.assign({}, c, {
        amountText: money(c.amount),
        thresholdText: money(c.threshold),
        range: `${formatDateTime(c.validFrom)} - ${formatDateTime(c.validTo)}`,
      }));
      this.setData({ all, loading: false, needLogin: false, error: '' });
      this.filter();
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, all: [], list: [], error: '' });
        return;
      }
      this.setData({ loading: false, error: error.message || '网络异常，请重试' });
    }
  },

  goAuth() { goLogin(); },

  pickModule(e) {
    const id = e.currentTarget.dataset.id;
    if (id === 'coupons') return;
    goModule(id);
  },

  filter() { this.setData({ list: this.data.all.filter((c) => c.status === this.data.tab) }); },
  pickTab(e) { this.setData({ tab: e.currentTarget.dataset.id }); this.filter(); },
  toggleRule(e) { const id = e.currentTarget.dataset.id; this.setData({ [`open.${id}`]: !this.data.open[id] }); },
  use() { wx.navigateTo({ url: '/pages/menu/menu' }); },

  gift() {
    if (this.data.needLogin) return goLogin();
    const available = this.data.all.filter((c) => c.status === 'available');
    if (!available.length) return toast('没有可转赠的优惠券');
    const giftOptions = available.map((c) => ({
      id: c.id,
      label: `${c.title}（满${c.threshold}减${c.amount}）`,
    }));
    this.setData({ showGiftPick: true, giftOptions });
  },

  closeGiftPick() { this.setData({ showGiftPick: false }); },
  noop() {},

  async pickGift(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ showGiftPick: false });
    try {
      const data = await request(`/api/coupons/${encodeURIComponent(id)}/gift`, { method: 'POST' });
      this.setData({ giftCode: data.giftCode });
      await this.load();
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ needLogin: true });
        goLogin();
        return;
      }
      toast(error.message);
    }
  },

  closeGift() { this.setData({ giftCode: '' }); },
  copyGift() { wx.setClipboardData({ data: this.data.giftCode }); },

  onShareAppMessage(e) {
    const code = (e.target && e.target.dataset.code) || this.data.giftCode;
    return { title: '送你一张如一商务餐优惠券', path: `/pages/coupons/coupons?claim=${code}` };
  },

  openRedeem() {
    if (this.data.needLogin) return goLogin();
    this.setData({ redeeming: true, code: '' });
  },
  closeRedeem() { this.setData({ redeeming: false }); },
  onCode(e) { this.setData({ code: e.detail.value }); },

  async redeem(codeArg) {
    const code = (typeof codeArg === 'string' ? codeArg : this.data.code).trim();
    if (!code) return toast('请输入兑换码');
    try {
      await request('/api/coupons/redeem', { method: 'POST', data: { code } });
      if (this.claimCode === code) this.claimCode = '';
      this.setData({ redeeming: false, tab: 'available', needLogin: false });
      await this.load();
      toast('领取成功');
    } catch (error) {
      if (isLoggedOutError(error)) {
        // Keep claimCode so onShow retries after login.
        this.setData({ needLogin: true, redeeming: false });
        goLogin();
        return;
      }
      // Deterministic client/business failures should not auto-retry forever.
      if (error.status && error.status < 500 && this.claimCode === code) this.claimCode = '';
      toast(error.message);
    }
  },
});

