// senplayer-javdb-scrape.js v3.3.0 — LOON 脚本（http-request + http-response 共用）
//
// 刮削源：MetaTube Server 的 JSON API（不再抓取 JavDB 网页，无 Cookie / 限流 / 封号问题）。
//   后端：https://metatube-server.hf.space（公开免费、无 Token；见 MT_SERVER 可改自建）。
//   流程：/v1/movies/search?q=<番号>&fallback=true -> 取服务端排序首个结果（沿用服务端优先级）
//         -> /v1/movies/<provider>/<id>?lazy=false 补全详情
//         -> /v1/actors/search?q=<演员名> 补演员头像（Gfriends 源）
//         -> 组装成 SenPlayer 的 TMDB 实体结构替换进 match/batch 响应。
//   演员头像与封面均走本地回图（handleImage），revision 31 / 图片后缀 -v311。
//   v3.3.0：回图改为「不检查 TTL + 长期 immutable 缓存头」——电影分片只要存在即可回图，
//           且回图响应带 Cache-Control: public,max-age=1年,immutable，让 SenPlayer 把图落盘；
//           落盘后浏览不再请求 LOON，只有 SenPlayer 清掉自己的图片缓存才重新走回图。
//           v3.2 的按番号分片（根治上千部 OOM）、番号标题、演员头像均延续。
//   实体结构未变（revision 31 / -v311），已刮好的媒体库无需刷新、图片无需重新拉取。
//   详见《v3.0-使用说明.md》（后端、自建、优先级、缓存机制）。

// ==================== 用户配置区（一般无需改动） ====================
// 公开免费后端；若不稳定可换自建 MetaTube Server（如 https://xxx.koyeb.app）。
// curl <server>/v1/providers 可查看该后端启用的源（该公开后端 30 个源不含 JavDB）。
const MT_SERVER = 'https://metatube-server.hf.space';
const MT_TOKEN = '';                  // 公开后端留空；自建后端若设了 TOKEN 就填这里
const MT_FALLBACK = true;             // true=跨源搜索（沿用服务端优先级）；false=仅指定源
const MT_PROVIDER = '';               // 留空=服务端默认优先级；指定如 FANZA 则只查该源
const MT_ACTOR_AVATAR = true;         // 是否获取演员头像（关掉可省去演员查询请求）
const MT_TIMEOUT_MS = 20000;          // 单次 API 超时（外层看门狗再兜一层）
// 相邻 MetaTube 请求间隔（防公开后端限流）。想更快调小、更稳调大。
const MIN_GAP_MS = 400;
const GAP_JITTER_MS = 300;
// ==================================================================

const REQ_KEY = 'senplayer_javdb_req_v2';                 // 番号暂存（沿用旧键兼容）
// v3.2: 缓存分片。每部影片/每位演员各自一个 key，避免把上千部塞进一个大对象。
// $persistentStore 的单个 value 有大小上限，大对象写盘会失败并导致反复 parse，是 OOM 主因。
const CACHE_PREFIX = 'smt_v11_';                          // 影片缓存: smt_v11_<番号>
const CACHE_INDEX_KEY = 'smt_v11_index';                  // 索引: 仅存番号字符串数组（很小）
const ACTOR_PREFIX = 'smta_v11_';                         // 演员头像缓存: smta_v11_<演员名>
const ACTOR_INDEX_KEY = 'smta_v11_index';                 // 演员索引: 演员名数组（很小）
const OLD_CACHE_KEY = 'senplayer_metatube_cache_v10';     // 旧大对象缓存（一次性迁移后删除）
const OLD_ACTOR_KEY = 'senplayer_metatube_actor_v1';
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const WATCHDOG_MS = 108000;
const NEW_BASE = 'https://javdb582.com/javdb-cookie';     // 控制页入口（真实域名，Safari 可打开）
const JAVDB_HOST_RE = /^https?:\/\/(?:[\w-]+\.)?javdb\d*\.com\//i; // 仅用于放行，不再抓取

// 运行时状态（进程内，不跨脚本执行）
let _lastReqAt = 0;

