const KEY = 'ruyiAvatar';

/**
 * chooseAvatar 返回的是 wxfile://tmp 临时路径，冷启动后会失效（头像变空白）。
 * 这里落盘到 USER_DATA_PATH，保证同机下次启动仍能显示。
 * 跨设备同步需要上传到自己的存储，见 README 的后续项。
 */
function persistAvatar(tempFilePath) {
  return new Promise((resolve) => {
    if (!tempFilePath || typeof tempFilePath !== 'string') return resolve('');
    const userData = (wx.env && wx.env.USER_DATA_PATH) || '';
    if (userData && tempFilePath.indexOf(userData) === 0) return resolve(tempFilePath);

    const fs = wx.getFileSystemManager();
    if (!fs || typeof fs.saveFile !== 'function') return resolve(tempFilePath);

    const previous = wx.getStorageSync(KEY) || '';
    if (userData && previous && previous.indexOf(userData) === 0 && previous !== tempFilePath) {
      fs.unlink({ filePath: previous, fail() {} });
    }

    fs.saveFile({
      tempFilePath,
      filePath: `${userData}/avatar-${Date.now()}.jpg`,
      success: (res) => resolve(res.savedFilePath || tempFilePath),
      fail: () => resolve(tempFilePath),
    });
  });
}

function currentAvatar() {
  return wx.getStorageSync(KEY) || '';
}

function saveAvatar(avatarUrl) {
  wx.setStorageSync(KEY, avatarUrl || '');
  return avatarUrl || '';
}

module.exports = { currentAvatar, saveAvatar, persistAvatar };
