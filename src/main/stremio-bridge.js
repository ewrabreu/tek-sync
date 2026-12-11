const { EventEmitter } = require('events');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');

/**
 * Injected into Stremio 5's WebView2 UI via Chrome DevTools Protocol (CDP).
 * Observes:
 *  - URL hash (#/player/...) for exact episode + stream/magnet
 *  - MPV IPC messages over window.chrome.webview (pause, time-pos, duration, paused-for-cache)
 *  - HTML5 <video> fallback if used
 * Exposes window.__TEK_SYNC__ API for remote play, pause, seek, and hash navigation.
 */
const INJECTED_SCRIPT = `
(() => {
  if (window.__TEK_SYNC__ && window.__TEK_SYNC__.version === 2) {
    return 'ALREADY_INSTALLED';
  }

  const state = {
    hash: location.hash || '',
    paused: true,
    time: 0,
    duration: 0,
    buffering: false,
    title: '',
    source: 'none',
    updatedAt: Date.now()
  };

  let suppressOutgoingUntil = 0;
  let lastEmittedPaused = null;
  let lastEmittedTime = 0;
  let lastEmitAt = 0;
  let lastHash = location.hash || '';

  // Learned WebView2 transport format from observing Stremio's own outgoing calls
  let transportFormat = null; // 'json-rpc' | 'array' | 'object'
  let transportMeta = { object: 'transport', type: 6 };
  let originalPostMessage = null;

  function emitToHost(eventType, extra = {}) {
    try {
      const payload = {
        __tekSync: true,
        eventType,
        state: { ...state, hash: location.hash || '' },
        ...extra
      };
      console.debug('__TEK_SYNC_MSG__' + JSON.stringify(payload));
    } catch (_) {}
  }

  function tryParse(val) {
    if (typeof val === 'string') {
      try { return JSON.parse(val); } catch (_) { return val; }
    }
    return val;
  }

  function handleMpvProp(name, value) {
    if (name === 'pause' && typeof value === 'boolean') {
      const changed = state.paused !== value;
      state.paused = value;
      state.source = 'mpv';
      state.updatedAt = Date.now();
      if (changed && Date.now() > suppressOutgoingUntil) {
        emitToHost(value ? 'pause' : 'play');
      }
    } else if (name === 'time-pos' && typeof value === 'number' && isFinite(value)) {
      const prev = state.time;
      const now = Date.now();
      const elapsed = (now - state.updatedAt) / 1000;
      state.time = value;
      state.source = 'mpv';
      state.updatedAt = now;

      // Detect manual seek (jump larger than expected playback progression)
      const expected = state.paused ? prev : prev + Math.max(0, elapsed);
      const jump = Math.abs(value - expected);
      if (jump > 2.2 && now > suppressOutgoingUntil && prev > 0) {
        emitToHost('seek', { from: prev, to: value });
      }
    } else if (name === 'duration' && typeof value === 'number' && isFinite(value)) {
      state.duration = value;
    } else if (name === 'paused-for-cache' && typeof value === 'boolean') {
      state.buffering = value;
    }
  }

  function inspectMessage(raw, direction) {
    const msg = tryParse(raw);
    if (!msg) return;

    // Learn outgoing envelope from Stremio's own MPV calls
    if (direction === 'out') {
      if (Array.isArray(msg) && typeof msg[0] === 'string' && msg[0].startsWith('mpv-')) {
        transportFormat = typeof raw === 'string' ? 'array-str' : 'array';
      } else if (msg && typeof msg === 'object') {
        if (Array.isArray(msg.args) && typeof msg.args[0] === 'string' && msg.args[0].startsWith('mpv-')) {
          transportFormat = typeof raw === 'string' ? 'qt-str' : 'qt';
          transportMeta = { object: msg.object || 'transport', type: msg.type || 6 };
        } else if (msg.event && typeof msg.event === 'string' && msg.event.startsWith('mpv-')) {
          transportFormat = typeof raw === 'string' ? 'event-str' : 'event';
        } else if (msg.method && typeof msg.method === 'string' && msg.method.startsWith('mpv-')) {
          transportFormat = typeof raw === 'string' ? 'method-str' : 'method';
        }
      }
      return;
    }

    // Parse incoming MPV property changes from native shell
    // Pattern 1: { args: ['mpv-prop-change', { name, data }] } or ['mpv-prop-change', { name, data }]
    if (Array.isArray(msg)) {
      if (msg[0] === 'mpv-prop-change' && msg[1]) {
        handleMpvProp(msg[1].name, msg[1].data !== undefined ? msg[1].data : msg[1].value);
      } else if (msg[0] === 'event' && Array.isArray(msg[1]) && msg[1][0] === 'mpv-prop-change') {
        const p = msg[1][1];
        if (p) handleMpvProp(p.name, p.data !== undefined ? p.data : p.value);
      }
    } else if (msg && typeof msg === 'object') {
      if (msg.event === 'mpv-prop-change' && msg.args) {
        const p = Array.isArray(msg.args) ? msg.args[0] : msg.args;
        if (p) handleMpvProp(p.name, p.data !== undefined ? p.data : p.value);
      } else if (Array.isArray(msg.args)) {
        const a0 = msg.args[0];
        const a1 = msg.args[1];
        if (a0 === 'mpv-prop-change' && a1) {
          handleMpvProp(a1.name, a1.data !== undefined ? a1.data : a1.value);
        } else if (typeof a0 === 'string' && a1 && a1.name) {
          handleMpvProp(a1.name, a1.data !== undefined ? a1.data : a1.value);
        }
      } else if (msg.name && (msg.data !== undefined || msg.value !== undefined)) {
        handleMpvProp(msg.name, msg.data !== undefined ? msg.data : msg.value);
      }
    }
  }

  // Hook window.chrome.webview
  if (window.chrome && window.chrome.webview) {
    try {
      const wv = window.chrome.webview;
      if (typeof wv.postMessage === 'function') {
        originalPostMessage = wv.postMessage.bind(wv);
        wv.postMessage = function(message) {
          inspectMessage(message, 'out');
          return originalPostMessage(message);
        };
      }
      if (typeof wv.addEventListener === 'function') {
        wv.addEventListener('message', (ev) => {
          inspectMessage(ev.data, 'in');
        });
      }
    } catch (_) {}
  }

  function sendMpv(cmdName, payload) {
    if (!originalPostMessage) return false;
    try {
      const fmt = transportFormat || 'qt-str';
      let msg;
      if (fmt === 'array') msg = [cmdName, payload];
      else if (fmt === 'array-str') msg = JSON.stringify([cmdName, payload]);
      else if (fmt === 'event') msg = { event: cmdName, args: [payload] };
      else if (fmt === 'event-str') msg = JSON.stringify({ event: cmdName, args: [payload] });
      else if (fmt === 'method') msg = { method: cmdName, params: payload };
      else if (fmt === 'method-str') msg = JSON.stringify({ method: cmdName, params: payload });
      else if (fmt === 'qt') msg = { id: Date.now(), type: transportMeta.type, object: transportMeta.object, args: [cmdName, payload] };
      else msg = JSON.stringify({ id: Date.now(), type: transportMeta.type, object: transportMeta.object, args: [cmdName, payload] });

      originalPostMessage(msg);
      return true;
    } catch (_) {
      return false;
    }
  }

  // Fallback: monitor HTML5 <video> elements if present
  function getActiveVideo() {
    const vids = document.querySelectorAll('video');
    for (const v of vids) {
      if (v.readyState > 0 || v.src || v.currentSrc) return v;
    }
    return vids[0] || null;
  }

  function bindVideoEvents() {
    const v = getActiveVideo();
    if (!v || v.__tekSyncBound) return;
    v.__tekSyncBound = true;
    v.addEventListener('play', () => {
      state.paused = false;
      state.time = v.currentTime || 0;
      state.duration = v.duration || 0;
      state.source = 'html5';
      state.updatedAt = Date.now();
      if (Date.now() > suppressOutgoingUntil) emitToHost('play');
    });
    v.addEventListener('pause', () => {
      state.paused = true;
      state.time = v.currentTime || 0;
      state.duration = v.duration || 0;
      state.source = 'html5';
      state.updatedAt = Date.now();
      if (Date.now() > suppressOutgoingUntil) emitToHost('pause');
    });
    v.addEventListener('seeked', () => {
      state.time = v.currentTime || 0;
      state.source = 'html5';
      state.updatedAt = Date.now();
      if (Date.now() > suppressOutgoingUntil) emitToHost('seek', { to: state.time });
    });
  }

  // Scrape DOM fallback for title & player state when MPV prop hasn't fired yet
  function scrapeDom() {
    bindVideoEvents();
    const v = getActiveVideo();
    if (v && state.source !== 'mpv') {
      state.paused = v.paused;
      if (isFinite(v.currentTime)) state.time = v.currentTime;
      if (isFinite(v.duration)) state.duration = v.duration;
      state.source = 'html5';
      state.updatedAt = Date.now();
    }

    // Grab title from Stremio's player header if visible
    const titleEl = document.querySelector('[class*="title-bar"] [class*="title"], [class*="player-container"] h1, [class*="title-label"]');
    if (titleEl && titleEl.textContent) {
      state.title = titleEl.textContent.trim();
    }

    // Check URL hash changes (navigation to/from player or next episode)
    const curHash = location.hash || '';
    if (curHash !== lastHash) {
      lastHash = curHash;
      state.hash = curHash;
      if (!curHash.startsWith('#/player/')) {
        state.paused = true;
        state.time = 0;
        state.duration = 0;
      }
      emitToHost('hashchange');
    }

    // Periodic heartbeat (every 1.5s) while in player
    const now = Date.now();
    if (curHash.startsWith('#/player/') && now - lastEmitAt > 1500) {
      lastEmitAt = now;
      if (lastEmittedPaused !== state.paused || Math.abs(lastEmittedTime - state.time) > 0.5) {
        lastEmittedPaused = state.paused;
        lastEmittedTime = state.time;
        emitToHost('heartbeat');
      }
    }
  }

  setInterval(scrapeDom, 500);
  window.addEventListener('hashchange', scrapeDom);

  window.__TEK_SYNC__ = {
    version: 2,
    getState() {
      scrapeDom();
      return { ...state, hash: location.hash || '', transportFormat };
    },
    setPaused(shouldPause) {
      suppressOutgoingUntil = Date.now() + 1800;
      state.paused = !!shouldPause;
      state.updatedAt = Date.now();

      const v = getActiveVideo();
      if (v && state.source === 'html5') {
        if (shouldPause) v.pause();
        else v.play().catch(() => {});
        return { ok: true, via: 'html5' };
      }

      if (sendMpv('mpv-set-prop', ['pause', !!shouldPause])) {
        return { ok: true, via: 'mpv' };
      }

      // DOM fallback: click play/pause button if state differs
      const btn = document.querySelector('[class*="play-pause-button"], button[title*="Play"], button[title*="Pause"]');
      if (btn) {
        btn.click();
        return { ok: true, via: 'dom' };
      }
      return { ok: false, via: 'none' };
    },
    seek(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      suppressOutgoingUntil = Date.now() + 2000;
      state.time = target;
      state.updatedAt = Date.now();

      const v = getActiveVideo();
      if (v && state.source === 'html5') {
        v.currentTime = target;
        return { ok: true, via: 'html5' };
      }

      if (sendMpv('mpv-set-prop', ['time-pos', target])) {
        return { ok: true, via: 'mpv' };
      }
      if (sendMpv('mpv-command', ['seek', target, 'absolute'])) {
        return { ok: true, via: 'mpv-cmd' };
      }
      return { ok: false, via: 'none' };
    },
    openHash(targetHash) {
      if (!targetHash || typeof targetHash !== 'string') return { ok: false };
      suppressOutgoingUntil = Date.now() + 4000;
      const normalized = targetHash.startsWith('#') ? targetHash : '#' + targetHash;
      location.hash = normalized;
      lastHash = normalized;
      state.hash = normalized;
      return { ok: true };
    }
  };

  emitToHost('ready');
  return 'INSTALLED';
})();
`;

