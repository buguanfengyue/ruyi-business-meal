function getPrivacySetting() {
  return new Promise((resolve) => {
    if (typeof wx.getPrivacySetting !== 'function') return resolve(null);
    wx.getPrivacySetting({
      success: (res) => resolve({
        needAuthorization: Boolean(res.needAuthorization),
        contractName: res.privacyContractName || '',
      }),
      fail: () => resolve(null),
    });
  });
}

function getSdkVersion() {
  try {
    if (typeof wx.getAppBaseInfo === 'function') return wx.getAppBaseInfo().SDKVersion || '';
    return wx.getSystemInfoSync().SDKVersion || '';
  } catch (error) {
    return '';
  }
}

/**
 * 把 getPhoneNumber 的失败原因翻译成人话，便于区分三类问题：
 * 1. 用户点了「拒绝」；
 * 2. 后台没填《用户隐私保护指引》/ 本次没同意隐私授权（errno 112）；
 * 3. 小程序主体没有手机号快速验证能力（个人主体、未认证、组件未开通）。
 */
async function describePhoneFailure(detail = {}) {
  const errMsg = detail.errMsg || '微信未返回 code（可能未获得手机号能力）';
  const setting = await getPrivacySetting();
  const parts = [`微信返回：${errMsg}`];
  const sdk = getSdkVersion();
  if (sdk) parts.push(`基础库 ${sdk}`);
  if (setting) {
    parts.push(setting.contractName ? `隐私指引：${setting.contractName}` : '隐私指引：后台尚未填写');
    parts.push(`隐私授权：${setting.needAuthorization ? '尚未同意' : '无需重复授权'}`);
  }
  return parts.join('；');
}

module.exports = { getPrivacySetting, getSdkVersion, describePhoneFailure };
