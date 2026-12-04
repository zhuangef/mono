// avsub-assrt-shim.js v2.6 — LOON http-response 脚本
// 作用：SenPlayer 搜字幕走 api.assrt.net，但 assrt 库里基本没有日本 AV 番号字幕。
// 本脚本在 LOON MITM 解密后拦截 assrt 的搜索/详情响应：
//   · 搜索关键词含番号（如 ABP-447）时，并行查迅雷字幕接口与 SubtitleCat
//     中文字幕，把结果伪装成 assrt 的搜索 JSON 返回给 SenPlayer；
//     迅雷结果在前，SubtitleCat 结果在后；
//   · SenPlayer 随后请求 /v1/sub/detail?id=<伪造 id> 时，返回伪造详情，
//     文件直链指向对应来源的 .srt/.ass 地址，由 SenPlayer 直接下载加载。
//   · 非番号关键词一律放行，不影响正常电影/剧集的字幕搜索。
//   · 任何一步失败都放行原始响应，绝不破坏原有功能。
//
// v2.0 修复（2026-11-21 实测故障：搜索改写成功，但详情未被拦截，
// assrt 返回 {"errmsg":"subtitle not found","status":20900}，SenPlayer 报“字幕下载失败”）：
//   1. 改为单条规则匹配 /v1/sub/*（搜索+详情走同一条规则同一份脚本），
//      不再依赖两条规则共用同一脚本文件，排除“详情规则未生效 /
//      SCRIPT_URL 只替换了一处”的可能；
//   2. $persistentStore 双写：id→条目映射 + 最近一次搜索的完整列表；
//      详情按 id 查不到映射时，用“最近一次搜索 + 序号”兜底；
//      write 的返回值会打日志，写失败不再静默；
//   3. 全链路 console.log（LOON 脚本日志可查 [AVSub]）：搜索关键词、迅雷返回数、
//      映射保存结果、详情 id 与命中情况；
//   4. 迅雷结果按 URL 去重，避免列表出现同名重复条目。
//
// v2.1（2026-11-21，v2.0 复测仍报“字幕下载失败”，但搜索侧日志已证明
// 规则匹配与映射写入都正常：thunder total=12 matched=10，saved map=true last=true）：
//   5. 详情 filelist 的文件名按 assrt 真实形态加语言标记：<番号>.chs.srt / .chs.ass
//      （真实 assrt 文件名如 ....chs.ass / ....chs&eng.srt；v2.0 之前直接用迅雷原名
//      ABP-447.srt，不带语言标记，SenPlayer 很可能按语言标记选文件，
//      找不到带标记的文件就报下载失败）。
//
// v2.2（2026-11-21，根因找到）：SenPlayer 的搜索请求是 https，
// 但详情请求是明文 http://api.assrt.net/v1/sub/detail，而 .lplugin 规则只写了
// ^https://，所以详情从 v1.0 到 v2.1 从来没被拦截过（IDPC-001 复测：
// 详情仍直达 assrt 返回 20900 subtitle not found）。本次只改规则为
// ^https?://（http/https 都匹配），脚本逻辑本身与 scheme 无关，无需改动。
// 注意：点击字幕后的正确流程是两步——先有 detail 请求（被脚本拦截改写，
// 返回含迅雷直链的 filelist），SenPlayer 再去下载那个 .srt 直链；
// detail 请求本身不是错误，关键是它必须被拦截。
//
// v2.2 已确认成功（2026-11-21 晚，ABP-984 真机）：字幕可搜索、下载、播放，
// SenPlayer 接受 filelist 里非 assrt.net 域名的迅雷直链。
//
// v2.3（显示名改进）：搜索列表原来每行标题都是统一的番号（native_name=番号），
// 无法区分；改为显示迅雷原文件名，同名条目追加时长区分（[223分钟]），
// 时长也相同再加 (#2)。播放菜单里 SenPlayer 会省略与视频文件名相同的番号前缀，
// 原来只剩 chs.srt / chs.ass；详情文件名改为 <番号>.<原文件名>.chs.<扩展名>
// （重复番号），省略前缀后仍剩原文件名，如 ABP-984(1).chs.srt。
//
// v2.4：同名条目不再追加时长，只追加编号 (2)/(3)……；详情文件名去掉 .chs 标记，
// 改为 <番号>.<原文件名>.<扩展名>。语言仍由 JSON 的 lang 字段声明为简体。
//
// v2.5：新增 SubtitleCat 中文字幕第二源。搜索时并行查迅雷与 SubtitleCat，
// 迅雷结果在前、SubtitleCat 结果在后；SubtitleCat 结果先按番号严格过滤，
// 再预取详情页确认中文下载直链；任一源失败不影响另一源，
// 两源都无准确结果时放行 assrt 原始响应。搜索结果写入来源：
// lang.desc 为“简 迅雷”/“简 SubtitleCat”（繁体为“繁 SubtitleCat”），
// 并同步写 source 与 producer.source/producer，供 SenPlayer 在标签后显示来源。
//
// v2.6：搜索结果 subtype 置空，隐藏 Ass(ass)/Subrip(srt) 格式标签
// （标题已带 .ass/.srt 扩展名）；详情 subtype 保持真实格式不变。
//
// 诊断方法：复测后在 LOON 脚本日志里找 Match URL 含 /v1/sub/detail 的那条记录，
//           看 detail 分支是否执行、mapKeys 与 hit 是什么；抓包里详情应出现
//           replace_response，随后应有对 subtitle.v.geilijiasu.com 的下载请求。
//
// 依赖：LOON 已安装并信任 CA、MITM hostname 含 api.assrt.net。