/**
 * Decodes Stremio's #/player/<stream>/<streamTransportUrl>/<metaTransportUrl>/<type>/<id>/<videoId>
 */
function parseStremioPlayerHash(hash) {
  if (!hash || !hash.startsWith('#/player/')) return null;

  const parts = hash.slice('#/player/'.length).split('/');
  const decodePart = (p) => {
    if (!p) return null;
    try {
      return decodeURIComponent(p);
    } catch (_) {
      return p;
    }
  };

  const streamRaw = decodePart(parts[0]);
  const streamTransportUrl = decodePart(parts[1]);
  const metaTransportUrl = decodePart(parts[2]);
  const type = decodePart(parts[3]) || 'movie';
  const id = decodePart(parts[4]) || '';
  const videoId = decodePart(parts[5]) || id;

  let stream = null;
  if (streamRaw) {
    try {
      const b64 = streamRaw.replace(/-/g, '+').replace(/_/g, '/');
      const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
      stream = JSON.parse(jsonStr);
    } catch (_) {
      try {
        stream = JSON.parse(streamRaw);
      } catch (__) {}
    }
  }

  let season = null;
  let episode = null;
  if (videoId && videoId.includes(':')) {
    const segs = videoId.split(':');
    if (segs.length >= 3) {
      season = parseInt(segs[segs.length - 2], 10);
      episode = parseInt(segs[segs.length - 1], 10);
    }
  }

  let magnetLink = null;
  if (stream && stream.infoHash) {
    const trackers = Array.isArray(stream.sources)
      ? stream.sources
          .filter((s) => typeof s === 'string' && s.startsWith('tracker:'))
          .map((s) => `&tr=${encodeURIComponent(s.slice('tracker:'.length))}`)
          .join('')
      : '';
    magnetLink = `magnet:?xt=urn:btih:${stream.infoHash}${trackers}`;
  }

  return {
    hash,
    type,
    id,
    videoId,
    season: Number.isFinite(season) ? season : null,
    episode: Number.isFinite(episode) ? episode : null,
    streamTransportUrl,
    metaTransportUrl,
    stream,
    infoHash: stream?.infoHash || null,
    fileIdx: stream?.fileIdx ?? null,
    streamName: stream?.name || stream?.title || null,
    magnetLink
  };
}

