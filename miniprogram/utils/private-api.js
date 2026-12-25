/**
 * 微信「隐私接口」统一封装：
 * - chooseAddress / chooseLocation / choosePoi（地址与选点）
 * - getLocation（当前位置，type 固定 gcj02）
 * - startLocationUpdate + onLocationChange（骑手配送中的持续实时定位）
 *
 * 约定：每个方法返回 Promise，
 * - 成功：resolve 标准化后的结果；
 * - 用户取消：resolve(null)，调用方直接 return 即可，不需要提示；
 * - 其它失败：reject 一个带 code / message 的 Error，message 可直接 toast。
 *   code: 'denied'（权限或隐私授权被拒）、'unsupported'（基础库/主体/后台接口未开通）、'failed'。
 *
 * 隐私授权（wx.onNeedPrivacyAuthorization）由 app.js 转给当前页面的 privacy-popup，
 * 这里不需要特殊处理；用户在弹窗里拒绝时接口会以 errno 112 / "privacy" 失败，统一归为 denied。
 */

const CANCEL_RE = /cancel/i;
// 先判「接口没开/不支持」，再判「用户拒绝」，否则 "no permission"（后台未开通接口）
// 会被 /permission/ 误判成用户未授权，提示用户去手机设置里开权限，指错方向。
const UNSUPPORTED_RE = /not support|not supported|no permission|invalid scope|unsupported|api[^:]*\bnot\b|requiredPrivateInfos|need to be declared/i;
const DENIED_RE = /deny|auth|privacy|permission|jssdk/i;
const BUSY_RE = /频繁|frequen|too many|limit/i;

function toError(err, labels) {
  const msg = (err && err.errMsg) || '';
  const errno = err && err.errno;
  let code = 'failed';
  let message = labels.failed;
  if (UNSUPPORTED_RE.test(msg) || errno === 104 || errno === 1500) {
    code = 'unsupported';
    message = labels.unsupported || labels.failed;
  } else if (errno === 112 || DENIED_RE.test(msg)) {
    code = 'denied';
    message = labels.denied;
  } else if (BUSY_RE.test(msg)) {
    message = '操作过于频繁，请稍后再试';
  }
  const error = new Error(message);
  error.code = code;
  error.raw = err;
  return error;
}

function call(name, options, labels, normalize) {
  return new Promise((resolve, reject) => {
    if (typeof wx[name] !== 'function') {
      const error = new Error(labels.unsupported || '当前微信版本过低，请升级后重试');
      error.code = 'unsupported';
      reject(error);
      return;
    }
    wx[name](Object.assign({}, options, {
      success: (res) => resolve(normalize ? normalize(res) : res),
      fail: (err) => {
        if (CANCEL_RE.test((err && err.errMsg) || '')) {
          resolve(null);
          return;
        }
        reject(toError(err, labels));
      },
    }));
  });
}

/** 打开微信收货地址。成功返回 { name, phone, detail, postalCode }。 */
function chooseWechatAddress() {
  return call('chooseAddress', {}, {
    denied: '未授权使用微信地址，请在小程序设置中开启，或手动填写',
    unsupported: '当前无法使用微信地址，请手动填写',
    failed: '无法打开微信地址，请稍后重试或手动填写',
  }, (res) => ({
    name: res.userName || '',
    phone: String(res.telNumber || '').trim(),
    detail: [res.provinceName, res.cityName, res.countyName, res.detailInfo].filter(Boolean).join(''),
    postalCode: res.postalCode || '',
  }));
}

function normalizeLocation(res) {
  const out = { latitude: Number(res.latitude), longitude: Number(res.longitude) };
  ['speed', 'accuracy', 'altitude', 'verticalAccuracy', 'horizontalAccuracy'].forEach((key) => {
    const value = Number(res[key]);
    if (Number.isFinite(value)) out[key] = value;
  });
  return out;
}

/**
 * 获取当前精确位置（wx.getLocation，坐标 gcj02）。
 * 官方文档：type / altitude / isHighAccuracy / highAccuracyExpireTime；
 * 高精度定位开启后耗时会增加，highAccuracyExpireTime 建议 3000ms 以上。
 */