function log() {
  console.log('[JavDBScrape] ' + Array.prototype.slice.call(arguments).join(' '));
}
function later(fn, ms) {
  if (ms > 0 && typeof setTimeout === 'function') return setTimeout(fn, ms);
  return fn();
}
function storeRead(key) {
  try { const v = $persistentStore.read(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function storeWrite(key, obj) {
  try { return $persistentStore.write(JSON.stringify(obj), key); } catch (e) { return false; }
}
// 删除 key：LOON 约定写空串即删除。注意不能走 storeWrite（它会 JSON.stringify('') 成 '""'）。
function storeDelete(key) {
  try { return $persistentStore.write('', key); } catch (e) { return false; }
}
function parseJSON(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

// ============ v3.2 分片缓存层 ============
// 每个番号/演员一个独立 key，读写只碰当前这一条，杜绝「整体序列化上千部」。
function movieGet(code) {
  const rec = storeRead(CACHE_PREFIX + code);
  if (rec && rec.meta && Date.now() - (rec.ts || 0) < CACHE_TTL_MS) return rec.meta;
  return null;
}
// v3.3: 回图专用——只要有分片缓存就返回，不检查 30 天 TTL。
// 原因：图片落盘在 SenPlayer 后一般不再回图；万一 SenPlayer 清了图片缓存而此时分片已过 30 天，
// 若仍按 TTL 判定会回图失败（图变空）。图片 URL 稳定，过期也该能回图。
function movieGetForImage(code) {
  const rec = storeRead(CACHE_PREFIX + code);
  return (rec && rec.meta) ? rec.meta : null;
}
function movieSet(code, meta) {
  storeWrite(CACHE_PREFIX + code, { ts: Date.now(), meta: meta });
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  if (idx.indexOf(code) < 0) { idx.push(code); storeWrite(CACHE_INDEX_KEY, idx); }
}
function actorGet(name) {
  const rec = storeRead(ACTOR_PREFIX + name);
  if (rec && rec.url && Date.now() - (rec.ts || 0) < CACHE_TTL_MS) return rec.url;
  return null;
}
function actorSet(name, url) {
  storeWrite(ACTOR_PREFIX + name, { url: url, ts: Date.now() });
  const idx = storeRead(ACTOR_INDEX_KEY) || [];
  if (idx.indexOf(name) < 0) { idx.push(name); storeWrite(ACTOR_INDEX_KEY, idx); }
}
// 一次性迁移 v3.0/v3.1 的大对象缓存到分片（保留已刮结果，避免重新刮 1000 部）。
function migrateOldCache() {
  const MIG_KEY = 'smt_v11_migrated';
  if (storeRead(MIG_KEY)) return;
  const old = storeRead(OLD_CACHE_KEY);
  if (old && typeof old === 'object') {
    let n = 0;
    try {
      Object.keys(old).forEach(function (code) {
        const rec = old[code];
        if (rec && rec.meta) { movieSet(code, rec.meta); n++; }
      });
    } catch (e) {}
    storeDelete(OLD_CACHE_KEY); // 清空旧大对象，释放空间
    log('migrated ' + n + ' cached movies from old single-object cache');
  }
  const oldA = storeRead(OLD_ACTOR_KEY);
  if (oldA && typeof oldA === 'object') {
    try {
      Object.keys(oldA).forEach(function (name) {
        const rec = oldA[name];
        if (rec && rec.url) actorSet(name, rec.url);
      });
    } catch (e) {}
    storeDelete(OLD_ACTOR_KEY);
  }
  storeWrite(MIG_KEY, { ts: Date.now() });
}

// ---------- 番号识别（数字前缀不保留、数字补 3 位） ----------
const NOISE_LETTERS = {
  H264: 1, H265: 1, X264: 1, X265: 1, HEVC: 1, AVC: 1, AAC: 1, AC3: 1, DTS: 1,
  '1080P': 1, '720P': 1, '2160P': 1, '4K': 1, '2K': 1, LTX: 1, '98T': 1,
  HD: 1, FHD: 1, UHD: 1, WEBDL: 1, BLURAY: 1, MP4: 1, MKV: 1, AVI: 1,
  WMV: 1, CD: 1, PART: 1, FPS: 1, HDR: 1
};
function normalizeCode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/[\s_]+/g, '');
  let m = s.match(/^FC2-?(?:PPV-?)?(\d+)$/);
  if (m) return 'FC2-' + parseInt(m[1], 10);
  m = s.match(/^(.*?)(\d+)$/);
  if (!m) return null;
  const letters = m[1].replace(/[^A-Z0-9]/g, '').replace(/^\d+/, '');
  if (letters.length < 2 || !/[A-Z]/.test(letters) || NOISE_LETTERS[letters]) return null;
  return letters + '-' + String(parseInt(m[2], 10)).padStart(3, '0');
}
function extractCodeFromText(text) {
  if (!text) return null;
  const up = String(text).toUpperCase();
  const re = /(FC2[-_ ]?(?:PPV[-_ ]?)?\d{5,}|[A-Z0-9]{2,}[-_ ]\d{2,5}|[A-Z]{2,}\d{2,5})/g;
  let m;
  while ((m = re.exec(up)) !== null) {
    const code = normalizeCode(m[1]);
    if (code) {
      const raw = m[1].replace(/[\s_]+/g, '-').replace(/-+/g, '-');
      return { code: code, raw: raw };
    }
  }
  return null;
}
function extractCodeForItem(item) {
  const texts = [];
  if (item.query) texts.push(item.query);
  if (Array.isArray(item.queries)) texts.push.apply(texts, item.queries);
  if (item.path) {
    const parts = String(item.path).split('/');
    texts.push(parts[parts.length - 1]);
    texts.push(item.path);
  }
  for (let i = 0; i < texts.length; i++) {
    const found = extractCodeFromText(texts[i]);
    if (found) return found;
  }
  return null;
}
function codeItemsFromRequest(req) {
  const out = [];
  const items = (req && Array.isArray(req.items)) ? req.items : [];
  items.forEach(function (item) {
    if (!item || !item.id) return;
    const found = extractCodeForItem(item);
    if (found) {
      out.push({
        id: item.id, code: found.code, raw: found.raw,
        language: item.language || 'zh-CN',
        type: item.type || 'movie',
        query: item.query || '', path: item.path || ''
      });
    }
  });
  return out;
}

// ============ MetaTube Server JSON API ============
function mtHeaders() {
  const h = { 'Accept': 'application/json', 'User-Agent': 'MetaTube-Loon/3.1' };
  if (MT_TOKEN) h['Authorization'] = 'Bearer ' + MT_TOKEN;
  return h;
}
// 通用 JSON GET：带节流、超时兜底。cb(status, obj)
function getJSON(path, cb) {
  const url = MT_SERVER.replace(/\/+$/, '') + path;
  const fire = function () {
    let settled = false;
    const finish = function (status, obj) {
      if (settled) return;
      settled = true;
      cb(status, obj);
    };
    later(function () { finish(0, null); }, MT_TIMEOUT_MS + 5000);
    try {
      $httpClient.get({ url: url, headers: mtHeaders(), timeout: MT_TIMEOUT_MS }, function (err, resp, data) {
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        let obj = null;
        if (status === 200) {
          try { obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || '')); } catch (e) { obj = null; }
        }
        finish(status, obj);
      });
    } catch (e) { finish(0, null); }
  };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  const slot = Math.max(now, _lastReqAt) + gap;
  _lastReqAt = slot;
  later(fire, slot - now);
}
// 轻量 JSON GET（演员头像用）：不占用影片请求的节流时隙，带超时兜底。
function getActorJSON(path, cb) {
  const url = MT_SERVER.replace(/\/+$/, '') + path;
  let settled = false;
  const finish = function (status, obj) {
    if (settled) return;
    settled = true;
    cb(status, obj);
  };
  later(function () { finish(0, null); }, MT_TIMEOUT_MS + 3000);
  try {
    $httpClient.get({ url: url, headers: mtHeaders(), timeout: MT_TIMEOUT_MS }, function (err, resp, data) {
      const status = err ? 0 : (resp && resp.status ? resp.status : 0);
      let obj = null;
      if (status === 200) {
        try { obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || '')); } catch (e) {}
      }
      finish(status, obj);
    });
  } catch (e) { finish(0, null); }
}

