// Senplayer-AVSub.js v2.8 — LOON http-response 脚本
// 作用：SenPlayer 搜字幕走 api.assrt.net，但 assrt 库里基本没有日本 AV 番号字幕。
// 本脚本在 LOON MITM 解密后拦截 assrt 的搜索/详情响应：
//   · 搜索关键词含番号（如 ABP-447）时，并行查 NGi 字幕仓库、迅雷字幕接口
//     与 SubtitleCat 中文字幕，把结果伪装成 assrt 的搜索 JSON 返回给 SenPlayer；
//     NGi 结果在前，迅雷次之，SubtitleCat 结果在后；
//     来源以「简 NGI / 简 迅雷 / 简 SubtitleCat」语言标签区分显示；
//   · SenPlayer 随后请求 /v1/sub/detail?id=<伪造 id> 时，返回伪造详情，
//     文件直链指向对应来源的 .srt/.ass 地址，由 SenPlayer 直接下载加载。
//   · 非番号关键词一律放行，不影响正常电影/剧集的字幕搜索。
//   · 任何一步失败都放行原始响应，绝不破坏原有功能。
//
// v2.7：
//   · 搜索关键词优先截取空格前第一段再识别番号——播放器常把标题设为
//     「番号 空格 其他内容」（如 "ADN-006 你好"），截空格前得到 "ADN-006" 去搜；
//     第一段识别不到时回退完整关键词，兼容 "ADN 006" 番号中间带空格的写法。
//   · 字幕搜索结果按番号缓存 24 小时（avsub_sc_v1_<番号>）：同番号再次搜索
//     直接返回缓存记录、跳过两源请求；命中时恢复 id→条目映射与最近列表，
//     方便反复切换同番号的不同字幕（detail 仍按 id 精确命中）。
//
// 实现要点：
//   · 搜索 + 详情走同一条规则、同一份脚本；$persistentStore 双写
//     id→条目映射 + 最近一次搜索列表（详情查不到映射时用序号兜底）。
//   · 详情 filelist 文件名带番号与扩展名，语言由 lang 字段声明为简体。
//   · 搜索结果 subtype 置空（标题已带扩展名），详情 subtype 保持真实格式。
//
// 诊断方法：LOON 脚本日志搜 [AVSub]；复测后找 Match URL 含 /v1/sub/detail
//           的记录，看 detail 分支是否执行、mapKeys 与 hit；抓包详情应出现
//           replace_response，随后有对 subtitle.v.geilijiasu.com 的下载请求。
//
// v2.8：
//   · 新增 NGi 字幕仓库来源（github.com/li-peifeng/NGi-Subtitles），排在最前。
//     读取根目录 tree.json 索引（{首字符:{番号前缀:[文件名,…]}}），按番号匹配，
//     直链 = https://raw.githubusercontent.com/li-peifeng/NGi-Subtitles/main/Subtitles/{首字符}/{前缀}/{文件名}。
//     仓库字幕全为简体中文；索引按番号缓存 1 小时（avsub_ngi_idx_v1_<番号>）。
//
// 依赖：LOON 已安装并信任 CA、MITM hostname 含 api.assrt.net。

const FAKE_ID_BASE = 900000000; // 伪造 id 段，避开 assrt 真实 id（目前约 6 位数）
const MAP_KEY = 'avsub_map_v1';
const LAST_KEY = 'avsub_last_v1';
const SEARCH_CACHE_KEY = 'avsub_sc_v1_';     // 搜索结果缓存前缀（后接番号，分片存储）
const SEARCH_CACHE_TTL_MS = 24 * 3600 * 1000; // 搜索结果缓存 24 小时
const THUNDER_API = 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=';
const SUBTITLECAT_SEARCH = 'https://subtitlecat.com/index.php?search=';
const SUBTITLECAT_BASE = 'https://subtitlecat.com/';
const NGI_INDEX_URL = 'https://raw.githubusercontent.com/li-peifeng/NGi-Subtitles/main/tree.json';
const NGI_SUB_BASE = 'https://raw.githubusercontent.com/li-peifeng/NGi-Subtitles/main/Subtitles/';
const NGI_IDX_CACHE_KEY = 'avsub_ngi_idx_v1_'; // 索引缓存前缀（后接番号）
const NGI_IDX_TTL_MS = 60 * 60 * 1000;        // 索引缓存 1 小时
const NGI_CACHE_KEY = 'avsub_ngi_v1_';        // 匹配结果缓存前缀（后接番号）

