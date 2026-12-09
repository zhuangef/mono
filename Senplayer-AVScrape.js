// Senplayer-AVScrape.js v3.7.11 — LOON 脚本（http-request + http-response 共用）
//
// 刮削源：MetaTube Server JSON API。
//   后端：MT_SERVERS 数组，按顺序使用；第一个连不上/报错自动切换下一个（请求级重试 + 故障冷却持久化）。
//   流程：/v1/movies/search?q=<番号>&fallback=true 取服务端排序首个结果（沿用服务端优先级）
//         -> /v1/movies/<provider>/<id>?lazy=false 补全详情
//         -> /v1/actors/search?q=<演员名> 补演员头像（Gfriends 源）
//         -> 组装成 SenPlayer 的 TMDB 实体结构替换进 match/batch 响应。
//   封面与演员头像走本地回图（handleImage），带长期 immutable 缓存头，由 SenPlayer 落盘。
//   缓存按番号分片（smt_v11_<番号>），避免上千部时反复序列化导致 LOON 内存溢出。
//   实体标识 revision 31 / 图片后缀 -v311 / 缓存键 smt_v11_*。
//   v3.4.0：每批番号由串行改为并发(MT_CONCURRENCY=5)，请求间隔 400~700ms 降到 150~300ms，
//           网络等待重叠，大幅缩短批量刮削耗时；全局节流仍错开请求时隙，不会打爆后端。
//   v3.5.0：改用两个自建后端 + 自动故障切换（首个失败即换下一个，故障后端冷却 10 分钟）。
//   v3.6.0：主源详情缺预览图时（如 FANZA 的 ABP-984），从搜索结果其他候选源借预览图/封面补全。
//   v3.7.0：DeepL API 把标题/简介(片商·系列·导演·演员)/类别标签翻成简体中文并缓存；
//           简介去掉番号前缀；类别标签(• 分隔)再复制一份追加到标题后面。
//   v3.7.1：fallback 搜索结果按番号精确过滤（避免 fuzzy 结果选错片/借错图）；
//           DMM thumb 横版 pl.jpg 转竖版 ps.jpg；javbus.com 图片 403 时从候选源借 DMM 图；
//           演职人员栏演员名保留日文原文（不翻译）。
//   v3.7.2：演职人员栏导演名也保留日文原文（与演员栏一致，不翻译）；简介里的导演仍用译文。
//   v3.7.3：默认关闭 DeepL 翻译（DEEPL_ENABLED=false），不向任何第三方上传文本、清空明文 key；
//           即使旧缓存里已有译文也不再显示，标题/简介/类别全部保留日文原文。
//           如需重新开启：把 DEEPL_ENABLED 改回 true 并填入自己的 DEEPL_KEY。
//   v3.7.4：标题 = 番号 + 标题 + 分类；简介 = 番号 + 标题 + 片商 + 系列 + summary（均按序拼接，日文原文）。
//   v3.7.5：修复简介重复——SenPlayer 会把 originalTitle 以 [originalTitle] 形式拼在 overview 前，
//           原先 originalTitle 与 title 同值，故简介弹窗先出现一遍完整标题再出现 overview；现置空 originalTitle。
//           简介里番号与标题改为空格分隔（番号 标题；片商：X；系列：X；简介：summary）。
//   v3.7.6：实测 originalTitle 置空后简介仍重复，确认弹窗拼在 overview 前的是 [title] 而非 [originalTitle]。
//           标题保持不变（番号 标题 分类），overview 去掉番号+标题段，只留片商/系列/简介：summary，避免与 [title] 重复。
//   v3.7.7：试让简介弹窗不显示分类——弹窗方括号段可能是 originalTitle 为空时回退 title，
//           故 originalTitle 改填不带分类的「番号 标题」；若弹窗优先用 originalTitle，分类即从弹窗消失，title 不受影响。
//           （真机实测方括号段确为 title、非 originalTitle 回退，弹窗分类暂时保留不处理。）
//   v3.7.8：summary 本身含换行时压成单行再拼进 overview（中日文断行直接接上，西文断行补空格，<br> 一并去掉）。
//   v3.7.9：演员名归一——直查 Gfriends Filetree.json 索引，同一演员不同名字统一显示为组内简体中文名
//           （无简体名时用主流艺名）；解析结果按演员逐个缓存，索引整表不落盘，拉取失败保持原名。
//   v3.7.10：归一汇总日志每次必打（全部命中缓存时也打印 cached/renamed/pending），便于确认归一已运行。
//   v3.7.11：去掉成功拉索引的 24 小时节流（有未缓存演员就拉一次，失败仍 1 小时内不重试）；
//           改名/未命中逐个打印 gf alias 日志。
//   配置与自建后端见《Senplayer-AVScrape.md》。

