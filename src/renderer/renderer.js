const $ = (id) => document.getElementById(id);

let appState = {
  version: '1.0.0',
  config: {},
  network: { radminIp: null, preferredIp: '127.0.0.1' },
  room: { mode: 'idle', members: [], activity: [] },
  stremio: { running: false, cdpConnected: false, webViewFlagChanged: false }
};

let toastTimer = null;
let activeNav = 'room'; // 'room' | 'calendar'

let calendarState = {
  loaded: false,
  loading: false,
  scope: 'all', // 'all' | 'personal'
  selectedDay: 'all', // 'all' | 'YYYY-MM-DD'
  items: [],
  profile: null, // { user, statusByMediaId, trackedCount }
  editingProfile: false
};

function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}

function formatClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderStremioStatus() {
  const pill = $('stremioStatusPill');
  const text = $('stremioStatusText');
  const notice = $('restartNotice');

  pill.classList.remove('ok', 'warn');
  if (appState.stremio.cdpConnected) {
    pill.classList.add('ok');
    text.textContent = 'Stremio conectado';
    notice.classList.add('hidden');
  } else if (appState.stremio.running) {
    pill.classList.add('warn');
    text.textContent = 'Stremio aberto (reinicie 1x p/ sync)';
    notice.classList.remove('hidden');
  } else {
    text.textContent = 'Aguardando Stremio...';
    notice.classList.toggle('hidden', !appState.stremio.webViewFlagChanged);
  }
}

function renderNetwork() {
  const ip = appState.network.radminIp || appState.network.preferredIp || 'Sem Radmin';
  $('myRadminIp').textContent = ip;
  $('hostIpPreview').textContent = appState.network.radminIp
    ? appState.network.radminIp
    : `${ip} (Radmin não detectado)`;
}

