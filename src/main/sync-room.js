const { EventEmitter } = require('events');
const crypto = require('crypto');
const WebSocket = require('ws');

const DEFAULT_PORT = 47890;

class SyncRoom extends EventEmitter {
  constructor() {
    super();
    this.mode = 'idle'; // 'idle' | 'host' | 'client'
    this.port = DEFAULT_PORT;
    this.hostIp = '';
    this.selfId = crypto.randomBytes(6).toString('hex');
    this.selfName = '';
    this.selfMedia = null;

    // Host-side state
    this.wss = null;
    this.clients = new Map(); // id -> { ws, id, name, isHost, media }

    // Client-side state
    this.ws = null;
    this.reconnectTimer = null;
    this.shouldReconnect = false;

    // Shared room view (used by both host & client)
    this.members = []; // [{ id, name, isHost, media }]
    this.activity = []; // [{ id, text, ts }]
  }

  getSnapshot() {
    return {
      mode: this.mode,
      port: this.port,
      hostIp: this.hostIp,
      selfId: this.selfId,
      selfName: this.selfName,
      connected: this.mode === 'host' ? Boolean(this.wss) : Boolean(this.ws && this.ws.readyState === WebSocket.OPEN),
      members: this.members,
      activity: this.activity.slice(-25)
    };
  }

  addActivity(text) {
    this.activity.push({
      id: crypto.randomBytes(4).toString('hex'),
      text,
      ts: Date.now()
    });
    if (this.activity.length > 40) {
      this.activity = this.activity.slice(-40);
    }
  }

  emitRoomUpdate() {
    this.emit('room-update', this.getSnapshot());
  }

  // -------------------- HOST MODE --------------------

  startHost({ name, port = DEFAULT_PORT }) {
    this.leave();
    this.mode = 'host';
    this.port = Number(port) || DEFAULT_PORT;
    this.selfName = (name || 'Host').trim();

    return new Promise((resolve, reject) => {
      const wss = new WebSocket.Server({ host: '0.0.0.0', port: this.port });

      wss.on('listening', () => {
        this.wss = wss;
        this.addActivity(`Sala criada por ${this.selfName} (porta ${this.port})`);
        this.rebuildHostMembers();
        this.emitRoomUpdate();
        resolve({ ok: true, snapshot: this.getSnapshot() });
      });

      wss.on('error', (err) => {
        this.mode = 'idle';
        this.wss = null;
        this.emitRoomUpdate();
        reject(err);
      });

      wss.on('connection', (ws) => {
        let clientId = null;

        ws.on('message', (raw) => {
          let msg;
          try {
            msg = JSON.parse(raw.toString());
          } catch (_) {
            return;
          }

          if (msg.type === 'hello') {
            clientId = msg.id || crypto.randomBytes(6).toString('hex');
            const clientName = String(msg.name || 'Convidado').trim().slice(0, 32);
            this.clients.set(clientId, {
              ws,
              id: clientId,
              name: clientName,
              isHost: false,
              media: msg.media || null
            });

            this.addActivity(`${clientName} entrou na sala`);
            this.rebuildHostMembers();
            this.broadcastRoomState();
            this.emitRoomUpdate();
            return;
          }

          if (!clientId || !this.clients.has(clientId)) return;
          const sender = this.clients.get(clientId);

          if (msg.type === 'media-update') {
            sender.media = msg.media || null;
            this.rebuildHostMembers();
            this.broadcastRoomState();
            this.emitRoomUpdate();
          } else if (msg.type === 'control') {
            // Forward playback command from this peer to host AND all other peers
            const payload = {
              type: 'control',
              action: msg.action, // 'play' | 'pause' | 'seek'
              time: msg.time,
              paused: msg.paused,
              hash: msg.hash,
              fromId: sender.id,
              fromName: sender.name,
              sentAt: Date.now()
            };
            this.logControlActivity(sender.name, payload);
            this.broadcastExcept(sender.id, payload);
            this.emit('remote-control', payload);
            this.emitRoomUpdate();
          }
        });

        ws.on('close', () => {
          if (clientId && this.clients.has(clientId)) {
            const left = this.clients.get(clientId);
            this.clients.delete(clientId);
            this.addActivity(`${left.name} saiu da sala`);
            this.rebuildHostMembers();
            this.broadcastRoomState();
            this.emitRoomUpdate();
          }
        });
      });
    });
  }

  rebuildHostMembers() {
    const list = [
      {
        id: this.selfId,
        name: this.selfName,
        isHost: true,
        media: this.selfMedia
      }
    ];
    for (const c of this.clients.values()) {
      list.push({
        id: c.id,
        name: c.name,
        isHost: false,
        media: c.media
      });
    }
    this.members = list;
  }