function log(msg) { try { console.log('[AVSub] ' + msg); } catch (e) {} }

function codeOf(s) {
  // 移植自 115 油猴脚本：支持 FC2-PPV-5003320 / ABP-12345 / SSNI-123
  const t = String(s || '').toUpperCase().replace(/[_\s]+/g, '-');
  const m = t.match(/(?:^|[^A-Z0-9])((?:[A-Z]{2,10}\d{0,2}-){0,2}[A-Z]{2,10}\d{0,2})-(\d{2,8})(?=$|[^A-Z0-9])/);
  if (m) return m[1] + '-' + m[2];
  const m2 = t.match(/(?:^|[^A-Z0-9])([A-Z]{2,10})(\d{3,8})(?=$|[^A-Z0-9])/);
  return m2 ? m2[1] + '-' + m2[2] : '';
}

function queryKeyword(q) {
  // v2.7：播放器默认标题常为「番号 空格 其他内容」，如 "ADN-006 你好"。
  // 只取空格（含全角空格）前的第一段作为搜索关键词，避免后半段干扰番号识别。
  // 若第一段识别不到番号，回退整段（兼容 "ADN 006" 这种番号中间带空格的写法，
  // 此时 codeOf 会把空格归一化成 '-')。
  const s = String(q || '').trim();
  const first = s.split(/[\s\u3000]+/)[0] || s;
  return codeOf(first) ? first : s;
}

function codeCompat(cc, code) {
  // 同一影片：完全相等，或一方是另一方的后缀（FC2-PPV-5003320 / PPV-5003320）
  if (!cc || !code) return false;
  if (cc === code) return true;
  const num = code.split('-').pop();
  if (num.length < 4) return false;
  return code.endsWith(cc) || cc.endsWith(code);
}