function renderRoom() {
  const room = appState.room;
  const inRoom = room.mode === 'host' || room.mode === 'client';

  if (activeNav === 'calendar') {
    $('setupView').classList.add('hidden');
    $('roomView').classList.add('hidden');
    $('calendarView').classList.remove('hidden');
    return;
  }

  $('calendarView').classList.add('hidden');
  $('setupView').classList.toggle('hidden', inRoom);
  $('roomView').classList.toggle('hidden', !inRoom);

  if (!inRoom) return;

  $('roomRoleBadge').textContent = room.mode === 'host' ? 'HOST' : 'CONVIDADO';
  const connEl = $('roomConnStatus');
  if (room.connected) {
    connEl.textContent = 'Conectado';
    connEl.classList.remove('offline');
  } else {
    connEl.textContent = 'Reconectando...';
    connEl.classList.add('offline');
  }

  const displayIp = room.mode === 'host'
    ? (appState.network.radminIp || appState.network.preferredIp)
    : room.hostIp;
  $('roomIpLine').textContent = `IP da Sala: ${displayIp}`;
  $('roomIpLine').dataset.ip = displayIp;

  // Render watching cards
  const members = Array.isArray(room.members) ? room.members : [];
  const watchingMembers = members.filter((m) => m.media && m.media.hash);
  const watchingEl = $('watchingContainer');

  const selfMember = members.find((m) => m.id === room.selfId);
  const selfWatching = Boolean(selfMember && selfMember.media && selfMember.media.hash);
  $('syncControlsBar').classList.toggle('hidden', !selfWatching);

  if (selfWatching) {
    $('btnPlayPause').textContent = selfMember.media.paused ? '▶ Play' : '⏸ Pause';
  }

  if (watchingMembers.length === 0) {
    watchingEl.innerHTML = `
      <div class="empty-state">
        Ninguém está assistindo nada ainda.<br/>
        Dê play em um filme ou episódio no Stremio para aparecer aqui!
      </div>
    `;
  } else {
    watchingEl.innerHTML = watchingMembers
      .map((member) => {
        const m = member.media;
        const isSelf = member.id === room.selfId;
        const elapsed = !m.paused && m.updatedAt ? Math.max(0, (Date.now() - m.updatedAt) / 1000) : 0;
        const curTime = (Number(m.time) || 0) + elapsed;
        const dur = Number(m.duration) || 0;
        const pct = dur > 0 ? Math.min(100, Math.max(0, (curTime / dur) * 100)) : 0;
        const subtitleParts = [m.epLabel, m.episodeTitle].filter(Boolean).join(' • ');
        const imgUrl = m.thumbnail || m.poster || '';

        return `
          <div class="watch-card ${isSelf ? '' : 'clickable'}" data-member-id="${escapeHtml(member.id)}">
            <div class="watch-thumb-wrap">
              ${
                imgUrl
                  ? `<img class="watch-thumb" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(m.title)}" />`
                  : `<div class="watch-thumb-placeholder">🎬</div>`
              }
              <div class="watch-overlay">
                <div class="watch-top-badges">
                  <span class="watcher-pill">${member.isHost ? '👑 ' : ''}${escapeHtml(member.name)}${isSelf ? ' (você)' : ''}</span>
                  <span class="state-pill ${m.paused ? 'paused' : ''}">${m.paused ? '⏸ Pausado' : '▶ Assistindo'}</span>
                </div>
                ${
                  isSelf
                    ? ''
                    : `<div class="watch-join-cta">▶ Abrir mesmo episódio & magnet</div>`
                }
                <div class="watch-bottom-info">
                  <div class="watch-title">${escapeHtml(m.title)}</div>
                  <div class="watch-sub">
                    <span>${escapeHtml(subtitleParts || (m.type === 'series' ? 'Série' : 'Filme'))}</span>
                    <span>${formatTime(curTime)}${dur > 0 ? ' / ' + formatTime(dur) : ''}</span>
                  </div>
                </div>
              </div>
            </div>
            <div class="watch-progress-bar">
              <div class="watch-progress-fill" style="width: ${pct.toFixed(1)}%"></div>
            </div>
            <div class="watch-footer">
              <span>${m.infoHash ? '🧲 Magnet sincronizado' : '🔗 Stream sincronizado'}</span>
              ${
                isSelf
                  ? '<span>Transmitindo para a sala</span>'
                  : '<span class="watch-hint">Clique na imagem para entrar →</span>'
              }
            </div>
          </div>
        `;
      })
      .join('');

    watchingEl.querySelectorAll('.watch-card.clickable').forEach((card) => {
      card.addEventListener('click', async () => {
        const id = card.dataset.memberId;
        const res = await window.tekSync.joinMemberMedia(id);
        if (res.ok) {
          showToast('Abrindo episódio e magnet no Stremio...');
        } else {
          showToast(res.error || 'Não foi possível abrir no Stremio');
        }
      });
    });
  }

  // Members list
  $('memberCount').textContent = String(members.length);
  $('membersList').innerHTML = members
    .map((m) => {
      const isSelf = m.id === room.selfId;
      const statusText = m.media && m.media.title
        ? `${m.media.paused ? '⏸' : '▶'} ${m.media.title} ${m.media.epLabel || ''}`.trim()
        : 'No menu do Stremio';
      return `
        <div class="member-row">
          <div class="member-left">
            <span class="member-dot"></span>
            <span>${m.isHost ? '👑 ' : ''}${escapeHtml(m.name)}${isSelf ? ' (você)' : ''}</span>
          </div>
          <span class="member-status">${escapeHtml(statusText)}</span>
        </div>
      `;
    })
    .join('');

  // Activity feed
  const acts = Array.isArray(room.activity) ? [...room.activity].reverse() : [];
  $('activityFeed').innerHTML = acts.length
    ? acts
        .map(
          (a) => `
            <div class="activity-item">
              <span>${escapeHtml(a.text)}</span>
              <span class="activity-time">${formatClock(a.ts)}</span>
            </div>
          `
        )
        .join('')
    : '<div class="activity-item"><span>Sala pronta para sincronizar.</span></div>';
}

function showSetupError(msg) {
  const el = $('setupError');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

function getLocalDayKey(unixSec) {
  const d = new Date(unixSec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDayHeaderLabel(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((date - today) / 86400000);

  const weekday = date.toLocaleDateString('pt-BR', { weekday: 'long' });
  const shortDate = `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
  if (diffDays === 0) return `Hoje • ${weekday}, ${shortDate}`;
  if (diffDays === 1) return `Amanhã • ${weekday}, ${shortDate}`;
  return `${weekday}, ${shortDate}`;
}

function getDayPillLabel(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((date - today) / 86400000);
  if (diffDays === 0) return 'Hoje';
  if (diffDays === 1) return 'Amanhã';
  return date.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
}

function formatAiringCountdown(unixSec) {
  const diffSec = unixSec - Math.floor(Date.now() / 1000);
  const abs = Math.abs(diffSec);
  const days = Math.floor(abs / 86400);
  const hours = Math.floor((abs % 86400) / 3600);
  const mins = Math.floor((abs % 3600) / 60);

  let span = '';
  if (days > 0) span = `${days}d ${hours}h`;
  else if (hours > 0) span = `${hours}h ${mins}m`;
  else span = `${Math.max(1, mins)}m`;

  if (diffSec <= 0) {
    return { text: `✓ Lançou há ${span}`, aired: true };
  }
  return { text: `em ${span}`, aired: false };
}

function renderAniListProfileBox() {
  const hasUser = Boolean(calendarState.profile && calendarState.profile.user);
  const showDisplay = hasUser && !calendarState.editingProfile;

  $('anilistProfileDisplay').classList.toggle('hidden', !showDisplay);
  $('anilistProfileForm').classList.toggle('hidden', showDisplay);

  if (hasUser) {
    const u = calendarState.profile.user;
    $('anilistAvatar').src = u.avatar || '../../assets/icon.png';
    $('anilistUserName').textContent = u.name;
    $('anilistUserMeta').textContent = `${calendarState.profile.trackedCount || 0} animes na sua lista`;
    if (!$('inputAniList').value) {
      $('inputAniList').value = u.name;
    }
  }
}

function renderCalendar() {
  renderAniListProfileBox();

  const statusMap = calendarState.profile?.statusByMediaId || {};
  const allItems = calendarState.items || [];
  const personalItems = allItems.filter((item) => Boolean(statusMap[item.mediaId]));

  $('calCountAll').textContent = String(allItems.length);
  $('calCountPersonal').textContent = String(personalItems.length);

  $('calTabAll').classList.toggle('active', calendarState.scope === 'all');
  $('calTabPersonal').classList.toggle('active', calendarState.scope === 'personal');

  const scopedItems = calendarState.scope === 'personal' ? personalItems : allItems;

  const dayKeys = [...new Set(allItems.map((it) => getLocalDayKey(it.airingAt)))].sort();
  const pillsEl = $('calDayPills');
  pillsEl.innerHTML = [
    `<button class="day-pill ${calendarState.selectedDay === 'all' ? 'active' : ''}" data-day="all">Todos</button>`,
    ...dayKeys.map(
      (dk) =>
        `<button class="day-pill ${calendarState.selectedDay === dk ? 'active' : ''}" data-day="${dk}">${escapeHtml(getDayPillLabel(dk))}</button>`
    )
  ].join('');

  pillsEl.querySelectorAll('.day-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      calendarState.selectedDay = btn.dataset.day;
      renderCalendar();
    });
  });

  const listEl = $('calendarList');

  if (calendarState.loading && allItems.length === 0) {
    listEl.innerHTML = '<div class="empty-state">Carregando lançamentos do AniChart / AniList...</div>';
    return;
  }

  if (calendarState.scope === 'personal' && (!calendarState.profile || !calendarState.profile.user)) {
    listEl.innerHTML = `
      <div class="empty-state">
        Adicione seu usuário ou link do <strong>AniList</strong> acima (ex: <code>TONCHAN</code>) para ver seu calendário pessoal!
      </div>
    `;
    return;
  }

  const filtered =
    calendarState.selectedDay === 'all'
      ? scopedItems
      : scopedItems.filter((it) => getLocalDayKey(it.airingAt) === calendarState.selectedDay);

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        Nenhum episódio encontrado para este filtro.
      </div>
    `;
    return;
  }

  const groups = new Map();
  for (const item of filtered) {
    const dk = getLocalDayKey(item.airingAt);
    if (!groups.has(dk)) groups.set(dk, []);
    groups.get(dk).push(item);
  }

  const statusLabels = {
    CURRENT: { text: 'Assistindo', cls: '' },
    REPEATING: { text: 'Reassistindo', cls: '' },
    PLANNING: { text: 'Planejando', cls: 'planning' }
  };

  listEl.innerHTML = [...groups.entries()]
    .map(([dk, items]) => {
      const cards = items
        .map((it) => {
          const dt = new Date(it.airingAt * 1000);
          const timeStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          const cd = formatAiringCountdown(it.airingAt);
          const userStatus = statusMap[it.mediaId];
          const badge = userStatus && statusLabels[userStatus];

          return `
            <div class="cal-card" data-title="${escapeHtml(it.romajiTitle || it.title)}" data-url="${escapeHtml(it.siteUrl)}" title="Clique para buscar no Stremio">
              <img class="cal-cover" src="${escapeHtml(it.cover)}" alt="${escapeHtml(it.title)}" loading="lazy" />
              <div class="cal-info">
                <div class="cal-title">${escapeHtml(it.title)}</div>
                <div class="cal-badges">
                  <span class="cal-ep">Ep ${it.episode}${it.totalEpisodes ? '/' + it.totalEpisodes : ''}</span>
                  ${badge ? `<span class="cal-status-badge ${badge.cls}">${badge.text}</span>` : ''}
                </div>
                <div class="cal-time-row">
                  <span>🕒 ${timeStr}</span>
                  <span class="cal-countdown ${cd.aired ? 'aired' : ''}">${cd.text}</span>
                </div>
              </div>
              <button class="cal-ext-btn" data-url="${escapeHtml(it.siteUrl)}" title="Abrir no AniList">↗</button>
            </div>
          `;
        })
        .join('');

      return `
        <div class="cal-day-group">
          <div class="cal-day-header">${escapeHtml(getDayHeaderLabel(dk))}</div>
          ${cards}
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('.cal-card').forEach((card) => {
    card.addEventListener('click', async (e) => {
      if (e.target.closest('.cal-ext-btn')) return;
      const title = card.dataset.title;
      const url = card.dataset.url;
      if (appState.stremio.cdpConnected) {
        const res = await window.tekSync.searchInStremio(title);
        if (res.ok) {
          showToast(`Buscando "${title}" no Stremio...`);
          return;
        }
      }
      window.tekSync.openExternal(url);
    });
  });

  listEl.querySelectorAll('.cal-ext-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.tekSync.openExternal(btn.dataset.url);
    });
  });
}