// MetaTube MovieInfo -> 脚本内部 meta（字段与 buildEntity 对齐）
function mapMovieInfo(m, code) {
  const pick = function (arr) {
    const out = [];
    (arr || []).forEach(function (x) {
      if (x && typeof x === 'string' && x.trim() && out.indexOf(x.trim()) < 0) out.push(x.trim());
    });
    return out;
  };
  const cover = m.cover_url || m.big_cover_url || m.thumb_url || m.big_thumb_url || '';
  const thumb = m.thumb_url || m.big_thumb_url || m.cover_url || cover;
  let score = 0;
  try { score = parseFloat(m.score || 0) || 0; } catch (e) {}
  return {
    code: normalizeCode(m.number || code) || code,
    title: String(m.title || m.number || code).trim(),
    summary: String(m.summary || '').trim(),
    releaseDate: String(m.release_date || '').slice(0, 10),
    rating: score,                       // MetaTube score 是 5 分制，buildEntity 里换算为 10 分制
    ratingCount: 0,
    actors: pick(m.actors),
    categories: pick(m.genres),
    studio: String(m.maker || '').trim(),
    series: String(m.series || '').trim(),
    director: String(m.director || '').trim(),
    cover: cover,
    posterThumb: thumb,                  // 竖图优先（DMM ps 图）
    previews: pick(m.preview_images),
    actorImages: {},                     // 由 fetchActorAvatars 补全（/v1/actors/search）
    slug: String(m.provider || '') + '/' + String(m.id || ''),
    detailUrl: String(m.homepage || ''),
    runtime: parseInt(m.runtime || 0, 10) || 0,
    source: String(m.provider || 'MetaTube')
  };
}