// ==================== 用户配置区（一般无需改动） ====================
// 后端列表：按顺序使用，第一个连不上/报错时自动切换到下一个（请求级重试 + 记住故障）。
//   每项 { server, token }；公开后端 token 留空，自建后端填 Bearer Token。
//   可继续往后追加更多后端。curl <server>/v1/providers 查看该后端启用的源。
const MT_SERVERS = [
  { server: 'https://metatube-server-r2w52yin-zhuangef.cloady.io', token: '9q6VqH6L5K0kB0K6P3sH0N0M7pQ1R2P3fV8V5R0pC0vU6rR4vF7mK2iA8hL0lC7jO5yU3tU0vU4oZ2hB6uH6pH8iM4wH2dB2' },
  { server: 'https://metatube-server-xz3h.onrender.com', token: '9245144819af6ddfb686c531e2a71cf8' }
];
const MT_FALLBACK = true;             // true=跨源搜索（沿用服务端优先级）；false=仅指定源
const MT_PROVIDER = '';               // 留空=服务端默认优先级；指定如 FANZA 则只查该源
const MT_ACTOR_AVATAR = true;         // 是否获取演员头像（关掉可省去演员查询请求）
const MT_TIMEOUT_MS = 25000;          // 单次 API 超时（自建后端冷启动较慢，放宽到 25s）
const BACKEND_FAIL_COOLDOWN_MS = 10 * 60 * 1000; // 故障后端冷却 10 分钟后才重试（render 冷启动需几十秒）
const BACKEND_STATE_KEY = 'smt_backend_state_v1';  // 后端健康状态（持久化，跨脚本执行）
// ---- 速度配置 ----
// 每批番号的并发数：多个番号同时请求，让网络等待(约 1.8s/次)重叠，而不是一个接一个。
//   实测公开后端并发 20 请求均无 429，故默认 5 很安全。想更稳调小(1=串行)，想更快调大(≤10)。
const MT_CONCURRENCY = 5;
// 相邻 MetaTube 请求间隔下限/抖动（防后端限流）。全局节流会把请求按此错开，不因并发打爆后端。
//   默认 150~300ms（原 400~700ms）；若后端偶发 429/503，调大这两个值。
const MIN_GAP_MS = 150;
const GAP_JITTER_MS = 150;
// ---- DeepL 翻译（v3.7，v3.7.3 起默认关闭） ----
// 默认关闭：不向任何第三方上传文本，标题/简介/类别全部保留日文原文。
// 如需开启：把 DEEPL_ENABLED 改回 true，并在 DEEPL_KEY 填入你自己的 key（不要提交到公开仓库）。
// - 把 MetaTube 返回的日文 标题 / 简介里的片商·系列·导演·演员 / 类别标签 翻成简体中文。
// - 免费 API key 以 :fx 结尾，端点必须用 api-free.deepl.com；付费 key 把 DEEPL_API 改成 api.deepl.com。
// - 强制 source_lang=JA：实测自动检测会把「虎山円光」这类日文人名误判成中文而不翻译。
// - 翻译结果按番号分片缓存（meta._i18n），同一部片只翻译一次；失败自动保留原文，不阻断刮削。
const DEEPL_ENABLED = false;
const DEEPL_KEY = '';  // 已清空：如重新开启请填入自己的 key
const DEEPL_API = 'https://api-free.deepl.com/v2/translate';
const DEEPL_TARGET = 'ZH-HANS';       // ZH-HANS=简体 / ZH-HANT=繁体 / ZH=不区分
const DEEPL_SOURCE = 'JA';            // 留空 '' 则自动检测（不推荐，日文人名会误判）
const DEEPL_BATCH = 50;               // 单次请求最多文本条数（DeepL 单请求 128KiB 上限）
const DEEPL_CONCURRENCY = 3;          // 同时发出的 DeepL 请求数（避免免费账户 429）
const DEEPL_MIN_GAP_MS = 120;         // 相邻 DeepL 请求最小间隔
const DEEPL_TIMEOUT_MS = 15000;       // 单次翻译超时
// ---- 演员名归一（v3.7.9，Gfriends 索引直查） ----
// 同一演员的不同名字（曾用名/译名等）统一显示为 Gfriends 组内的简体中文名，无简体名时用主流艺名。
// 索引 Filetree.json 约 6.5MB（gzip 约 1MB）：只要出现未缓存演员就拉一次（单次执行只拉一次，解析结果逐个落缓存），
// 内存里解析、只解析本批名字，整表不落盘（persistentStore 单值有大小上限，有 OOM 前科）；
// 解析结果按演员逐个缓存（gf_alias_<原名>），拉取/解析失败保持原名、不阻断刮削。
const GF_ALIAS_ENABLED = true;        // 演员名归一开关
const GF_FILETREE_URLS = [            // 索引地址：jsdelivr 镜像优先，raw 兜底
  'https://cdn.jsdelivr.net/gh/gfriends/gfriends@master/Filetree.json',
  'https://cdn.jsdelivr.net/gh/xinxin8816/gfriends/Filetree.json',
  'https://raw.githubusercontent.com/gfriends/gfriends/master/Filetree.json'
];
const GF_ALIAS_TTL_MS = 30 * 24 * 3600 * 1000;      // 正结果缓存 30 天
const GF_ALIAS_NEG_TTL_MS = 7 * 24 * 3600 * 1000;   // 负结果（查不到/歧义）缓存 7 天
const GF_INDEX_FAIL_RETRY_MS = 3600 * 1000;         // 拉取失败后 1 小时内不重试
const GF_ALIAS_TIMEOUT_MS = 30000;                  // 单次拉索引超时
// ==================================================================

const REQ_KEY = 'senplayer_javdb_req_v2';                 // 番号暂存
// 缓存分片。每部影片/每位演员各自一个 key，避免把上千部塞进一个大对象。
// $persistentStore 的单个 value 有大小上限，大对象写盘会失败并导致反复 parse，是 OOM 主因。
const CACHE_PREFIX = 'smt_v11_';                          // 影片缓存: smt_v11_<番号>
const CACHE_INDEX_KEY = 'smt_v11_index';                  // 索引: 仅存番号字符串数组（很小）
const ACTOR_PREFIX = 'smta_v11_';                         // 演员头像缓存: smta_v11_<演员名>
const ACTOR_INDEX_KEY = 'smta_v11_index';                 // 演员索引: 演员名数组（很小）
const GF_ALIAS_PREFIX = 'gf_alias_';                      // 演员名归一缓存: gf_alias_<原名> -> {name, ts}
const GF_ALIAS_INDEX_KEY = 'gf_alias_index';              // 归一缓存索引: 原名数组（清缓存用）
const GF_ALIAS_STATE_KEY = 'gf_alias_state_v1';           // 索引拉取状态 {okAt, failAt}
const OLD_CACHE_KEY = 'senplayer_metatube_cache_v10';     // 旧大对象缓存（一次性迁移后删除）
const OLD_ACTOR_KEY = 'senplayer_metatube_actor_v1';
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const WATCHDOG_MS = 108000;
const NEW_BASE = 'https://javdb.com/javdb-cookie';        // 控制页入口（javdb 永久域名，Safari 可打开）

// 运行时状态（进程内，不跨脚本执行）
let _lastReqAt = 0;
let _lastDeeplAt = 0;
let _deeplDisabled = false;   // 配额超限 / 鉴权失败时本次运行内不再重试