function getCurrentLocation(options = {}) {
  const params = Object.assign({
    isHighAccuracy: true,
    highAccuracyExpireTime: 5000,
  }, options, { type: 'gcj02' });
  return call('getLocation', params, {
    denied: '未授权位置信息，请在小程序设置中开启位置权限后重试',
    unsupported: '当前微信版本或小程序未开通实时定位接口',
    failed: '获取当前位置失败，请稍后重试',
  }, normalizeLocation);
}

/**
 * 开启持续实时定位：wx.startLocationUpdate({ type: 'gcj02' }) + wx.onLocationChange。
 * 返回 { stop }，stop() 会移除监听并调用 wx.stopLocationUpdate，可重复调用。
 * 官方文档要求：需用户授权 scope.userLocation，且页面销毁/离开时必须停止监听。
 */
function startLocationTracking(onChange, options = {}) {
  const labels = {
    denied: '未授权位置信息，请在小程序设置中开启位置权限后重试',
    unsupported: '当前微信版本或小程序不支持持续实时定位',
    failed: '开启实时定位失败，请稍后重试',
  };
  return new Promise((resolve, reject) => {
    if (typeof onChange !== 'function') {
      const error = new Error('缺少实时定位回调');
      error.code = 'failed';
      reject(error);
      return;
    }
    if (typeof wx.startLocationUpdate !== 'function' || typeof wx.onLocationChange !== 'function') {
      const error = new Error(labels.unsupported);
      error.code = 'unsupported';
      reject(error);
      return;
    }
    let stopped = false;
    const listener = (res) => {
      if (stopped) return;
      try {
        onChange(normalizeLocation(res));
      } catch (_) {
        // 业务回调异常不应中断定位监听。
      }
    };
    const removeListener = () => {
      if (typeof wx.offLocationChange === 'function') {
        try { wx.offLocationChange(listener); } catch (_) { /* ignore */ }
      }
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      removeListener();
      if (typeof wx.stopLocationUpdate === 'function') {
        try {
          wx.stopLocationUpdate({ fail: () => {} });
        } catch (_) { /* ignore */ }
      }
    };
    try {
      wx.onLocationChange(listener);
    } catch (err) {
      reject(toError(err, labels));
      return;
    }
    const startOptions = Object.assign({}, options, {
      type: 'gcj02',
      success: () => {
        if (stopped) {
          if (typeof wx.stopLocationUpdate === 'function') {
            try { wx.stopLocationUpdate({ fail: () => {} }); } catch (_) { /* ignore */ }
          }
          return;
        }
        resolve({ stop });
      },
      fail: (err) => {
        removeListener();
        stopped = true;
        if (CANCEL_RE.test((err && err.errMsg) || '')) {
          const error = new Error('已取消定位授权');
          error.code = 'denied';
          error.raw = err;
          reject(error);
          return;
        }
        reject(toError(err, labels));
      },
    });
    try {
      wx.startLocationUpdate(startOptions);
    } catch (err) {
      removeListener();
      stopped = true;
      reject(toError(err, labels));
    }
  });
}

const normalizePlace = (res) => ({
  name: res.name || '',
  address: res.address || '',
  latitude: res.latitude,
  longitude: res.longitude,
});

/** 打开地图选点。center 可选 { latitude, longitude }。 */
function chooseLocation(center) {
  const options = center && center.latitude != null
    ? { latitude: center.latitude, longitude: center.longitude }
    : {};
  return call('chooseLocation', options, {
    denied: '未授权位置，请在小程序设置中开启位置权限',
    unsupported: '当前无法使用地图选点',
    failed: '无法打开地图选点，请手动填写地址',
  }, normalizePlace);
}

/** 打开 POI 列表选点。center 必填（经纬度）；radius 单位米。 */
function choosePoi(center, radius) {
  const options = { radius: radius || 1000 };
  if (center && center.latitude != null) {
    options.latitude = center.latitude;
    options.longitude = center.longitude;
  }
  return call('choosePoi', options, {
    denied: '未授权位置，请在小程序设置中开启位置权限',
    unsupported: '当前无法使用周边地点选择',
    failed: '无法打开周边地点，请手动填写地址',
  }, (res) => Object.assign(normalizePlace(res), { city: res.city || '' }));
}

/** 把选点结果拼成一行详细地址文案。 */
function placeToDetail(place) {
  if (!place) return '';
  return [place.address, place.name].filter(Boolean).join(' ').trim().slice(0, 100);
}

module.exports = { chooseWechatAddress, getCurrentLocation, startLocationTracking, chooseLocation, choosePoi, placeToDetail };