// ---------- v3.1: 演员头像（MetaTube /v1/actors/search -> Gfriends 源） ----------
// 按演员名缓存 URL（同演员在多部片中复用，零请求）；未命中才查 API。
function fetchActorAvatars(actors, cb) {
  const result = {};
  if (!MT_ACTOR_AVATAR || !actors || !actors.length) return cb(result);
  const pending = [];
  (actors || []).forEach(function (name) {
    if (!name) return;
    const url = actorGet(name);
    if (url) result[name] = url;
    else if (pending.indexOf(name) < 0) pending.push(name);
  });
  if (!pending.length) return cb(result);
  let left = pending.length, done = false;
  const finish = function () {
    if (done) return;
    done = true;
    cb(result);
  };
  pending.forEach(function (name) {
    getActorJSON('/v1/actors/search?q=' + encodeURIComponent(name), function (status, obj) {
      let url = '';
      if (status === 200 && obj) {
        const list = Array.isArray(obj.data) ? obj.data : [];
        // 优先 name 精确相等且带 images 的项；否则取第一个带 images 的（带括号名也能命中）。
        let pick = null;
        for (let i = 0; i < list.length; i++) {
          if (list[i] && list[i].name === name && Array.isArray(list[i].images) && list[i].images.length) { pick = list[i]; break; }
        }
        if (!pick) {
          for (let i = 0; i < list.length; i++) {
            if (list[i] && Array.isArray(list[i].images) && list[i].images.length) { pick = list[i]; break; }
          }
        }
        if (pick) url = pick.images[0];
      }
      if (url) { result[name] = url; actorSet(name, url); }
      left--;
      if (left <= 0) finish();
    });
  });
  later(finish, WATCHDOG_MS); // 看门狗：演员头像失败不影响主流程
}

// 按番号搜索 -> 取服务端排序首个 -> 拉详情补全 -> 补演员头像。cb(meta, status)
function fetchMetaTube(code, raw, cb) {
  const terms = [];
  const addTerm = function (t) { if (t && terms.indexOf(t) < 0) terms.push(t); };
  addTerm(raw); addTerm(code);
  const doSearch = function (idx) {
    if (idx >= terms.length) return cb(null, 'notfound');
    const term = terms[idx];
    let q = '/v1/movies/search?q=' + encodeURIComponent(term) + '&fallback=' + (MT_FALLBACK ? 'true' : 'false');
    if (MT_PROVIDER) q += '&provider=' + encodeURIComponent(MT_PROVIDER);
    getJSON(q, function (status, obj) {
      if (status !== 200 || !obj) {
        if (status === 429 || status === 503) { log('metatube search throttled status=' + status + ' ' + code); return cb(null, 'failed'); }
        log('metatube search failed status=' + status + ' term=' + term + ' ' + code);
        return doSearch(idx + 1);
      }
      const list = Array.isArray(obj.data) ? obj.data : (obj.data && Array.isArray(obj.data.results) ? obj.data.results : []);
      if (!list.length) {
        log('metatube search empty ' + code + ' term=' + term);
        return doSearch(idx + 1);
      }
      // 沿用服务端返回顺序（MetaTube 前端同样取 FirstOrDefault）
      const first = list[0];
      const provider = first.provider, id = first.id;
      if (!provider || !id) return doSearch(idx + 1);
      log('metatube hit ' + code + ' -> ' + provider + '/' + id + ' (' + list.length + ' results)');
      getJSON('/v1/movies/' + encodeURIComponent(provider) + '/' + encodeURIComponent(id) + '?lazy=false', function (st2, obj2) {
        let m = (st2 === 200 && obj2 && obj2.data) ? obj2.data : first;
        const meta = mapMovieInfo(m, code);
        if (!meta.title || !meta.code) return cb(null, 'failed');
        if (!meta.cover && first.cover_url) meta.cover = first.cover_url;
        if (!meta.posterThumb && first.thumb_url) meta.posterThumb = first.thumb_url;
        // v3.1: 详情补全后获取演员头像，再交给实体组装
        fetchActorAvatars(meta.actors, function (imgs) {
          meta.actorImages = imgs;
          cb(meta, 'ok');
        });
      });
    });
  };
  doSearch(0);
}

