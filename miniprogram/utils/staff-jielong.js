const { formatTime } = require('./format');

const FIXED_FORMAT_TEXT = '固定格式：姓名 + 套餐 + 份数 + 备注（备注选填）';

const ERROR_TEXT = {
  CODE_REQUIRED: '请输入员工口令',
  INVALID_STAFF_CODE: '员工口令不正确',
  STAFF_ONLY: '仅员工可使用',
  STAFF_DISABLED: '员工账号已停用，请联系管理员',
  AUTH_REQUIRED: '请先登录',
  LOGGED_OUT: '请先登录',
  JIELONG_CLOSED: '接龙已关闭',
  JIELONG_ENDED: '接龙已截止',
  NOT_CREATOR: '只有创建者可以关闭接龙',
  JIELONG_NOT_FOUND: '接龙不存在或已删除',
  ENTRY_NOT_FOUND: '记录不存在或已取消',
  ENTRY_FORBIDDEN: '只能修改或取消自己的录入',
  DUPLICATE_ENTRY: '该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录',
  TITLE_REQUIRED: '请填写接龙标题',
  INVALID_TITLE: '标题不超过 40 个字符',
  INVALID_OPTIONS: '请填写 1-10 个套餐选项，每个不超过 20 字',
  DUPLICATE_OPTION: '套餐选项不能重复',
  INVALID_RECOMMENDED: '推荐选项不合法',
  INVALID_DEADLINE: '截止时间格式不正确',
  DEADLINE_PASSED: '截止时间必须晚于当前时间',
  INVALID_NOTICE: '补充说明不超过 100 字且不能换行',
  INVALID_NAME: '请填写客户姓名（不超过 20 字）',
  INVALID_OPTION: '请选择套餐选项',
  INVALID_QUANTITY: '份数需为正整数',
  INVALID_NOTE: '备注不超过 60 字且不能换行',
  INVALID_STAFF_NAME: '姓名不超过 20 字',
  INVALID_PHONE: '手机号格式不正确',
  INVALID_JOINED_AT: '入职日期格式应为 YYYY-MM-DD',
};

function isLoggedOutError(error) {
  return Boolean(error && (error.code === 'LOGGED_OUT' || error.code === 'AUTH_REQUIRED' || error.status === 401));
}

function describeStaffError(error) {
  if (!error) return '操作失败，请稍后重试';
  if (isLoggedOutError(error)) return '请先登录';
  if (error.code === 'DUPLICATE_ENTRY') return error.message || ERROR_TEXT.DUPLICATE_ENTRY;
  if (error.code && ERROR_TEXT[error.code]) return ERROR_TEXT[error.code];
  if (error.status === 403) return '仅员工可使用';
  return error.message || '操作失败，请稍后重试';
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function localDateParts(date) {
  const target = date || new Date();
  return {
    date: `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(target.getDate())}`,
    time: `${pad2(target.getHours())}:${pad2(target.getMinutes())}`,
  };
}

/** Default deadline for the create form: one hour from now (local device time). */
function defaultDeadlineParts() {
  return localDateParts(new Date(Date.now() + 60 * 60 * 1000));
}

/** Convert picker date (YYYY-MM-DD) + time (HH:mm) in local time to an ISO timestamp. */
function toIsoDeadline(date, time) {
  if (!date || !time) return '';
  const parsed = new Date(`${date}T${time}:00`);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : '';
}

/** Default recommended package: 58元·如一科会餐（时令款） if present, else the first one. */
function pickDefaultRecommendedIndex(packages) {
  const list = Array.isArray(packages) ? packages : [];
  if (!list.length) return 0;
  const index = list.findIndex((item) => {
    const name = String((item && item.name) || '');
    return name.includes('58元') && name.includes('时令');
  });
  return index >= 0 ? index : 0;
}

function presentActivityCard(activity) {
  const summary = activity.summary || { totalPeople: 0, totalQuantity: 0, optionCounts: [] };
  const options = activity.options || [];
  const recommended = options.find((option) => option.recommended) || options[0];
  const myEntries = activity.myEntries || [];
  return {
    id: activity.id,
    title: activity.title,
    status: activity.status,
    statusText: activity.statusText || (activity.status === 'active' ? '进行中' : '已结束'),
    deadline: activity.deadline,
    deadlineText: formatTime(activity.deadline),
    summaryText: `共${summary.totalPeople}人 · 共${summary.totalQuantity}份`,
    totalPeople: summary.totalPeople,
    totalQuantity: summary.totalQuantity,
    optionSummaryText: (summary.optionCounts || []).map((item) => `${item.label} ${item.quantity}份`).join(' / '),
    recommendedLabel: recommended ? recommended.label : '',
    myEntryCount: myEntries.length,
    myEntriesText: myEntries.map((entry) => entry.text).join('；'),
    isCreator: Boolean(activity.isCreator),
    canJoin: Boolean(activity.canJoin),
    canClose: Boolean(activity.canClose),
  };
}

module.exports = {
  FIXED_FORMAT_TEXT,
  ERROR_TEXT,
  isLoggedOutError,
  describeStaffError,
  localDateParts,
  defaultDeadlineParts,
  toIsoDeadline,
  pickDefaultRecommendedIndex,
  presentActivityCard,
};
