// senplayer-javdb-scrape.js v2.13 — LOON 脚本（http-request + http-response 共用）
// 作用：SenPlayer 刮削走 scrape-sz.senmuse.com 的 /api/scrape/v1/match/batch，
// 服务端按 TMDB 匹配，日本 AV 番号基本刮不出来。本脚本在 LOON MITM 后：
//   · http-request 阶段：只把本次刮削请求里的番号条目暂存到 $persistentStore
//     （http-response 阶段未必能读到请求体），请求本身原样放行；
//   · http-response 阶段：对番号条目查 JavDB（搜索页精确匹配番号 -> 详情页解析），
//     把 JavDB 的标题/封面/演员/导演/片商/日期/时长/分类/评分组装成与 TMDB
//     实体相同的结构，替换进 match/batch 响应，SenPlayer 即可刮削出番号影片。
// 非番号条目、JavDB 查不到或请求失败时，一律保留原始响应，不影响正常影片刮削。
// JavDB 结果按番号缓存 30 天；单次最多新查 12 个番号（其余下次刮削再补），
// 避免批量刮削时脚本超时。全链路打 [JavDBScrape] 日志，LOON 脚本日志可查。
//
// v1.1（真机 10 部只返回 3 部、封面为空、演员/分类串到站点导航后修复）：
// 详情字段只从 panel-block 信息面板解析（不再扫全页文本）；封面多路提取
// （og:image / video-cover 图 / DMM 图片）；搜索词保留原始番号写法
// （300MAAN-691、FC2-PPV-…）；请求暂存按条目 id 合并；失败番号重试一次；
// 缓存键升 v2，作废 v1.0 的坏缓存。
//
// v1.2：分类不限数量；评分改 5 分制（voteAverage 与 ratings.scale=5）；
// 封面补齐竖屏 poster（DMM ps 图）与横屏 backdrop（pl 图），backdrops
// 艺术图列表填入封面；实体 revision 提升，促使 SenPlayer 刷新旧版
// 无封面实体。
//
// v1.3（抓包证实封面 URL 已下发但 SenPlayer 不显示普通字符串图片后）：
// 封面改用 SenPlayer 原生 $tmdb 编码（/javdb/<番号>.jpg 伪路径），
// 插件另拦截 image.tmdb.org 的该路径请求并 302 重定向到 JavDB 封面；
// FC2 等登入页拦截加强（标题含「登入」或详情无番號字段判失败），
// 缓存键升 v3 作废坏缓存。
//
// v1.4（真机日志证实图片请求已命中且已重定向，但 SenPlayer 仍不显示）：
// 改为请求 URL 重写直取封面（不经 302 跳转），图片路径加 -v14 后缀
// 避开 SenPlayer 已缓存的失败结果，实体 revision 提升。
//
// v1.5（抓包证实 URL 重写只改了路径、authority 仍是 image.tmdb.org，
// TMDB 返回 404）：改为脚本直接取封面图并以 200 图片响应返回，
// 图片路径加 -v15 后缀，实体 revision 提升。
//
// v1.6：取图改 binary-mode 二进制模式（v1.5 以字符串取图会损坏 JPEG
// 字节），以 Uint8Array 原样回图；路径加 -v16 后缀，revision 提升。
//
// v1.7（设备浏览器核对 ABF-063 结构后）：分类每 3 个合并为一个标签
// （⊙ 隔开）；预览图抓详情页 samples 大图填入 backdrops 艺术图；
// 演员图按演员链接 slug 推导 avatars 头像填入 cast.image；封面仍为
// poster（竖屏小图）与 backdrop（横屏大图）共用 JavDB 封面；
// 缓存键升 v4，路径加 -v17 后缀，revision 提升。
//
// v1.8：分类组内改 • 隔开；封面只作 poster 竖屏小图（backdrop 置空）；
// 评分 5 分制；简介删除片商/系列/导演/演员，片商与系列各占一个
// 标签跟在分类后；女性演员名字前加 ♀；外部链接只保留 JavDB；
// 缓存键升 v5，路径加 -v18 后缀，revision 提升。
//
// v1.9：封面改用搜索结果页小图（posterThumb）；简介只保留番号标题；
// JavDB 评分 score 改 value*10（5 分制显示）；片商与系列各占一个
// 评分字段（ratings 条目）；女性演员按 ♀/红色字体判定加 ♀ 前缀；
// 缓存键升 v6，路径加 -v19 后缀，revision 提升。
//
// v2.0（8.zip 真机抓包定位）：简介与原标题置空避免标题重复显示；
// SenPlayer 按 value/scale*10 显示评分，scale 改 10 使 4.52 显示
// 为 4.5；片商/系列零值评分字段不显示，改回分类标签；详情背景
// 改用第一张预览图（封面小图只作 poster）；缓存键升 v7，路径加
// -v20 后缀，revision 提升。
//
// v2.1：简介恢复番号标题（原标题保持置空防重复）；片商标签前加
// 🎬、系列标签前加 🎞，两者移到分类标签最前面；路径加 -v21
// 后缀，revision 提升。
//
// v2.2：简介与标题改回最初样子（原标题=标题，简介含片商/系列/
// 导演/演员）；片商与系列不写入分类标签；路径加 -v22 后缀，
// revision 提升。
//
// v2.3：简介各段改用「；」连接成单行，不再分段换行；路径加
// -v23 后缀，revision 提升。
//
// v2.4：JavDB 评分改 10 分制（5 分制分数×2，4.52 显示 9.0）；
// 路径加 -v24 后缀，revision 提升。
//
// v2.5（Safari 核对）：搜索卡片与详情封面同为 covers 横图文件
// （840×566），竖屏小图是同 slug 的 thumbs 文件（166×236）；
// poster 改用 thumbs 竖图（取图失败回退 covers）；缓存键升 v8，
// 路径加 -v25 后缀，revision 提升。
//
// v2.6：covers 横图作背景图与艺术图第一张（预览图随后）；JavDB
// 评分原位置留空（ratings 置空），改作分类第一个标签；路径加
// -v26 后缀，revision 提升。
//
// v2.7：covers 回退只限 poster，演员头像/预览图取图失败不以横图
// 补位；JavDB 评分改回原位置（ratings，10 分制）；路径加 -v27
// 后缀，revision 提升。
//
// v2.8（Safari 核对）：FC2 搜索/详情未登录跳登入页，但纯数字
// 搜索可达卡片；FC2 改纯数字优先搜索，详情被登入墙拦时以搜索
// 卡片（标题/日期/评分/封面）组装实体；路径加 -v28 后缀，
// revision 提升。
//
// v2.9（Safari 核对）：镜像站 javdb582.com 的 FC2 搜索不跳登入
// 页；FC2 改走镜像站搜索/详情（主站作后备），外部链接仍写
// javdb.com；搜索失败改试下一搜索词；路径加 -v29 后缀，
// revision 提升。
//
// v2.10：FC2 的标题与简介前面加番号；路径加 -v210 后缀，
// revision 提升。
//
// v2.11：去掉单批新查上限（原 12，整文件夹刮削只成功约 10 部），
// 并发升 4，加看门狗超时以已取结果先行替换，缓存分批落盘；
// 路径加 -v211 后缀，revision 提升。
//
// v2.12：响应脚本超时升 120 秒（.lplugin timeout=120），看门狗
// 改 110 秒；暂存条目每批清理防整文件夹刮削时无限累积；
// 路径加 -v212 后缀，revision 提升。
//
// v2.13（修复大批量刮削 100+ 部时的 JavDB 限流报错）：
// 1) 全局请求节流：所有 JavDB 请求经统一节流闸门，最小间隔 MIN_GAP_MS +
//    随机抖动，避免瞬间并发触发 Cloudflare 限流；并发从 4 降到 2。
// 2) 限流识别与退避：isRateLimited 识别 429/403/503/Cloudflare 挑战页；
//    命中后全局冷却 RATE_LIMIT_COOLDOWN_MS，并让失败番号进入重试队列
//    （原来被误判为 notfound 直接丢弃）；重试指数退避且有总期限保护。
// 3) 断点续刮：每个成功结果立即落盘，看门狗超时用已取结果先行替换，
//    未完成的番号下次刮削靠缓存命中已完成项、只补缺口。
// 4) 路径后缀 -v213、revision 提升，促使 SenPlayer 刷新实体。