// ---------- 组装成 SenPlayer 刮削实体（结构同 TMDB 实体） ----------
function hashNum(str, mod) {
  let h = 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % mod;
  return h;
}
function buildEntity(meta, item) {
  const language = item.language || 'zh-CN';
  const fakeId = 900000000 + hashNum(meta.code, 90000000);
  const entityKey = 'tmdb:movie:' + fakeId + ':' + language;
  const yearM = String(meta.releaseDate || '').match(/^(\d{4})-/);
  const year = yearM ? parseInt(yearM[1], 10) : 0;
  let voteAverage = 0;
  const ratings = [];
  if (meta.rating != null) {
    // MetaTube score 5 分制 -> 10 分制显示（4.52 -> 9.0）
    voteAverage = meta.rating <= 5 ? Math.round(meta.rating * 20) / 10 : meta.rating;
    ratings.push({ source: 'metatube', label: (meta.source || 'MetaTube'), value: voteAverage, score: Math.round(voteAverage * 10), votes: meta.ratingCount || 0, scale: 10 });
  }
  const categories = [];
  (meta.categories || []).forEach(function (name) { if (name && categories.indexOf(name) < 0) categories.push(name); });
  // 分类全部用 • 串成一个标签
  const genreGroups = categories.length ? [categories.join('•')] : [];
  const overviewParts = [];
  if (meta.studio) overviewParts.push('片商：' + meta.studio);
  if (meta.series) overviewParts.push('系列：' + meta.series);
  if (meta.director) overviewParts.push('导演：' + meta.director);
  if (meta.actors && meta.actors.length) overviewParts.push('演员：' + meta.actors.join('、'));
  const now = Date.now();
  // v3.1: 标题（与简介）前统一加番号前缀，已带则不重复。
  let displayTitle = meta.title || meta.code;
  if (meta.code && displayTitle.indexOf(meta.code) !== 0) displayTitle = meta.code + ' ' + displayTitle;
  let displayOverview = overviewParts.length ? overviewParts.join('；') : displayTitle;
  if (meta.code && overviewParts.length && displayOverview.indexOf(meta.code) !== 0) displayOverview = meta.code + '；' + displayOverview;
  const entityItem = {
    provider: 'tmdb',
    providerId: String(fakeId),
    type: 'movie',
    language: language,
    title: displayTitle,
    originalTitle: displayTitle,
    overview: displayOverview,
    releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(meta.releaseDate || '') ? meta.releaseDate : '',
    year: year,
    revision: 31,
    popularity: 0,
    voteAverage: voteAverage,
    voteCount: meta.ratingCount || 0,
    genres: genreGroups.map(function (name, i) { return { id: 900001 + i, name: name }; }),
    detailed: true,
    keywords: [],
    runtime: meta.runtime || 0,
    status: 'Released',
    tagline: meta.series || meta.studio || meta.code,
    homepage: '',
    externalIds: { metatube: meta.slug || meta.code },
    externalUrls: [{ name: meta.source || 'MetaTube', url: meta.detailUrl }],
    numberOfSeasons: 0,
    numberOfEpisodes: 0,
    seasons: [],
    videos: [],
    mediaId: fakeId,
    recommendations: [],
    metadataSync: { schema: 1, revision: 'metatube-v311-' + (meta.slug || meta.code), checkedAt: now, nextCheckAt: now + CACHE_TTL_MS },
    detailState: { resources: ['base', 'images', 'videos', 'recommendations', 'credits', 'ratings'], seasons: [], complete: true, updatedAt: new Date(now).toISOString() },
    detailSchema: 6,
    ratings: ratings
  };
  const cast = (meta.actors || []).map(function (name, i) {
    const img = meta.actorImages && meta.actorImages[name]
      ? { $tmdb: ['/javdb/' + meta.code + '-a' + i + '-v311.jpg', 'w185'] }
      : null;
    return { id: String(900000000 + hashNum(name, 90000000)), name: name, character: '', image: img, order: i };
  });
  const crew = meta.director
    ? [{ id: String(900000000 + hashNum(meta.director, 90000000)), name: meta.director, job: 'Director', department: 'Directing', image: null }]
    : [];
  // SenPlayer 只认原生 $tmdb 图片编码：封面伪路径由 handleImage 本地回图。
  const imgPath = '/javdb/' + meta.code + '-v311.jpg';
  const coverPath = meta.cover ? '/javdb/' + meta.code + '-c-v311.jpg' : null;
  const previewPaths = (meta.previews || []).map(function (_, i) { return '/javdb/' + meta.code + '-p' + i + '-v311.jpg'; });
  const artworkPaths = (coverPath ? [coverPath] : []).concat(previewPaths);
  const backdropPath = artworkPaths.length ? artworkPaths[0] : null;
  const images = (meta.posterThumb || meta.cover)
    ? {
        poster: { $tmdb: [imgPath, 'w780'] },
        backdrop: backdropPath ? { $tmdb: [backdropPath, 'w1280'] } : null,
        posterDetail: { $tmdb: [imgPath, 'w780'] },
        backdropDetail: backdropPath ? { $tmdb: [backdropPath, 'w1280'] } : null,
        logo: null, logoDetail: null,
        backdrops: artworkPaths.length
          ? artworkPaths.map(function (p) { return { detail: { $tmdb: [p, 'w1280'] }, width: 800, height: 538, aspectRatio: 1.487 }; })
          : [{ detail: { $tmdb: [imgPath, 'w1280'] }, width: 800, height: 538, aspectRatio: 1.487 }]
      }
    : { poster: null, backdrop: null, posterDetail: null, backdropDetail: null, logo: null, logoDetail: null, backdrops: [] };
  return { entityKey: entityKey, item: entityItem, cast: cast, crew: crew, images: images };
}

