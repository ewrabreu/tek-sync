const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tekSync', {
  getInitialData: () => ipcRenderer.invoke('app:get-initial-data'),
  saveConfig: (partial) => ipcRenderer.invoke('app:save-config', partial),
  refreshNetwork: () => ipcRenderer.invoke('network:refresh'),

  // Room actions
  hostRoom: (opts) => ipcRenderer.invoke('room:host', opts),
  joinRoom: (opts) => ipcRenderer.invoke('room:join', opts),
  leaveRoom: () => ipcRenderer.invoke('room:leave'),

  // Playback / Stremio actions
  restartStremioWithSync: () => ipcRenderer.invoke('stremio:restart-with-sync'),
  joinMemberMedia: (memberId) => ipcRenderer.invoke('stremio:join-member-media', memberId),
  controlPlayback: (cmd) => ipcRenderer.invoke('stremio:control', cmd),

  // Window & updater actions
  minimizeToTray: () => ipcRenderer.invoke('window:hide'),
  toggleAlwaysOnTop: (val) => ipcRenderer.invoke('window:always-on-top', val),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdateNow: () => ipcRenderer.invoke('updater:install'),

  // AniList / AniChart Calendar
  getAiringSchedule: (forceRefresh = false) => ipcRenderer.invoke('anilist:get-schedule', { forceRefresh }),
  setAniListProfile: (input) => ipcRenderer.invoke('anilist:set-profile', input),
  getAniListProfile: (forceRefresh = false) => ipcRenderer.invoke('anilist:get-profile', { forceRefresh }),
  clearAniListProfile: () => ipcRenderer.invoke('anilist:clear-profile'),
  searchInStremio: (query) => ipcRenderer.invoke('stremio:search', query),

  // Subscriptions
  onRoomUpdate: (cb) => ipcRenderer.on('room:update', (_, data) => cb(data)),
  onStremioStatus: (cb) => ipcRenderer.on('stremio:status', (_, data) => cb(data)),
  onUpdaterStatus: (cb) => ipcRenderer.on('updater:status', (_, data) => cb(data)),
  onToast: (cb) => ipcRenderer.on('app:toast', (_, data) => cb(data))
});
