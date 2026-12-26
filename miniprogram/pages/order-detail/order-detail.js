const { request } = require('../../utils/request');
const { money, formatTime, toast } = require('../../utils/format');

const HINTS = {
  pending_payment: '请尽快完成支付',
  paid: '商家已收到订单，请耐心等待接单',
  preparing: '商家已接单，正在备餐',
  completed: '感谢您的光临',
  cancelled: '订单已取消，优惠券已退回',
};

// Poll the lightweight order detail endpoint while the rider is on the way.
const RIDER_POLL_MS = 12000;

// Embedded map viewport tuning: keep markers and their callouts away from the
// edges when centering on both the rider and the delivery address.
const MAP_WIDTH_PX = 320;
const MAP_HEIGHT_PX = 240;
const MAP_PADDING_X_PX = 72;
// Symmetric vertical margin around the two-point midpoint: the pin is 35px
// tall with its tip anchored at the coordinate, plus the callout above it.
const MAP_PADDING_TOP_PX = 68;
const MAP_PADDING_BOTTOM_PX = 68;
const MAP_MIN_SCALE = 3;
const MAP_MAX_SCALE = 19;
const DEFAULT_MAP_SCALE = 16;

Page({
  data: {
    order: null,
    error: '',
    busy: false,
    paying: false,
    riderLocation: null,
    addressLocation: null,
    riderMapCenter: null,
    riderMapScale: DEFAULT_MAP_SCALE,
    riderMarkers: [],
    mapLegendText: '',
    riderDistanceText: '',
    riderStatusText: '',
    riderUpdatedText: '',
    riderAccuracyText: '',
    riderError: '',
    riderPolling: false,
  },

  onLoad(query) {
    this.id = query.id;
    this.loaded = false;
    this._visible = true;
    this._destroyed = false;
    this.load();
  },

  onShow() {
    this._visible = true;
    // Skip the first onShow (paired with onLoad); refresh when returning to the page.
    if (this.id && this.loaded) this.load();
    else this.syncRiderPolling();
  },

  onHide() {
    this._visible = false;
    this.stopRiderPolling();
  },

  onUnload() {
    this._visible = false;
    this._destroyed = true;
    this.stopRiderPolling();
  },

  onPullDownRefresh() {
    this.load().finally(() => wx.stopPullDownRefresh());
  },

  async load() {
    try {
      const data = await request(`/api/orders/${encodeURIComponent(this.id)}`);
      this.present(data.order);
      this.loaded = true;
      this.setData({ error: '' });
    } catch (error) {
      this.loaded = true;
      this.setData({ error: error.message });
    }
  },

  present(order) {
    const total = Number(order.totals.total) || 0;
    const rider = order.rider || null;
    const riderLocation = rider ? this.normalizeRiderLocation(order.riderLocation) : null;
    // Historical orders may not have address coordinates; only show the
    // address marker when both latitude and longitude are valid numbers.
    const addressLocation = this.normalizeAddressLocation(order.address);
    const riderMarkers = this.buildRiderMarkers(riderLocation, rider, addressLocation, order.address);
    const mapView = this.computeMapView(riderLocation, addressLocation);
    const distance = riderLocation && addressLocation ? this.distanceMeters(riderLocation, addressLocation) : null;
    const mapLegendText = [
      riderLocation ? '红点：骑手' : '',
      addressLocation ? '蓝点：收货地址' : '',
    ].filter(Boolean).join(' · ');
    this.setData({
      order: Object.assign({}, order, {
        hint: HINTS[order.status] || '',
        timeText: formatTime(order.createdAt),
        items: order.items.map((i) => Object.assign({}, i, { lineText: money(i.lineTotal) })),
        t: {
          subtotal: money(order.totals.subtotal),
          discount: money(order.totals.discount),
          coupon: money(order.totals.couponDiscount),
          total: money(order.totals.total),
        },
        canCancel: ['pending_payment', 'paid'].includes(order.status),
        canPay: order.status === 'pending_payment',
        payLabel: total === 0 ? '提交订单' : `去支付 ¥${money(total)}`,
        zeroPay: total === 0,
      }),
      riderLocation,
      addressLocation,
      riderMapCenter: mapView.center,
      riderMapScale: mapView.scale,
      riderMarkers,
      mapLegendText,
      riderDistanceText: this.formatDistance(distance),
      riderStatusText: rider ? (rider.status === 'delivering' ? '骑手配送中' : '骑手已接单') : '',
      riderUpdatedText: riderLocation && riderLocation.updatedAt ? formatTime(riderLocation.updatedAt) : '',
      riderAccuracyText: riderLocation && riderLocation.accuracy != null && riderLocation.accuracy > 0
        ? `定位精度约 ${Math.round(riderLocation.accuracy)} 米`
        : '',
      riderError: '',
    });
    this.syncRiderPolling();
  },

  buildRiderMarkers(location, rider, addressLocation, address) {
    const markers = [];
    if (location) {
      const riderName = rider && rider.name ? String(rider.name).trim().slice(0, 10) : '';
      // Stable marker id keeps the same marker while polling moves it, so the
      // native map updates in place instead of flickering/rebuilding.
      markers.push({
        id: 1,
        latitude: location.latitude,
        longitude: location.longitude,
        title: '骑手',
        iconPath: '/images/ui/location-rider.png',
        width: 28,
        height: 35,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: riderName ? `骑手 ${riderName}` : '骑手',
          color: '#ffffff',
          fontSize: 12,
          borderRadius: 8,
          bgColor: '#d91e26',
          padding: 6,
          display: 'ALWAYS',
          textAlign: 'center',
        },
      });
    }
    if (addressLocation) markers.push(this.buildAddressMarker(addressLocation, address));
    return markers;
  },

  buildAddressMarker(location, address) {
    const name = address && address.name ? String(address.name).trim().slice(0, 10) : '';
    const content = name ? `收货地址 ${name}` : '收货地址';
    return {
      id: 2,
      latitude: location.latitude,
      longitude: location.longitude,
      title: '收货地址',
      iconPath: '/images/ui/location-address.png',
      width: 28,
      height: 35,
      anchor: { x: 0.5, y: 1 },
      callout: {
        content,
        color: '#ffffff',
        fontSize: 12,
        borderRadius: 8,
        bgColor: '#1f6feb',
        padding: 6,
        display: 'ALWAYS',
        textAlign: 'center',
      },
    };
  },

  normalizeCoordinates(source) {
    if (!source || source.latitude === undefined || source.latitude === null || source.longitude === undefined || source.longitude === null) return null;
    const latitude = Number(source.latitude);
    const longitude = Number(source.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    return { latitude, longitude };
  },

  normalizeRiderLocation(loc) {
    const coords = this.normalizeCoordinates(loc);
    if (!coords) return null;
    const accuracy = Number(loc.accuracy);
    return {
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
      updatedAt: loc.updatedAt || '',
    };
  },

  normalizeAddressLocation(address) {
    return this.normalizeCoordinates(address);
  },

  computeMapView(riderLocation, addressLocation) {
    if (!riderLocation && !addressLocation) return { center: null, scale: DEFAULT_MAP_SCALE };
    if (!riderLocation || !addressLocation) {
      const only = riderLocation || addressLocation;
      return {
        center: { latitude: only.latitude, longitude: only.longitude },
        scale: DEFAULT_MAP_SCALE,
      };
    }
    const center = {
      latitude: (riderLocation.latitude + addressLocation.latitude) / 2,
      longitude: (riderLocation.longitude + addressLocation.longitude) / 2,
    };
    const latRadians = center.latitude * Math.PI / 180;
    const latSpanMeters = Math.abs(riderLocation.latitude - addressLocation.latitude) * 111320;
    const lngSpanMeters = Math.abs(riderLocation.longitude - addressLocation.longitude) * 111320 * Math.abs(Math.cos(latRadians));
    const usableWidth = Math.max(1, MAP_WIDTH_PX - MAP_PADDING_X_PX * 2);
    const usableHeight = Math.max(1, MAP_HEIGHT_PX - MAP_PADDING_TOP_PX - MAP_PADDING_BOTTOM_PX);
    const requiredMetersPerPx = Math.max(lngSpanMeters / usableWidth, latSpanMeters / usableHeight);
    if (!(requiredMetersPerPx > 0)) return { center, scale: MAP_MAX_SCALE };
    const baseMetersPerPx = 156543.03392 * Math.max(0.01, Math.abs(Math.cos(latRadians)));
    const exactScale = Math.log2(baseMetersPerPx / requiredMetersPerPx);
    const scale = Math.max(MAP_MIN_SCALE, Math.min(MAP_MAX_SCALE, Math.floor(exactScale)));
    return { center, scale };
  },

  distanceMeters(from, to) {
    if (!from || !to) return null;
    const toRad = (value) => value * Math.PI / 180;
    const dLat = toRad(to.latitude - from.latitude);
    const dLng = toRad(to.longitude - from.longitude);
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(from.latitude)) * Math.cos(toRad(to.latitude)) * Math.sin(dLng / 2) ** 2;
    const meters = 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
    return Number.isFinite(meters) ? meters : null;
  },

  formatDistance(meters) {
    if (meters == null || !Number.isFinite(meters)) return '';
    if (meters >= 1000) return `距收货地址约 ${(meters / 1000).toFixed(1)} 公里`;
    return `距收货地址约 ${Math.max(1, Math.round(meters))} 米`;
  },

  syncRiderPolling() {
    const active = Boolean(this._visible && !this._destroyed && this.data.order && this.data.order.rider);
    if (!active) {
      this.stopRiderPolling();
      return;
    }
    if (!this._pollTimer) {
      this._pollTimer = setInterval(() => { this.pollRiderLocation(); }, RIDER_POLL_MS);
      if (!this.data.riderPolling) this.setData({ riderPolling: true });
    }
  },

  stopRiderPolling() {
    if (this._pollTimer) clearInterval(this._pollTimer);
    this._pollTimer = null;
    if (this.data.riderPolling) this.setData({ riderPolling: false });
  },

  async pollRiderLocation() {
    if (this._polling || this._destroyed || this._visible === false || !this.id) return null;
    if (!this.data.order || !this.data.order.rider) {
      this.stopRiderPolling();
      return null;
    }
    this._polling = true;
    try {
      const data = await request(`/api/orders/${encodeURIComponent(this.id)}`);
      if (this._destroyed) return null;
      if (data && data.order) {
        this.present(data.order);
        return this.data.riderLocation;
      }
      return null;
    } catch (error) {
      if (!this._destroyed) {
        // Keep the existing order detail visible; only flag the rider location as stale.
        this.setData({ riderError: '骑手位置更新失败，请稍后下拉刷新重试' });
      }
      return null;
    } finally {
      this._polling = false;
    }
  },

  async openRiderLocation() {
    let loc = this.data.riderLocation;
    if (!loc) {
      loc = await this.pollRiderLocation();
      if (!loc) {
        toast(this.data.riderError || '骑手位置暂未上报，请稍后重试');
        return;
      }
    }
    if (typeof wx.openLocation !== 'function') {
      toast('当前微信版本不支持打开地图');
      return;
    }
    const rider = (this.data.order && this.data.order.rider) || {};
    wx.openLocation({
      latitude: loc.latitude,
      longitude: loc.longitude,
      scale: 16,
      name: rider.name ? `${rider.name}的位置` : '骑手当前位置',
      address: '骑手实时位置，可使用右下角导航前往',
      fail: (error) => {
        if (error && /cancel/i.test(error.errMsg || '')) return;
        toast('地图打开失败，请稍后重试');
      },
    });
  },

  async act(action, message) {
    this.setData({ busy: true });
    try {
      const data = await request(`/api/orders/${encodeURIComponent(this.id)}/${action}`, { method: 'POST' });
      this.present(data.order);
      toast(message);
    } catch (error) {
      toast(error.message);
    }
    this.setData({ busy: false });
  },

  async pay() {
    this.setData({ busy: true, paying: true });
    try {
      const data = await request(`/api/orders/${encodeURIComponent(this.id)}/pay`, { method: 'POST' });
      if (!data.payment) {
        this.present(data.order);
        toast(Number(data.amount) === 0 ? '订单已完成' : '支付成功');
        return;
      }
      await new Promise((resolve, reject) => wx.requestPayment({ ...data.payment, success: resolve, fail: reject }));
      for (let i = 0; i < 6; i += 1) {
        const synced = await request(`/api/orders/${encodeURIComponent(this.id)}?sync=1`);
        this.present(synced.order);
        if (synced.order.status !== 'pending_payment') { toast('支付成功'); return; }
        await new Promise((r) => setTimeout(r, 1500));
      }
      toast('支付结果确认中，请稍后下拉刷新');
    } catch (error) {
      const cancelled = /cancel/.test((error && error.errMsg) || '');
      toast(cancelled ? '已取消支付' : (error.message || error.errMsg || '支付失败'));
    } finally {
      this.setData({ busy: false, paying: false });
    }
  },

  cancel() {
    wx.showModal({
      title: '取消订单',
      content: '确定取消该订单吗？',
      success: ({ confirm }) => confirm && this.act('cancel', '订单已取消'),
    });
  },

  reorder() {
    const app = getApp();
    this.data.order.items.forEach((i) => app.updateCart(i.productId, i.quantity));
    wx.navigateTo({ url: '/pages/menu/menu' });
  },

  contactMerchant() {
    const phone = getApp().globalData.storePhone || '15805320100';
    wx.showActionSheet({
      itemList: [`电话联系 ${phone}`, '老板微信（扫码添加）'],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) getApp().callStore();
        else wx.navigateTo({ url: '/pages/info/info?kind=wechat' });
      },
    });
  },

  goOrders() { wx.switchTab({ url: '/pages/orders/orders' }); },
});