const JAVDB_BASE = 'https://javdb.com';
const JAVDB_UA = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1';
const REQ_KEY = 'senplayer_javdb_req_v2';
const CACHE_KEY = 'senplayer_javdb_cache_v8';
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const FETCH_CONCURRENCY = 2;     // v2.13: 4 -> 2，配合节流闸门降低瞬时压力
const MIN_GAP_MS = 120;          // v2.13: 全局相邻请求最小间隔（毫秒）；正常不限流时快速放行
const GAP_JITTER_MS = 130;       // v2.13: 间隔随机抖动上限，避免机械规律（120~250ms）
const RATE_LIMIT_COOLDOWN_MS = 6000; // v2.13: 命中限流后的全局冷却时长
const MAX_RETRY_ROUNDS = 2;      // v2.13: 失败番号最多重试轮数
const TIME_BUDGET_MS = 92000;    // v2.13: 抓取阶段总时间预算（须小于 LOON timeout）
const WATCHDOG_MS = 108000;      // v2.13: 看门狗略小于脚本 timeout(120s)

// v2.13 全局节流闸门状态
let _lastReqAt = 0;              // 上次实际发出请求的时间戳
let _cooldownUntil = 0;          // 限流冷却截止时间戳
let _rateLimited = false;        // 本轮是否曾命中限流（供 handleResponse 判定）