// ============ 主流程 ============
function handleImage() {
  const url = ($request && $request.url) || '';
  const m = url.match(/\/javdb\/([A-Za-z0-9-]+?)(?:-([pa])(\d+)|-c)?-v\d+\.jpg/i);
  if (!m) return $done({});
  const code = normalizeCode(m[1]) || m[1].toUpperCase();
  // v3.3: 只读当前这一部的分片 + 不检查 TTL（分片在就能回图，见 movieGetForImage）。
  const meta = movieGetForImage(code);
  const hit = meta ? { meta: meta } : null;
  let target = hit && hit.meta ? (hit.meta.posterThumb || hit.meta.cover) : null;
  if (hit && hit.meta && /-c-v\d+\.jpg/i.test(url)) target = hit.meta.cover || null;
  if (hit && hit.meta && m[2] === 'p') target = (hit.meta.previews || [])[parseInt(m[3], 10)] || null;
  if (hit && hit.meta && m[2] === 'a') {
    const actorName = (hit.meta.actors || [])[parseInt(m[3], 10)];
    target = actorName && hit.meta.actorImages ? hit.meta.actorImages[actorName] : null;
  }
  if (target) {
    const cover = target;
    const isPoster = !m[2] && !/-c-v\d+\.jpg/i.test(url);
    const fallback = isPoster && hit && hit.meta && hit.meta.cover && hit.meta.cover !== cover ? hit.meta.cover : null;
    log('image serve ' + code + (m[2] === 'a' ? ' actor' : ''));
    const serve = function (u) {
      $httpClient.get({ url: u, 'binary-mode': true }, function (err, resp, data) {
        if (!err && resp && resp.status === 200 && data && data.length) {
          log('image bytes ' + code + ' ' + data.length);
          // v3.3: 由 no-store 改为长期 immutable 缓存——让 SenPlayer 把图缓存/落盘到本地，
          // 之后浏览不再请求 LOON；只有 SenPlayer 清掉自身图片缓存才重新触发回图。
          const headers = {
            'Content-Type': 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Expires': new Date(Date.now() + 31536000 * 1000).toUTCString()
          };
          return $done({ response: { status: 200, headers: headers, body: data } });
        }
        if (fallback && u !== fallback) return serve(fallback);
        log('image fetch failed ' + code);
        $done({ response: { status: 302, headers: { Location: u }, body: '' } });
      });
    };
    serve(cover);
    return;
  }
  log('image no cover ' + code);
  $done({});
}
function handleRequest() {
  const req = parseJSON(($request && $request.body) || '');
  const codeItems = codeItemsFromRequest(req);
  if (codeItems.length) {
    const stash = storeRead(REQ_KEY) || {};
    let byId = (stash && stash.byId && typeof stash.byId === 'object') ? stash.byId : {};
    // v3.2: 过期(>5分钟)或过多(>80条)时丢弃旧暂存，避免失败批次残留累积成大对象
    if (Date.now() - (stash.ts || 0) > 300000 || Object.keys(byId).length > 80) byId = {};
    codeItems.forEach(function (ci) { byId[ci.id] = ci; });
    storeWrite(REQ_KEY, { ts: Date.now(), byId: byId });
    log('request stash codes=' + codeItems.map(function (x) { return x.code; }).join(','));
  }
  $done({});
}
function handleResponse() {
  const resp = parseJSON(($response && $response.body) || '');
  if (!resp || !resp.data) return $done({});
  let codeItems = codeItemsFromRequest(parseJSON(($request && $request.body) || ''));
  if (!codeItems.length) {
    const stash = storeRead(REQ_KEY);
    if (stash && stash.byId && Date.now() - (stash.ts || 0) < 180000) {
      const resultIds = {};
      (Array.isArray(resp.data.results) ? resp.data.results : []).forEach(function (r) { if (r && r.id) resultIds[r.id] = 1; });
      codeItems = Object.keys(stash.byId).filter(function (id) { return resultIds[id]; }).map(function (id) { return stash.byId[id]; });
      if (!codeItems.length) codeItems = Object.keys(stash.byId).map(function (id) { return stash.byId[id]; });
    }
  }
  if (!codeItems.length) return $done({});

  const metas = {};
  const rawByCode = {};
  const toFetch = [];
  const seen = {};
  codeItems.forEach(function (ci) {
    rawByCode[ci.code] = ci.raw || ci.code;
    if (seen[ci.code]) return;
    seen[ci.code] = 1;
    const hit = movieGet(ci.code); // v3.2: 只读当前这一部的分片
    if (hit) metas[ci.code] = hit;
    else toFetch.push(ci.code);
  });

  const finish = function () {
    const data = resp.data;
    if (!Array.isArray(data.results)) data.results = [];
    if (!data.entities || typeof data.entities !== 'object') data.entities = {};
    if (!Array.isArray(data.components)) data.components = [];
    const resultById = {};
    data.results.forEach(function (r) { if (r && r.id) resultById[r.id] = r; });
    let replaced = 0;
    codeItems.forEach(function (ci) {
      const meta = metas[ci.code];
      if (!meta) return;
      const built = buildEntity(meta, ci);
      const castIdx = data.components.push(built.cast) - 1;
      const crewIdx = data.components.push(built.crew) - 1;
      const imagesIdx = data.components.push(built.images) - 1;
      data.entities[built.entityKey] = {
        item: built.item,
        components: [
          { name: 'cast', index: castIdx },
          { name: 'crew', index: crewIdx },
          { name: 'images', index: imagesIdx }
        ]
      };
      let result = resultById[ci.id];
      const oldKey = result && result.entityKey;
      if (!result) {
        result = { id: ci.id, source: 'identity_mapping', cache: { state: 'miss' }, entityKey: built.entityKey };
        data.results.push(result);
        resultById[ci.id] = result;
      } else {
        result.entityKey = built.entityKey;
        if (!result.source) result.source = 'identity_mapping';
        if (!result.cache) result.cache = { state: 'miss' };
      }
      if (oldKey && oldKey !== built.entityKey) {
        const stillUsed = data.results.some(function (r) { return r && r.entityKey === oldKey; });
        if (!stillUsed) delete data.entities[oldKey];
      }
      replaced++;
    });
    const stashNow = storeRead(REQ_KEY);
    if (stashNow && stashNow.byId) {
      codeItems.forEach(function (ci) { if (metas[ci.code]) delete stashNow.byId[ci.id]; });
      storeWrite(REQ_KEY, { ts: Date.now(), byId: stashNow.byId });
    }
    if (!replaced) { log('no metatube replacement'); return $done({}); }
    data.entitiesCount = Object.keys(data.entities).length;
    log('replaced=' + replaced + ' entities=' + data.entitiesCount);
    $done({ body: JSON.stringify(resp) });
  };

  const fetchList = toFetch.slice();
  if (!fetchList.length) return finish();
  let next = 0, finished = 0, doneFlag = false;
  const finishOnce = function () {
    if (doneFlag) return;
    doneFlag = true;
    finish();
  };
  later(function () { log('watchdog finish'); finishOnce(); }, WATCHDOG_MS);
  const pump = function () {
    if (doneFlag) return;
    if (next >= fetchList.length) return finishOnce();
    const code = fetchList[next++];
    fetchMetaTube(code, rawByCode[code], function (meta, status) {
      if (doneFlag) return;
      finished++;
      log('metatube ' + code + ' ' + status + (meta ? ' source=' + (meta.source || '?') + ' cover=' + (meta.cover ? 'yes' : 'no') + ' actors=' + meta.actors.length + ' avatars=' + Object.keys(meta.actorImages || {}).length : ''));
      if (meta) {
        metas[code] = meta;
        movieSet(code, meta); // v3.2: 只写当前这一部的分片，不再整体序列化
      }
      if (finished >= fetchList.length) return finishOnce();
      pump();
    });
  };
  pump();
}