function log() {
  console.log('[AVScrape] ' + Array.prototype.slice.call(arguments).join(' '));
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
// 取字符串数组：去空、去重（跨源补全预览图用）
function pickStrings(arr) {
  const out = [];
  (arr || []).forEach(function (x) {
    if (x && typeof x === 'string' && x.trim() && out.indexOf(x.trim()) < 0) out.push(x.trim());
  });
  return out;
}

// ============ DeepL 翻译（v3.7） ============
// 单次 POST /v2/translate：texts 一批，返回同长度译文数组；失败返回 null（由调用方保留原文）。
// 429/529/5xx/超时最多重试 2 次；401/403/456(配额) 本次运行内直接停用翻译。
function deeplTranslate(texts, cb) {
  // 老版本内核/测试桩可能没有 post，直接跳过翻译，绝不拖慢或阻断刮削。
  if (_deeplDisabled || !texts || !texts.length || typeof $httpClient === 'undefined' || typeof $httpClient.post !== 'function') return cb(null);
  const payload = { text: texts, target_lang: DEEPL_TARGET };
  if (DEEPL_SOURCE) payload.source_lang = DEEPL_SOURCE;
  const body = JSON.stringify(payload);
  let attempt = 0, settled = false;
  const finish = function (out) { if (settled) return; settled = true; cb(out); };
  const retryOrFail = function (status) {
    if (attempt < 2 && (status === 0 || status === 429 || status === 529 || status >= 500)) {
      log('deepl retry status=' + status + ' attempt=' + attempt);
      return later(send, 600 * attempt);
    }
    log('deepl failed status=' + status + ' n=' + texts.length);
    finish(null);
  };
  const send = function () {
    attempt++;
    let done = false;
    later(function () { if (!done) { done = true; retryOrFail(0); } }, DEEPL_TIMEOUT_MS);
    try {
      $httpClient.post({
        url: DEEPL_API,
        headers: {
          'Authorization': 'DeepL-Auth-Key ' + DEEPL_KEY,
          'Content-Type': 'application/json',
          'User-Agent': 'Senplayer-AVScrape/3.7'
        },
        body: body,
        timeout: DEEPL_TIMEOUT_MS
      }, function (err, resp, data) {
        if (done) return;
        done = true;
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        if (status === 200) {
          const obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || ''));
          if (obj && Array.isArray(obj.translations) && obj.translations.length === texts.length) {
            return finish(obj.translations.map(function (t, i) {
              return (t && typeof t.text === 'string') ? t.text : texts[i];
            }));
          }
          return retryOrFail(status);
        }
        if (status === 456 || status === 401 || status === 403) {
          _deeplDisabled = true;
          log('deepl disabled status=' + status + ' (quota/auth)');
          return finish(null);
        }
        retryOrFail(status);
      });
    } catch (e) {
      if (!done) { done = true; retryOrFail(0); }
    }
  };
  const now = Date.now();
  const slot = Math.max(now, _lastDeeplAt) + DEEPL_MIN_GAP_MS;
  _lastDeeplAt = slot;
  later(send, slot - now);
}

// 从 meta 收集需要翻译的短文本，保留位置以便回填（标题/片商/系列/导演/演员/类别）。
// 简介 overview 由这些字段在 buildEntity 里组装，故不单独翻译 summary（省 DeepL 字符）。
function collectTranslatable(meta) {
  const out = [];
  const add = function (key, idx, val) {
    const s = String(val == null ? '' : val).trim();
    if (s) out.push({ key: key, idx: idx, text: s });
  };
  add('title', -1, meta.title);
  add('studio', -1, meta.studio);
  add('series', -1, meta.series);
  add('director', -1, meta.director);
  (meta.actors || []).forEach(function (a, i) { add('actors', i, a); });
  (meta.categories || []).forEach(function (g, i) { add('categories', i, g); });
  return out;
}
// 把译文写回 meta._i18n[DEEPL_TARGET]；未返回的项保留原文。
function applyTranslated(meta, list, outs) {
  const f = {
    title: meta.title, studio: meta.studio, series: meta.series, director: meta.director,
    actors: (meta.actors || []).slice(), categories: (meta.categories || []).slice()
  };
  list.forEach(function (x, i) {
    const t = String(outs[i] == null ? '' : outs[i]).trim() || x.text;
    if (x.key === 'actors') f.actors[x.idx] = t;
    else if (x.key === 'categories') f.categories[x.idx] = t;
    else f[x.key] = t;
  });
  if (!meta._i18n) meta._i18n = {};
  meta._i18n[DEEPL_TARGET] = f;
}
// 批量翻译 metas（含缓存命中与本次新刮的），按 DEEPL_BATCH 切块、DEEPL_CONCURRENCY 并发。
function translateMetas(metas, cb) {
  if (!DEEPL_ENABLED || _deeplDisabled) return cb();
  const codes = Object.keys(metas).filter(function (c) {
    const m = metas[c];
    return m && !(m._i18n && m._i18n[DEEPL_TARGET]);
  });
  if (!codes.length) return cb();
  const entries = [];
  codes.forEach(function (code) {
    const list = collectTranslatable(metas[code]);
    if (list.length) entries.push({ code: code, list: list });
  });
  if (!entries.length) return cb();
  const chunks = [];
  let cur = [], curN = 0;
  entries.forEach(function (e) {
    if (cur.length && curN + e.list.length > DEEPL_BATCH) { chunks.push(cur); cur = []; curN = 0; }
    cur.push(e); curN += e.list.length;
  });
  if (cur.length) chunks.push(cur);
  let left = chunks.length, finished = false, next = 0;
  const done = function () { if (!finished) { finished = true; cb(); } };
  const run = function () {
    if (next >= chunks.length) return;
    const chunk = chunks[next++];
    const texts = [];
    chunk.forEach(function (e) { e.list.forEach(function (x) { texts.push(x.text); }); });
    deeplTranslate(texts, function (outs) {
      try {
        if (outs) {
          let p = 0;
          chunk.forEach(function (e) {
            applyTranslated(metas[e.code], e.list, outs.slice(p, p + e.list.length));
            p += e.list.length;
            movieSet(e.code, metas[e.code]); // 译文随分片缓存，下次刮削零请求
          });
        } else {
          log('deepl skip translation for ' + chunk.length + ' movies (keep original)');
        }
      } catch (e) { log('deepl apply error ' + e); }
      if (--left <= 0) return done();
      run();
    });
  };
  const n = Math.min(DEEPL_CONCURRENCY, chunks.length);
  for (let i = 0; i < n; i++) run();
}