const FAKE_ID_BASE = 900000000; // 伪造 id 段，避开 assrt 真实 id（目前约 6 位数）
const MAP_KEY = 'avsub_map_v1';
const LAST_KEY = 'avsub_last_v1';
const THUNDER_API = 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=';
const SUBTITLECAT_SEARCH = 'https://subtitlecat.com/index.php?search=';
const SUBTITLECAT_BASE = 'https://subtitlecat.com/';

function log(msg) { try { console.log('[AVSub] ' + msg); } catch (e) {} }

function codeOf(s) {
  // 移植自 115 油猴脚本：支持 FC2-PPV-5003320 / ABP-12345 / SSNI-123
  const t = String(s || '').toUpperCase().replace(/[_\s]+/g, '-');
  const m = t.match(/(?:^|[^A-Z0-9])((?:[A-Z]{2,10}\d{0,2}-){0,2}[A-Z]{2,10}\d{0,2})-(\d{2,8})(?=$|[^A-Z0-9])/);
  if (m) return m[1] + '-' + m[2];
  const m2 = t.match(/(?:^|[^A-Z0-9])([A-Z]{2,10})(\d{3,8})(?=$|[^A-Z0-9])/);
  return m2 ? m2[1] + '-' + m2[2] : '';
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
  // 文件名：<番号>.<原文件名去扩展名><区分后缀>.<扩展名>，如
  // ABP-447.ABP-447(1).srt（v2.4 起去掉 .chs 标记，语言由 lang 字段声明）；
  // 前置重复番号是因为 SenPlayer 在播放菜单会省略与视频文件名相同的番号前缀，
  // 省略后仍剩原文件名；不重复的话只剩扩展名，无法区分。
  const extMatch = String(item.url || item.title || '').match(/\.(ass|srt)(?:[?#].*)?$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'srt';
  const stem = String(item.title || '').replace(/\.[^.]*$/, '');
  const suffix = item.suffix || '';
  const fileName = (item.code + '.' + stem + suffix + '.' + ext).replace(/[\/\\]/g, '_');
  const display = (item.title || '') + suffix;
  const isCat = item.source === 'SubtitleCat';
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
    producer: { verifier: '', uploader: '', source: isCat ? 'SubtitleCat' : '迅雷字幕', producer: isCat ? 'SubtitleCat' : 'Thunder' },
    filelist: [{ url: item.url, f: fileName, s: '' }]
  };
  return JSON.stringify({ sub: { action: 'detail', result: 'succeed', subs: [sub] }, status: 0 });
}

function handleSearch() {
  const q = getParam($request.url, 'q');
  const code = codeOf(q);
  log('search q=' + q + ' code=' + (code || '(none)'));
  if (!code) { $done({}); return; } // 非番号，放行 assrt 原始响应
  let thunder = [];
  let cat = [];
  let pending = 2;
  let finished = false;
  function oneDone() {
    if (--pending > 0 || finished) return;
    finished = true;
    try {
      const picked = thunder.slice(0, 8).concat(cat.slice(0, 4));
      log('search picked thunder=' + thunder.length + ' subtitlecat=' + cat.length + ' total=' + picked.length);
      if (!picked.length) { $done({}); return; } // 两源都无准确匹配，放行
      const map = loadMap();
      const items = [];
      const suffixes = displaySuffixes(picked);
      const subs = picked.map(function (x, i) {
        const id = FAKE_ID_BASE + 1 + i;
        const title = x.name || (code + '.srt');
        const suffix = suffixes[i];
        const entry = { id: id, code: code, title: title, suffix: suffix, url: x.url, source: x.source, langDesc: x.langDesc, langlist: x.langlist };
        map[id] = entry;
        items.push({ title: title, suffix: suffix, url: x.url, source: x.source, langDesc: x.langDesc, langlist: x.langlist });
        const sourceLabel = x.source || '迅雷';
        return {
          id: id,
          // v2.6：搜索列表不显示 Ass(ass)/Subrip(srt) 格式标签（标题已带扩展名），
          // subtype 置空；详情 subtype 仍按真实格式返回。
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
      log('search saved map=' + okMap + ' last=' + okLast + ' subs=' + subs.length);
      $done({ body: assrtSearchBody(q, subs) });
    } catch (e) {
      log('search error: ' + (e && e.message ? e.message : e));
      $done({}); // 失败放行
    }
  }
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