function fetchJson(url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    try {
      const lib = url.startsWith('https') ? https : http;
      const req = lib.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (_) {
            resolve(null);
          }
        });
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

class StremioBridge extends EventEmitter {
  constructor(cdpPorts = [19222, 9222]) {
    super();
    this.cdpPorts = Array.isArray(cdpPorts) ? cdpPorts : [cdpPorts];
    this.activePort = null;
    this.ws = null;
    this.connected = false;
    this.msgId = 1;
    this.pending = new Map();
    this.reconnectTimer = null;
    this.pollTimer = null;
    this.metaCache = new Map();
    this.currentMedia = null;
    this.pendingJoinSync = null;
  }

  start() {
    this.connect();
    if (!this.reconnectTimer) {
      this.reconnectTimer = setInterval(() => {
        if (!this.connected) this.connect();
      }, 3000);
    }
  }

  stop() {
    if (this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
    this.connected = false;
  }

  async connect() {
    if (this.connected || this.ws) return;

    let target = null;
    let foundPort = null;

    for (const port of this.cdpPorts) {
      const targets = await fetchJson(`http://127.0.0.1:${port}/json`, 1500);
      if (!Array.isArray(targets) || targets.length === 0) continue;

      // Strictly match Stremio pages only — never hijack WhatsApp/Teams/other WebView2 apps!
      const stremioTarget = targets.find((t) => {
        if (t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
        const u = (t.url || '').toLowerCase();
        const title = (t.title || '').toLowerCase();
        return u.includes('stremio') || title.includes('stremio') || u.includes('127.0.0.1:11470');
      });

      if (stremioTarget) {
        target = stremioTarget;
        foundPort = port;
        break;
      }
    }

    if (!target || !target.webSocketDebuggerUrl) return;
    this.activePort = foundPort;

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    this.ws = ws;

    ws.on('open', async () => {
      this.connected = true;
      this.emit('status', { connected: true, targetUrl: target.url });
      try {
        await this.sendCdp('Runtime.enable');
        await this.sendCdp('Page.enable');
        await this.sendCdp('Runtime.evaluate', {
          expression: INJECTED_SCRIPT,
          returnByValue: true
        });
        await this.refreshState();
      } catch (_) {}

      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => this.refreshState(), 2500);
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          resolve(msg);
          return;
        }

        if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.args?.length) {
          const first = msg.params.args[0]?.value;
          if (typeof first === 'string' && first.startsWith('__TEK_SYNC_MSG__')) {
            const payload = JSON.parse(first.slice('__TEK_SYNC_MSG__'.length));
            this.handleInjectedEvent(payload);
          }
        }
      } catch (_) {}
    });

    ws.on('close', () => {
      this.connected = false;
      this.ws = null;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      for (const { resolve } of this.pending.values()) resolve(null);
      this.pending.clear();
      this.emit('status', { connected: false });
    });

    ws.on('error', () => {
      // handled by close
    });
  }

  sendCdp(method, params = {}) {
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return resolve(null);
      }
      const id = this.msgId++;
      this.pending.set(id, { resolve });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve(null);
        }
      }, 4000);
    });
  }

  async evaluate(expression) {
    const res = await this.sendCdp('Runtime.evaluate', {
      expression,
      returnByValue: true
    });
    return res?.result?.result?.value;
  }

  async refreshState() {
    if (!this.connected) return null;
    // Re-inject if page reloaded
    const exists = await this.evaluate('Boolean(window.__TEK_SYNC__ && window.__TEK_SYNC__.version === 2)');
    if (!exists) {
      await this.evaluate(INJECTED_SCRIPT);
    }
    const st = await this.evaluate('window.__TEK_SYNC__ ? window.__TEK_SYNC__.getState() : null');
    if (st) {
      await this.processStateUpdate('poll', st);
    }
    return st;
  }

  async handleInjectedEvent(payload) {
    if (!payload || !payload.state) return;
    await this.processStateUpdate(payload.eventType, payload.state);
  }

  async resolveMetadata(parsed) {
    if (!parsed || !parsed.id) return null;
    const cacheKey = `${parsed.type}:${parsed.id}`;
    if (this.metaCache.has(cacheKey)) {
      return this.metaCache.get(cacheKey);
    }

    const urls = [];
    // Prefer the exact metaTransportUrl from Stremio (supports Kitsu/Anime/TMDB/custom addons!)
    if (parsed.metaTransportUrl && /^https?:\/\//i.test(parsed.metaTransportUrl)) {
      const base = parsed.metaTransportUrl.replace(/\/manifest\.json\/?$/i, '');
      urls.push(`${base}/meta/${encodeURIComponent(parsed.type)}/${encodeURIComponent(parsed.id)}.json`);
    }
    urls.push(`https://v3-cinemeta.strem.io/meta/${encodeURIComponent(parsed.type)}/${encodeURIComponent(parsed.id)}.json`);

    for (const url of urls) {
      const data = await fetchJson(url, 5000);
      if (data && data.meta) {
        this.metaCache.set(cacheKey, data.meta);
        return data.meta;
      }
    }
    return null;
  }

  async processStateUpdate(eventType, rawState) {
    const parsed = parseStremioPlayerHash(rawState.hash);
    let media = null;

    if (parsed) {
      const meta = await this.resolveMetadata(parsed);
      let episodeTitle = '';
      let thumbnail = meta?.background || meta?.poster || '';
      const poster = meta?.poster || meta?.background || '';

      if (meta && Array.isArray(meta.videos) && parsed.videoId) {
        const ep = meta.videos.find(
          (v) =>
            v.id === parsed.videoId ||
            (parsed.season != null && parsed.episode != null && v.season === parsed.season && v.episode === parsed.episode)
        );
        if (ep) {
          episodeTitle = ep.title || ep.name || '';
          if (ep.thumbnail) thumbnail = ep.thumbnail;
        }
      }

      const epLabel =
        parsed.season != null && parsed.episode != null
          ? `T${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`
          : '';

      media = {
        hash: parsed.hash,
        type: parsed.type,
        id: parsed.id,
        videoId: parsed.videoId,
        season: parsed.season,
        episode: parsed.episode,
        epLabel,
        title: meta?.name || rawState.title || parsed.streamName || 'Assistindo no Stremio',
        episodeTitle,
        poster,
        thumbnail: thumbnail || poster,
        infoHash: parsed.infoHash,
        magnetLink: parsed.magnetLink,
        streamName: parsed.streamName,
        paused: Boolean(rawState.paused),
        time: Number(rawState.time) || 0,
        duration: Number(rawState.duration) || 0,
        buffering: Boolean(rawState.buffering),
        updatedAt: Date.now()
      };

      // If we just clicked to join a friend's episode, apply initial seek/pause once playback is ready
      if (this.pendingJoinSync && this.pendingJoinSync.hash === parsed.hash) {
        if (media.duration > 0 || media.time > 0.2) {
          const target = this.pendingJoinSync;
          this.pendingJoinSync = null;
          setTimeout(async () => {
            if (target.time > 1) await this.seek(target.time);
            await this.setPaused(target.paused);
          }, 600);
        }
      }
    }

    this.currentMedia = media;
    this.emit('state', { eventType, media });
  }

  async setPaused(paused) {
    if (!this.connected) return { ok: false };
    return await this.evaluate(`window.__TEK_SYNC__ ? window.__TEK_SYNC__.setPaused(${Boolean(paused)}) : { ok: false }`);
  }

  async seek(seconds) {
    if (!this.connected) return { ok: false };
    const t = Math.max(0, Number(seconds) || 0);
    return await this.evaluate(`window.__TEK_SYNC__ ? window.__TEK_SYNC__.seek(${t}) : { ok: false }`);
  }

  async openMedia(hash, seekTo = 0, paused = false) {
    if (!this.connected || !hash) return { ok: false };
    this.pendingJoinSync = { hash, time: Number(seekTo) || 0, paused: Boolean(paused) };
    setTimeout(() => {
      if (this.pendingJoinSync && this.pendingJoinSync.hash === hash) {
        this.pendingJoinSync = null;
      }
    }, 25000);

    const safeHash = JSON.stringify(hash);
    return await this.evaluate(`window.__TEK_SYNC__ ? window.__TEK_SYNC__.openHash(${safeHash}) : { ok: false }`);
  }

  async searchInStremio(query) {
    if (!this.connected || !query) return { ok: false };
    const targetHash = `#/search?search=${encodeURIComponent(String(query).trim())}`;
    const safeHash = JSON.stringify(targetHash);
    return await this.evaluate(`window.__TEK_SYNC__ ? window.__TEK_SYNC__.openHash(${safeHash}) : { ok: false }`);
  }
}

module.exports = { StremioBridge, parseStremioPlayerHash };