// ============ 后端故障切换 ============
// 状态存 $persistentStore，跨脚本执行记住哪个后端挂了、冷却到什么时候。
// 结构: { <server>: { failUntil: <ms> } } ；未记录或已过冷却期 => 视为可用。
function backendState() {
  const st = storeRead(BACKEND_STATE_KEY);
  return (st && typeof st === 'object') ? st : {};
}
function backendAvailable(cfg, st, now) {
  const rec = st[cfg.server];
  return !(rec && rec.failUntil && now < rec.failUntil);
}
// 返回按优先级排序的可用后端数组；全部冷却中时按「最早可重试」排序兜底。
function availableBackends() {
  const st = backendState(), now = Date.now();
  const ok = [], cooling = [];
  MT_SERVERS.forEach(function (cfg) {
    if (backendAvailable(cfg, st, now)) ok.push(cfg);
    else cooling.push({ cfg: cfg, until: (st[cfg.server] || {}).failUntil || 0 });
  });
  if (ok.length) return ok;
  cooling.sort(function (a, b) { return a.until - b.until; });
  return cooling.map(function (x) { return x.cfg; }); // 全挂时也逐个试一遍
}
function markBackendFail(server) {
  const st = backendState();
  st[server] = { failUntil: Date.now() + BACKEND_FAIL_COOLDOWN_MS };
  storeWrite(BACKEND_STATE_KEY, st);
  log('backend FAILED -> cooldown ' + Math.round(BACKEND_FAIL_COOLDOWN_MS / 60000) + 'min | ' + server);
}
function markBackendOK(server) {
  const st = backendState();
  if (st[server]) { delete st[server]; storeWrite(BACKEND_STATE_KEY, st); log('backend RECOVERED | ' + server); }
}
function backendLabel() {
  const st = backendState(), now = Date.now();
  return MT_SERVERS.map(function (c, i) {
    return '#' + (i + 1) + (backendAvailable(c, st, now) ? 'OK' : 'COOLING') + ':' + c.server.replace(/^https?:\/\//, '').slice(0, 28);
  }).join(' | ');
}

// ============ 分片缓存层 ============
// 每个番号/演员一个独立 key，读写只碰当前这一条，杜绝「整体序列化上千部」。
function movieGet(code) {
  const rec = storeRead(CACHE_PREFIX + code);
  if (rec && rec.meta && Date.now() - (rec.ts || 0) < CACHE_TTL_MS) return rec.meta;
  return null;
}
// 回图专用：只要有分片缓存就返回，不检查 TTL。
// 图片已落盘在 SenPlayer 后一般不再回图；万一 SenPlayer 清了图片缓存而分片已过 30 天，
// 仍应能回图（图片 URL 稳定，过期也有效），否则图会变空。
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
// ============ 演员名归一（v3.7.9，Gfriends Filetree 索引直查） ============
// Filetree 结构：Content/<目录>/<名字>.jpg -> <主流艺名>.jpg?t=<ts>，
// 别名键含曾用名、简中/繁中译名、片假名、罗马拼音，全部指向主流艺名文件。
function gfCleanName(fn) {
  let n = String(fn || '').split('?')[0];
  if (/\.jpg$/i.test(n)) n = n.slice(0, -4);
  if (n.indexOf('AI-Fix-') === 0) n = n.slice(7);
  return n.trim();
}
// 简体/繁体特征字（仅用于组内候选打分，不做繁简转换）
const GF_SIMP_CHARS = '仓诗织玛丽樱凉梦东车马龙凤龟齐齿龄见贝页风飞饭馆馆这进远运还过达选连迟适逊递逻邓郑郭阎陆陈陇陕韩顾颂顿颁颅领颇颈频题颜额颠类页顶项顺须顽顾顿颁';
const GF_TRAD_CHARS = '倉詩織瑪麗櫻涼夢東車馬龍鳳龜齊齒齡見貝頁風飛飯這進遠運還過達選連遲適遜遞邏鄧鄭郭閻陸陳隴陝韓顧頌頓頒顱領頗頸頻題顏額顛類頂項順須頑';
// 组内选规范名：候选为纯汉字名（无假名/罗马拼音/数字后缀）；
// 打分 = 与主流艺名共享字数*10 + 共同前缀字数*5 + 简体特征字*3 - 繁体特征字*2；
// 无纯汉字候选时用主流艺名。主流艺名本身也是候选，共享字最多时自然胜出。
function gfPickCanonical(main, groupNames) {
  const cands = [];
  const seen = {};
  [main].concat(groupNames || []).forEach(function (n) {
    if (n && !seen[n] && /^[\u3400-\u9fff]+$/.test(n)) { seen[n] = 1; cands.push(n); }
  });
  if (!cands.length) return main;
  let best = main, bestScore = -Infinity;
  cands.forEach(function (cand) {
    let shared = 0;
    const mainChars = {};
    for (let i = 0; i < main.length; i++) mainChars[main.charAt(i)] = 1;
    for (let i = 0; i < cand.length; i++) if (mainChars[cand.charAt(i)]) shared++;
    let prefix = 0;
    while (prefix < cand.length && prefix < main.length && cand.charAt(prefix) === main.charAt(prefix)) prefix++;
    let score = shared * 10 + prefix * 5;
    for (let i = 0; i < cand.length; i++) {
      const ch = cand.charAt(i);
      if (GF_SIMP_CHARS.indexOf(ch) >= 0) score += 3;
      if (GF_TRAD_CHARS.indexOf(ch) >= 0) score -= 2;
    }
    if (score > bestScore) { bestScore = score; best = cand; }
  });
  return best;
}
function gfAliasGet(name) {
  const rec = storeRead(GF_ALIAS_PREFIX + name);
  if (!rec || typeof rec.ts !== 'number') return undefined; // 未缓存
  const ttl = rec.name ? GF_ALIAS_TTL_MS : GF_ALIAS_NEG_TTL_MS;
  if (Date.now() - rec.ts >= ttl) return undefined; // 已过期
  return rec.name || null; // null = 负结果（查不到/歧义，保持原名）
}
function gfAliasSet(name, canonical) {
  storeWrite(GF_ALIAS_PREFIX + name, { name: canonical || null, ts: Date.now() });
  const idx = storeRead(GF_ALIAS_INDEX_KEY) || [];
  if (idx.indexOf(name) < 0) { idx.push(name); storeWrite(GF_ALIAS_INDEX_KEY, idx); }
}
// 拉 Filetree 索引（镜像挨个试），成功 cb(contentObj)，失败 cb(null)。不阻断刮削。
function fetchFiletree(cb) {
  if (typeof $httpClient === 'undefined' || typeof $httpClient.get !== 'function') return cb(null);
  let idx = 0, settled = false;
  const finish = function (content) { if (!settled) { settled = true; cb(content); } };
  later(function () { finish(null); }, GF_ALIAS_TIMEOUT_MS * GF_FILETREE_URLS.length + 5000);
  const tryNext = function () {
    if (settled) return;
    if (idx >= GF_FILETREE_URLS.length) return finish(null);
    const url = GF_FILETREE_URLS[idx++];
    try {
      $httpClient.get({ url: url, headers: { 'Accept': 'application/json' }, timeout: GF_ALIAS_TIMEOUT_MS }, function (err, resp, data) {
        if (settled) return;
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        let obj = null;
        if (status === 200 && data) {
          try { obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data)); } catch (e) { obj = null; }
        }
        if (obj && obj.Content && typeof obj.Content === 'object') return finish(obj.Content);
        log('gf filetree fetch failed status=' + status + ' url#' + idx);
        tryNext();
      });
    } catch (e) { tryNext(); }
  };
  tryNext();
}
// 解析一批演员原名 -> {原名: 规范名}（只含需要改名的）。cb(map)，任何失败都回调空映射。
function resolveActorAliases(names, cb) {
  const out = {};
  if (!GF_ALIAS_ENABLED || !names || !names.length) return cb(out);
  const pending = [];
  let cachedCount = 0;
  names.forEach(function (name) {
    if (!name || out[name] !== undefined || pending.indexOf(name) >= 0) return;
    const cached = gfAliasGet(name);
    if (cached === undefined) pending.push(name);
    else { cachedCount++; if (cached && cached !== name) { out[name] = cached; log('gf alias ' + name + ' -> ' + cached); } }
  });
  if (!pending.length) {
    log('gf alias cached=' + cachedCount + ' renamed=' + Object.keys(out).length + ' pending=0');
    return cb(out);
  }
  const state = storeRead(GF_ALIAS_STATE_KEY) || {};
  const now = Date.now();
  const throttled = state.failAt && now - state.failAt < GF_INDEX_FAIL_RETRY_MS;
  if (throttled) {
    log('gf alias skip fetch (throttled) cached=' + cachedCount + ' pending=' + pending.length);
    return cb(out);
  }
  fetchFiletree(function (content) {
    if (!content) {
      storeWrite(GF_ALIAS_STATE_KEY, { okAt: state.okAt || 0, failAt: Date.now() });
      log('gf alias index unavailable, keep original names cached=' + cachedCount + ' pending=' + pending.length);
      return cb(out);
    }
    storeWrite(GF_ALIAS_STATE_KEY, { okAt: Date.now(), failAt: 0 });
    try {
      // 第一遍：只找本批名字指向的主流艺名（歧义 = 指向多个主流艺名，不归一）
      const pendingSet = {};
      pending.forEach(function (n) { pendingSet[n] = 1; });
      const name2canons = {};
      Object.keys(content).forEach(function (dir) {
        const files = content[dir] || {};
        Object.keys(files).forEach(function (k) {
          const key = gfCleanName(k);
          if (!pendingSet[key]) return;
          const canon = gfCleanName(files[k]);
          if (!canon) return;
          if (!name2canons[key]) name2canons[key] = {};
          name2canons[key][canon] = 1;
        });
      });
      const wantedCanons = {};
      pending.forEach(function (n) {
        const canons = name2canons[n] ? Object.keys(name2canons[n]) : [];
        if (canons.length === 1) wantedCanons[canons[0]] = 1;
      });
      // 第二遍：只收集这些主流艺名的组内名字（选简体名用），不建全表
      const groups = {};
      if (Object.keys(wantedCanons).length) {
        Object.keys(content).forEach(function (dir) {
          const files = content[dir] || {};
          Object.keys(files).forEach(function (k) {
            const canon = gfCleanName(files[k]);
            if (!wantedCanons[canon]) return;
            const key = gfCleanName(k);
            if (!key) return;
            if (!groups[canon]) groups[canon] = {};
            groups[canon][key] = 1;
          });
        });
      }
      let resolved = 0;
      pending.forEach(function (n) {
        const canons = name2canons[n] ? Object.keys(name2canons[n]) : [];
        if (canons.length !== 1) { gfAliasSet(n, null); log('gf alias miss ' + n); return; } // 查不到/歧义：负缓存
        const main = canons[0];
        const canonical = gfPickCanonical(main, Object.keys(groups[main] || {}));
        gfAliasSet(n, canonical);
        if (canonical && canonical !== n) { out[n] = canonical; resolved++; log('gf alias ' + n + ' -> ' + canonical); }
      });
      log('gf alias resolved=' + resolved + '/' + pending.length + ' cached=' + cachedCount + ' renamed=' + Object.keys(out).length);
    } catch (e) {
      log('gf alias parse error ' + e + ' cached=' + cachedCount + ' pending=' + pending.length);
    }
    cb(out);
  });
}
// 给每部 meta 挂 _aliasMap（仅内存，不落盘）：覆盖新鲜刮削与缓存命中两条路径。
function attachAliasMaps(metas, cb) {
  if (!GF_ALIAS_ENABLED) { log('gf alias disabled'); return cb(); }
  const names = [];
  Object.keys(metas || {}).forEach(function (code) {
    ((metas[code] && metas[code].actors) || []).forEach(function (a) {
      const n = String(a || '').replace(/♀/g, '').trim();
      if (n && names.indexOf(n) < 0) names.push(n);
    });
  });
  if (!names.length) { log('gf alias no actors'); return cb(); }
  resolveActorAliases(names, function (map) {
    Object.keys(metas || {}).forEach(function (code) {
      if (metas[code]) metas[code]._aliasMap = map;
    });
    cb();
  });
}