// ============ 控制页（URL 不变，Safari 可打开；不再涉及 Cookie） ============
function statusRow(k, v) {
  return '<tr><td style="padding:6px 10px;border:1px solid #ddd;background:#fafafa;white-space:nowrap">' + k +
         '</td><td style="padding:6px 10px;border:1px solid #ddd;word-break:break-all">' + v + '</td></tr>';
}
function handleStatus() {
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  const actorIdx = storeRead(ACTOR_INDEX_KEY) || [];
  const nCache = idx.length, nActor = actorIdx.length;
  const body = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>MetaTube 刮削状态</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">' +
    '<h2>MetaTube 刮削状态（v3.1.0）</h2>' +
    '<p style="padding:10px;border-radius:8px;background:#e3f2fd">刮削源为 <b>MetaTube Server</b>：' + MT_SERVER +
    '，不再抓取 JavDB 网页，无 Cookie / 限流 / 封号问题。演员头像来自 Gfriends。</p>' +
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    statusRow('后端', MT_SERVER) +
    statusRow('搜索源', MT_FALLBACK ? (MT_PROVIDER || '服务端默认（跨源优先级）') : (MT_PROVIDER || '指定源未设置')) +
    statusRow('演员头像', MT_ACTOR_AVATAR ? '开启' : '关闭') +
    statusRow('影片缓存', nCache + ' 部') +
    statusRow('演员头像缓存', nActor + ' 位演员') +
    statusRow('缓存有效期', '30 天') +
    '</tbody></table>' +
    '<h3>操作</h3><p style="margin-top:8px">' +
    '<a href="' + NEW_BASE + '/clear">🗑️ 清空缓存（强制重新刮削）</a>　·　' +
    '<a href="' + NEW_BASE + '/status">刷新状态</a></p>' +
    '<p style="color:#888;font-size:13px">入口为真实域名下的专用路径，由 LOON 在请求阶段直接返回本页，不会访问网站。若此域名打不开，把链接里的域名换成 javdb.com 即可。</p>' +
    '</body></html>';
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: body } });
}
function handleClearCache() {
  // v3.2: 逐条删除分片（LOON 的 $persistentStore.write('', key) 用于删 key）
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  idx.forEach(function (code) { try { $persistentStore.write('', CACHE_PREFIX + code); } catch (e) {} });
  const actorIdx = storeRead(ACTOR_INDEX_KEY) || [];
  actorIdx.forEach(function (name) { try { $persistentStore.write('', ACTOR_PREFIX + name); } catch (e) {} });
  storeWrite(CACHE_INDEX_KEY, []);
  storeWrite(ACTOR_INDEX_KEY, []);
  storeDelete(OLD_CACHE_KEY);
  storeDelete(OLD_ACTOR_KEY);
  storeDelete(REQ_KEY);
  storeDelete('smt_v11_migrated');
  log('cache cleared (movie/actor shards + index + stash)');
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
      '<body style="font:16px -apple-system;padding:24px"><h2>缓存已清空</h2>' +
      '<p>影片、演员头像与暂存记录均已清除，回到 SenPlayer 重新刮削即可重新获取数据。</p>' +
      '<p><a href="' + NEW_BASE + '/status">查看状态</a></p></body></html>' } });
}
function handleSetStub() {
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
      '<body style="font:16px -apple-system;padding:24px"><h2>无需设置</h2>' +
      '<p>v3.1 起刮削源为 MetaTube Server，不再使用 JavDB Cookie。如需更换后端或修改源优先级，请编辑脚本顶部配置区。</p>' +
      '<p><a href="' + NEW_BASE + '/status">查看状态</a></p></body></html>' } });
}