  broadcastRoomState() {
    const packet = JSON.stringify({
      type: 'room-state',
      members: this.members,
      activity: this.activity.slice(-25)
    });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(packet);
      }
    }
  }

  broadcastExcept(exceptId, obj) {
    const packet = JSON.stringify(obj);
    for (const c of this.clients.values()) {
      if (c.id !== exceptId && c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(packet);
      }
    }
  }

  // -------------------- CLIENT MODE --------------------

  joinRoom({ name, hostIp, port = DEFAULT_PORT }) {
    this.leave();
    this.mode = 'client';
    this.selfName = (name || 'Convidado').trim();
    this.hostIp = String(hostIp || '').trim();
    this.port = Number(port) || DEFAULT_PORT;
    this.shouldReconnect = true;

    return this.connectClient();
  }

  connectClient() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanIp = this.hostIp.replace(/^ws:\/\//i, '').replace(/\/.*$/, '');
      const url = cleanIp.includes(':') ? `ws://${cleanIp}` : `ws://${cleanIp}:${this.port}`;

      let ws;
      try {
        ws = new WebSocket(url, { handshakeTimeout: 6000 });
      } catch (err) {
        this.mode = 'idle';
        this.shouldReconnect = false;
        this.emitRoomUpdate();
        return reject(err);
      }

      this.ws = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'hello',
            id: this.selfId,
            name: this.selfName,
            media: this.selfMedia
          })
        );
        this.emitRoomUpdate();
        if (!settled) {
          settled = true;
          resolve({ ok: true, snapshot: this.getSnapshot() });
        }
      });

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch (_) {
          return;
        }

        if (msg.type === 'room-state') {
          this.members = Array.isArray(msg.members) ? msg.members : [];
          if (Array.isArray(msg.activity)) {
            this.activity = msg.activity;
          }
          this.emitRoomUpdate();
        } else if (msg.type === 'control') {
          if (msg.fromId === this.selfId) return;
          this.logControlActivity(msg.fromName || 'Amigo', msg);
          this.emit('remote-control', msg);
          this.emitRoomUpdate();
        }
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          this.shouldReconnect = false;
          this.mode = 'idle';
          this.ws = null;
          this.emitRoomUpdate();
          reject(err);
        }
      });

      ws.on('close', () => {
        this.ws = null;
        this.emitRoomUpdate();
        if (this.shouldReconnect && this.mode === 'client') {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (this.shouldReconnect && this.mode === 'client') {
              this.connectClient().catch(() => {});
            }
          }, 3000);
        }
      });
    });
  }

  // -------------------- SHARED ACTIONS --------------------

  updateSelfMedia(media) {
    this.selfMedia = media;
    if (this.mode === 'host') {
      this.rebuildHostMembers();
      this.broadcastRoomState();
      this.emitRoomUpdate();
    } else if (this.mode === 'client' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'media-update', media }));
    }
  }

  sendControl({ action, time, paused, hash }) {
    const payload = {
      type: 'control',
      action,
      time,
      paused,
      hash,
      fromId: this.selfId,
      fromName: this.selfName,
      sentAt: Date.now()
    };

    if (this.mode === 'host') {
      this.logControlActivity(this.selfName, payload);
      this.broadcastExcept(this.selfId, payload);
      this.emitRoomUpdate();
    } else if (this.mode === 'client' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.logControlActivity(this.selfName, payload);
      this.ws.send(JSON.stringify(payload));
      this.emitRoomUpdate();
    }
  }

  logControlActivity(who, payload) {
    const fmt = (sec) => {
      if (!Number.isFinite(sec)) return '0:00';
      const s = Math.max(0, Math.floor(sec));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
        : `${m}:${String(r).padStart(2, '0')}`;
    };

    if (payload.action === 'pause') {
      this.addActivity(`${who} pausou em ${fmt(payload.time)}`);
    } else if (payload.action === 'play') {
      this.addActivity(`${who} deu play em ${fmt(payload.time)}`);
    } else if (payload.action === 'seek') {
      this.addActivity(`${who} pulou para ${fmt(payload.time)}`);
    }
  }

  leave() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.wss) {
      for (const c of this.clients.values()) {
        try { c.ws.close(); } catch (_) {}
      }
      this.clients.clear();
      try { this.wss.close(); } catch (_) {}
      this.wss = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
    this.mode = 'idle';
    this.members = [];
    this.activity = [];
    this.emitRoomUpdate();
  }
}

module.exports = { SyncRoom, DEFAULT_PORT };