// 一次性迁移旧版大对象缓存到分片（保留已刮结果，避免重新刮上千部）。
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
function mtHeaders(cfg) {
  const h = { 'Accept': 'application/json', 'User-Agent': 'MetaTube-Loon/3.5' };
  if (cfg && cfg.token) h['Authorization'] = 'Bearer ' + cfg.token;
  return h;
}
// 单次向某个后端发 GET。cb(status, obj)。判定失败后端由上层 doRequest 负责。
function httpJSON(cfg, path, cb, extraTimeout) {
  const url = cfg.server.replace(/\/+$/, '') + path;
  let settled = false;
  const finish = function (status, obj) {
    if (settled) return;
    settled = true;
    cb(status, obj);
  };
  later(function () { finish(0, null); }, MT_TIMEOUT_MS + (extraTimeout || 5000));
  try {
    $httpClient.get({ url: url, headers: mtHeaders(cfg), timeout: MT_TIMEOUT_MS }, function (err, resp, data) {
      const status = err ? 0 : (resp && resp.status ? resp.status : 0);
      let obj = null;
      if (status === 200) {
        try { obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || '')); } catch (e) { obj = null; }
      }
      finish(status, obj);
    });
  } catch (e) { finish(0, null); }
}
// 某状态是否代表「后端故障」（需要切换）。404 是番号没收录，不算故障。
function isBackendFailure(status) {
  return status === 0 || status === 401 || status === 403 || status === 429 || status === 503 || (status >= 500);
}
// 带故障切换的请求：可用后端挨个试，遇到「后端故障」标记冷却并换下一个重试。
function doRequest(path, cb, extraTimeout) {
  const list = availableBackends();
  let idx = 0;
  const tryNext = function () {
    if (idx >= list.length) return cb(0, null); // 全部后端都失败
    const cfg = list[idx++];
    httpJSON(cfg, path, function (status, obj) {
      if (isBackendFailure(status)) {
        markBackendFail(cfg.server);
        log('backend switch -> try next (' + idx + '/' + list.length + ')');
        return tryNext();
      }
      markBackendOK(cfg.server);
      cb(status, obj);
    }, extraTimeout);
  };
  tryNext();
}
// 通用 JSON GET：带节流、超时兜底、故障切换。cb(status, obj)
function getJSON(path, cb) {
  const fire = function () { doRequest(path, cb, 5000); };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  const slot = Math.max(now, _lastReqAt) + gap;
  _lastReqAt = slot;
  later(fire, slot - now);
}
// 轻量 JSON GET（演员头像用）：不占用影片请求的节流时隙，带超时兜底与故障切换。
function getActorJSON(path, cb) {
  doRequest(path, cb, 3000);
}