migrateOldCache(); // v3.2: 一次性把旧大对象缓存拆成分片，保留已刮的 1000 部结果

log('v3.3.0 loaded | backend=' + MT_SERVER + ' | provider=' + (MT_PROVIDER || 'DEFAULT') +
    ' | fallback=' + (MT_FALLBACK ? 'ON' : 'OFF') + ' | actorAvatar=' + (MT_ACTOR_AVATAR ? 'ON' : 'OFF') +
    ' | cache=sharded-v11 | revision=31 | image=immutable-1y');

// ============ 顶层分发 ============
const reqUrl = String(($request && $request.url) || '');
const hasResp = !(typeof $response === 'undefined' || !$response || typeof $response.body === 'undefined');
if (reqUrl.indexOf('/api/scrape/v1/match/batch') >= 0) {
  const _hitHost = (reqUrl.match(/^https?:\/\/([^/?#]+)/i) || [null, '?'])[1];
  log('match/batch HIT | node=' + _hitHost + ' | stage=' + (hasResp ? 'response' : 'request'));
}
const _cm = reqUrl.match(/\/javdb-cookie\/(set|status|clear)/) ||
            reqUrl.match(/javdb-cookie\.local\/(set|status|clear)/);
const ctrlPath = _cm ? _cm[1] : '';
if (ctrlPath === 'set') {
  handleSetStub();
} else if (ctrlPath === 'status') {
  handleStatus();
} else if (ctrlPath === 'clear') {
  handleClearCache();
} else if (reqUrl.indexOf('image.tmdb.org') >= 0) {
  handleImage();
} else if (JAVDB_HOST_RE.test(reqUrl)) {
  $done({});                           // JavDB 网页请求一律原样放行（不再捕获 Cookie）
} else if (!hasResp) {
  handleRequest();
} else {
  handleResponse();
}
