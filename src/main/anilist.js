const https = require('https');

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const SCHEDULE_CACHE_TTL = 10 * 60 * 1000; // 10 min
const USER_CACHE_TTL = 5 * 60 * 1000; // 5 min

let scheduleCache = { fetchedAt: 0, items: [] };
const userCache = new Map(); // lowercase username -> { fetchedAt, data }

/**
 * Extracts AniList username from either a raw username ("TONCHAN")
 * or a full URL ("https://anilist.co/user/TONCHAN/animelist").
 */
function parseAniListUsername(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const match = raw.match(/anilist\.co\/user\/([^/?#]+)/i);
  if (match && match[1]) {
    return decodeURIComponent(match[1]).trim();
  }
  return raw.replace(/^@/, '').replace(/\/+$/, '').trim();
}

function graphqlRequest(query, variables = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query, variables });
    const req = https.request(
      ANILIST_ENDPOINT,
      {
        method: 'POST',
        timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.errors && parsed.errors.length && !parsed.data) {
              return reject(new Error(parsed.errors[0].message || 'Erro na API do AniList'));
            }
            resolve(parsed);
          } catch (err) {
            reject(new Error('Resposta inválida do AniList'));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Tempo esgotado ao conectar no AniList'));
    });
    req.write(body);
    req.end();
  });
}

const AIRING_SCHEDULE_QUERY = `
query ($page: Int, $start: Int, $end: Int) {
  Page(page: $page, perPage: 50) {
    pageInfo {
      hasNextPage
    }
    airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
      id
      airingAt
      episode
      media {
        id
        siteUrl
        isAdult
        format
        episodes
        averageScore
        title {
          romaji
          english
          userPreferred
        }
        coverImage {
          large
          medium
          color
        }
      }
    }
  }
}
`;

const USER_LIST_QUERY = `
query ($userName: String) {
  User(name: $userName) {
    id
    name
    siteUrl
    avatar {
      medium
    }
  }
  MediaListCollection(userName: $userName, type: ANIME, status_in: [CURRENT, PLANNING, REPEATING]) {
    lists {
      name
      status
      entries {
        mediaId
        status
        progress
      }
    }
  }
}
`;

async function fetchAiringSchedule(forceRefresh = false) {
  const nowMs = Date.now();
  if (!forceRefresh && scheduleCache.items.length > 0 && nowMs - scheduleCache.fetchedAt < SCHEDULE_CACHE_TTL) {
    return scheduleCache.items;
  }

  // Start of today (local) minus 12h so recently aired episodes today still show up, up to +7 days
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const startSec = Math.floor(todayStart.getTime() / 1000);
  const endSec = startSec + 7 * 86400;

  const collected = [];
  for (let page = 1; page <= 5; page++) {
    const res = await graphqlRequest(AIRING_SCHEDULE_QUERY, {
      page,
      start: startSec,
      end: endSec
    });
    const pageData = res?.data?.Page;
    if (!pageData || !Array.isArray(pageData.airingSchedules)) break;

    for (const item of pageData.airingSchedules) {
      if (!item.media || item.media.isAdult) continue;
      collected.push({
        id: item.id,
        airingAt: item.airingAt, // unix seconds
        episode: item.episode,
        mediaId: item.media.id,
        title: item.media.title?.english || item.media.title?.romaji || item.media.title?.userPreferred || 'Anime',
        romajiTitle: item.media.title?.romaji || '',
        cover: item.media.coverImage?.large || item.media.coverImage?.medium || '',
        color: item.media.coverImage?.color || '#7b5bf5',
        format: item.media.format || '',
        totalEpisodes: item.media.episodes || null,
        score: item.media.averageScore || null,
        siteUrl: item.media.siteUrl || `https://anilist.co/anime/${item.media.id}`
      });
    }

    if (!pageData.pageInfo?.hasNextPage) break;
  }

  scheduleCache = { fetchedAt: nowMs, items: collected };
  return collected;
}

async function fetchUserProfile(input, forceRefresh = false) {
  const username = parseAniListUsername(input);
  if (!username) {
    return { ok: false, error: 'Informe um usuário ou link do AniList.' };
  }

  const key = username.toLowerCase();
  const cached = userCache.get(key);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < USER_CACHE_TTL) {
    return { ok: true, ...cached.data };
  }

  try {
    const res = await graphqlRequest(USER_LIST_QUERY, { userName: username });
    const user = res?.data?.User;
    if (!user) {
      return { ok: false, error: `Perfil "${username}" não encontrado no AniList.` };
    }

    const statusByMediaId = {};
    const lists = res?.data?.MediaListCollection?.lists || [];
    for (const list of lists) {
      for (const entry of list.entries || []) {
        if (entry.mediaId) {
          statusByMediaId[entry.mediaId] = entry.status || list.status || 'CURRENT';
        }
      }
    }

    const data = {
      user: {
        id: user.id,
        name: user.name,
        avatar: user.avatar?.medium || '',
        siteUrl: user.siteUrl || `https://anilist.co/user/${user.name}/`
      },
      statusByMediaId,
      trackedCount: Object.keys(statusByMediaId).length
    };

    userCache.set(key, { fetchedAt: Date.now(), data });
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: err.message || 'Erro ao buscar perfil no AniList.' };
  }
}

module.exports = {
  parseAniListUsername,
  fetchAiringSchedule,
  fetchUserProfile
};