function log() {
  console.log('[JavDBScrape] ' + Array.prototype.slice.call(arguments).join(' '));
}
// v2.13: 延迟执行；LOON 某些环境无 setTimeout 时退化为立即执行（不阻塞主流程）
function later(fn, ms) {
  if (ms > 0 && typeof setTimeout === 'function') return setTimeout(fn, ms);
  return fn();
}
function storeRead(key) {
  try {
    const v = $persistentStore.read(key);
    return v ? JSON.parse(v) : null;
  } catch (e) { return null; }
}
function storeWrite(key, obj) {
  try { return $persistentStore.write(JSON.stringify(obj), key); } catch (e) { return false; }
}
function parseJSON(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

// ---------- 番号识别（口径同 JavDB 补全工具：数字前缀不保留、数字补 3 位） ----------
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
      // raw 保留原始写法（300MAAN-691、FC2-PPV-2962566），搜索时优先用它，
      // JavDB 规范番号对这类前缀的保留口径与规范化不同。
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

// ---------- JavDB 页面解析（移植自 JavDB 补全工具的已验证口径） ----------
function htmlUnescape(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}
function stripTags(text) {
  return htmlUnescape(String(text || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|span|a|strong)>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}
function pageTitle(text) {
  const m = String(text || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? htmlUnescape(m[1].replace(/<[^>]+>/g, '')).trim() : '';
}
const ALL_LABELS = ['番號', '番号', '日期', '片商', '製作商', '制作商', '發行商', '发行商', '發行', '演員', '演员', '類別', '类别', '評分', '评分', '導演', '导演', '系列', '時長', '时长'];
function fieldValue(plain, labels) {
  const lines = String(plain || '').split('\n').map(function (x) { return x.trim(); });
  for (let i = 0; i < lines.length; i++) {
    for (let j = 0; j < labels.length; j++) {
      if (lines[i].indexOf(labels[j]) === 0) {
        const rest = lines[i].slice(labels[j].length).replace(/^[:： ]+/, '').trim();
        if (rest) return rest;
        for (let k = i + 1; k < lines.length; k++) if (lines[k]) return lines[k];
      }
    }
  }
  return '';
}
function fieldListValue(plain, labels) {
  const lines = String(plain || '').split('\n').map(function (x) { return x.trim(); });
  for (let i = 0; i < lines.length; i++) {
    for (let j = 0; j < labels.length; j++) {
      if (lines[i].indexOf(labels[j]) === 0) {
        const values = [];
        const rest = lines[i].slice(labels[j].length).replace(/^[:： ]+/, '').trim();
        if (rest) values.push(rest);
        for (let k = i + 1; k < lines.length; k++) {
          if (!lines[k]) continue;
          let isLabel = false;
          for (let t = 0; t < ALL_LABELS.length; t++) {
            if (lines[k] === ALL_LABELS[t] || lines[k].indexOf(ALL_LABELS[t] + ':') === 0 || lines[k].indexOf(ALL_LABELS[t] + '：') === 0) { isLabel = true; break; }
          }
          if (isLabel) break;
          values.push(lines[k]);
        }
        return values.join(' ');
      }
    }
  }
  return '';
}
function splitList(value) {
  return String(value || '').split(/[\s,、/]+/).map(function (x) { return x.trim(); }).filter(Boolean);
}
function codeVariants(code, raw) {
  const set = {};
  const add = function (v) { if (v) { set[v] = 1; set[v.replace(/-/g, '')] = 1; } };
  add(code); add(raw);
  const m = code.match(/^(.*?)(\d+)$/);
  if (m && m[2].length <= 4) add(m[1] + m[2].padStart(4, '0'));
  const fc = code.match(/^FC2-(\d+)$/);
  if (fc) { add('FC2-PPV-' + fc[1]); add(fc[1]); }
  return Object.keys(set);
}
function findDetailUrl(searchHtml, code, raw, base) {
  const variants = codeVariants(code, raw);
  const re = /href=["'](\/v\/[A-Za-z0-9]+)["']/g;
  const matches = [];
  let m;
  while ((m = re.exec(searchHtml)) !== null) matches.push({ path: m[1], index: m.index });
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].index : searchHtml.length;
    const chunk = searchHtml.slice(matches[i].index, end);
    const plainNorm = htmlUnescape(chunk.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, '').toUpperCase();
    for (let j = 0; j < variants.length; j++) {
      if (plainNorm.indexOf(variants[j]) >= 0) return (base || JAVDB_BASE) + matches[i].path;
    }
  }
  return null;
}
function absolutizeUrl(u) {
  u = htmlUnescape(String(u || '')).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf('//') === 0) return 'https:' + u;
  if (u.charAt(0) === '/') return JAVDB_BASE + u;
  return u;
}
function extractCover(html) {
  const s = String(html || '');
  let m = s.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
    || s.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if (m && m[1]) return absolutizeUrl(m[1]);
  const imgRe = /<img\b[^>]*>/gi;
  let tag, fallback = '';
  while ((tag = imgRe.exec(s)) !== null) {
    const t = tag[0];
    const um = t.match(/(?:data-src|src)=["']([^"']+)["']/i);
    if (!um) continue;
    const url = absolutizeUrl(um[1]);
    if (/video-cover/i.test(t)) return url;
    if (!fallback && /(pics\.dmm\.co\.jp|dmm\.co\.jp|\/covers?\/|javdb)/i.test(url) && !/(logo|avatar|icon|sprite)/i.test(url)) fallback = url;
  }
  return fallback;
}
function parsePanelFields(html) {
  // 只解析信息面板的 panel-block，避免扫到页眉导航（演員/有碼/無碼…）。
  const fields = {};
  const re = /<div[^>]*class=["'][^"']*panel-block[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const chunk = m[1];
    const sm = chunk.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
    if (!sm) continue;
    const label = stripTags(sm[1]).replace(/[:：\s]+$/g, '').trim();
    const valueHtml = chunk.slice(sm.index + sm[0].length);
    const links = [];
    const aRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(valueHtml)) !== null) {
      const name = stripTags(am[1]).trim();
      if (name) links.push(name);
    }
    const value = stripTags(valueHtml).replace(/\s+/g, ' ').trim();
    if (label) fields[label] = { value: value, links: links };
  }
  return fields;
}
function panelValue(fields, labels) {
  for (let i = 0; i < labels.length; i++) {
    const f = fields[labels[i]];
    if (f && f.value) return f.value;
  }
  return '';
}
function panelList(fields, labels) {
  for (let i = 0; i < labels.length; i++) {
    const f = fields[labels[i]];
    if (f) return f.links.length ? f.links : splitList(f.value);
  }
  return [];
}
function extractPreviews(html) {
  const found = {};
  const re = /(https?:\/\/[^\s"']+?\/samples\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+_[sl]_(\d+)\.jpg)/gi;
  let m;
  while ((m = re.exec(html))) {
    found[parseInt(m[2], 10)] = m[1].replace(/_s_(\d+)\.jpg/i, '_l_$1.jpg');
  }
  return Object.keys(found).sort(function (a, b) { return a - b; }).map(function (k) { return found[k]; });
}
function extractActorImages(html, cover) {
  const images = {};
  const hostM = cover && cover.match(/^https?:\/\/[^/]+/i);
  const host = hostM ? hostM[0] : 'https://c0.jdbstatic.com';
  const re = /<a[^>]+href=["'][^"']*\/actors\/([A-Za-z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const name = stripTags(m[2]);
    const slug = m[1];
    if (name && slug.length >= 2 && !images[name]) {
      images[name] = host + '/avatars/' + slug.slice(0, 2).toLowerCase() + '/' + slug + '.jpg';
    }
  }
  return images;
}
function extractActorGenders(html) {
  const genders = {};
  const re = /(<a[^>]+href=["'][^"']*\/actors\/[A-Za-z0-9_-]+["'][^>]*>)([\s\S]*?)<\/a>([\s\S]{0,120}?)(?=<a[^>]+href=["'][^"']*\/actors\/|<\/span>|<\/div>|$)/gi;
  let m;
  while ((m = re.exec(html))) {
    const name = stripTags(m[2]);
    const around = m[1] + m[2] + m[3];
    if (name && (around.indexOf('♀') >= 0 || /female|has-text-danger|text-danger|is-danger|#ff3860|#e91e63|color:\s*red/i.test(around))) genders[name] = '♀';
  }
  return genders;
}
function parseDetail(detailHtml, code, detailUrl) {
  let title = pageTitle(detailHtml).replace(/\s*\|\s*JavDB.*$/i, '').trim();
  if (!title) {
    const h = String(detailHtml).match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    if (h) title = htmlUnescape(h[1].replace(/<[^>]+>/g, '')).trim();
  }
  const fields = parsePanelFields(detailHtml);
  const hasPanel = Object.keys(fields).length > 0;
  // 面板缺失时退回文本解析，但只看番號标签之后的文本，避开页眉导航。
  let plain = '';
  if (!hasPanel) {
    plain = stripTags(detailHtml);
    const idx = plain.search(/番號\s*[:：]|番号\s*[:：]/);
    if (idx > 0) plain = plain.slice(idx);
  }
  const getV = function (labels) { return hasPanel ? panelValue(fields, labels) : fieldValue(plain, labels); };
  const getL = function (labels) { return hasPanel ? panelList(fields, labels) : splitList(fieldListValue(plain, labels)); };
  const foundCode = normalizeCode(getV(['番號', '番号']));
  if (!foundCode || foundCode !== code) return null; // 无番號字段（登入页等）或对不上，判失败
  const ratingRaw = getV(['評分', '评分']);
  let rating = null, ratingCount = 0;
  const rm = ratingRaw.match(/(\d+(?:\.\d+)?)/);
  if (rm) rating = parseFloat(rm[1]);
  const rcm = ratingRaw.match(/(\d+)\s*(?:人|票|評價|评价)/);
  if (rcm) ratingCount = parseInt(rcm[1], 10);
  const runtimeM = getV(['時長', '时长']).match(/(\d+)/);
  const slugM = String(detailUrl).match(/\/v\/([A-Za-z0-9]+)/);
  return {
    code: code,
    title: title || code,
    cover: extractCover(detailHtml),
    previews: extractPreviews(detailHtml),
    actorImages: extractActorImages(detailHtml, extractCover(detailHtml)),
    actorGenders: extractActorGenders(detailHtml),
    actors: getL(['演員', '演员']),
    studio: getV(['片商', '製作商', '制作商', '發行商', '发行商', '發行']) || '',
    director: getV(['導演', '导演']) || '',
    series: getV(['系列']) || '',
    releaseDate: (getV(['日期']) || '').slice(0, 10),
    categories: getL(['類別', '类别']),
    rating: rating, ratingCount: ratingCount,
    runtime: runtimeM ? parseInt(runtimeM[1], 10) : 0,
    detailUrl: detailUrl,
    slug: slugM ? slugM[1] : code
  };
}
// v2.13: 识别 JavDB/Cloudflare 的限流响应（状态码 + 挑战页关键字）
function isRateLimited(status, text) {
  if (status === 429 || status === 403 || status === 502 || status === 503 || status === 504) return true;
  const s = String(text || '');
  if (/Attention Required|Sorry, you have been blocked|Just a moment|Checking your browser|Rate limit|Too Many Requests|请求频繁|访问过于频繁|访问频率/i.test(s)) return true;
  return false;
}
function pageFailed(status, text) {
  if (status !== 200 || !text) return true;
  if (isRateLimited(status, text)) return true;
  if (pageTitle(text).indexOf('登入') >= 0) return true;
  return false;
}
// v2.13 全局节流闸门：所有 JavDB 请求都从这里放行。每次调用原子地"预约"
// 一个发送时隙（_lastReqAt 立即前移），保证相邻两次实际请求至少间隔
// MIN_GAP_MS + 随机抖动；一旦命中限流，把全局冷却时间并入闸门，后续请求
// 的预约时隙自动排到冷却之后。从源头避免"限流后继续猛发"的风暴。
function getText(url, cb) {
  const done = function (err, resp, data) {
    const status = err ? 0 : (resp && resp.status ? resp.status : 0);
    const text = data || '';
    if (isRateLimited(status, text)) {
      _rateLimited = true;
      _cooldownUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      log('rate-limited status=' + status + ' -> global cooldown ' + RATE_LIMIT_COOLDOWN_MS + 'ms');
    }
    cb(status, text);
  };
  const fire = function () {
    try {
      $httpClient.get({ url: url, headers: { 'User-Agent': JAVDB_UA, 'Accept-Language': 'zh-TW,zh;q=0.9' } }, done);
    } catch (e) {
      try { $httpClient.get(url, done); } catch (e2) { cb(0, ''); }
    }
  };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  // 预约时隙：以当前时间、上次预约、冷却截止时间三者最晚者为基准再 +gap
  const slot = Math.max(now, _lastReqAt, _cooldownUntil) + gap;
  _lastReqAt = slot;
  later(fire, slot - now);
}
function extractSearchThumb(searchHtml, detailUrl) {
  const pathM = String(detailUrl).match(/\/v\/[A-Za-z0-9]+/);
  if (!pathM) return null;
  const idx = searchHtml.indexOf(pathM[0]);
  if (idx < 0) return null;
  const after = searchHtml.slice(idx, idx + 1200).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
  if (after) return absolutizeUrl(after[1]);
  const before = searchHtml.slice(Math.max(0, idx - 1200), idx);
  const imgs = before.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/gi);
  if (!imgs || !imgs.length) return null;
  const last = imgs[imgs.length - 1].match(/(?:data-src|src)=["']([^"']+)["']/i);
  return last ? absolutizeUrl(last[1]) : null;
}
function parseSearchCard(searchHtml, detailUrl, code) {
  const pathM = String(detailUrl).match(/\/v\/[A-Za-z0-9]+/);
  if (!pathM) return null;
  const idx = searchHtml.indexOf(pathM[0]);
  if (idx < 0) return null;
  const rest = searchHtml.slice(idx + pathM[0].length);
  const nextM = rest.match(/href=["']\/v\/[A-Za-z0-9]+["']/);
  const chunk = searchHtml.slice(idx, nextM ? idx + pathM[0].length + nextM.index : searchHtml.length);
  const plain = stripTags(chunk);
  let title = '';
  const tm = chunk.match(/<strong[^>]*>[\s\S]*?<\/strong>([\s\S]*?)<\/div>/i);
  if (tm) title = stripTags(tm[1]).trim();
  if (!title) {
    title = plain.replace(code, '').replace(/FC2-PPV-\d+/i, '').replace(/\d{4}-\d{2}-\d{2}/, '').replace(/\d+(?:\.\d+)?\s*分[^\s]*/, '').replace(/\s+/g, ' ').trim();
  }
  const dm = plain.match(/(\d{4}-\d{2}-\d{2})/);
  const rm = plain.match(/(\d+(?:\.\d+)?)\s*分/);
  const rcm = plain.match(/由\s*(\d+)\s*人/);
  const slugM = String(detailUrl).match(/\/v\/([A-Za-z0-9]+)/);
  return {
    code: code,
    title: title || code,
    cover: extractSearchThumb(searchHtml, detailUrl) || '',
    previews: [], actorImages: {}, actorGenders: {}, actors: [],
    studio: '', director: '', series: '',
    releaseDate: dm ? dm[1] : '', categories: [],
    rating: rm ? parseFloat(rm[1]) : null, ratingCount: rcm ? parseInt(rcm[1], 10) : 0,
    runtime: 0, detailUrl: detailUrl, slug: slugM ? slugM[1] : code
  };
}
function thumbsUrl(url) {
  return url && url.indexOf('/covers/') >= 0 ? url.replace('/covers/', '/thumbs/') : null;
}
function fetchJavDB(code, raw, cb) {
  const terms = [];
  const addTerm = function (t) { if (t && terms.indexOf(t) < 0) terms.push(t); };
  // FC2 类改名为 FC2-<数字>，且纯数字搜索优先（FC2 搜索跳登入页，纯数字可达）。
  const fcDigits = code.match(/^FC2-(\d+)$/);
  if (fcDigits) { addTerm(fcDigits[1]); addTerm(code); addTerm(raw); } else { addTerm(raw); addTerm(code); }
  const m = code.match(/^(.*?)(\d+)$/);
  if (m && m[2].length < 4) addTerm(m[1] + m[2].padStart(4, '0'));
  const fc = code.match(/^FC2-(\d+)$/);
  if (fc) addTerm('FC2-PPV-' + fc[1]);
  // FC2 走镜像站（不跳登入页），主站作后备。
  const bases = fcDigits ? ['https://javdb582.com', JAVDB_BASE] : [JAVDB_BASE];
  let baseIdx = 0;
  let hitLimit = false; // v2.13: 标记是否因限流失败，区别于真正的查无此片
  const tryBase = function () {
    // v2.13: 限流导致的失败必须回 'failed' 进入重试队列，不能当 notfound 丢弃
    if (baseIdx >= bases.length) return cb(null, hitLimit ? 'failed' : 'notfound');
    const base = bases[baseIdx++];
    let idx = 0;
    const tryTerm = function () {
      if (idx >= terms.length) return tryBase();
      const term = terms[idx++];
      getText(base + '/search?q=' + encodeURIComponent(term) + '&f=all', function (status, text) {
        if (pageFailed(status, text)) {
          // v2.13: 命中限流时不再换词/换站继续猛发，立即退出并交给上层退避重试
          if (isRateLimited(status, text)) {
            hitLimit = true;
            log('search rate-limited ' + code + ' term=' + term + ' status=' + status + ' -> abort, retry later');
            return cb(null, 'failed');
          }
          log('search failed ' + code + ' term=' + term + ' status=' + status);
          return tryTerm();
        }
        const detailUrl = findDetailUrl(text, code, raw, base);
        log('search ' + code + ' term=' + term + ' detail=' + (detailUrl ? 'yes' : 'no'));
        if (!detailUrl) return tryTerm();
        const posterThumb = extractSearchThumb(text, detailUrl);
        getText(detailUrl, function (status2, text2) {
          // v2.13: 详情页命中限流同样立即退出，避免继续请求
          if (isRateLimited(status2, text2)) {
            hitLimit = true;
            log('detail rate-limited ' + code + ' status=' + status2 + ' -> abort, retry later');
            return cb(null, 'failed');
          }
          let meta = pageFailed(status2, text2) ? null : parseDetail(text2, code, detailUrl);
          if (!meta) meta = parseSearchCard(text, detailUrl, code); // 详情登入墙时以搜索卡片组装
          if (!meta) return cb(null, 'failed');
          meta.detailUrl = JAVDB_BASE + '/v/' + meta.slug;
          meta.posterThumb = thumbsUrl(meta.cover) || thumbsUrl(posterThumb) || posterThumb;
          cb(meta, 'ok');
        });
      });
    };
    tryTerm();
  };
  tryBase();
}

// ---------- 组装成 SenPlayer 刮削实体（结构同抓包里的 TMDB 实体） ----------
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
    // JavDB 评分本身是 5 分制，换算为 10 分制显示（4.52 → 9.0）。
    voteAverage = meta.rating <= 5 ? Math.round(meta.rating * 20) / 10 : meta.rating;
    ratings.push({ source: 'javdb', label: 'JavDB', value: voteAverage, score: Math.round(voteAverage * 10), votes: meta.ratingCount || 0, scale: 10 });
  }
  const categories = [];
  (meta.categories || []).forEach(function (name) { if (name && categories.indexOf(name) < 0) categories.push(name); });
  // 分类每 3 个合并为一个标签，组内用 • 隔开；片商与系列不写入分类。
  const genreGroups = [];
  for (let i = 0; i < categories.length; i += 3) genreGroups.push(categories.slice(i, i + 3).join('•'));
  const overviewParts = [];
  if (meta.studio) overviewParts.push('片商：' + meta.studio);
  if (meta.series) overviewParts.push('系列：' + meta.series);
  if (meta.director) overviewParts.push('导演：' + meta.director);
  if (meta.actors && meta.actors.length) overviewParts.push('演员：' + meta.actors.join('、'));
  const now = Date.now();
  // FC2 的标题与简介前面加番号（已带番号则不重复）。
  const isFC2 = /^FC2-\d+$/.test(meta.code);
  let displayTitle = meta.title || meta.code;
  if (isFC2 && displayTitle.indexOf(meta.code) !== 0) displayTitle = meta.code + ' ' + displayTitle;
  let displayOverview = overviewParts.length ? overviewParts.join('；') : displayTitle;
  if (isFC2 && overviewParts.length) displayOverview = meta.code + '；' + displayOverview;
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
    revision: 23,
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
    externalIds: { javdb: meta.slug || meta.code },
    externalUrls: [{ name: 'JavDB', url: meta.detailUrl }],
    numberOfSeasons: 0,
    numberOfEpisodes: 0,
    seasons: [],
    videos: [],
    mediaId: fakeId,
    recommendations: [],
    metadataSync: { schema: 1, revision: 'javdb-v213-' + (meta.slug || meta.code), checkedAt: now, nextCheckAt: now + CACHE_TTL_MS },
    detailState: { resources: ['base', 'images', 'videos', 'recommendations', 'credits', 'ratings'], seasons: [], complete: true, updatedAt: new Date(now).toISOString() },
    detailSchema: 6,
    ratings: ratings
  };
  const cast = (meta.actors || []).map(function (name, i) {
    const img = meta.actorImages && meta.actorImages[name] ? { $tmdb: ['/javdb/' + meta.code + '-a' + i + '-v213.jpg', 'w185'] } : null;
    const displayName = meta.actorGenders && meta.actorGenders[name] === '♀' ? '♀' + name : name;
    return { id: String(900000000 + hashNum(name, 90000000)), name: displayName, character: '', image: img, order: i };
  });
  const crew = meta.director
    ? [{ id: String(900000000 + hashNum(meta.director, 90000000)), name: meta.director, job: 'Director', department: 'Directing', image: null }]
    : [];
  // SenPlayer 只认原生 $tmdb 图片编码，普通 URL 字符串不显示（v1.2 抓包证实）。
  // 封面编码为 /javdb/<番号>.jpg 伪路径，SenPlayer 请求 image.tmdb.org 时
  // 由本插件拦截并重定向到缓存里的 JavDB 封面（见 handleImage）。
  const imgPath = '/javdb/' + meta.code + '-v213.jpg';
  const coverPath = meta.cover ? '/javdb/' + meta.code + '-c-v213.jpg' : null;
  const previewPaths = (meta.previews || []).map(function (_, i) { return '/javdb/' + meta.code + '-p' + i + '-v213.jpg'; });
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

// ---------- 主流程 ----------
function handleImage() {
  const url = ($request && $request.url) || '';
  const m = url.match(/\/javdb\/([A-Za-z0-9-]+?)(?:-([pa])(\d+)|-c)?-v\d+\.jpg/i);
  if (!m) return $done({});
  const code = normalizeCode(m[1]) || m[1].toUpperCase();
  const cache = storeRead(CACHE_KEY) || {};
  const hit = cache[code];
  let target = hit && hit.meta ? (hit.meta.posterThumb || hit.meta.cover) : null;
  if (hit && hit.meta && /-c-v\d+\.jpg/i.test(url)) target = hit.meta.cover || null;
  if (hit && hit.meta && m[2] === 'p') target = (hit.meta.previews || [])[parseInt(m[3], 10)] || null;
  if (hit && hit.meta && m[2] === 'a') {
    const actorName = (hit.meta.actors || [])[parseInt(m[3], 10)];
    target = actorName && hit.meta.actorImages ? hit.meta.actorImages[actorName] : null;
  }
  if (target) {
    // 脚本直接取图并以 200 图片响应返回：302 跳转 SenPlayer 不显示，
    // URL 重写又只改路径不改 authority（TMDB 返回 404），故回图。
    const cover = target;
    // covers 回退只限 poster：演员头像/预览图失败不以横图补位。
    const isPoster = !m[2] && !/-c-v\d+\.jpg/i.test(url);
    const fallback = isPoster && hit && hit.meta && hit.meta.cover && hit.meta.cover !== cover ? hit.meta.cover : null;
    log('image serve ' + code);
    const serve = function (u) {
      $httpClient.get({ url: u, 'binary-mode': true }, function (err, resp, data) {
        if (!err && resp && resp.status === 200 && data && data.length) {
          log('image bytes ' + code + ' ' + data.length);
          return $done({ response: { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }, body: data } });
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
    // 按条目 id 合并暂存：多批刮削请求交错时不互相覆盖。
    const stash = storeRead(REQ_KEY) || {};
    const byId = (stash && stash.byId && typeof stash.byId === 'object') ? stash.byId : {};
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
  let stashById = null;
  if (!codeItems.length) {
    const stash = storeRead(REQ_KEY);
    if (stash && stash.byId && Date.now() - (stash.ts || 0) < 180000) {
      stashById = stash.byId;
      const resultIds = {};
      (Array.isArray(resp.data.results) ? resp.data.results : []).forEach(function (r) { if (r && r.id) resultIds[r.id] = 1; });
      codeItems = Object.keys(stashById).filter(function (id) { return resultIds[id]; }).map(function (id) { return stashById[id]; });
      if (!codeItems.length) codeItems = Object.keys(stashById).map(function (id) { return stashById[id]; });
    }
  }
  if (!codeItems.length) return $done({});

  const cache = storeRead(CACHE_KEY) || {};
  const metas = {}; // code -> meta
  const rawByCode = {};
  const toFetch = [];
  const seen = {};
  codeItems.forEach(function (ci) {
    rawByCode[ci.code] = ci.raw || ci.code;
    if (seen[ci.code]) return;
    seen[ci.code] = 1;
    const hit = cache[ci.code];
    if (hit && hit.meta && Date.now() - (hit.ts || 0) < CACHE_TTL_MS) metas[ci.code] = hit.meta;
    else toFetch.push(ci.code);
  });
  const fetchList = toFetch.slice();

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
    // 每批清理已处理暂存条目，整文件夹刮削时不无限累积。
    const stashNow = storeRead(REQ_KEY);
    if (stashNow && stashNow.byId) {
      codeItems.forEach(function (ci) { delete stashNow.byId[ci.id]; });
      storeWrite(REQ_KEY, { ts: Date.now(), byId: stashNow.byId });
    }
    if (!replaced) { log('no javdb replacement'); return $done({}); }
    data.entitiesCount = Object.keys(data.entities).length;
    // identities/files/units 是原始计数（未匹配时 identities 仍为条目数），保持不变。
    log('replaced=' + replaced + ' entities=' + data.entitiesCount);
    $done({ body: JSON.stringify(resp) });
  };

  if (!fetchList.length) return finish();
  const startedAt = Date.now();
  let active = 0, next = 0, finished = 0, doneFlag = false;
  let retryRound = 0;                 // v2.13: 当前重试轮数
  let roundFailed = [];               // v2.13: 本轮失败番号（每轮独立，避免累积重复重试）
  const finishOnce = function () {
    if (doneFlag) return;
    doneFlag = true;
    storeWrite(CACHE_KEY, cache);
    finish();
  };
  // 看门狗：个别请求挂住时以已取结果先行替换，不整批丢失。
  later(function () { log('watchdog finish'); finishOnce(); }, WATCHDOG_MS);
  // v2.13: 启动新的一轮抓取（roundFailed 作为该轮待抓列表）
  const startRound = function (list) {
    active = 0; next = 0; finished = 0;
    roundFailed = [];
    // 本轮目标列表：首次为 fetchList，重试为上一轮失败项
    const targets = list;
    const pump = function () {
      while (active < FETCH_CONCURRENCY && next < targets.length) {
        const code = targets[next++];
        active++;
        fetchJavDB(code, rawByCode[code], function (meta, status) {
          if (doneFlag) return;
          active--; finished++;
          log('javdb ' + code + ' ' + status + (meta ? ' cover=' + (meta.cover ? 'yes' : 'no') + ' actors=' + meta.actors.length : ''));
          if (meta) {
            metas[code] = meta;
            cache[code] = { ts: Date.now(), meta: meta };
            // v2.13: 每个成功结果立即落盘，断点续刮时已完成项直接命中缓存
            storeWrite(CACHE_KEY, cache);
          } else if (status === 'failed' || status === 'notfound') {
            // v2.13: notfound 也纳入失败项（可能恰逢限流被判查无），但真正查无重意义不大；
            // 只重试 failed，notfound 不重试以免放大请求量。
            if (status === 'failed') roundFailed.push(code);
          }
          if (finished >= targets.length) {
            // v2.13: 退避重试——有失败项、未超轮数、且仍在时间预算内才重试
            if (roundFailed.length && retryRound < MAX_RETRY_ROUNDS &&
                (Date.now() - startedAt) < TIME_BUDGET_MS) {
              retryRound++;
              const backoff = RATE_LIMIT_COOLDOWN_MS * retryRound; // 每轮递增的退避等待
              log('retry round=' + retryRound + ' failed=' + roundFailed.join(',') + ' backoff=' + backoff + 'ms');
              const nextList = roundFailed.slice();
              later(function () {
                if (doneFlag) return;
                startRound(nextList);
              }, backoff);
            } else finishOnce();
          } else pump();
        });
      }
    };
    pump();
  };
  startRound(fetchList);
}

if ($request && $request.url && $request.url.indexOf('image.tmdb.org') >= 0) {
  handleImage();
} else if (typeof $response === 'undefined' || !$response || typeof $response.body === 'undefined') {
  handleRequest();
} else {
  handleResponse();
}
