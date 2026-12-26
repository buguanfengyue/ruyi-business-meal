const { request } = require('../../utils/request');
const { toast } = require('../../utils/format');
const { isLoggedOutError, goLogin, isMobilePhone } = require('../../utils/auth');
const {
  chooseWechatAddress, getCurrentLocation, chooseLocation, choosePoi, placeToDetail,
} = require('../../utils/private-api');
const { getPrivacySetting } = require('../../utils/wechat-auth');

function normalizeCoordinates(source) {
  if (!source || source.latitude === undefined || source.latitude === null || source.longitude === undefined || source.longitude === null) return null;
  const latitude = Number(source.latitude);
  const longitude = Number(source.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

Page({
  data: {
    addresses: [],
    loading: true,
    editing: false,
    form: { name: '', phone: '', detail: '', latitude: null, longitude: null },
    saving: false,
    locating: false,
    selectMode: false,
    needLogin: false,
    privacyShow: false,
    privacyContractName: '',
  },

  onLoad(query) {
    this.selectMode = query.select === '1';
    this.setData({ selectMode: this.selectMode });
    if (this.selectMode) wx.setNavigationBarTitle({ title: '选择收货地址' });
  },

  onShow() { this.load(); },

  async load() {
    try {
      const data = await request('/api/addresses');
      this.setData({ addresses: data.addresses, loading: false, needLogin: false });
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, addresses: [] });
        return;
      }
      this.setData({ loading: false });
      toast(error.message);
    }
  },

  goAuth() { goLogin(); },

  // 由 app.js 的 wx.onNeedPrivacyAuthorization 转交过来，选址/导入地址前需先同意隐私指引。
  async handlePrivacyRequest(resolve) {
    this._privacyResolve = resolve;
    const setting = await getPrivacySetting();
    this.setData({ privacyShow: true, privacyContractName: (setting && setting.contractName) || '' });
  },

  onPrivacyAgree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this.setData({ privacyShow: false });
    if (resolve) resolve({ buttonId: 'privacy-agree-btn', event: 'agree' });
  },

  onPrivacyDisagree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this.setData({ privacyShow: false });
    if (resolve) resolve({ event: 'disagree' });
  },

  pick(e) {
    if (!this.data.selectMode) return;
    const id = e.currentTarget.dataset.id;
    try {
      const channel = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (channel) channel.emit('selectAddress', { id });
    } catch (_) { /* opened without event channel */ }
    wx.navigateBack();
  },

  startAdd() { this.setData({ editing: true, form: { name: '', phone: '', detail: '', latitude: null, longitude: null } }); },
  startAddWithLocation() {
    const user = getApp().globalData.user || {};
    this.setData({
      editing: true,
      form: {
        name: user.nickname && user.nickname !== '微信用户' && user.nickname !== '未授权' ? user.nickname : '',
        phone: isMobilePhone(user.phone) ? user.phone : '',
        detail: '',
        latitude: null,
        longitude: null,
      },
    });
    this.useCurrentLocation();
  },
  cancelAdd() { this.setData({ editing: false, locating: false }); },
  onInput(e) { this.setData({ [`form.${e.currentTarget.dataset.field}`]: e.detail.value }); },

  // 地图选点：先用当前位置把地图中心移到用户附近（失败则用默认中心）。
  async useCurrentLocation() {
    if (this.data.locating) return;
    this.setData({ locating: true });
    try {
      // requiredPrivateInfos 中 getLocation 与 getFuzzyLocation 互斥，
      // 骑手端需要精确定位，因此统一使用 getLocation（gcj02）作为地图中心；失败则用默认中心。
      const center = await getCurrentLocation().catch(() => null);
      this.applyPlace(await chooseLocation(center));
    } catch (error) {
      toast(error.message);
    } finally {
      this.setData({ locating: false });
    }
  },

  // 周边 POI 列表选点；该接口对小程序类目有要求，不可用时自动退回地图选点。
  async choosePlace() {
    if (this.data.locating) return;
    this.setData({ locating: true, editing: true });
    try {
      const center = await getCurrentLocation().catch(() => null);
      let place;
      try {
        place = await choosePoi(center);
      } catch (error) {
        if (error.code === 'denied') throw error;
        place = await chooseLocation(center);
      }
      this.applyPlace(place);
    } catch (error) {
      toast(error.message);
    } finally {
      this.setData({ locating: false });
    }
  },

  applyPlace(place) {
    if (!place) return; // 用户取消
    const detail = placeToDetail(place);
    const coords = normalizeCoordinates(place);
    this.setData({
      editing: true,
      'form.detail': detail || this.data.form.detail,
      'form.latitude': coords ? coords.latitude : null,
      'form.longitude': coords ? coords.longitude : null,
    });
    toast(detail ? '已填入所选位置，请确认后保存' : '未获取到地址文案，请手动填写');
  },

  async importWechat() {
    try {
      const res = await chooseWechatAddress();
      if (!res) return; // 用户取消
      this.setData({
        editing: true,
        form: {
          name: res.name,
          phone: isMobilePhone(res.phone) ? res.phone : '',
          detail: res.detail,
          latitude: null,
          longitude: null,
        },
      });
      toast(isMobilePhone(res.phone) ? '已填入微信地址，请确认后保存' : '已填入地址，请补全 11 位手机号后保存');
    } catch (error) {
      toast(error.message);
    }
  },

  async save() {
    if (!isMobilePhone(this.data.form.phone)) return toast('请提供有效的 11 位手机号');
    const form = this.data.form;
    const coords = normalizeCoordinates(form);
    this.setData({ saving: true });
    try {
      const data = await request('/api/addresses', {
        method: 'POST',
        data: {
          name: form.name,
          phone: form.phone,
          detail: form.detail,
          latitude: coords ? coords.latitude : null,
          longitude: coords ? coords.longitude : null,
        },
      });
      this.setData({ editing: false, saving: false });
      toast('地址已保存');
      await this.load();
      if (this.data.selectMode && data.address) {
        try {
          const channel = this.getOpenerEventChannel && this.getOpenerEventChannel();
          if (channel) channel.emit('selectAddress', { id: data.address.id });
        } catch (_) { /* ignore */ }
        wx.navigateBack();
      }
    } catch (error) {
      this.setData({ saving: false });
      if (isLoggedOutError(error)) {
        this.setData({ needLogin: true });
        goLogin();
        return;
      }
      toast(error.message);
    }
  },

  remove(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除地址',
      content: '确定删除该地址吗？',
      success: async ({ confirm }) => {
        if (!confirm) return;
        try {
          await request(`/api/addresses/${encodeURIComponent(id)}`, { method: 'DELETE' });
          this.load();
        } catch (error) {
          toast(error.message);
        }
      },
    });
  },
});
