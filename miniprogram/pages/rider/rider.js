const { request, ensureLogin } = require('../../utils/request');
const { money, maskPhone, formatTime, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');
const { getPrivacySetting } = require('../../utils/wechat-auth');
const { getCurrentLocation, startLocationTracking } = require('../../utils/private-api');

/**
 * 骑手工作台。
 *
 * 实时定位是真实业务链路的一部分：
 * - 进入页面用 wx.getLocation（gcj02）获取当前定位并上报 /api/rider/location；
 * - 接单/取餐/送达前必须重新获取定位并随请求上报，服务端校验定位新鲜度后才允许推进订单；
 * - 有进行中订单（待取餐/配送中）时自动开启 wx.startLocationUpdate + wx.onLocationChange，
 *   把位置变化节流上报到服务端；全部送达/取消、离开页面或手动停止时调用 stop() 解除监听。
 */

const SCOPES = [
  { id: 'pending', label: '待取', recommended: true },
  { id: 'delivering', label: '配送中' },
  { id: 'completed', label: '已完成' },
  { id: 'cancelled', label: '已取消' },
];

const EMPTY_TEXT = {
  pending: '暂无待取订单，稍后下拉刷新看看',
  delivering: '暂无配送中的订单',
  completed: '还没有已完成的配送订单',
  cancelled: '没有已取消的订单',
};

const ACTION_SUCCESS = {
  accept: '接单成功，已开始记录配送定位',
  pickup: '取餐成功，祝配送顺利',
  deliver: '已送达，订单完成',
};

const LOCATION_STATUS_TEXT = {
  idle: '已获取当前位置',
  locating: '正在获取当前位置…',
  tracking: '实时定位中',
  denied: '未授权位置信息',
  unsupported: '当前无法使用实时定位',
  failed: '定位失败',
};

const LOCATION_HINT = {
  denied: '请在右上角「…」-「设置」中开启「位置信息」权限，用于骑手配送实时定位',
  unsupported: '请升级微信，并在小程序后台「接口设置」开通 getLocation / startLocationUpdate / onLocationChange',
  failed: '请检查手机定位开关与网络后重试',
};

const REPORT_MIN_INTERVAL_MS = 8000;

function locationView(loc, updatedAt) {
  if (!loc) return null;
  const latitude = Number(loc.latitude);
  const longitude = Number(loc.longitude);
  const accuracy = Number(loc.accuracy);
  const time = updatedAt || new Date().toISOString();
  return {
    latitude,
    longitude,
    accuracy: Number.isFinite(accuracy) ? accuracy : 0,
    speed: Number(loc.speed) || 0,
    altitude: Number(loc.altitude) || 0,
    horizontalAccuracy: Number(loc.horizontalAccuracy) || (Number.isFinite(accuracy) ? accuracy : 0),
    verticalAccuracy: Number(loc.verticalAccuracy) || 0,
    text: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    accuracyText: Number.isFinite(accuracy) && accuracy > 0 ? `定位精度约 ${Math.round(accuracy)} 米` : '',
    updatedAt: time,
    timeText: formatTime(time),
  };
}

function errorStatus(error) {
  if (error && error.code === 'denied') return 'denied';
  if (error && error.code === 'unsupported') return 'unsupported';
  return 'failed';
}

Page({
  data: {
    loading: true,
    error: '',
    needLogin: false,
    rider: null,
    riderPhoneText: '',
    orders: [],
    filtered: [],
    scopes: SCOPES.map((scope) => Object.assign({}, scope, { count: 0 })),
    scopeActive: 0,
    activeScope: 'pending',
    counts: { pending: 0, delivering: 0, completed: 0, cancelled: 0 },
    emptyText: EMPTY_TEXT.pending,
    hasActiveOrder: false,
    location: null,
    locationText: '尚未获取当前位置',
    locationTimeText: '',
    accuracyText: '',
    locating: false,
    tracking: false,
    locationStatus: 'idle',
    locationStatusText: '未开启实时定位',
    locationError: '',
    locationHint: '',
    lastReportedAt: '',
    privacyShow: false,
    privacyContractName: '',
    actionId: '',
  },

  onLoad() {
    this._visible = true;
    this._destroyed = false;
  },

  onShow() {
    this._visible = true;
    return this.load();
  },

  onHide() {
    this._visible = false;
    this.stopTracking();
  },

  onUnload() {
    this._destroyed = true;
    this._visible = false;
    this.stopTracking();
  },

  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh());
  },

  retry() {
    return this.load();
  },

  goAuth() {
    goLogin();
  },

  /* ---------- privacy authorization (app.js onNeedPrivacyAuthorization 转交) ---------- */
  async handlePrivacyRequest(resolve) {
    this._privacyResolve = resolve;
    const setting = await getPrivacySetting();
    this.setData({
      privacyShow: true,
      privacyContractName: (setting && setting.contractName) || '',
    });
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
    toast('未同意隐私保护指引，无法使用骑手实时定位');
  },

  /* ---------- workbench data ---------- */
  async load(options = {}) {
    const locate = options.locate !== false;
    if (_destroyed(this)) return;
    try {
      await ensureLogin();
      const data = await request('/api/rider/orders');
      if (_destroyed(this)) return;
      this.applyData(data);
      this.setData({ loading: false, error: '', needLogin: false });
      if (locate) await this.refreshLocation({ silent: true });
      await this.syncTracking();
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.stopTracking();
        this.setData({
          loading: false,
          needLogin: true,
          error: '',
          orders: [],
          filtered: [],
          hasActiveOrder: false,
        });
        return;
      }
      this.setData({ loading: false, error: (error && error.message) || '加载失败' });
    }
  },

  applyData(data) {
    const rider = data.rider || null;
    const orders = (data.orders || []).map((order) => this.presentOrder(order));
    const counts = Object.assign({ pending: 0, delivering: 0, completed: 0, cancelled: 0 }, data.counts || {});
    const scopes = SCOPES.map((scope) => Object.assign({}, scope, { count: counts[scope.id] || 0 }));
    const activeScope = SCOPES.some((scope) => scope.id === this.data.activeScope) ? this.data.activeScope : 'pending';
    const scopeActive = Math.max(0, SCOPES.findIndex((scope) => scope.id === activeScope));
    const hasActiveOrder = orders.some((order) => order.riderStatus === 'assigned' || order.riderStatus === 'delivering');
    this.setData({
      rider,
      riderPhoneText: rider && rider.phone ? maskPhone(rider.phone) : '未绑定手机号',
      orders,
      counts,
      scopes,
      activeScope,
      scopeActive,
      hasActiveOrder,
    });
    this.applyScope(activeScope);
  },

  presentOrder(order) {
    const address = order.address || {};
    const customer = order.customer || {};
    const items = order.items || [];
    return {
      id: order.id,
      pickupNo: order.pickupNo,
      riderStatus: order.riderStatus || 'available',
      riderStatusText: order.riderStatusText || order.statusText || '',
      canAccept: Boolean(order.canAccept),
      canPickup: Boolean(order.canPickup),
      canDeliver: Boolean(order.canDeliver),
      scheduleText: order.schedule || '尽快送达',
      note: order.note || '',
      customerName: address.name || customer.nickname || '顾客',
      customerPhone: address.phone || customer.phone || '',
      addressDetail: address.detail || '未填写详细地址',
      itemsText: items.map((item) => `${item.name}×${item.quantity}`).join('、'),
      itemCount: items.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
      totalText: money(order.totals && order.totals.total),
      timeText: formatTime(order.createdAt),
      pickedUpText: order.pickedUpAt ? formatTime(order.pickedUpAt) : '',
      deliveredText: order.deliveredAt ? formatTime(order.deliveredAt) : '',
    };
  },

  pickScope(e) {
    const index = Number(e.currentTarget.dataset.index);
    const scope = this.data.scopes[index];
    this.applyScope(scope ? scope.id : 'pending');
  },

  applyScope(scopeId) {
    const activeScope = SCOPES.some((scope) => scope.id === scopeId) ? scopeId : 'pending';
    const scopeActive = Math.max(0, SCOPES.findIndex((scope) => scope.id === activeScope));
    const filtered = this.filterOrders(this.data.orders, activeScope);
    this.setData({
      activeScope,
      scopeActive,
      filtered,
      emptyText: EMPTY_TEXT[activeScope] || EMPTY_TEXT.pending,
    });
  },

  filterOrders(orders, scopeId) {
    if (scopeId === 'pending') return orders.filter((order) => order.riderStatus === 'available' || order.riderStatus === 'assigned');
    if (scopeId === 'delivering') return orders.filter((order) => order.riderStatus === 'delivering');
    if (scopeId === 'completed') return orders.filter((order) => order.riderStatus === 'completed');
    if (scopeId === 'cancelled') return orders.filter((order) => order.riderStatus === 'cancelled');
    return orders;
  },

  /* ---------- location: current position + continuous tracking ---------- */
  refreshLocation({ silent = false } = {}) {
    if (this._locating) return this._locating;
    this._locating = (async () => {
      const tracking = this.data.tracking;
      this.setData({
        locating: true,
        locationStatus: tracking ? 'tracking' : 'locating',
        locationStatusText: tracking ? '实时定位中（正在刷新）' : LOCATION_STATUS_TEXT.locating,
        locationError: '',
        locationHint: '',
      });
      try {
        const res = await getCurrentLocation();
        if (!res) {
          this.setData({
            locating: false,
            locationStatus: tracking ? 'tracking' : 'idle',
            locationStatusText: tracking ? LOCATION_STATUS_TEXT.tracking : '已取消获取位置',
          });
          return null;
        }
        const loc = locationView(res);
        this.setData({
          location: loc,
          locationText: loc.text,
          accuracyText: loc.accuracyText,
          locationTimeText: loc.timeText,
          locating: false,
          locationError: '',
          locationHint: '',
          locationStatus: tracking ? 'tracking' : 'idle',
          locationStatusText: tracking ? LOCATION_STATUS_TEXT.tracking : LOCATION_STATUS_TEXT.idle,
        });
        await this.reportLocation(loc, { silent: true });
        return loc;
      } catch (error) {
        const status = errorStatus(error);
        this.setData({
          locating: false,
          locationStatus: status,
          locationStatusText: LOCATION_STATUS_TEXT[status],
          locationError: (error && error.message) || LOCATION_STATUS_TEXT[status],
          locationHint: LOCATION_HINT[status] || '',
        });
        if (!silent) toast((error && error.message) || '获取位置失败');
        return null;
      } finally {
        this._locating = null;
      }
    })();
    return this._locating;
  },

  refreshLocationTap() {
    return this.refreshLocation({ silent: false });
  },

  async reportLocation(loc, { silent = true } = {}) {
    try {
      const data = await request('/api/rider/location', {
        method: 'POST',
        data: {
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracy: loc.accuracy,
          speed: loc.speed,
          altitude: loc.altitude,
          horizontalAccuracy: loc.horizontalAccuracy,
          verticalAccuracy: loc.verticalAccuracy,
        },
      });
      this._lastReportAt = Date.now();
      this.setData({ lastReportedAt: (data && data.reportedAt) || new Date().toISOString() });
      return data;
    } catch (error) {
      if (!silent) toast((error && error.message) || '定位上报失败');
      return null;
    }
  },

  onLocationChange(raw) {
    const loc = locationView(raw);
    this.setData({
      location: loc,
      locationText: loc.text,
      accuracyText: loc.accuracyText,
      locationTimeText: loc.timeText,
      locating: false,
      locationError: '',
      locationHint: '',
      locationStatus: 'tracking',
      locationStatusText: LOCATION_STATUS_TEXT.tracking,
    });
    const now = Date.now();
    if (!this._lastReportAt || now - this._lastReportAt >= REPORT_MIN_INTERVAL_MS) {
      this._lastReportAt = now;
      this.reportLocation(loc, { silent: true });
    }
  },

  startTracking() {
    if (this._tracker) {
      if (!this.data.tracking) {
        this.setData({ tracking: true, locationStatus: 'tracking', locationStatusText: LOCATION_STATUS_TEXT.tracking });
      }
      return Promise.resolve(this._tracker);
    }
    if (this._trackingPromise) return this._trackingPromise;
    const token = this._trackingToken || 0;
    this._trackingPromise = (async () => {
      try {
        const handle = await startLocationTracking((loc) => this.onLocationChange(loc), { type: 'gcj02' });
        this._trackingPromise = null;
        if (!handle) return null;
        if (token !== (this._trackingToken || 0) || this._destroyed || this._visible === false) {
          handle.stop();
          return null;
        }
        this._tracker = handle;
        this._lastReportAt = 0;
        this.setData({
          tracking: true,
          locationStatus: 'tracking',
          locationStatusText: LOCATION_STATUS_TEXT.tracking,
          locationError: '',
          locationHint: '',
        });
        return handle;
      } catch (error) {
        this._trackingPromise = null;
        const status = errorStatus(error);
        this.setData({
          tracking: false,
          locationStatus: status,
          locationStatusText: LOCATION_STATUS_TEXT[status],
          locationError: (error && error.message) || '开启实时定位失败',
          locationHint: LOCATION_HINT[status] || '',
        });
        return null;
      }
    })();
    return this._trackingPromise;
  },

  startTrackingTap() {
    return this.startTracking();
  },

  stopTracking() {
    this._trackingToken = (this._trackingToken || 0) + 1;
    this._trackingPromise = null;
    const wasTracking = Boolean(this._tracker) || this.data.tracking || this.data.locationStatus === 'tracking';
    if (this._tracker) {
      try { this._tracker.stop(); } catch (_) { /* ignore */ }
      this._tracker = null;
    }
    if (wasTracking) {
      this.setData({
        tracking: false,
        locationStatus: 'idle',
        locationStatusText: '未开启实时定位',
      });
    }
  },

  stopTrackingTap() {
    this.stopTracking();
    toast('已停止实时定位');
  },

  async syncTracking() {
    if (this._destroyed || this._visible === false) {
      this.stopTracking();
      return;
    }
    if (this.data.hasActiveOrder) {
      if (!this._tracker) await this.startTracking();
    } else {
      this.stopTracking();
    }
  },

  async ensureLocationForAction() {
    return this.refreshLocation({ silent: false });
  },

  /* ---------- order actions ---------- */
  async submitAction(action, orderId) {
    if (!orderId || this.data.actionId) return;
    const order = this.data.orders.find((item) => item.id === orderId);
    if (!order) return;
    const loc = await this.ensureLocationForAction();
    if (!loc) {
      toast('请先授权位置信息并成功获取当前位置，再进行配送操作');
      return;
    }
    this.setData({ actionId: orderId });
    try {
      await request(`/api/rider/orders/${encodeURIComponent(orderId)}/${action}`, {
        method: 'POST',
        data: {
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracy: loc.accuracy,
          speed: loc.speed,
          altitude: loc.altitude,
          horizontalAccuracy: loc.horizontalAccuracy,
          verticalAccuracy: loc.verticalAccuracy,
        },
      });
      toast(ACTION_SUCCESS[action] || '操作成功');
      await this.load({ locate: false });
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.stopTracking();
        this.setData({ needLogin: true, loading: false, orders: [], filtered: [], hasActiveOrder: false });
        return;
      }
      toast((error && error.message) || '操作失败');
      await this.load({ locate: false });
    } finally {
      this.setData({ actionId: '' });
    }
  },

  accept(e) {
    return this.submitAction('accept', e.currentTarget.dataset.id);
  },

  pickup(e) {
    return this.submitAction('pickup', e.currentTarget.dataset.id);
  },

  deliver(e) {
    return this.submitAction('deliver', e.currentTarget.dataset.id);
  },

  callCustomer(e) {
    const phone = e.currentTarget.dataset.phone;
    if (!phone) return toast('顾客未提供联系电话');
    wx.makePhoneCall({
      phoneNumber: phone,
      fail(err) {
        if (err && /cancel/i.test(err.errMsg || '')) return;
        toast('无法拨打，请手动联系顾客');
      },
    });
  },
});

function _destroyed(page) {
  return Boolean(page && page._destroyed);
}
