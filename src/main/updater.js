const { app } = require('electron');
const { autoUpdater } = require('electron-updater');

function initUpdater(sendToRenderer) {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  const notify = (status, detail = {}) => {
    sendToRenderer('updater:status', {
      status,
      currentVersion: app.getVersion(),
      ...detail
    });
  };

  autoUpdater.on('checking-for-update', () => {
    notify('checking');
  });

  autoUpdater.on('update-available', (info) => {
    notify('available', { version: info.version });
  });

  autoUpdater.on('update-not-available', () => {
    notify('up-to-date');
  });

  autoUpdater.on('download-progress', (progress) => {
    notify('downloading', {
      percent: Math.round(progress.percent || 0)
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    notify('downloaded', { version: info.version });
  });

  autoUpdater.on('error', (err) => {
    notify('error', { message: err ? err.message : 'Erro ao verificar atualizações' });
  });

  async function checkForUpdates() {
    if (!app.isPackaged) {
      notify('dev-mode');
      return { ok: false, reason: 'dev-mode' };
    }
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (err) {
      notify('error', { message: err.message });
      return { ok: false, error: err.message };
    }
  }

  function installUpdateNow() {
    if (app.isPackaged) {
      autoUpdater.quitAndInstall(false, true);
    }
  }

  // Check on startup (after 5s) and every 30 minutes
  if (app.isPackaged) {
    setTimeout(() => checkForUpdates(), 5000);
    setInterval(() => checkForUpdates(), 30 * 60 * 1000);
  }

  return { checkForUpdates, installUpdateNow };
}

module.exports = { initUpdater };