async function loadCalendarData(forceRefresh = false) {
  calendarState.loading = true;
  renderCalendar();

  const [schedRes, profRes] = await Promise.all([
    window.tekSync.getAiringSchedule(forceRefresh),
    window.tekSync.getAniListProfile(forceRefresh)
  ]);

  calendarState.loading = false;
  calendarState.loaded = true;

  if (schedRes && schedRes.ok) {
    calendarState.items = schedRes.items || [];
  } else if (schedRes && schedRes.error) {
    showToast(schedRes.error);
  }

  if (profRes && profRes.ok) {
    calendarState.profile = profRes.user ? profRes : null;
  }

  renderCalendar();
}

function setActiveNav(nav) {
  activeNav = nav;
  $('navRoom').classList.toggle('active', nav === 'room');
  $('navCalendar').classList.toggle('active', nav === 'calendar');
  renderRoom();
  if (nav === 'calendar') {
    if (!calendarState.loaded) {
      loadCalendarData(false);
    } else {
      renderCalendar();
    }
  }
}

async function init() {
  const initial = await window.tekSync.getInitialData();
  appState = initial;

  $('versionBadge').textContent = `v${initial.version}`;
  $('inputName').value = initial.config.name || '';
  $('inputHostIp').value = initial.config.lastHostIp || '';
  $('inputAniList').value = initial.config.anilistProfile || '';
  $('chkOnlyStremio').checked = Boolean(initial.config.onlyWhenStremioOpen);
  $('chkAutoStart').checked = Boolean(initial.config.autoStart);
  $('btnPin').classList.toggle('active', Boolean(initial.config.alwaysOnTop));

  renderStremioStatus();
  renderNetwork();
  renderRoom();

  // Main Nav (Watch Together vs Calendar)
  $('navRoom').addEventListener('click', () => setActiveNav('room'));
  $('navCalendar').addEventListener('click', () => setActiveNav('calendar'));

  // Calendar scope tabs
  $('calTabAll').addEventListener('click', () => {
    calendarState.scope = 'all';
    renderCalendar();
  });
  $('calTabPersonal').addEventListener('click', () => {
    calendarState.scope = 'personal';
    renderCalendar();
  });

  // AniList profile controls
  $('btnSaveAniList').addEventListener('click', async () => {
    const val = $('inputAniList').value.trim();
    const errEl = $('anilistError');
    if (!val) {
      errEl.textContent = 'Digite seu usuário ou link do AniList.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    $('btnSaveAniList').disabled = true;
    $('btnSaveAniList').textContent = '...';
    const res = await window.tekSync.setAniListProfile(val);
    $('btnSaveAniList').disabled = false;
    $('btnSaveAniList').textContent = 'Salvar';

    if (!res.ok) {
      errEl.textContent = res.error || 'Perfil não encontrado.';
      errEl.classList.remove('hidden');
    } else {
      calendarState.profile = res;
      calendarState.editingProfile = false;
      calendarState.scope = 'personal';
      renderCalendar();
      showToast(`Perfil AniList conectado: ${res.user.name}`);
    }
  });

  $('btnEditAniList').addEventListener('click', () => {
    calendarState.editingProfile = true;
    renderAniListProfileBox();
    $('inputAniList').focus();
  });

  $('btnRefreshCalendar').addEventListener('click', async () => {
    showToast('Atualizando calendário e lista do AniList...');
    await loadCalendarData(true);
    showToast('Calendário atualizado!');
  });

  const openAniChart = () => window.tekSync.openExternal('https://anichart.net/airing');
  $('btnOpenAniChart').addEventListener('click', openAniChart);
  $('btnOpenAniChart2').addEventListener('click', openAniChart);

  // Setup Tabs (Join vs Host)
  document.querySelectorAll('.tab[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab[data-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      $('panelJoin').classList.toggle('hidden', tab !== 'join');
      $('panelHost').classList.toggle('hidden', tab !== 'host');
      showSetupError('');
    });
  });

  // Titlebar controls
  $('btnHide').addEventListener('click', () => window.tekSync.minimizeToTray());
  $('btnPin').addEventListener('click', async () => {
    const next = !$('btnPin').classList.contains('active');
    await window.tekSync.toggleAlwaysOnTop(next);
    $('btnPin').classList.toggle('active', next);
    showToast(next ? 'Janela fixada no topo' : 'Fixação removida');
  });
  $('btnCheckUpdate').addEventListener('click', async () => {
    showToast('Verificando atualizações no GitHub...');
    await window.tekSync.checkForUpdates();
  });
  $('btnInstallUpdate').addEventListener('click', () => window.tekSync.installUpdateNow());
  $('btnRestartStremio').addEventListener('click', async () => {
    $('btnRestartStremio').disabled = true;
    $('btnRestartStremio').textContent = 'Reiniciando...';
    const res = await window.tekSync.restartStremioWithSync();
    $('btnRestartStremio').disabled = false;
    $('btnRestartStremio').textContent = 'Reiniciar Stremio';
    if (res.ok) {
      showToast('Stremio reiniciado em modo Sync!');
    } else {
      showToast(res.error || 'Erro ao reiniciar Stremio');
    }
  });

  // Copy IP helpers
  const copyIp = async (ip) => {
    if (!ip) return;
    await window.tekSync.copyText(ip);
    showToast(`IP copiado: ${ip}`);
  };
  $('btnCopyMyIp').addEventListener('click', () => copyIp(appState.network.radminIp || appState.network.preferredIp));
  $('btnCopyHostPreview').addEventListener('click', () => copyIp(appState.network.radminIp || appState.network.preferredIp));
  $('roomIpLine').addEventListener('click', () => copyIp($('roomIpLine').dataset.ip));

  // Settings toggles
  $('chkOnlyStremio').addEventListener('change', (e) => {
    window.tekSync.saveConfig({ onlyWhenStremioOpen: e.target.checked });
  });
  $('chkAutoStart').addEventListener('change', (e) => {
    window.tekSync.saveConfig({ autoStart: e.target.checked });
  });

  // Join Room
  $('btnJoin').addEventListener('click', async () => {
    const name = $('inputName').value.trim();
    const hostIp = $('inputHostIp').value.trim();
    if (!name) return showSetupError('Digite seu nome antes de entrar.');
    if (!hostIp) return showSetupError('Digite o IP do Host (Radmin VPN).');
    showSetupError('');

    $('btnJoin').disabled = true;
    $('btnJoin').textContent = 'Conectando...';
    const res = await window.tekSync.joinRoom({ name, hostIp });
    $('btnJoin').disabled = false;
    $('btnJoin').textContent = 'Conectar na Sala';

    if (!res.ok) {
      showSetupError(`Não foi possível conectar em ${hostIp}: ${res.error || 'verifique o Radmin VPN e se o Host criou a sala.'}`);
    } else {
      showToast('Conectado na sala!');
    }
  });

  // Host Room
  $('btnHost').addEventListener('click', async () => {
    const name = $('inputName').value.trim();
    if (!name) return showSetupError('Digite seu nome antes de criar a sala.');
    showSetupError('');

    $('btnHost').disabled = true;
    $('btnHost').textContent = 'Criando...';
    const res = await window.tekSync.hostRoom({ name });
    $('btnHost').disabled = false;
    $('btnHost').textContent = 'Criar Sala';

    if (!res.ok) {
      showSetupError(`Erro ao criar sala: ${res.error}`);
    } else {
      showToast('Sala criada! Envie seu IP do Radmin.');
    }
  });

  // Leave Room
  $('btnLeave').addEventListener('click', async () => {
    await window.tekSync.leaveRoom();
    showToast('Você saiu da sala');
  });

  // Sync playback controls
  $('btnPlayPause').addEventListener('click', () => window.tekSync.controlPlayback({ action: 'toggle-play' }));
  $('btnRew').addEventListener('click', () => window.tekSync.controlPlayback({ action: 'seek-delta', delta: -15 }));
  $('btnFwd').addEventListener('click', () => window.tekSync.controlPlayback({ action: 'seek-delta', delta: 15 }));

  // Live IPC updates
  window.tekSync.onRoomUpdate((snapshot) => {
    appState.room = snapshot;
    renderRoom();
  });

  window.tekSync.onStremioStatus((status) => {
    appState.stremio = status;
    renderStremioStatus();
  });

  window.tekSync.onToast(({ text }) => {
    if (text) showToast(text);
  });

  window.tekSync.onUpdaterStatus((info) => {
    const banner = $('updateBanner');
    const txt = $('updateText');
    const btn = $('btnInstallUpdate');

    if (info.status === 'available') {
      banner.classList.remove('hidden');
      txt.textContent = `Nova versão v${info.version} encontrada! Baixando...`;
      btn.classList.add('hidden');
    } else if (info.status === 'downloading') {
      banner.classList.remove('hidden');
      txt.textContent = `Baixando atualização... ${info.percent}%`;
      btn.classList.add('hidden');
    } else if (info.status === 'downloaded') {
      banner.classList.remove('hidden');
      txt.textContent = `Versão v${info.version} pronta para instalar!`;
      btn.classList.remove('hidden');
    } else if (info.status === 'up-to-date') {
      showToast(`Você já está na última versão (v${info.currentVersion})`);
    } else if (info.status === 'dev-mode') {
      showToast('Auto-update funciona na versão instalada (.exe)');
    }
  });

  // Tick progress bar smoothly every second while in a room
  setInterval(() => {
    if (appState.room && appState.room.mode !== 'idle') {
      renderRoom();
    }
  }, 1000);
}

init();