// ---------- 图片可用性/竖版海报修正（v3.7.1） ----------
// javbus.com 图片有防盗链：实测 /pics/cover/*_b.jpg 与 /pics/thumb/*.jpg 直接 GET 均 403，
// LOON 回图拿不到、SenPlayer 直连也加载不了，故视为不可用，改从候选源借 DMM 图。
function isBlockedImage(url) {
  return !!url && /javbus\.com/i.test(String(url));
}
// DMM 的 *pl.jpg 是横版封面，*ps.jpg 才是竖版海报。
// FANZA 详情接口常把 thumb_url 也给成 pl.jpg（搜索结果里却是 ps.jpg），导致海报位显示横图。
function dmmPortrait(url) {
  const s = String(url || '');
  if (/pics\.dmm\.co\.jp/i.test(s) && /pl\.jpg/i.test(s)) return s.replace(/pl\.jpg/i, 'ps.jpg');
  return s;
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
    previews: pick(m.preview_images).filter(function (u) { return !isBlockedImage(u); }),
    actorImages: {},                     // 由 fetchActorAvatars 补全（/v1/actors/search）
    slug: String(m.provider || '') + '/' + String(m.id || ''),
    detailUrl: String(m.homepage || ''),
    runtime: parseInt(m.runtime || 0, 10) || 0,
    source: String(m.provider || 'MetaTube')
  };
}