function loadMap() {
  try { return JSON.parse($persistentStore.read(MAP_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function saveMap(map) {
  try { return $persistentStore.write(JSON.stringify(map), MAP_KEY); } catch (e) { return false; }
}
function loadLast() {
  try { return JSON.parse($persistentStore.read(LAST_KEY) || 'null'); } catch (e) { return null; }
}
function saveLast(last) {
  try { return $persistentStore.write(JSON.stringify(last), LAST_KEY); } catch (e) { return false; }
}

// v2.7 搜索结果缓存：按番号分片存储，24h 有效。
// 条目结构：{ ts, q, code, subs:[...], items:[...], entries:{id:entry} }
// entries 是 detail 所需的完整映射（含 url/source），命中时写回 map 保证详情可取。
function searchCacheKey(code) {
  return SEARCH_CACHE_KEY + code;
}
function loadSearchCache(code) {
  try {
    const raw = $persistentStore.read(searchCacheKey(code));
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c || !c.ts || !Array.isArray(c.subs) || !c.subs.length) return null;
    if (Date.now() - c.ts > SEARCH_CACHE_TTL_MS) return null; // 过期
    return c;
  } catch (e) { return null; }
}
function saveSearchCache(code, q, subs, items, entries) {
  try {
    return $persistentStore.write(JSON.stringify({
      ts: Date.now(), q: q, code: code, subs: subs, items: items, entries: entries
    }), searchCacheKey(code));
  } catch (e) { return false; }
}

function getParam(url, name) {
  const m = url.match(new RegExp('[?&]' + name + '=([^&]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

function assrtSearchBody(keyword, subs) {
  return JSON.stringify({
    sub: { action: 'search', keyword: keyword, result: 'succeed', subs: subs },
    status: 0
  });
}

// 为搜索结果生成区分后缀：同名条目只追加编号 (2)/(3)……，不追加时长。
// 返回与 picked 等长的后缀数组；第一条同名项不加后缀。
function displaySuffixes(picked) {
  const used = {};
  return picked.map(function (x) {
    const name = x.name || '';
    let suffix = '';
    let disp = name;
    let k = 2;
    while (used[disp]) {
      suffix = ' (' + k + ')';
      disp = name + suffix;
      k++;
    }
    used[disp] = true;
    return suffix;
  });
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function resolveSubtitleCatUrl(href, base) {
  const h = String(href || '').trim();
  if (!h) return '';
  let url = '';
  if (/^https:\/\//i.test(h)) url = h;
  else if (/^\/\//.test(h)) url = 'https:' + h;
  else if (/^\//.test(h)) url = 'https://subtitlecat.com' + h;
  else {
    const b = String(base || SUBTITLECAT_BASE);
    url = b.slice(0, b.lastIndexOf('/') + 1) + h;
  }
  return /^https:\/\/([^\/]*\.)?subtitlecat\.com\//i.test(url) ? url : '';
}

function subtitleCatRows(html) {
  const table = String(html || '').match(/<table[^>]*class="[^"]*sub-table[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  const body = table ? table[1] : String(html || '');
  const rows = [];
  const re = /<tr[^>]*>[\s\S]*?<td[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(body)) && rows.length < 12) {
    const title = stripTags(m[2]);
    const detailUrl = resolveSubtitleCatUrl(m[1], SUBTITLECAT_BASE);
    if (detailUrl && title) rows.push({ detailUrl: detailUrl, title: title });
  }
  return rows;
}

function langInfoFor(lang) {
  if (lang === 'zh-TW' || lang === 'cht' || lang === 'tc') {
    return { langlist: { langcht: true }, desc: '繁' };
  }
  return { langlist: { langchs: true }, desc: '简' };
}

function subtitleCatPickDownload(html, detailUrl) {
  // Live detail pages expose direct .srt hrefs like
  // /subs/689/ABP-447-zh-CN.srt. Parse by href pattern (not only class/id),
  // keep Chinese links only, simplified before traditional.
  const priority = ['zh-CN', 'zh', 'chs', 'sc', 'zh-TW', 'cht', 'tc'];
  const found = {};
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const url = resolveSubtitleCatUrl(m[1], detailUrl);
    if (!url) continue;
    const file = url.split('/').pop().split(/[?#]/)[0];
    const lm = file.match(/-([A-Za-z]{2,3}(?:-[A-Za-z]{2})?)\.(srt|ass)$/i);
    if (!lm) continue;
    const lang = lm[1];
    if (priority.indexOf(lang) < 0 || found[lang]) continue;
    let fileName = file;
    try { fileName = decodeURIComponent(file); } catch (e) {}
    found[lang] = { url: url, lang: lang, ext: lm[2].toLowerCase(), fileName: fileName };
  }
  for (let i = 0; i < priority.length; i++) {
    if (found[priority[i]]) return found[priority[i]];
  }
  return null;
}

// ---------- NGi 字幕仓库来源（v2.8）----------
// 索引结构：{ "A": { "ABP": ["ABP-447.srt", "ABP-447.ass", …] }, … }
// 字幕直链：Subtitles/{首字符}/{番号前缀}/{文件名}

function ngiIdxCacheKey(code) { return NGI_IDX_CACHE_KEY + code; }
function ngiResCacheKey(code) { return NGI_CACHE_KEY + code; }

function loadNgiIndex(code, done) {
  // 索引按番号缓存 1 小时：tree.json 约 125 KB，避免每次搜索都拉全量。
  try {
    const raw = $persistentStore.read(ngiIdxCacheKey(code));
    if (raw) {
      const c = JSON.parse(raw);
      if (c && c.ts && c.index && Date.now() - c.ts < NGI_IDX_TTL_MS) {
        done(c.index);
        return;
      }
    }
  } catch (e) {}
  $httpClient.get(NGI_INDEX_URL, function (err, resp, data) {
    try {
      if (err) throw err;
      const idx = JSON.parse(data);
      if (!idx || typeof idx !== 'object') throw new Error('bad index');
      try { $persistentStore.write(JSON.stringify({ ts: Date.now(), index: idx }), ngiIdxCacheKey(code)); } catch (e2) {}
      done(idx);
    } catch (e) {
      log('ngi index error: ' + (e && e.message ? e.message : e));
      done(null);
    }
  });
}

// 从 tree.json 索引里按番号取出候选文件名，再拼成直链条目。
// 前缀与分集标记均大写、后缀小写；仓库规则见 README。
function ngiEntriesFromIndex(code, idx) {
  const up = String(code || '').toUpperCase();
  const results = [];
  if (!idx || typeof idx !== 'object') return results;
  // 索引按首字符分组；番号前缀可能带连字符拆分（如 FC2-PPV-5003320 → FC2），
  // 故遍历首字符匹配上的分组，用 codeCompat 校验每个前缀。
  const candidates = [];
  const first = up.charAt(0);
  const groups = idx[first] || {};
  // 直接命中整个番号前缀（去数字）
  const num = up.split('-').pop();
  const prefixFull = up.slice(0, up.length - num.length).replace(/-+$/, '');
  // 生成可能的前缀：完整前缀、以及逐段缩短（FC2-PPV → FC2）
  const segs = prefixFull.split('-').filter(Boolean);
  for (let k = segs.length; k >= 1; k--) {
    candidates.push(segs.slice(0, k).join('-'));
  }
  // 番号首字符分组下所有前缀也纳入（兼容 FC2 之类带多段前缀）
  Object.keys(groups).forEach(function (p) { candidates.push(p); });

  const seen = {};
  candidates.forEach(function (prefix) {
    if (!prefix) return;
    const names = groups[prefix];
    if (!Array.isArray(names)) return;
    // 校验：文件名的番号部分须与 code 兼容
    names.forEach(function (fname) {
      const f = String(fname || '');
      const m = f.match(/^([A-Z0-9]+(?:-[A-Z0-9]+)*?)-(\d{2,8})(?:-CD\d+)?\.(srt|ass|ssa)$/i);
      if (!m) return;
      const fcode = m[1].toUpperCase() + '-' + m[2];
      if (!codeCompat(fcode, code)) return;
      // 分集：code 含 CDn 时只取对应分集，否则优先单文件；此处统一收下，
      // 由文件名区分后缀机制保证不同分集显示不同条目。
      const url = NGI_SUB_BASE + first + '/' + prefix + '/' + f;
      if (seen[url]) return;
      seen[url] = true;
      results.push({ name: f, url: url, source: 'NGI', langDesc: '简', langlist: { langchs: true } });
    });
  });
  return results;
}

function fetchNGI(code, done) {
  // 先查匹配结果缓存（24h）
  try {
    const raw = $persistentStore.read(ngiResCacheKey(code));
    if (raw) {
      const c = JSON.parse(raw);
      if (c && c.ts && Array.isArray(c.list) && Date.now() - c.ts < SEARCH_CACHE_TTL_MS) {
        log('ngi result cache hit code=' + code + ' n=' + c.list.length);
        done(c.list.slice());
        return;
      }
    }
  } catch (e) {}
  loadNgiIndex(code, function (idx) {
    const list = ngiEntriesFromIndex(code, idx);
    log('search ngi code=' + code + ' matched=' + list.length);
    try { $persistentStore.write(JSON.stringify({ ts: Date.now(), list: list }), ngiResCacheKey(code)); } catch (e) {}
    done(list);
  });
}

function fetchThunder(code, done) {
  $httpClient.get(THUNDER_API + encodeURIComponent(code), function (err, resp, data) {
    try {
      if (err) throw err;
      const j = JSON.parse(data);
      if (j.code !== 0 || j.result !== 'ok' || !Array.isArray(j.data)) {
        log('search thunder bad response');
        done([]); return;
      }
      const seen = {};
      const cands = [];
      j.data.forEach(function (x) {
        if (!x.url || !/^https:\/\//i.test(x.url)) return;
        if (!codeCompat(codeOf(x.name || ''), code)) return;
        if (seen[x.url]) return;
        seen[x.url] = true;
        cands.push({ name: x.name || (code + '.srt'), url: x.url, source: '迅雷', langDesc: '简', langlist: { langchs: true } });
      });
      log('search thunder total=' + j.data.length + ' matched=' + cands.length);
      done(cands);
    } catch (e) {
      log('search thunder error: ' + (e && e.message ? e.message : e));
      done([]);
    }
  });
}

function fetchSubtitleCat(code, done) {
  $httpClient.get(SUBTITLECAT_SEARCH + encodeURIComponent(code), function (err, resp, data) {
    try {
      if (err) throw err;
      const rows = subtitleCatRows(data).filter(function (r) {
        return codeCompat(codeOf(r.title), code);
      }).slice(0, 4);
      log('search subtitlecat exact=' + rows.length);
      if (!rows.length) { done([]); return; }
      const results = [];
      let pending = rows.length;
      let finished = false;
      function oneDone() {
        if (--pending > 0 || finished) return;
        finished = true;
        done(results.filter(function (x) { return !!x; }));
      }
      rows.forEach(function (r, i) {
        $httpClient.get(r.detailUrl, function (err2, resp2, data2) {
          try {
            if (err2) throw err2;
            const pick = subtitleCatPickDownload(data2, r.detailUrl);
            if (pick) {
              const info = langInfoFor(pick.lang);
              results[i] = { name: pick.fileName, url: pick.url, source: 'SubtitleCat', langDesc: info.desc, langlist: info.langlist };
            }
          } catch (e) {
            log('search subtitlecat detail error: ' + (e && e.message ? e.message : e));
          }
          oneDone();
        });
      });
    } catch (e) {
      log('search subtitlecat error: ' + (e && e.message ? e.message : e));
      done([]);
    }
  });
}

function assrtDetailBody(item) {
  // 文件名：<番号>.<原文件名去扩展名><区分后缀>.<扩展名>，如 ABP-447.ABP-447(1).srt；
  // 语言由 lang 字段声明。前置重复番号是因为 SenPlayer 在播放菜单会省略与视频文件名相同的番号前缀，
  // 省略后仍剩原文件名；不重复的话只剩扩展名，无法区分。
  const extMatch = String(item.url || item.title || '').match(/\.(ass|srt)(?:[?#].*)?$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'srt';
  const stem = String(item.title || '').replace(/\.[^.]*$/, '');
  const suffix = item.suffix || '';
  const fileName = (item.code + '.' + stem + suffix + '.' + ext).replace(/[\/\\]/g, '_');
  const display = (item.title || '') + suffix;
  // v2.8：详情来源标识覆盖 NGi / 迅雷 / SubtitleCat 三源。
  const src = item.source || '迅雷';
  const producerName = src === 'NGI' ? 'NGI 字幕仓库' : (src === 'SubtitleCat' ? 'SubtitleCat' : '迅雷字幕');
  const producerId = src === 'NGI' ? 'NGI' : (src === 'SubtitleCat' ? 'SubtitleCat' : 'Thunder');
  const sub = {
    id: item.id,
    subtype: ext === 'ass' ? 'Ass(ass)' : 'Subrip(srt)',
    vote_score: 0,
    lang: { langlist: item.langlist || { langchs: true }, desc: item.langDesc || '简' },
    videoname: item.title,
    upload_time: '2026-01-01 00:00:00',
    revision: 0,
    native_name: display,
    title: display,
    filename: item.title,
    url: item.url,
    size: 0,
    down_count: 0,
    view_count: 0,
    producer: { verifier: '', uploader: '', source: producerName, producer: producerId },
    filelist: [{ url: item.url, f: fileName, s: '' }]
  };
  return JSON.stringify({ sub: { action: 'detail', result: 'succeed', subs: [sub] }, status: 0 });
}

function handleSearch() {
  const q = getParam($request.url, 'q');
  // v2.7：播放器标题可能是「番号 空格 其他内容」，先截空格前第一段再识别番号。
  const keyword = queryKeyword(q);
  const code = codeOf(keyword);
  log('search q=' + q + ' keyword=' + keyword + ' code=' + (code || '(none)'));
  if (!code) { $done({}); return; } // 非番号，放行 assrt 原始响应

  // v2.7：24h 内同番号命中缓存，直接返回记录，跳过三源请求。
  // 恢复 id→条目映射与最近列表，保证随后 detail 按 id 仍能命中，
  // 从而支持反复切换同一番号的不同字幕。
  const cached = loadSearchCache(code);
  if (cached) {
    log('search CACHE HIT code=' + code + ' age=' + Math.round((Date.now() - cached.ts) / 1000) + 's subs=' + cached.subs.length);
    try {
      const map = loadMap();
      const entries = cached.entries || {};
      Object.keys(entries).forEach(function (k) { map[k] = entries[k]; });
      saveMap(map);
      saveLast({ code: code, items: cached.items || [] });
    } catch (e) { log('cache restore error: ' + (e && e.message ? e.message : e)); }
    $done({ body: assrtSearchBody(q, cached.subs) });
    return;
  }

  let ngi = [];
  let thunder = [];
  let cat = [];
  let pending = 3;
  let finished = false;
  function oneDone() {
    if (--pending > 0 || finished) return;
    finished = true;
    try {
      // v2.8：NGI 排最前，其次迅雷，最后 SubtitleCat。
      const picked = ngi.slice(0, 8).concat(thunder.slice(0, 8)).concat(cat.slice(0, 4));
      log('search picked ngi=' + ngi.length + ' thunder=' + thunder.length + ' subtitlecat=' + cat.length + ' total=' + picked.length);
      if (!picked.length) { $done({}); return; } // 三源都无准确匹配，放行
      const map = loadMap();
      const items = [];
      const entries = {}; // v2.7：本次番号对应的完整条目，供缓存命中时恢复 map
      const suffixes = displaySuffixes(picked);
      const subs = picked.map(function (x, i) {
        const id = FAKE_ID_BASE + 1 + i;
        const title = x.name || (code + '.srt');
        const suffix = suffixes[i];
        const entry = { id: id, code: code, title: title, suffix: suffix, url: x.url, source: x.source, langDesc: x.langDesc, langlist: x.langlist };
        map[id] = entry;
        entries[id] = entry;
        items.push({ title: title, suffix: suffix, url: x.url, source: x.source, langDesc: x.langDesc, langlist: x.langlist });
        const sourceLabel = x.source || '迅雷';
        return {
          id: id,
          // 搜索列表不显示格式标签（标题已带扩展名），subtype 置空；
          // 详情 subtype 仍按真实格式返回。
          subtype: '',
          vote_score: 0,
          // 来源显示：assrt 搜索结构没有专用 source 字段，把来源写进
          // lang.desc（语言标签后）并同步写 source/producer，供 SenPlayer 显示。
          lang: { langlist: x.langlist || { langchs: true }, desc: (x.langDesc || '简') + ' ' + sourceLabel },
          videoname: title,
          upload_time: '2026-01-01 00:00:00',
          revision: 0,
          source: sourceLabel,
          producer: { verifier: '', uploader: '', source: sourceLabel, producer: sourceLabel },
          // 搜索列表显示的是 native_name：放原文件名（+区分后缀），
          // 而不是统一的番号，否则每行看起来都一样，无法区分。
          native_name: title + suffix
        };
      });
      const okMap = saveMap(map);
      const okLast = saveLast({ code: code, items: items });
      const okCache = saveSearchCache(code, q, subs, items, entries);
      log('search saved map=' + okMap + ' last=' + okLast + ' cache=' + okCache + ' subs=' + subs.length);
      $done({ body: assrtSearchBody(q, subs) });
    } catch (e) {
      log('search error: ' + (e && e.message ? e.message : e));
      $done({}); // 失败放行
    }
  }
  fetchNGI(code, function (list) { ngi = list || []; oneDone(); });
  fetchThunder(code, function (list) { thunder = list || []; oneDone(); });
  fetchSubtitleCat(code, function (list) { cat = list || []; oneDone(); });
}

function handleDetail() {
  const id = parseInt(getParam($request.url, 'id'), 10);
  log('detail id=' + id);
  if (!id || id < FAKE_ID_BASE) { $done({}); return; } // 真实 assrt id，放行
  const map = loadMap();
  let item = map[id];
  log('detail mapKeys=' + Object.keys(map).length + ' hit=' + !!item);
  if (!item) {
    // 兜底：用最近一次搜索的列表 + 序号取条目
    const last = loadLast();
    const idx = id - FAKE_ID_BASE - 1;
    if (last && Array.isArray(last.items) && last.items[idx]) {
      const li = last.items[idx];
      item = { id: id, code: last.code, title: li.title, suffix: li.suffix || '', url: li.url, source: li.source, langDesc: li.langDesc, langlist: li.langlist };
      log('detail fallback hit last.code=' + last.code + ' idx=' + idx);
    } else {
      log('detail MISS, passthrough (map empty and no usable last search)');
    }
  }
  if (!item || !item.url) { $done({}); return; }
  $done({ body: assrtDetailBody(item) });
}

(function main() {
  try {
    const url = $request.url || '';
    log('run url=' + url);
    if (/\/v1\/sub\/search/.test(url)) { handleSearch(); return; }
    if (/\/v1\/sub\/detail/.test(url)) { handleDetail(); return; }
    $done({});
  } catch (e) {
    log('main error: ' + (e && e.message ? e.message : e));
    $done({});
  }
})();
