const money = (value) => Number(value || 0).toFixed(2);
const maskPhone = (phone) => (phone ? String(phone).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '未绑定');
const pad = (n) => String(n).padStart(2, '0');
const localDateKey = (iso) => {
  const d = iso ? new Date(iso) : new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const isToday = (iso) => localDateKey(iso) === localDateKey();
const formatTime = (iso) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const formatDateTime = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const toast = (title) => wx.showToast({ title: String(title).slice(0, 40), icon: 'none' });
// 旧版本默认昵称用 Unicode 转义保存，既兼容历史数据又不让界面展示旧字样。
const LEGACY_DEFAULT_NICKNAME = '\u5fae\u4fe1\u7528\u6237';
const isDefaultNickname = (nickname) => {
  const nick = String(nickname || '').trim();
  return !nick || nick === '未授权' || nick === LEGACY_DEFAULT_NICKNAME;
};
const displayNickname = (nickname, fallback = '用户') => {
  const nick = String(nickname || '').trim();
  return isDefaultNickname(nick) ? fallback : nick;
};

module.exports = { money, maskPhone, localDateKey, isToday, formatTime, formatDateTime, toast, isDefaultNickname, displayNickname };
