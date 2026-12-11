const { app, BrowserWindow, Tray, Menu, ipcMain, clipboard, screen, nativeImage, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const { getNetworkInfo } = require('./radmin');
const { StremioWatcher, STREMIO_DEBUG_PORT } = require('./stremio-watcher');
const { StremioBridge } = require('./stremio-bridge');
const { SyncRoom, DEFAULT_PORT } = require('./sync-room');
const { initUpdater } = require('./updater');
const { fetchAiringSchedule, fetchUserProfile } = require('./anilist');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let webViewFlagChanged = false;

const stremioWatcher = new StremioWatcher(2000);
const stremioBridge = new StremioBridge([STREMIO_DEBUG_PORT, 9222]);
const syncRoom = new SyncRoom();
let updaterApi = null;

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  const defaults = {
    name: '',
    lastHostIp: '',
    anilistProfile: '',
    port: DEFAULT_PORT,
    onlyWhenStremioOpen: true,
    alwaysOnTop: true,
    autoStart: true
  };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
    }
  } catch (_) {}
  return defaults;
}

function saveConfig(partial) {
  const current = loadConfig();
  const next = { ...current, ...partial };
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch (_) {}

  if (typeof partial.autoStart === 'boolean' && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: partial.autoStart });
  }
  return next;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  const config = loadConfig();
  const display = screen.getPrimaryDisplay();
  const { width: workW, height: workH } = display.workAreaSize;

  const winW = 390;
  const winH = 600;

  mainWindow = new BrowserWindow({
    width: winW,
    height: winH,
    minWidth: 340,
    minHeight: 460,
    x: Math.max(0, workW - winW - 20),
    y: Math.max(0, Math.round((workH - winH) / 2)),
    frame: false,
    transparent: false,
    backgroundColor: '#0e0c1a',
    resizable: true,
    show: false,
    alwaysOnTop: Boolean(config.alwaysOnTop),
    skipTaskbar: false,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function showWindow(focus = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) {
    if (focus) {
      mainWindow.show();
    } else {
      mainWindow.showInactive();
    }
  } else if (focus) {
    mainWindow.focus();
  }
}

function hideWindow() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.hide();
  }
}

