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

Page({
  data: {
    order: null,
    error: '',
    busy: false,
    paying: false,
    riderLocation: null,
    riderMapCenter: null,
    riderMarkers: [],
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
    // The order's address snapshot only stores id/name/phone/detail (no
    // latitude/longitude), so only the rider marker is shown for now.
    const riderMapCenter = riderLocation
      ? { latitude: riderLocation.latitude, longitude: riderLocation.longitude }
      : null;
    const riderMarkers = riderLocation ? this.buildRiderMarkers(riderLocation, rider) : [];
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
      riderMapCenter,
      riderMarkers,
      riderStatusText: rider ? (rider.status === 'delivering' ? '骑手配送中' : '骑手已接单') : '',
      riderUpdatedText: riderLocation && riderLocation.updatedAt ? formatTime(riderLocation.updatedAt) : '',
      riderAccuracyText: riderLocation && riderLocation.accuracy != null && riderLocation.accuracy > 0
        ? `定位精度约 ${Math.round(riderLocation.accuracy)} 米`
        : '',
      riderError: '',
    });
    this.syncRiderPolling();
  },

  buildRiderMarkers(location, rider) {
    if (!location) return [];
    const riderName = rider && rider.name ? String(rider.name) : '';
    // Stable marker id keeps the same marker while polling moves it, so the
    // native map updates in place instead of flickering/rebuilding.
    return [{
      id: 1,
      latitude: location.latitude,
      longitude: location.longitude,
      title: '骑手',
      iconPath: '/images/ui/location.png',
      width: 32,
      height: 32,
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
    }];
  },

  normalizeRiderLocation(loc) {
    if (!loc || loc.latitude === undefined || loc.latitude === null || loc.longitude === undefined || loc.longitude === null) return null;
    const latitude = Number(loc.latitude);
    const longitude = Number(loc.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    const accuracy = Number(loc.accuracy);
    return {
      latitude,
      longitude,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
      updatedAt: loc.updatedAt || '',
    };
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