// ---------- 演员头像（MetaTube /v1/actors/search -> Gfriends 源） ----------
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
      let list = Array.isArray(obj.data) ? obj.data : (obj.data && Array.isArray(obj.data.results) ? obj.data.results : []);
      if (!list.length) {
        log('metatube search empty ' + code + ' term=' + term);
        return doSearch(idx + 1);
      }
      // v3.7.1：fallback=true 会把数据库中「模糊命中」的其他番号也带回来
      //（实测查 BBI-174 会混入 ENDX-56x / NPS-4xx）。只保留番号精确匹配的项：
      // 既避免取错主源，也避免补预览图时从无关影片借图。没有精确项时保留原列表兜底。
      const exact = list.filter(function (x) { return x && normalizeCode(x.number) === code; });
      if (exact.length) {
        if (exact.length < list.length) log('search filtered ' + code + ' exact=' + exact.length + '/' + list.length);
        list = exact;
      } else {
        log('search no exact number ' + code + ' -> keep ' + list.length + ' fuzzy result(s)');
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
        // v3.7.1：FANZA 详情把 thumb_url 给成横版 pl.jpg，转成竖版 ps.jpg 才有海报缩略图。
        meta.posterThumb = dmmPortrait(meta.posterThumb);
        // v3.7.1：javbus.com 图片 403，置空后由下面的候选源补图（借 DMM 的图）。
        if (isBlockedImage(meta.cover)) { log('drop blocked cover ' + code + ' ' + meta.cover); meta.cover = ''; }
        if (isBlockedImage(meta.posterThumb)) { log('drop blocked thumb ' + code + ' ' + meta.posterThumb); meta.posterThumb = ''; }
        // 主源缺预览图时，从搜索结果的其他候选源借（如 ABP-984：FANZA 无预览图，MGS/JAV321 有 13 张）。
        // 只借图片，不动主源的标题/简介/演员；最多查 2 个候选，失败静默跳过，不拖慢主流程。
        const fillPreviews = function (done) {
          const needPreview = !meta.previews || !meta.previews.length;
          const needCover = !meta.cover || !meta.posterThumb;
          if (!needPreview && !needCover) return done();
          const candidates = [];
          const seenCand = {};
          for (let i = 1; i < list.length && candidates.length < 2; i++) {
            const c = list[i];
            const key = (c && c.provider) + '/' + (c && c.id);
            if (!c || !c.provider || !c.id || seenCand[key]) continue;
            seenCand[key] = 1;
            candidates.push(c);
          }
          if (!candidates.length) return done();
          let left = candidates.length, finished = false;
          const finish = function () { if (!finished) { finished = true; done(); } };
          candidates.forEach(function (c) {
            getJSON('/v1/movies/' + encodeURIComponent(c.provider) + '/' + encodeURIComponent(c.id) + '?lazy=false', function (cs, co) {
              if (cs === 200 && co && co.data) {
                const cm = co.data;
                if ((!meta.previews || !meta.previews.length) && cm.preview_images && cm.preview_images.length) {
                  const usable = pickStrings(cm.preview_images).filter(function (u) { return !isBlockedImage(u); });
                  if (usable.length) {
                    meta.previews = usable;
                    log('preview filled from ' + c.provider + '/' + c.id + ' n=' + meta.previews.length + ' | ' + code);
                  }
                }
                if (!meta.cover && cm.cover_url && !isBlockedImage(cm.cover_url)) { meta.cover = cm.cover_url; log('cover filled from ' + c.provider + ' | ' + code); }
                if (!meta.posterThumb && (cm.thumb_url || cm.cover_url)) {
                  const candThumb = dmmPortrait(cm.thumb_url || cm.cover_url);
                  if (!isBlockedImage(candThumb)) meta.posterThumb = candThumb;
                }
              }
              if (--left <= 0) finish();
            });
          });
        };
        // 详情补全后获取演员头像，再交给实体组装
        fillPreviews(function () {
          fetchActorAvatars(meta.actors, function (imgs) {
            meta.actorImages = imgs;
            cb(meta, 'ok');
          });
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
  // v3.7：优先用 DeepL 译文（meta._i18n[<target>]），未翻译/失败时回退原文。
  // v3.7.3：翻译关闭时忽略旧缓存里的译文，始终用日文原文（不显示、也不上传）。
  const tr = DEEPL_ENABLED ? ((meta._i18n && meta._i18n[DEEPL_TARGET]) || null) : null;
  const tv = function (key, idx, fallback) {
    if (!tr) return fallback;
    if (idx == null) return (tr[key] != null && tr[key] !== '') ? tr[key] : fallback;
    return (tr[key] && tr[key][idx]) ? tr[key][idx] : fallback;
  };
  const translatedTitle = tv('title', null, meta.title) || meta.code;
  const studio = tv('studio', null, meta.studio);
  const series = tv('series', null, meta.series);
  const categories = [];
  (tv('categories', null, meta.categories) || []).forEach(function (name) { if (name && categories.indexOf(name) < 0) categories.push(name); });
  // 分类全部用 • 串成一个标签
  const genreStr = categories.join('•');
  const genreGroups = genreStr ? [genreStr] : [];
  // 标题本身已带番号时先剥掉旧分隔符，避免番号重复、或出现「番号；标题」。
  let bareTitle = translatedTitle;
  if (meta.code && bareTitle.indexOf(meta.code) === 0) {
    const rest = bareTitle.slice(meta.code.length);
    if (!rest || /^[\s；;：:]/.test(rest)) bareTitle = rest.replace(/^[\s；;：:-]+/, '');
  }
  const codeTitle = meta.code ? (bareTitle ? meta.code + ' ' + bareTitle : meta.code) : bareTitle;
  // v3.7.6：SenPlayer 简介弹窗会把 title 以 [title] 形式拼在 overview 前（实测确认，与 originalTitle 无关），
  // 故 overview 不再放番号+标题，只留片商/系列/简介：summary，否则番号标题会在弹窗里出现两遍。
  const overviewParts = [];
  if (studio) overviewParts.push('片商：' + studio);
  if (series) overviewParts.push('系列：' + series);
  // v3.7.8：summary 压成单行（在组装时处理，旧缓存里的换行 summary 重刮即生效，无需清缓存）。
  const summaryText = String(meta.summary || '').trim()
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/[ \t]*[\r\n\u2028\u2029]+[ \t]*/g, function (m, offset, str) {
      const prev = str.charAt(offset - 1), next = str.charAt(offset + m.length);
      if (!prev || !next) return '';
      // 中日文/全角标点相邻直接接上；西文单词断行补一个空格，避免粘连。
      return /[\u3000-\u9fff\uff00-\uffef]/.test(prev) || /[\u3000-\u9fff\uff00-\uffef]/.test(next) ? '' : ' ';
    })
    .trim();
  if (summaryText) overviewParts.push(summaryText.indexOf('简介：') === 0 ? summaryText : '简介：' + summaryText);
  const now = Date.now();
  // 标题 = 番号 + 标题 + 分类（番号与标题空格分隔；分类 • 分隔）。
  let displayTitle = codeTitle;
  if (genreStr) displayTitle += ' ' + genreStr;
  let displayOverview = overviewParts.join('；'); // 全缺失时为空，弹窗只剩 SenPlayer 自拼的 [title]，不回填标题免重复
  // v3.7.9：标题/overview 里出现本片演员原名时替换为规范名（只替换本片演员，长名优先防部分重叠）。
  const aliasMap = meta._aliasMap || {};
  const aliasPairs = Object.keys(aliasMap)
    .filter(function (orig) { return (meta.actors || []).some(function (a) { return String(a || '').replace(/♀/g, '').trim() === orig; }); })
    .sort(function (a, b) { return b.length - a.length; });
  const applyAliasText = function (text) {
    let t = String(text || '');
    aliasPairs.forEach(function (orig) { t = t.split(orig).join(aliasMap[orig]); });
    return t;
  };
  displayTitle = applyAliasText(displayTitle);
  displayOverview = applyAliasText(displayOverview);
  const entityItem = {
    provider: 'tmdb',
    providerId: String(fakeId),
    type: 'movie',
    language: language,
    title: displayTitle,
    // v3.7.7：填不带分类的「番号 标题」。简介弹窗方括号段若优先取 originalTitle（为空才回退 title），
    // 弹窗即不显示分类；title 本身不变。真机复测若仍显示分类，说明方括号段确为 title，只能从 title 里去掉分类。
    originalTitle: applyAliasText(codeTitle),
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
    tagline: series || studio || meta.code,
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
  // 演员头像按原名索引（meta.actorImages 的 key 是原名），显示名用 v3.7.9 归一后的规范名；
  // 演员 id 按规范名 hash，同一人不同名义归到同一演员；同片同人多名去重（保留首次出现，头像索引不变）。
  const cast = [];
  const castSeen = {};
  (meta.actors || []).forEach(function (name, i) {
    const bare = String(name || '').replace(/♀/g, '').trim();
    const displayName = aliasMap[bare] || name;
    if (castSeen[displayName]) return;
    castSeen[displayName] = 1;
    const img = meta.actorImages && meta.actorImages[name]
      ? { $tmdb: ['/javdb/' + meta.code + '-a' + i + '-v311.jpg', 'w185'] }
      : null;
    cast.push({ id: String(900000000 + hashNum(displayName, 90000000)), name: displayName, character: '', image: img, order: cast.length });
  });
  // v3.7.2：演职人员栏导演名保留日文原名（与演员栏一致，不翻译）；简介里的导演仍用译文。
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
  // 只读当前这一部的分片，且不检查 TTL（分片在就能回图，见 movieGetForImage）。
  const meta = movieGetForImage(code);
  const hit = meta ? { meta: meta } : null;
  const isPoster = !m[2] && !/-c-v\d+\.jpg/i.test(url);
  let target = hit && hit.meta ? (hit.meta.posterThumb || hit.meta.cover) : null;
  // 老缓存里的 pl.jpg 横图也在这里转竖版，无需重刮即可显示竖版海报。
  if (isPoster && target) target = dmmPortrait(target);
  if (hit && hit.meta && /-c-v\d+\.jpg/i.test(url)) target = hit.meta.cover || null;
  if (hit && hit.meta && m[2] === 'p') target = (hit.meta.previews || [])[parseInt(m[3], 10)] || null;
  if (hit && hit.meta && m[2] === 'a') {
    const actorName = (hit.meta.actors || [])[parseInt(m[3], 10)];
    target = actorName && hit.meta.actorImages ? hit.meta.actorImages[actorName] : null;
  }
  if (target) {
    const cover = target;
    let fallback = isPoster && hit && hit.meta && hit.meta.cover && hit.meta.cover !== cover ? hit.meta.cover : null;
    // 老缓存里若海报仍是 javbus 403 图，兜底改用预览图（DMM jp 图），不再 302 出空图。
    if (isPoster && isBlockedImage(cover) && hit && hit.meta) {
      const pv = (hit.meta.previews || []).filter(function (u) { return !isBlockedImage(u); });
      if (pv.length && pv[0] !== cover) fallback = pv[0];
    }
    log('image serve ' + code + (m[2] === 'a' ? ' actor' : ''));
    const serve = function (u) {
      $httpClient.get({ url: u, 'binary-mode': true }, function (err, resp, data) {
        if (!err && resp && resp.status === 200 && data && data.length) {
          log('image bytes ' + code + ' ' + data.length);
          // 长期 immutable 缓存头，让 SenPlayer 把图缓存/落盘到本地，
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
    // 过期(>5分钟)或过多(>80条)时丢弃旧暂存，避免失败批次残留累积成大对象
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
    const hit = movieGet(ci.code);
    if (hit) metas[ci.code] = hit;
    else toFetch.push(ci.code);
  });

  // v3.7：先翻译（标题/简介字段/类别），再组装实体；译文随分片缓存，翻译失败保留原文。
  let emitted = false, translating = false;
  const finalize = function () {
    if (emitted || translating) return;
    // v3.7.9：组装实体前先做演员名归一（新鲜刮削与缓存命中都覆盖），失败保持原名。
    const afterTranslate = function () { attachAliasMaps(metas, function () { emit(); }); };
    if (!DEEPL_ENABLED || _deeplDisabled) return afterTranslate();
    translating = true;
    translateMetas(metas, function () { afterTranslate(); });
  };
  const emit = function () {
    if (emitted) return;
    emitted = true;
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
  if (!fetchList.length) return finalize();
  let next = 0, finished = 0, doneFlag = false;
  const finishOnce = function () {
    if (doneFlag) return;
    doneFlag = true;
    finalize();
  };
  later(function () { log('watchdog finish'); finishOnce(); }, WATCHDOG_MS);
  // 并发 worker 池：MT_CONCURRENCY 个 worker 各领一个番号，让网络等待重叠。
  // 全局节流 getJSON 仍按 MIN_GAP_MS 把每个请求排到不同时隙，故并发不会瞬间打爆后端。
  const worker = function () {
    if (doneFlag) return;
    if (next >= fetchList.length) return;
    const code = fetchList[next++];
    fetchMetaTube(code, rawByCode[code], function (meta, status) {
      if (doneFlag) return;
      finished++;
      log('metatube ' + code + ' ' + status + (meta ? ' source=' + (meta.source || '?') + ' cover=' + (meta.cover ? 'yes' : 'no') + ' actors=' + meta.actors.length + ' avatars=' + Object.keys(meta.actorImages || {}).length : ''));
      if (meta) {
        metas[code] = meta;
        movieSet(code, meta);
      }
      if (finished >= fetchList.length) return finishOnce();
      worker(); // 继续领下一个番号
    });
  };
  const nWorkers = Math.min(MT_CONCURRENCY, fetchList.length);
  log('concurrency start workers=' + nWorkers + ' codes=' + fetchList.length);
  for (let i = 0; i < nWorkers; i++) worker();
}

// ============ 控制页（由 LOON 直接返回，Safari 可打开） ============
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
    '<h2>MetaTube 刮削状态</h2>' +
    '<p style="padding:10px;border-radius:8px;background:#e3f2fd">刮削源为 <b>MetaTube Server</b>：' +
    MT_SERVERS.length + ' 个后端自动故障切换。演员头像来自 Gfriends。</p>' +
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    statusRow('后端状态', backendLabel()) +
    statusRow('搜索源', MT_FALLBACK ? (MT_PROVIDER || '服务端默认（跨源优先级）') : (MT_PROVIDER || '指定源未设置')) +
    statusRow('演员头像', MT_ACTOR_AVATAR ? '开启' : '关闭') +
    statusRow('演员名归一', GF_ALIAS_ENABLED ? '开启（Gfriends 索引，简体规范名）' : '关闭') +
    statusRow('DeepL 翻译', !DEEPL_ENABLED ? '关闭' : (_deeplDisabled ? '已停用（配额/鉴权失败）' : '开启 → ' + DEEPL_TARGET + '（标题/简介/类别）')) +
    statusRow('影片缓存', nCache + ' 部') +
    statusRow('演员头像缓存', nActor + ' 位演员') +
    statusRow('缓存有效期', '30 天') +
    '</tbody></table>' +
    '<h3>操作</h3><p style="margin-top:8px">' +
    '<a href="' + NEW_BASE + '/clear">🗑️ 清空缓存（强制重新刮削）</a>　·　' +
    '<a href="' + NEW_BASE + '/status">刷新状态</a></p>' +
    '<p style="color:#888;font-size:13px">本页由 LOON 在请求阶段直接返回，不会真正访问该网站。</p>' +
    '</body></html>';
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: body } });
}
function handleClearCache() {
  // 逐条删除分片（LOON 的 $persistentStore.write('', key) 用于删 key）
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  idx.forEach(function (code) { try { $persistentStore.write('', CACHE_PREFIX + code); } catch (e) {} });
  const actorIdx = storeRead(ACTOR_INDEX_KEY) || [];
  actorIdx.forEach(function (name) { try { $persistentStore.write('', ACTOR_PREFIX + name); } catch (e) {} });
  const gfIdx = storeRead(GF_ALIAS_INDEX_KEY) || [];
  gfIdx.forEach(function (name) { try { $persistentStore.write('', GF_ALIAS_PREFIX + name); } catch (e) {} });
  storeWrite(CACHE_INDEX_KEY, []);
  storeWrite(ACTOR_INDEX_KEY, []);
  storeWrite(GF_ALIAS_INDEX_KEY, []);
  storeDelete(GF_ALIAS_STATE_KEY);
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
migrateOldCache();

log('v3.7.11 loaded | backends=' + MT_SERVERS.length + ' [' + backendLabel() + ']' +
    ' | provider=' + (MT_PROVIDER || 'DEFAULT') +
    ' | fallback=' + (MT_FALLBACK ? 'ON' : 'OFF') + ' | actorAvatar=' + (MT_ACTOR_AVATAR ? 'ON' : 'OFF') +
    ' | deepl=' + (DEEPL_ENABLED ? DEEPL_TARGET + '/' + (DEEPL_SOURCE || 'auto') : 'OFF') +
    ' | gfAlias=' + (GF_ALIAS_ENABLED ? 'ON' : 'OFF') +
    ' | concurrency=' + MT_CONCURRENCY + ' gap=' + MIN_GAP_MS + '~' + (MIN_GAP_MS + GAP_JITTER_MS) + 'ms' +
    ' | cache=sharded-v11 | revision=31 | image=immutable-1y');

// ============ 顶层分发 ============
const reqUrl = String(($request && $request.url) || '');
const hasResp = !(typeof $response === 'undefined' || !$response || typeof $response.body === 'undefined');
if (reqUrl.indexOf('/api/scrape/v1/match/batch') >= 0) {
  const _hitHost = (reqUrl.match(/^https?:\/\/([^/?#]+)/i) || [null, '?'])[1];
  log('match/batch HIT | node=' + _hitHost + ' | stage=' + (hasResp ? 'response' : 'request'));
}
const _cm = reqUrl.match(/\/javdb-cookie\/(status|clear)/);
const ctrlPath = _cm ? _cm[1] : '';
if (ctrlPath === 'status') {
  handleStatus();
} else if (ctrlPath === 'clear') {
  handleClearCache();
} else if (reqUrl.indexOf('image.tmdb.org') >= 0) {
  handleImage();
} else if (!hasResp) {
  handleRequest();
} else {
  handleResponse();
}