function createTray() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'tray.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);
  tray.setToolTip('Tek Sync — Watch Together para Stremio');

  const rebuildMenu = () => {
    const cfg = loadConfig();
    const menu = Menu.buildFromTemplate([
      {
        label: 'Abrir Tek Sync',
        click: () => showWindow(true)
      },
      {
        label: 'Mostrar só quando Stremio abrir',
        type: 'checkbox',
        checked: Boolean(cfg.onlyWhenStremioOpen),
        click: (item) => {
          saveConfig({ onlyWhenStremioOpen: item.checked });
          if (item.checked && !stremioWatcher.isRunning) {
            hideWindow();
          }
        }
      },
      {
        label: 'Sempre no topo',
        type: 'checkbox',
        checked: Boolean(cfg.alwaysOnTop),
        click: (item) => {
          saveConfig({ alwaysOnTop: item.checked });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setAlwaysOnTop(item.checked);
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Verificar atualizações',
        click: () => {
          showWindow(true);
          if (updaterApi) updaterApi.checkForUpdates();
        }
      },
      { type: 'separator' },
      {
        label: 'Sair do Tek Sync',
        click: () => {
          isQuitting = true;
          syncRoom.leave();
          stremioBridge.stop();
          stremioWatcher.stop();
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible()) {
      hideWindow();
    } else {
      showWindow(true);
    }
  });
  tray.on('right-click', rebuildMenu);
}

function wireEvents() {
  // Stremio process open/close -> auto show/hide window
  stremioWatcher.on('opened', () => {
    stremioBridge.start();
    sendToRenderer('stremio:status', {
      running: true,
      cdpConnected: stremioBridge.connected,
      webViewFlagChanged
    });
    showWindow(false);
  });

  stremioWatcher.on('closed', () => {
    stremioBridge.stop();
    syncRoom.updateSelfMedia(null);
    sendToRenderer('stremio:status', {
      running: false,
      cdpConnected: false,
      webViewFlagChanged
    });
    const cfg = loadConfig();
    if (cfg.onlyWhenStremioOpen) {
      hideWindow();
    }
  });

  // Stremio CDP connection status
  stremioBridge.on('status', ({ connected }) => {
    sendToRenderer('stremio:status', {
      running: stremioWatcher.isRunning,
      cdpConnected: connected,
      webViewFlagChanged
    });
  });

  // Local Stremio playback events -> broadcast to room
  stremioBridge.on('state', ({ eventType, media }) => {
    syncRoom.updateSelfMedia(media);

    if (!media) return;
    if (syncRoom.mode === 'idle') return;

    if (eventType === 'play' || eventType === 'pause' || eventType === 'seek') {
      syncRoom.sendControl({
        action: eventType,
        time: media.time,
        paused: media.paused,
        hash: media.hash
      });
    }
  });

  // Remote peer control events -> apply to local Stremio
  syncRoom.on('remote-control', async (cmd) => {
    const local = stremioBridge.currentMedia;
    if (!stremioBridge.connected || !local) return;

    // Only apply sync if watching the same video/stream
    const sameMedia = !cmd.hash || local.hash === cmd.hash;
    if (!sameMedia) return;

    const latencySec = cmd.sentAt ? Math.min(2, Math.max(0, (Date.now() - cmd.sentAt) / 1000)) : 0;

    if (cmd.action === 'pause') {
      if (Number.isFinite(cmd.time) && Math.abs((local.time || 0) - cmd.time) > 1.2) {
        await stremioBridge.seek(cmd.time);
      }
      await stremioBridge.setPaused(true);
      sendToRenderer('app:toast', { text: `${cmd.fromName} pausou` });
    } else if (cmd.action === 'play') {
      const targetTime = Number.isFinite(cmd.time) ? cmd.time + latencySec : local.time;
      if (Number.isFinite(targetTime) && Math.abs((local.time || 0) - targetTime) > 1.5) {
        await stremioBridge.seek(targetTime);
      }
      await stremioBridge.setPaused(false);
      sendToRenderer('app:toast', { text: `${cmd.fromName} deu play` });
    } else if (cmd.action === 'seek') {
      if (Number.isFinite(cmd.time)) {
        const targetTime = cmd.paused ? cmd.time : cmd.time + latencySec;
        await stremioBridge.seek(targetTime);
        sendToRenderer('app:toast', { text: `${cmd.fromName} sincronizou o tempo` });
      }
    }
  });

  syncRoom.on('room-update', (snapshot) => {
    sendToRenderer('room:update', snapshot);
  });
}

function registerIpc() {
  ipcMain.handle('app:get-initial-data', () => ({
    version: app.getVersion(),
    config: loadConfig(),
    network: getNetworkInfo(),
    room: syncRoom.getSnapshot(),
    stremio: {
      running: stremioWatcher.isRunning,
      cdpConnected: stremioBridge.connected,
      webViewFlagChanged
    }
  }));

  ipcMain.handle('app:save-config', (_, partial) => {
    const cfg = saveConfig(partial || {});
    if (typeof partial?.alwaysOnTop === 'boolean' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(partial.alwaysOnTop);
    }
    return cfg;
  });

  ipcMain.handle('network:refresh', () => getNetworkInfo());

  ipcMain.handle('room:host', async (_, { name, port }) => {
    saveConfig({ name, port: port || DEFAULT_PORT });
    try {
      return await syncRoom.startHost({ name, port: port || DEFAULT_PORT });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('room:join', async (_, { name, hostIp, port }) => {
    saveConfig({ name, lastHostIp: hostIp, port: port || DEFAULT_PORT });
    try {
      return await syncRoom.joinRoom({ name, hostIp, port: port || DEFAULT_PORT });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('room:leave', () => {
    syncRoom.leave();
    return { ok: true };
  });

  ipcMain.handle('stremio:restart-with-sync', async () => {
    stremioBridge.stop();
    const res = await StremioWatcher.restartStremioWithSync(STREMIO_DEBUG_PORT);
    if (res.ok) {
      setTimeout(() => stremioBridge.start(), 1500);
    }
    return res;
  });

  ipcMain.handle('stremio:join-member-media', async (_, memberId) => {
    const member = syncRoom.members.find((m) => m.id === memberId);
    if (!member || !member.media || !member.media.hash) {
      return { ok: false, error: 'Nenhuma mídia ativa para abrir.' };
    }
    if (!stremioBridge.connected) {
      return { ok: false, error: 'Stremio não conectado. Abra (ou reinicie) o Stremio 5.' };
    }

    const m = member.media;
    const elapsed = !m.paused && m.updatedAt ? Math.max(0, (Date.now() - m.updatedAt) / 1000) : 0;
    const estimatedTime = (Number(m.time) || 0) + elapsed;

    const res = await stremioBridge.openMedia(m.hash, estimatedTime, m.paused);
    return { ok: Boolean(res && res.ok), estimatedTime };
  });

  ipcMain.handle('stremio:control', async (_, { action, delta, time }) => {
    if (!stremioBridge.connected || !stremioBridge.currentMedia) {
      return { ok: false, error: 'Nenhum vídeo tocando no Stremio.' };
    }
    const local = stremioBridge.currentMedia;

    if (action === 'toggle-play') {
      const nextPaused = !local.paused;
      await stremioBridge.setPaused(nextPaused);
      syncRoom.sendControl({
        action: nextPaused ? 'pause' : 'play',
        time: local.time,
        paused: nextPaused,
        hash: local.hash
      });
      return { ok: true };
    }

    if (action === 'seek-delta') {
      const target = Math.max(0, (local.time || 0) + (Number(delta) || 0));
      await stremioBridge.seek(target);
      syncRoom.sendControl({
        action: 'seek',
        time: target,
        paused: local.paused,
        hash: local.hash
      });
      return { ok: true };
    }

    if (action === 'seek-abs' && Number.isFinite(time)) {
      const target = Math.max(0, time);
      await stremioBridge.seek(target);
      syncRoom.sendControl({
        action: 'seek',
        time: target,
        paused: local.paused,
        hash: local.hash
      });
      return { ok: true };
    }

    return { ok: false };
  });

  ipcMain.handle('window:hide', () => hideWindow());
  ipcMain.handle('window:always-on-top', (_, val) => {
    const next = Boolean(val);
    saveConfig({ alwaysOnTop: next });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(next);
    }
    return next;
  });

  ipcMain.handle('app:copy-text', (_, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('updater:check', () => (updaterApi ? updaterApi.checkForUpdates() : { ok: false }));
  ipcMain.handle('updater:install', () => {
    if (updaterApi) updaterApi.installUpdateNow();
  });

  // AniList / AniChart Calendar IPC
  ipcMain.handle('anilist:get-schedule', async (_, { forceRefresh } = {}) => {
    try {
      const items = await fetchAiringSchedule(Boolean(forceRefresh));
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: err.message || 'Erro ao carregar calendário' };
    }
  });

  ipcMain.handle('anilist:set-profile', async (_, input) => {
    const res = await fetchUserProfile(input, true);
    if (res.ok && res.user) {
      saveConfig({ anilistProfile: res.user.name });
    }
    return res;
  });

  ipcMain.handle('anilist:get-profile', async (_, { forceRefresh } = {}) => {
    const cfg = loadConfig();
    if (!cfg.anilistProfile) {
      return { ok: true, user: null, statusByMediaId: {}, trackedCount: 0 };
    }
    return await fetchUserProfile(cfg.anilistProfile, Boolean(forceRefresh));
  });

  ipcMain.handle('anilist:clear-profile', () => {
    saveConfig({ anilistProfile: '' });
    return { ok: true };
  });

  ipcMain.handle('stremio:search', async (_, query) => {
    if (!stremioBridge.connected) {
      return { ok: false, error: 'Stremio não conectado' };
    }
    return await stremioBridge.searchInStremio(query);
  });

  ipcMain.handle('app:open-external', (_, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
      return true;
    }
    return false;
  });
}

app.on('second-instance', () => {
  showWindow(true);
});

app.whenReady().then(async () => {
  const flagResult = await StremioWatcher.ensureWebView2DebugFlag(STREMIO_DEBUG_PORT);
  webViewFlagChanged = Boolean(flagResult.changed);

  const cfg = loadConfig();
  if (app.isPackaged && cfg.autoStart) {
    app.setLoginItemSettings({ openAtLogin: true });
  }

  createWindow();
  createTray();
  registerIpc();
  wireEvents();

  updaterApi = initUpdater(sendToRenderer);

  stremioWatcher.start();

  // If user disabled "onlyWhenStremioOpen" OR it's first run with no saved name, show once so they can configure
  const launchedHidden = process.argv.includes('--hidden');
  if (!launchedHidden && (!cfg.onlyWhenStremioOpen || !cfg.name)) {
    mainWindow.once('ready-to-show', () => showWindow(true));
  }
});

app.on('window-all-closed', (e) => {
  e.preventDefault();
});
