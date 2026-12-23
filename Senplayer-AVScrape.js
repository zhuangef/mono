// Senplayer-AVScrape.js v4.9.20 — LOON 脚本（http-request + http-response 共用）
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
//   缓存有效期不限时（CACHE_UNLIMITED，仅 /clear 或脏缓存自检淘汰）。
//   v4.9.20：译文假名校验改为分级——不再「含任何假名即失败」；允许中文句中夹带原文已有的
//           短假名专有名词/人名（つむぎ、かなめ、あやみ旬果、晶エリー、阿チージョ）及长音符「ー」，
//           仍拦截空译文、原样返回、模型自写日文、假名占比过高/过长假名串。
//           解决 6 部补翻一直失败（模型稳定保留人名假名）。不用重新导入 lplugin。
//   v4.9.19：清缓存/补翻入口也去掉 javdb-cookie 前缀——/clear、/retrans 直接挂在 javdb.com 下；
//           旧 /javdb-cookie/(clear|retrans) 不再接管。需重新导入 lplugin。
//   v4.9.18：取消旧状态页地址兼容，仅 https://javdb.com/status 生效（/javdb-cookie/status 不再接管）。
//   v4.9.17：精简状态页——状态页地址改为 https://javdb.com/status；
//           删除顶部蓝色说明；后端名精简为 cloady / render；表格值去掉括号附加说明；
//           「清空缓存（强制重新刮削）」→「清空缓存」；删除底部一键补翻长说明。
//           新增 /status 匹配规则，需重新导入 lplugin。
//   v4.9.16：修番号识别截断——extractCodeFromText 正则 \d{2,5} 把 GETCHU-4039073 截成 GETCHU-40390，
//           去掉数字位数限制（\d+）；normalizeCode 改为字符串归一，不丢长数字/前导 0；
//           manualCodeFromQuery 无连字符紧凑番号同样取消数字上限。不用重新导入 lplugin。
//   v4.9.15：修补翻反复失败卡死——v4.9.12 的 _segT 把「原样返回的日文段」也记为已成功段，
//           下次补翻全部复用导致 0 请求可发、又因含假名判失败，无限循环；现 _segT 只存合格译文，
//           复用前逐段校验；标题/简介/长段译文统一要求非空且不得残留假名（提示词约束的兜底校验）。
//           不用重新导入 lplugin。
//   v4.9.14：修「接口 200 翻译成功但仍显示待翻译」——①parseOut 一条锚点都没解析出来时返回 null
//           （不再静默回退原文），缺行也返回空串按失败处理；②flushEntries 增加单行校验：原文含假名
//           却原样返回、分类拆分后仍残留假名一律判失败；③回填后复核 needsTranslate，仍为 true 则回滚
//           原文并记失败冷却，不写脏缓存。不用重新导入 lplugin。
//   v4.9.13：修补翻拆段后仍大量 504——实测 3 段/请求≈29s 贴近网关 30s 超时线，且 504 是随机波动：
//           ①长段每请求仅 1 段（单段 5~10s 稳定返回），补翻长段失败自动重试 2 次；
//           ②分段增量缓存 _segT：失败部已成功的长简介段写回分片，下次补翻只补缺失段；
//           ③假名判定排除中点「・」，避免「和服・浴衣」类标签永远被判脏缓存。不用重新导入 lplugin。
//   v4.9.12：修补翻 16 部长简介条目全 504——单请求送整段 700~2500 字简介，35B 模型译文过长超过
//           B站网关时限；改为按句拆段(≤120 字/段)分别送翻、每请求最多 3 段，全部段成功后再拼回完整译文；
//           任一段失败/漏译则整部按失败保留原文并记冷却(不置 _translated)，避免半截日文固化。
//   v4.9.11：修补翻后仍大面积未翻译——①分类标签残留假名兜底：提示词要求片假名专有名词也译，
//           并对模型原样保留的 寝取られ/ギリモザ/デジモ 等按词表兜底替换，避免写回后仍被判脏缓存；
//           ②补翻单请求加字符预算 RETRANS_MAX_CHARS=800（仅补翻），长简介条目单独成组，避免大请求 504 连坐；
//           ③补翻成功计数改用 !needsTranslate（脏缓存失败不再误计成功）。不用重新导入 lplugin。
//   v4.9.10：修状态页待翻译数量漏计——v4.9.8 引入脏缓存(已标 _translated 但分类含假名)重翻后，
//           状态页仍只按 !_translated 统计，漏掉脏缓存，数字小于一键补翻实际处理的条数；
//           抽出统一判定 needsTranslate(m) 供状态页/补翻候选/翻译过滤共用；同时影片/演员缓存数改按
//           有效分片统计（不再用索引长度，避免残留失效条目虚增）。不用重新导入 lplugin。
//   v4.9.9：补翻批次 RETRANS_BATCH 15→6（与刮削 INDEX_BATCH=6 一致：合并分类后每部 3 条 → 约 2 部/请求，
//           单请求 ~800 字符，避免补翻大批次触发 B站 504）。不用重新导入 lplugin。
//   v4.9.8：修分类标签未翻译残留——模型把含内部分隔符的标签拆成多项(如 パンスト・タイツ→连裤袜•紧身裤)时，
//           原逻辑拆分数量不符→回退原文但仍标 _translated=1，导致缓存显示已翻译、SenPlayer 里分类却是日文；
//           改为数量不符也采纳译文拆分结果；并对存量脏缓存(已翻译但分类含假名)自动只重翻分类行。不用重新导入 lplugin。
//   v4.9.7：取消字符预算限制，改为 INDEX_BATCH 15→6（合并分类后每部 3 条 → 约 2 部/请求，单请求 ~800 字符），
//           刮削侧用更小批次避免 B站 504。不用重新导入 lplugin。
//   v4.9.6：翻译分块加字符预算(TRANS_CHUNK_CHARS=800)——合并分类后仅按条目数分组会把 5 部片(≈2200 字符)
//           塞进一个请求导致 B站 504；按字符兜底约 1~2 部/请求。不用重新导入 lplugin。
//   v4.9.5：分类标签合并成一行（• 分隔）翻译后拆回原数组——每部片待译条目 ~10→3，
//           一个 chunk 可装多部片，10 部一批的翻译请求数 10→2~4，避免超过引擎并发上限被拆波。不用重新导入 lplugin。
//   v4.9.3：刮削并发 MT_CONCURRENCY 5→10（10 部一批同时刮，MetaTube 单请求慢时不再排两波，缩短首包耗时）。不用重新导入 lplugin。
//   v4.9.2：刮削翻译并发 TRANS_CONCURRENCY 2→10（与补翻一致，刮削时翻译更快）。不用重新导入 lplugin。
//   v4.9.1：补翻并发 RETRANS_CONCURRENCY 4→10（每批 10 部可并发一次跑完，补翻更快）。不用重新导入 lplugin。
//   v4.9.0：翻译优化——①翻译失败加 3 分钟冷却(_transFailAt 写回分片)：冷却期内刮削重试跳过该条目，
//           避免稳定 504 的片让每次 match/batch 都卡到超时、引发 SenPlayer 重试/显示失败；
//           手动「一键补翻」无视冷却可随时重试，成功后清冷却标记。②片商(studio)/系列(series)不再翻译，保留原名。
//           不用重新导入 lplugin。
//   v4.8.9：代码审计修复4项——①演员头像请求纳入全局节流(GET 共享 _lastReqAt)，避免一部片十几个演员瞬间并发打爆后端；
//           ②429 不再当后端故障冷却10min(移出 isBackendFailure)，改为换后端分散、全429才交上层兜底；
//           ③全后端冷却时只探测最早到期的一个，让冷却真正生效(不再全量逐个试抵消冷却)；
//           ④清理死代码：翻译 retry 遗留的 attempt、写了从不读的 _transFail 标记。不用重新导入 lplugin。
//   v4.8.8：补翻完成时清理各影片分片里的 _rtAt 标记（只删标记、保留 ts），缓存不再残留本轮痕迹。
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
const MT_CONCURRENCY = 10;             // 刮削并发 worker 数（10 部一批可同时刮完，避免 MetaTube 单请求慢导致排两波超时）
// 相邻 MetaTube 请求间隔下限/抖动（防后端限流）。全局节流会把请求按此错开，不因并发打爆后端。
//   默认 150~300ms（原 400~700ms）；若后端偶发 429/503，调大这两个值。
const MIN_GAP_MS = 150;
const GAP_JITTER_MS = 150;
// ---- 翻译（DeepL / 新增 B站 Index-Translate 免费 API） ----
// TRANSLATE_BACKEND：'index'=B站免费API(默认) / 'deepl'=DeepL / 'off'=关闭。
//   'off' 时不向任何第三方上传文本；未翻译过的条目保留原文。
// - 把 MetaTube 返回的日文 标题 / 类别标签 / 简介正文 翻成简体中文（演员/导演/片商/系列保留原名）。
// - 译文直接固化到 meta 主字段，缓存只保留译文（不再原文+译文双份）；同一部片只翻一次，
//   失败保留原文不阻断，并记 3 分钟失败冷却（期间刮削不重试，避免反复卡超时）。
// B站 Index-Translate（https://github.com/bilibili/Index-Translate）：
//   免费公网、免 key、OpenAI 兼容；35B-A3B 旗舰，覆盖 150 语种含日语。
//   端点 chat/completions；用「N| 逐行锚定」提示词一次翻多条并精确对齐。
//   注意：这是公网第三方服务，开启后会把待译文本（标题/类别/简介）上传。
const TRANSLATE_BACKEND = 'index';    // 'index' | 'deepl' | 'off'（代码默认/兜底后端）
// 翻译开关可在 LOON 插件设置页用原生 [Argument] switch 控制（translate，默认 true=开启）。
//   为避免「二态开关」与「三态常量」冲突，统一走 activeTranslateBackend：
//   - 插件开关关(false) → 强制 off（零上传、保留原文）
//   - 插件开关开(true)  → 用代码常量 TRANSLATE_BACKEND 选后端（默认 index）
//   - 未传该参数（未重导 lplugin / 老环境）→ 回退代码常量（保持默认开启现状）
//   这样普通用户不用改 JS，在插件界面即可一键开关翻译；脚本常量仍是高级兜底与后端选择。
// 健壮读取插件 [Argument] 传参。LOON 不同版本/不同参数个数下 $argument 形态不一：
//   可能是具名对象 {$argument.translate, $argument.artworkCache}，也可能是按规则 argument 顺序的数组
//   [translate, artworkCache]，单参数时还可能是标量。统一按「名字优先、数组顺序兜底」取值，
//   确保同时传两个参数时 translate/artworkCache 都不串位、不失效。
function pluginArg(name, index) {
  try {
    if (typeof $argument === 'undefined' || $argument === null) return undefined;
    // 数组：按 argument=[{a},{b}] 顺序取
    if (Array.isArray($argument)) {
      return typeof $argument[index] !== 'undefined' ? $argument[index] : undefined;
    }
    // 具名对象：按参数名取
    if (typeof $argument === 'object') {
      return typeof $argument[name] !== 'undefined' ? $argument[name] : undefined;
    }
    // 标量：部分引擎把多参数拼成逗号串 "a,b"，按下标拆
    const s = String($argument);
    if (s.indexOf(',') >= 0) {
      const parts = s.split(',');
      if (typeof parts[index] !== 'undefined') return parts[index].trim();
    }
    return index === 0 ? $argument : undefined;
  } catch (e) {}
  return undefined;
}
function pluginTranslateArgAvailable() {
  return pluginArg('translate', 0) !== undefined;
}
function activeTranslateBackend() {
  const a = pluginArg('translate', 0);
  if (a !== undefined && a !== null) {
    let on;
    if (typeof a === 'boolean') on = a;
    else on = /^(1|true|yes|on)$/i.test(String(a).trim()); // 兼容字符串 1/true/yes/on
    if (!on) return 'off';                       // 开关关 → 强制关闭
  }
  return TRANSLATE_BACKEND;                        // 开关开/未传参 → 用代码常量
}

// ============ 预览剧照落盘开关 ============
// 只控制详情页「预览剧照」伪路径 -pN- 是否让 SenPlayer 落盘缓存：
//   开(true，默认) → 回图带 immutable 落盘头（保持现状）；
//   关(false)      → 回图发 no-store，SenPlayer 不落盘、每次浏览重新走 LOON 回图，省本地空间。
// 竖版海报(poster/无后缀)、横版封面(-c)、演员头像(-a)不受此开关影响，始终落盘。
// 未传该参数（未重导 lplugin / 老环境）→ 回退默认值 true，保持默认落盘现状。
const ARTWORK_CACHE_DEFAULT = true;
function pluginArtworkArgAvailable() {
  return pluginArg('artworkCache', 1) !== undefined;
}
function artworkCacheOn() {
  const a = pluginArg('artworkCache', 1);
  if (a === undefined || a === null) return ARTWORK_CACHE_DEFAULT;
  if (typeof a === 'boolean') return a;
  const s = String(a).trim().toLowerCase();
  if (/^(0|false|no|off)$/.test(s)) return false;
  if (/^(1|true|yes|on)$/.test(s)) return true;
  return ARTWORK_CACHE_DEFAULT;
}

const INDEX_API = 'https://index-translate.bilibili.com/v1/chat/completions';
const INDEX_MODEL = 'Index-Translate-35B-A3B';
const INDEX_TARGET = '简体中文';       // 目标语言（写在提示词里）
const INDEX_BATCH = 6;                // 单次请求最多文本条数（逐行锚定；合并分类后每部片 3 条 → 约 2 部/请求，避免大请求触发 B站 504）
// DeepL（保留兼容：TRANSLATE_BACKEND='deepl' 时启用，需自己填 key）
const DEEPL_KEY = '';                 // DeepL 明文 key：不提交公开仓库
const DEEPL_API = 'https://api-free.deepl.com/v2/translate';
const DEEPL_TARGET = 'ZH-HANS';       // 译文缓存 key（两个后端共用该槽位）
const DEEPL_SOURCE = 'JA';            // DeepL 强制源语言，避免日文人名误判成中文
const DEEPL_BATCH = 50;               // DeepL 单请求文本条数上限
const TRANS_CONCURRENCY = 10;         // 同时发出的翻译请求数（刮削与补翻共用，10 路并发）
const TRANS_MIN_GAP_MS = 120;         // 相邻翻译请求最小间隔
const TRANS_TIMEOUT_MS = 30000;       // 刮削主链路单次翻译超时（30s；失败/超时立即回原文、不重试）
const TRANS_FAIL_COOLDOWN_MS = 3 * 60 * 1000; // 翻译失败冷却 3 分钟：期间刮削重试跳过该条目，避免同一失败片反复卡超时
// 超长文本（简介/标题）拆段送翻：单段字符上限。B站翻译网关对单请求输出长度敏感，
//   整段 700~2500 字简介经 35B 模型生成译文常超过网关时限返回 504；按句切成 ≤120 字段
//   分别送翻（每请求 3 段），输出短、返回快，全部成功后再按序拼回完整译文。
const TRANS_SEG_CHARS = 120;          // 长文本单段字符上限（实测单行 ~120 字 5~10s 稳定返回）
const TRANS_LONG_BATCH = 1;           // 拆段文本每请求仅 1 段：多段合并会让模型单次输出翻倍（实测 3 段≈29s 贴网关 30s 超时线，频繁 504）
const TRANS_LONG_RETRY = 2;           // 补翻长段失败重试次数（B站网关 504 是随机波动：同一段重试通常几秒即成功）
const TRANS_TIMEOUT_RETRANS_MS = 60000; // 状态页「一键补翻」单次翻译超时（60s；不占客户端接收窗口，放宽以提升补翻成功率）
// 「一键补翻」专用吞吐：补翻不占 SenPlayer 接收窗口（独立状态页，需重新导入 lplugin 使 timeout=300 生效）。
//   批次与刮削一致用 6 条/请求（合并分类后约 2 部/请求，单请求 ~800 字符，避免 B站网关 504），
//   每批 10 部 ≈ 30 条 → 5 个请求，靠并发 10 + 长窗口一次补完。
const RETRANS_BATCH = 6;               // 补翻单批文本条数（与刮削 INDEX_BATCH=6 一致：合并分类后约 2 部/请求，避免 B站网关 504）
const RETRANS_MAX_CHARS = 800;         // 补翻单请求字符预算（仅补翻启用）：含长简介的失败条目会被单独分到一组，避免 3~9KB 大请求 504 连坐同批分类行
const RETRANS_CONCURRENCY = 10;        // 补翻并发请求数（每批 10 部 → 并发 10 可一批同时跑完）
const RETRANS_WATCHDOG_MS = 280000;    // 补翻整体看门狗（规则 timeout=300s，留 20s 余量）
// 「一键补翻」分批自动续传：单次脚本只处理一批(RETRANS_PAGE 部)，进度页 JS 自动请求下一批，
//   把大任务(如 2000 部)拆成多次脚本执行，每批都在窗口内，不超时、请求数分散降低 B站限流。
const RETRANS_PAGE = 10;               // 每批自动续传处理的影片数（2000 部 ≈ 200 批；批小=单批更快出结果页、不易触发看门狗）
const RETRANS_STATE_KEY = 'smt_v11_retrans_state'; // 补翻进度状态（小对象：roundTs/total/done/ok/fail/ts）
const RETRANS_HTML_HEAD = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>补翻结果</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">';
const SHOW_DIRECTOR = false;          // 演职人员栏是否显示导演；默认关闭，只显示演员
// ---- 演员名归一（自建别名表） ----
// 同一演员的不同名字（曾用名/日文原名等）统一显示为自建表中的规范名（JavDB 显示名，中文名）。
// 别名表 actor-aliases.txt 与插件同仓库（JavDB 有码+无码演员列表批量提取，一行一个演员、
// 第一个为规范名、后面别名 = 分隔）；只要出现未缓存演员就拉一次表（单次执行只拉一次，
// 解析结果逐个落缓存），内存解析、整表不落盘（persistentStore 单值有大小上限）；
// 解析结果按演员逐个缓存（alias_<原名>），拉取/解析失败保持原名、不阻断刮削。
// 表里没有的演员、以及同名对应多个规范名的歧义名，保持原名不归一。
const ALIAS_ENABLED = true;           // 演员名归一开关
const ALIAS_TABLE_URLS = [            // 别名表地址：jsdelivr 镜像优先，raw 兜底
  'https://raw.githubusercontent.com/zhuangef/mono/master/actor-aliases.txt',
  'https://cdn.jsdelivr.net/gh/zhuangef/mono@master/actor-aliases.txt'
];
const ALIAS_TTL_MS = 30 * 24 * 3600 * 1000;      // 正结果缓存 30 天
const ALIAS_NEG_TTL_MS = 7 * 24 * 3600 * 1000;   // 负结果（查不到/歧义）缓存 7 天
const ALIAS_FAIL_RETRY_MS = 3600 * 1000;         // 拉取失败后 1 小时内不重试
const ALIAS_TIMEOUT_MS = 30000;                  // 单次拉表超时
// ---- 演员名清洗----
// 元数据源的 actors 字段常混入非姓名内容，直接当演员名会导致头像/别名匹配失败、显示脏串：
//   FANZA：括号别名「河北彩花（河北彩伽）」，甚至把整段促销广告 JS/文案混进演员数组；
//   MGS  ：名字+年龄+身份拼成一串「白鳥麻央 22歳 大学生」，多人则用空格隔开。
// 清洗：去 ♀ 标记、去括号备注、按空格拆多人、去年龄(N歳/N代)与身份/职业词、丢弃广告 JS/URL 垃圾。
const ACTOR_ATTR_RE = /(?:[0-9０-９]{1,3}\s*[歳代才]|(?:大学生|女子大生|高校生|女子高生|中学生|小学生|学生|生徒|OL|会社員|公務員|看護師|看護婦|ナース|秘書|教師|先生|医師|保育士|美容師|アナウンサー|営業|モデル|アイドル|客室乗務員|家政婦|メイド|主婦|人妻|熟女|少女|処女|處女|未婚|既婚|現役|自称|巨乳|美乳|貧乳|爆乳|スケベ|ドM|ドS|クーポン|セール|キャンペーン|お得|チェック|閉じる|会場|まで|http|www))/;
const ACTOR_JUNK_RE = /[{}<>]|\\n|\$\(|function\s*\(|https?:\/\/|\.ready|popup|ajax|\t|[\/\\]/;
// ==================================================================

const REQ_KEY = 'senplayer_javdb_req_v2';                 // 番号暂存
// 缓存分片。每部影片/每位演员各自一个 key，避免把上千部塞进一个大对象。
// $persistentStore 的单个 value 有大小上限，大对象写盘会失败并导致反复 parse，是 OOM 主因。
const CACHE_PREFIX = 'smt_v11_';                          // 影片缓存: smt_v11_<番号>
const CACHE_INDEX_KEY = 'smt_v11_index';                  // 索引: 仅存番号字符串数组（很小）
const ACTOR_PREFIX = 'smta_v11_';                         // 演员头像缓存: smta_v11_<演员名>
const ACTOR_INDEX_KEY = 'smta_v11_index';                 // 演员索引: 演员名数组（很小）
const ALIAS_PREFIX = 'alias3_';                            // 演员名归一缓存: alias3_<原名> -> {name, ts}
const ALIAS_INDEX_KEY = 'alias_index';                    // 归一缓存索引: 原名数组（清缓存用）
const ALIAS_STATE_KEY = 'alias_state_v1';                 // 别名表拉取状态 {okAt, failAt}
const OLD_CACHE_KEY = 'senplayer_metatube_cache_v10';     // 旧大对象缓存（一次性迁移后删除）
const OLD_ACTOR_KEY = 'senplayer_metatube_actor_v1';
// 手动匹配伪 id -> {code, provider, sid, lang, ts}。每个源独立伪 id；
// 旧映射只有 {code, lang, ts}（无 provider），media 阶段自动兼容走单源逻辑。
const MANUAL_ID_KEY = 'avs_manual_id_v1_';
const MANUAL_ID_INDEX = 'avs_manual_id_v1_index';         // 手动匹配伪 id 索引（仅统计用，清缓存不再删它）
// 伪 id->番号 映射是「手动匹配的身份索引」，不是刮削缓存。旧版 24h 过期会让
// 手动匹配隔天在 media/batch 找不到映射 -> passthrough -> 空壳。改为长期有效（随覆盖更新）。
const MANUAL_TTL_MS = 3650 * 24 * 3600 * 1000;           // 伪 id 映射有效期 10 年（等同长期）
// 缓存有效期：不限时。影片/演员头像分片缓存永不因时间过期，只有手动清缓存(/clear)
//   或脏缓存自检会淘汰；图床 URL 稳定时旧缓存可一直复用，不必 30 天重刮一次。
const CACHE_UNLIMITED = true;
// 仅用于 metadataSync.nextCheckAt（客户端下一次复查时间），与缓存本身有效期无关。
//   给一个 10 年的有限值，避免 Infinity/undefined 参与时间运算写坏响应体。
const CACHE_TTL_MS = 3650 * 24 * 3600 * 1000;
const WATCHDOG_MS = 108000;
const NEW_BASE = 'https://javdb.com';                     // 控制页入口（javdb 永久域名，Safari 可打开）
const STATUS_URL = 'https://javdb.com/status';            // 状态页地址（精简后入口）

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

// ============ 翻译统一层（支持插件开关） ============
// 是否启用翻译：受 activeTranslateBackend 决定（插件开关 + 代码常量）。
function translateEnabled() { const b = activeTranslateBackend(); return b === 'index' || b === 'deepl'; }
function backendName() {
  const b = activeTranslateBackend();
  return b === 'index' ? 'B站Index-Translate' :
         b === 'deepl' ? 'DeepL' : '关闭';
}
// 统一入口：按后端分发；失败统一返回 null（调用方保留原文）。
function translateTexts(texts, cb, timeoutMs) {
  const b = activeTranslateBackend();
  if (b === 'index') return indexTranslate(texts, cb, timeoutMs);
  if (b === 'deepl') return deeplTranslate(texts, cb, timeoutMs);
  return cb(null);
}

// B站 Index-Translate 免费 API：OpenAI chat/completions，逐行锚定批量翻译。
// 提示词要求「每行只输出译文、保持 N| 锚点」；解析时按 ^\s*N\| 还原顺序与行号。
// 行数不符/缺锚点时尽力按锚点回填，实在对不上返回 null（保留原文，不阻断刮削）。
function indexTranslate(texts, cb, timeoutMs) {
  if (_deeplDisabled || !texts || !texts.length || typeof $httpClient === 'undefined' || typeof $httpClient.post !== 'function') return cb(null);
  const tmo = timeoutMs || TRANS_TIMEOUT_MS;
  const lines = texts.map(function (t, i) { return (i + 1) + '| ' + String(t); }).join('\n');
  const prompt = '把下面每一行文本翻译为' + INDEX_TARGET + '。逐行对应输出，保留每行的 "N| " 编号前缀，' +
                 '每行只输出该行的译文，不要解释、不要合并行、不要改变行数。' +
                 '所有日文（包括片假名专有名词，如 ギリモザ、デジモ、寝取られ 等）都必须译成简体中文，译文中不得保留任何日文假名。\n\n' + lines;
  const body = JSON.stringify({
    model: INDEX_MODEL,
    enable_thinking: false,
    temperature: 0,
    messages: [{ role: 'user', content: prompt }]
  });
  let settled = false;
  const finish = function (out) { if (settled) return; settled = true; cb(out); };
  // 失败/超时立即回退原文，不重试——避免 status=0 时重试叠加超时拖过客户端接收窗口。
  const retryOrFail = function (status) {
    log('index translate failed status=' + status + ' n=' + texts.length + ' (keep original)');
    finish(null);
  };
  const parseOut = function (raw) {
    // 取 choices[0].message.content；按行解析 "N| 译文" 锚点
    let content = '';
    if (raw && Array.isArray(raw.choices) && raw.choices.length) {
      const m = raw.choices[0].message || {};
      content = typeof m.content === 'string' ? m.content : '';
    }
    if (!content) return null;
    const byNo = {};
    content.split(/\r?\n/).forEach(function (ln) {
      const mm = ln.match(/^\s*(\d+)\s*\|\s*(.*)$/);
      if (mm) byNo[parseInt(mm[1], 10)] = mm[2].trim();
    });
    // 一条锚点都没解析出来：响应格式异常（或模型没按「N| 译文」输出），按失败处理，
    //   不能静默回退原文——否则会把日文原文当译文写回并标 _translated=1。
    if (!Object.keys(byNo).length) return null;
    return texts.map(function (t, i) {
      const v = byNo[i + 1];
      return (v && v !== '') ? v : ''; // 缺行/空行返回空串 → 调用方判失败
    });
  };
  const send = function () {
    let done = false;
    later(function () { if (!done) { done = true; retryOrFail(0); } }, tmo);
    try {
      $httpClient.post({
        url: INDEX_API,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Senplayer-AVScrape/4.6'
        },
        body: body,
        timeout: tmo
      }, function (err, resp, data) {
        if (done) return;
        done = true;
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        if (status === 200) {
          const obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || ''));
          const outs = parseOut(obj);
          if (outs) return finish(outs);
          return retryOrFail(status);
        }
        retryOrFail(status);
      });
    } catch (e) {
      if (!done) { done = true; retryOrFail(0); }
    }
  };
  const now = Date.now();
  const slot = Math.max(now, _lastDeeplAt) + TRANS_MIN_GAP_MS;
  _lastDeeplAt = slot;
  later(send, slot - now);
}

// ============ DeepL 翻译（TRANSLATE_BACKEND='deepl' 时兼容保留） ============
// 单次 POST /v2/translate：texts 一批，返回同长度译文数组；失败返回 null（由调用方保留原文）。
// 失败/超时立即返回 null（由调用方保留原文），不重试——与 Index 后端行为一致。
function deeplTranslate(texts, cb, timeoutMs) {
  // 老版本内核/测试桩可能没有 post，直接跳过翻译，绝不拖慢或阻断刮削。
  if (_deeplDisabled || !texts || !texts.length || typeof $httpClient === 'undefined' || typeof $httpClient.post !== 'function') return cb(null);
  const tmo = timeoutMs || TRANS_TIMEOUT_MS;
  const payload = { text: texts, target_lang: DEEPL_TARGET };
  if (DEEPL_SOURCE) payload.source_lang = DEEPL_SOURCE;
  const body = JSON.stringify(payload);
  let settled = false;
  const finish = function (out) { if (settled) return; settled = true; cb(out); };
  // 失败/超时立即回退原文，不重试——避免重试叠加超时拖过客户端接收窗口。
  const retryOrFail = function (status) {
    log('deepl failed status=' + status + ' n=' + texts.length + ' (keep original)');
    finish(null);
  };
  const send = function () {
    let done = false;
    later(function () { if (!done) { done = true; retryOrFail(0); } }, tmo);
    try {
      $httpClient.post({
        url: DEEPL_API,
        headers: {
          'Authorization': 'DeepL-Auth-Key ' + DEEPL_KEY,
          'Content-Type': 'application/json',
          'User-Agent': 'Senplayer-AVScrape/4.6'
        },
        body: body,
        timeout: tmo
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
  const slot = Math.max(now, _lastDeeplAt) + TRANS_MIN_GAP_MS;
  _lastDeeplAt = slot;
  later(send, slot - now);
}

// summary 含换行/HTML 时压成单行：中日文断行直接接上、西文断行补空格、<br> 去掉。
// 抽成共用函数——收集翻译与最终显示都走它，保证「送翻的文本」与「显示的文本」
//   是同一份压平结果（译文回填后再次调用幂等，不会二次改变）。
function flattenSummary(s) {
  return String(s == null ? '' : s).trim()
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/[ \t]*[\r\n\u2028\u2029]+[ \t]*/g, function (m, offset, str) {
      const prev = str.charAt(offset - 1), next = str.charAt(offset + m.length);
      if (!prev || !next) return '';
      return /[\u3000-\u9fff\uff00-\uffef]/.test(prev) || /[\u3000-\u9fff\uff00-\uffef]/.test(next) ? '' : ' ';
    })
    .trim();
}
// 超长文本按句拆段：≤TRANS_SEG_CHARS 原样返回；否则在窗口后半段找最近的分句/句末标点切，
//   找不到标点才硬切。用 code point 切分避免截断代理对。
function splitLongText(s) {
  const t = String(s == null ? '' : s).trim();
  const chars = Array.from(t);
  if (chars.length <= TRANS_SEG_CHARS) return t ? [t] : [];
  const out = [];
  let start = 0;
  while (chars.length - start > TRANS_SEG_CHARS) {
    let cut = start + TRANS_SEG_CHARS;
    const minCut = start + Math.min(TRANS_SEG_CHARS, Math.max(30, Math.floor(TRANS_SEG_CHARS / 2)));
    for (let i = cut; i > minCut; i--) {
      if (/[。！？!?；;、，,]/.test(chars[i - 1])) { cut = i; break; }
    }
    out.push(chars.slice(start, cut).join(''));
    start = cut;
  }
  if (start < chars.length) out.push(chars.slice(start).join(''));
  return out.filter(function (x) { return x.trim(); });
}
// 从 meta 收集需要翻译的短文本，保留位置以便回填。
//   · 移除 director / actors —— 这两类译文在 buildEntity 里从未被读取（演员栏/导演栏
//     按历史设计保留原名），送去翻译只是白上传+耗额度，故不再收集。
//   · 移除 studio / series —— 片商与系列保留原名，不再翻译（减少上传与耗时）。
//   · 新增 summary（简介正文）—— 先压成单行，避免内嵌换行破坏 index 的「N| 逐行锚定」
//     （一条多行文本会被当成多条、导致译文错位/丢失）。
//   · categories 合并为一行（• 分隔）—— 减少每部片条目数，让一个 chunk 能装多部片，
//     翻译请求数下降（翻译后按分隔符拆回原数组）。
// 已标记翻译(_translated=1) 但分类标签仍含日文假名的存量脏缓存：
//   早期拆分数量不符时回退保留原文标签却仍被标记已翻译 → 补翻/刮削都不会再处理。
//   检测到后重新纳入翻译（只重翻分类行，不重复送中文标题/简介）。
function hasUntranslatedCats(meta) {
  if (!meta || !Array.isArray(meta.categories)) return false;
  return meta.categories.some(function (g) {
    return KANA_RE.test(String(g == null ? '' : g));
  });
}
function collectTranslatable(meta) {
  const out = [];
  const add = function (key, idx, val) {
    const s = String(val == null ? '' : val).trim();
    if (s) out.push({ key: key, idx: idx, text: s });
  };
  // 存量脏缓存（已翻译但分类残留日文）只补翻分类行，title/summary 已是中文不再送翻。
  const onlyCats = !!meta._translated && hasUntranslatedCats(meta);
  if (!onlyCats) {
    add('title', -1, meta.title);
    add('summary', -1, flattenSummary(meta.summary));
  }
  // 分类标签合并成一行（• 分隔）翻译：每部片待译条目从 ~10 条降到 3 条，
  //   一个 chunk 可装多部片，减少翻译请求数（避免 10 部各发 1 个请求超过并发上限被拆波）。
  const cats = (meta.categories || []).map(function (g) {
    return String(g == null ? '' : g).trim();
  }).filter(Boolean);
  if (cats.length) out.push({ key: 'categories', idx: -1, text: cats.join('•'), parts: cats.length });
  return out;
}
// 把合并翻译后的分类行拆回数组：按分隔符拆分，优先返回数量与原文一致的结果
//   （模型偶发把 • 改写成顿号/逗号时宽容再试一次）；数量都不符时返回首次拆分结果
//   （绝不能返回 null 回退原文：模型会把含内部分隔符的标签拆成两项，
//    如「パンスト・タイツ」→「连裤袜•紧身裤」，回退原文会导致分类永久残留日文）。
function splitCategoryLine(s, expected) {
  const seps = [/\s*[•・·･●▪]\s*/, /\s*[、，,]\s*/];
  let loose = null;
  for (let i = 0; i < seps.length; i++) {
    const parts = String(s == null ? '' : s).split(seps[i])
      .map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) continue;
    if (parts.length === expected) return parts;
    if (!loose) loose = parts;
  }
  return loose;
}
// 分类标签残留日文兜底：模型偶发把片假名专有名词（ギリモザ/デジモ）或同义标签（寝取られ）原样保留，
//   导致 hasUntranslatedCats 反复命中、状态页一直显示待翻译。提示词已要求全部译成中文，
//   这里再按词表兜底（整项精确匹配优先，其次按词长子串替换），仍覆盖不到的保留原文。
// 日文假名（含片假名，排除 U+30FB「・」中点：中文标签「和服・浴衣」里的中点是合法中文符号，
//   旧正则把中点当假名，导致这类标签永远被判脏缓存、反复补翻不消失）
const KANA_RE = /[\u3040-\u309F\u30A0-\u30FA\u30FC-\u30FF]/;
const KANA_LABEL_MAP = {
  '寝取り・寝取られ・NTR': '寝取/被戴绿帽/NTR',
  '寝取られ': '被戴绿帽',
  '寝取り': '寝取',
  'ギリモザ': '轻度马赛克',
  'デジモ': '数码马赛克',
  'スレンダー': '苗条',
  'お姉さん': '姐姐',
  '高身長グラマラス': '高挑丰满',
  'ローション・オイル': '润滑液/精油',
  'ハイビジョン': '高清',
  'フルハイビジョン': '全高清',
  '飲み会・合コン': '酒会/联谊',
  'パンスト・タイツ': '连裤袜/紧身裤',
  'メイド': '女仆',
  'コスプレ': '角色扮演'
};
const KANA_LABEL_KEYS = Object.keys(KANA_LABEL_MAP).sort(function (a, b) { return b.length - a.length; });
function fixKanaLabel(label) {
  let s = String(label == null ? '' : label).trim();
  if (!KANA_RE.test(s)) return s;
  if (KANA_LABEL_MAP[s]) return KANA_LABEL_MAP[s];
  for (let i = 0; i < KANA_LABEL_KEYS.length; i++) {
    const k = KANA_LABEL_KEYS[i];
    if (s.indexOf(k) >= 0) s = s.split(k).join(KANA_LABEL_MAP[k]);
  }
  return s;
}
// 标题/简介/长段译文是否合格（分级校验，v4.9.20）：
//   · 空译文 → 失败；
//   · 不含假名 → 通过（中文/英文等）；
//   · 含假名时不再一票否决：人名/专有名词（つむぎ、あやみ旬果、晶エリー、长音符ー 等）
//     模型常保留原文假名，若整句已中文为主仍应视为翻译成功（v4.9.14 的「含假名即失败」会让
//     这类条目补翻永远失败、状态页一直待翻译）。
//   · 仅当译文明显未翻/半截日文时判失败：与原文相同、假名串不在原文中（模型自写的日文助词/词尾）、
//     中文字符过少、单个假名串过长（>6）、假名占比过高（>25%）。
const KANA_RUN_RE = /[\u3040-\u309F\u30A0-\u30FA\u30FC-\u30FF]+/g;
function translatedTextOk(orig, out) {
  const o = String(orig == null ? '' : orig).trim();
  const t = String(out == null ? '' : out).trim();
  if (!t) return false;
  if (!KANA_RE.test(t)) return true; // 分类不经此函数（分类另走 fixKanaLabel 兜底）
  if (o && t === o) return false; // 原样返回原文
  const runs = t.match(KANA_RUN_RE) || [];
  let kana = 0, maxRun = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    // 残留假名必须来自原文：模型自行写出的日文助词/词尾（です/ます 等）判失败
    if (o.indexOf(r) < 0) return false;
    kana += r.length;
    if (r.length > maxRun) maxRun = r.length;
  }
  let cjk = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c >= 0x4E00 && c <= 0x9FFF) cjk++;
  }
  if (cjk < 4) return false; // 中文过少：原样/半截日文（如「タ标题」「说明文です」）
  if (maxRun > 6) return false; // 单个日文假名串过长，属于句子而非专有名词
  const total = t.replace(/\s/g, '').length;
  if (total && kana / total > 0.25) return false; // 假名占比过高 = 半截日文
  return true;
}
// 译文直接固化到 meta 主字段（缓存只保留译文，不再另存原文+译文两份）。
//   - 写回后删除 _i18n，并标记 _translated=1，避免缓存命中时被重复翻译。
//   - 未返回/为空的项保留原值（原文），不丢数据。
//   - 演员/导演名从不翻译，主字段本就是原名，不受影响。
function applyTranslated(meta, list, outs) {
  list.forEach(function (x, i) {
    const t = String(outs[i] == null ? '' : outs[i]).trim() || x.text;
    if (x.key === 'categories') {
      if (!Array.isArray(meta.categories)) meta.categories = [];
      const expected = x.parts || meta.categories.length;
      const parts = splitCategoryLine(t, expected);
      if (parts && parts.length === expected) {
        // 数量一致：逐个替换原非空项（保序、保留数组空项结构）。
        let pi = 0;
        for (let j = 0; j < meta.categories.length; j++) {
          const orig = String(meta.categories[j] == null ? '' : meta.categories[j]).trim();
          if (orig) meta.categories[j] = fixKanaLabel(parts[pi++]);
        }
      } else if (parts && parts.length && t !== x.text) {
        // 数量不符（模型拆分/合并了标签）：直接用译文项替换整个数组。
        //   回退原文会让该片显示未翻译，且随后 _translated=1 使补翻也不会再处理。
        meta.categories = parts.map(fixKanaLabel);
      }
    } else if (x.key === 'actors') {
      // 兼容旧调用（现已不收集 actors）：演员名保持原名，不写入译文。
    } else {
      meta[x.key] = t; // title / summary
    }
  });
  if (meta._i18n) delete meta._i18n;
  if (meta._transFailAt) delete meta._transFailAt; // 翻译成功：清掉失败冷却标记
  meta._translated = 1;
}
// 翻译失败冷却判定：失败后 TRANS_FAIL_COOLDOWN_MS 内不再重试（由 translateMetas 过滤）。
function transFailCooling(m, now) {
  return !!(m && m._transFailAt && (now - m._transFailAt) < TRANS_FAIL_COOLDOWN_MS);
}
// 待翻译判定（状态页统计 / 一键补翻候选 / 刮削翻译过滤三处共用）：
//   未翻译(!_translated) 或有脏缓存（已标已翻译但分类仍残留假名）且有可译内容。
//   三处走同一函数，避免判定不一致导致状态页数量与补翻实际数量对不上。
function needsTranslate(m) {
  return !!(m && (!m._translated || hasUntranslatedCats(m)) && collectTranslatable(m).length);
}
// 批量翻译 metas（含缓存命中与本次新刮的），按批次切块、TRANS_CONCURRENCY 并发。
function translateMetas(metas, cb, timeoutMs, opts) {
  if (!translateEnabled() || _deeplDisabled) return cb();
  opts = opts || {};
  // 批次/并发可由调用方覆盖：补翻用大批次(RETRANS_BATCH)+高并发(RETRANS_CONCURRENCY)一次补完；
  //   刮削不传，仍用 INDEX_BATCH / TRANS_CONCURRENCY 保客户端接收窗口。
  const batchSize = opts.batchSize || (activeTranslateBackend() === 'deepl' ? DEEPL_BATCH : INDEX_BATCH);
  const concurrency = opts.concurrency || TRANS_CONCURRENCY;
  const maxChars = opts.maxChars || 0; // 仅补翻传入：单请求文本字符上限（0=不限制，刮削保持纯条数分批）
  const longRetry = opts.longRetry || 0; // 长段（拆段）失败重试次数：仅补翻传入，刮削为 0 保客户端窗口
  const now = Date.now();
  const ignoreFailCooldown = !!opts.ignoreFailCooldown; // 手动补翻无视冷却，随时可重试
  const codes = Object.keys(metas).filter(function (c) {
    const m = metas[c];
    // 跳过已固化译文的条目（_translated）。旧缓存虽带 _i18n 但主字段仍是
    //   原文，需重新翻译一次把译文固化到主字段并删除 _i18n（顺带补上 summary 译文）。
    //   例外：已标记已翻译但分类仍残留日文（历史拆分回退）的脏缓存要重新纳入，只重翻分类行。
    if (!needsTranslate(m)) return false;
    // 失败冷却期内跳过：避免某条目稳定 504 时，每次 match/batch 重试都再等超时。
    if (!ignoreFailCooldown && transFailCooling(m, now)) return false;
    return true;
  });
  if (!codes.length) return cb();
  const entries = [];
  codes.forEach(function (code) {
    const list = collectTranslatable(metas[code]);
    if (list.length) entries.push({ code: code, list: list });
  });
  if (!entries.length) return cb();
  // 展开为翻译行任务：长文本（简介/长标题）拆段成多条短行，分别打包送入不同请求，
  //   避免整段长简介一次送翻产生长输出 → B站网关 504；分类行不拆（需保持 • 结构整体拆回）。
  const normalTasks = [], longTasks = [];
  entries.forEach(function (e) {
    const meta = metas[e.code];
    e.ok = true;
    e.list.forEach(function (x) {
      const segs = (x.key === 'categories') ? [x.text] : splitLongText(x.text);
      x._segs = segs.length ? segs : [x.text];
      x._outs = new Array(x._segs.length);
      // 长简介分段增量：上次已成功的段（meta._segT）直接复用，本次只送缺失段。
      //   旧版会把「原样返回的日文段」也存进 _segT，导致后续每次都被当成已翻、无请求可发却又判失败，
      //   永远卡死；这里复用前逐段校验，不合格的当缺失段重新送翻。
      if (x.key === 'summary' && x._segs.length > 1 && meta &&
          Array.isArray(meta._segT) && meta._segT.length === x._segs.length) {
        for (let i = 0; i < x._segs.length; i++) {
          if (translatedTextOk(x._segs[i], meta._segT[i])) x._outs[i] = String(meta._segT[i]).trim();
        }
      }
      x._segs.forEach(function (seg, si) {
        if (x._outs[si] != null) return;
        const tk = { e: e, x: x, si: si, text: seg, long: x._segs.length > 1 };
        (tk.long ? longTasks : normalTasks).push(tk);
      });
    });
  });
  const chunks = [];
  const pack = function (list, size, chars) {
    let cur = [], curN = 0, curChars = 0;
    list.forEach(function (tk) {
      const len = String(tk.text).length + 3; // 含 "N| " 前缀开销
      const overN = cur.length && (curN + 1 > size);
      const overC = cur.length && chars && (curChars + len > chars);
      if (overN || overC) { chunks.push(cur); cur = []; curN = 0; curChars = 0; }
      cur.push(tk); curN += 1; curChars += len;
    });
    if (cur.length) chunks.push(cur);
  };
  pack(normalTasks, batchSize, maxChars);
  // 拆段任务单独打包：每请求仅 1 段（实测多段合并会让单次生成时间翻倍、贴近网关 30s 上限）。
  pack(longTasks, Math.min(batchSize, TRANS_LONG_BATCH), maxChars);
  let left = chunks.length, finished = false, next = 0;
  const done = function () { if (!finished) { finished = true; cb(); } };
  // 全部 chunk 返回后统一回填（同一部片的字段/分段可能分布在多个请求里）：
  //   · 全部条目每段都有非空译文 → applyTranslated 固化译文并写缓存；
  //   · 任一段失败/漏译（空译文，或长段译文与原文完全相同仍含假名）→ 整部按失败处理：
  //     保留原文、写失败冷却时间戳，不置 _translated，避免把半截日文固化进缓存；
  //   · 失败时长简介已成功的段写入 meta._segT（分段增量），下次补翻只补缺失段。
  const flushEntries = function () {
    const failAt = Date.now();
    let nFail = 0;
    // 单条译文校验：空译文、原文含假名却原样返回、分类拆分后仍残留假名（fixKanaLabel 兜底后），
    //   一律判失败——避免 200 但实际没翻的内容写进缓存并标 _translated=1。
    const validOut = function (meta, x, t) {
      const orig = String(x.text == null ? '' : x.text).trim();
      const tr = String(t == null ? '' : t).trim();
      if (!tr) return false;
      if (x.key === 'categories') {
        const expected = x.parts || (Array.isArray(meta.categories) ? meta.categories.length : 0);
        const parts = splitCategoryLine(tr, expected);
        if (!parts || !parts.length) return false;
        // 分类：拆分后逐项过 fixKanaLabel 兜底，仍残留假名（模型原样保留且词表未覆盖）才判失败。
        if (parts.some(function (p) { return KANA_RE.test(fixKanaLabel(p)); })) return false;
        return true;
      }
      return translatedTextOk(orig, tr);
    };
    entries.forEach(function (e) {
      const meta = metas[e.code];
      if (!meta) return;
      let ok = e.ok !== false;
      const outs = [];
      let segsDone = null;
      e.list.forEach(function (x) {
        const segs = x._segs || [x.text];
        const got = x._outs || [];
        if (x.key === 'summary' && segs.length > 1) {
          segsDone = [];
          for (let i = 0; i < segs.length; i++) {
            // 只把「合格译文」记为已成功段：原样返回的日文/残留假名段不算，下次重翻
            const gv = got[i];
            segsDone.push(translatedTextOk(segs[i], gv) ? String(gv).trim() : '');
          }
        }
        let bad = false;
        if (x.key === 'categories') {
          const g0 = got[0];
          if (g0 == null || String(g0).trim() === '') bad = true;
        } else {
          for (let i = 0; i < segs.length; i++) {
            if (!translatedTextOk(segs[i], got[i])) { bad = true; break; }
          }
        }
        if (bad) { ok = false; return; }
        const joined = segs.length > 1 ? got.join('') : got[0];
        if (!validOut(meta, x, joined)) { ok = false; return; }
        outs.push(joined);
      });
      let applied = false;
      if (ok && outs.length === e.list.length) {
        // 回填前快照，applyTranslated 后复核 needsTranslate；仍为 true 就回滚，不落脏缓存。
        const snap = {
          title: meta.title,
          summary: meta.summary,
          categories: Array.isArray(meta.categories) ? meta.categories.slice() : meta.categories,
          translated: Object.prototype.hasOwnProperty.call(meta, '_translated') ? meta._translated : undefined,
          failAt: Object.prototype.hasOwnProperty.call(meta, '_transFailAt') ? meta._transFailAt : undefined
        };
        applyTranslated(meta, e.list, outs);
        if (!needsTranslate(meta)) {
          applied = true;
        } else {
          log('translate verify failed for ' + e.code + ' (rollback to original)');
          meta.title = snap.title;
          meta.summary = snap.summary;
          meta.categories = snap.categories;
          if (snap.translated === undefined) delete meta._translated; else meta._translated = snap.translated;
          if (snap.failAt === undefined) delete meta._transFailAt; else meta._transFailAt = snap.failAt;
        }
      }
      if (applied) {
        if (meta._segT) delete meta._segT; // 整部完成：清掉分段增量缓存
        movieSet(e.code, meta); // 译文随分片缓存，下次刮削零请求
      } else {
        nFail++;
        // 已成功的长简介段写回分片，下次只补缺失段，不重复送已翻片段
        if (segsDone && segsDone.some(function (v) { return v; })) meta._segT = segsDone;
        meta._transFailAt = failAt;
        movieSet(e.code, meta);
      }
    });
    if (nFail) log('translate skip for ' + nFail + ' movies (keep original, cooldown ' +
        Math.round(TRANS_FAIL_COOLDOWN_MS / 60000) + 'min)');
  };
  if (!chunks.length) {
    try { flushEntries(); } catch (err) { log('translate apply error ' + err); }
    return done();
  }
  const run = function () {
    if (next >= chunks.length) return;
    const chunk = chunks[next++];
    const texts = chunk.map(function (tk) { return tk.text; });
    const isLong = !!(chunk[0] && chunk[0].long);
    const attempt = function (tries) {
      translateTexts(texts, function (outs) {
        if (!outs && isLong && tries < longRetry) {
          // 长段 504 多为 B站网关随机波动：同一段稍后重试（仅补翻开启，刮削重试会拖过客户端窗口）
          return later(function () { attempt(tries + 1); }, 300);
        }
        try {
          if (outs) {
            chunk.forEach(function (tk, i) {
              const v = outs[i];
              if (v == null || String(v).trim() === '') { tk.e.ok = false; return; }
              tk.x._outs[tk.si] = String(v).trim();
            });
          } else {
            chunk.forEach(function (tk) { tk.e.ok = false; });
          }
        } catch (err) { log('translate apply error ' + err); chunk.forEach(function (tk) { tk.e.ok = false; }); }
        if (--left <= 0) {
          try { flushEntries(); } catch (err) { log('translate apply error ' + err); }
          return done();
        }
        run();
      }, timeoutMs);
    };
    attempt(0);
  };
  const n = Math.min(concurrency, chunks.length);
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
// 返回按优先级排序的可用后端数组；全部冷却中时只返回「最早可重试」的一个做低频探测。
//   旧版全挂时把冷却后端全return「逐个都试」，等于绕过冷却、两套逻辑相互抵消；
//   现只试最早到期的一个，既保留恢复兜底，又让 10min 冷却真正生效。
function availableBackends() {
  const st = backendState(), now = Date.now();
  const ok = [], cooling = [];
  MT_SERVERS.forEach(function (cfg) {
    if (backendAvailable(cfg, st, now)) ok.push(cfg);
    else cooling.push({ cfg: cfg, until: (st[cfg.server] || {}).failUntil || 0 });
  });
  if (ok.length) return ok;
  cooling.sort(function (a, b) { return a.until - b.until; });
  return cooling.length ? [cooling[0].cfg] : []; // 只探测最早到期的一个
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
function backendShortName(cfg) {
  const s = String((cfg && cfg.server) || '');
  if (/cloady/i.test(s)) return 'cloady';
  if (/render/i.test(s)) return 'render';
  return s.replace(/^https?:\/\//, '').split('.')[0].slice(0, 12);
}
function backendLabel() {
  const st = backendState(), now = Date.now();
  return MT_SERVERS.map(function (c) {
    return backendShortName(c) + (backendAvailable(c, st, now) ? ':OK' : ':COOLING');
  }).join(' | ');
}

// ============ 分片缓存层 ============
// 每个番号/演员一个独立 key，读写只碰当前这一条，杜绝「整体序列化上千部」。
function movieGet(code) {
  const rec = storeRead(CACHE_PREFIX + code);
  if (rec && rec.meta && (CACHE_UNLIMITED || Date.now() - (rec.ts || 0) < CACHE_TTL_MS)) return rec.meta;
  return null;
}
// 回图专用：只要有分片缓存就返回，不检查 TTL。
// 缓存本身已不限时（见 CACHE_UNLIMITED）；图片落盘在 SenPlayer 后一般不再回图，
// 万一 SenPlayer 清了自身图片缓存而分片仍在，仍应能回图（图片 URL 稳定、不过期也有效），否则图会变空。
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
  if (rec && rec.url && (CACHE_UNLIMITED || Date.now() - (rec.ts || 0) < CACHE_TTL_MS)) return rec.url;
  return null;
}
function actorSet(name, url) {
  storeWrite(ACTOR_PREFIX + name, { url: url, ts: Date.now() });
  const idx = storeRead(ACTOR_INDEX_KEY) || [];
  if (idx.indexOf(name) < 0) { idx.push(name); storeWrite(ACTOR_INDEX_KEY, idx); }
}
// ============ 演员名归一（自建别名表 actor-aliases.txt） ============
// 表格式：一行一个演员，第一个为规范名（JavDB 显示名），后面为别名（=分隔），# 开头为注释。
// 同名对应多个规范名（歧义）保持原名不归一；表里没有的演员保持原名。
function aliasGet(name) {
  const rec = storeRead(ALIAS_PREFIX + name);
  if (!rec || typeof rec.ts !== 'number') return undefined; // 未缓存
  const ttl = rec.name ? ALIAS_TTL_MS : ALIAS_NEG_TTL_MS;
  if (Date.now() - rec.ts >= ttl) return undefined; // 已过期
  return rec.name || null; // null = 负结果（查不到/歧义，保持原名）
}
function aliasSet(name, canonical) {
  storeWrite(ALIAS_PREFIX + name, { name: canonical || null, ts: Date.now() });
  const idx = storeRead(ALIAS_INDEX_KEY) || [];
  if (idx.indexOf(name) < 0) { idx.push(name); storeWrite(ALIAS_INDEX_KEY, idx); }
}
// 拉别名表文本（镜像挨个试），成功 cb(text)，失败 cb(null)。不阻断刮削。
function fetchAliasTable(cb) {
  if (typeof $httpClient === 'undefined' || typeof $httpClient.get !== 'function') return cb(null);
  let idx = 0, settled = false;
  const finish = function (text) { if (!settled) { settled = true; cb(text); } };
  later(function () { finish(null); }, ALIAS_TIMEOUT_MS * ALIAS_TABLE_URLS.length + 5000);
  const tryNext = function () {
    if (settled) return;
    if (idx >= ALIAS_TABLE_URLS.length) return finish(null);
    const url = ALIAS_TABLE_URLS[idx++] + '?t=' + Date.now();
    try {
      $httpClient.get({ url: url, headers: { 'Accept': 'text/plain' }, timeout: ALIAS_TIMEOUT_MS }, function (err, resp, data) {
        if (settled) return;
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        if (status === 200 && typeof data === 'string' && data.indexOf('=') >= 0) return finish(data);
        log('alias table fetch failed status=' + status + ' url#' + idx);
        tryNext();
      });
    } catch (e) { tryNext(); }
  };
  tryNext();
}
// 别名表并行预取：刮削开始时即发起拉表（与 MetaTube 刮削/翻译重叠），
//   避免翻译全部完成后才在响应链路末尾串行等 306KB 别名表下载。
//   _aliasPrefetch 仅存当前脚本执行期内存：预取中的回调排队等待，完成后复用同一份文本；
//   预取失败/未预取时 getAliasTable 回退为现拉（与原逻辑一致）。
let _aliasPrefetch = null; // { done:bool, text:string|null, cbs:fn[] }
function prefetchAliasTable() {
  if (!ALIAS_ENABLED || _aliasPrefetch) return;
  const state = storeRead(ALIAS_STATE_KEY) || {};
  if (state.failAt && Date.now() - state.failAt < ALIAS_FAIL_RETRY_MS) return; // 节流期内不预取
  const task = { done: false, text: null, cbs: [] };
  _aliasPrefetch = task;
  fetchAliasTable(function (text) {
    task.done = true;
    task.text = text;
    const cbs = task.cbs; task.cbs = [];
    cbs.forEach(function (fn) { try { fn(text); } catch (e) {} });
  });
}
function getAliasTable(cb) {
  const t = _aliasPrefetch;
  if (!t) return fetchAliasTable(cb);
  if (!t.done) { t.cbs.push(cb); return; }
  if (t.text) return cb(t.text);
  fetchAliasTable(cb); // 预取失败：现拉兜底
}
// 解析别名表文本 -> {名字: 规范名}；歧义名（对应多个规范名）记为 null。
function parseAliasTable(text) {
  const map = {};
  String(text || '').split(/\r?\n/).forEach(function (line) {
    const t = line.trim();
    if (!t || t.charAt(0) === '#') return;
    const parts = t.split('=').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) return;
    const canonical = parts[0];
    parts.forEach(function (name) {
      if (map[name] === undefined) map[name] = canonical;
      else if (map[name] !== canonical) map[name] = null; // 歧义
    });
  });
  return map;
}
// 解析一批演员原名 -> {原名: 规范名}（只含需要改名的）。cb(map)，任何失败都回调空映射。
function resolveActorAliases(names, cb) {
  const out = {};
  if (!ALIAS_ENABLED || !names || !names.length) return cb(out);
  const pending = [];
  let cachedCount = 0;
  names.forEach(function (name) {
    if (!name || out[name] !== undefined || pending.indexOf(name) >= 0) return;
    const cached = aliasGet(name);
    if (cached === undefined) pending.push(name);
    else { cachedCount++; if (cached && cached !== name) { out[name] = cached; log('alias ' + name + ' -> ' + cached); } }
  });
  if (!pending.length) {
    log('alias cached=' + cachedCount + ' renamed=' + Object.keys(out).length + ' pending=0');
    return cb(out);
  }
  const state = storeRead(ALIAS_STATE_KEY) || {};
  const now = Date.now();
  const throttled = state.failAt && now - state.failAt < ALIAS_FAIL_RETRY_MS;
  if (throttled) {
    log('alias skip fetch (throttled) cached=' + cachedCount + ' pending=' + pending.length);
    return cb(out);
  }
  getAliasTable(function (text) {
    if (!text) {
      storeWrite(ALIAS_STATE_KEY, { okAt: state.okAt || 0, failAt: Date.now() });
      log('alias table unavailable, keep original names cached=' + cachedCount + ' pending=' + pending.length);
      return cb(out);
    }
    storeWrite(ALIAS_STATE_KEY, { okAt: Date.now(), failAt: 0 });
    try {
      const map = parseAliasTable(text);
      let resolved = 0;
      pending.forEach(function (n) {
        const canonical = map[n];
        if (!canonical) { aliasSet(n, null); log('alias miss ' + n); return; } // 查不到/歧义：负缓存
        aliasSet(n, canonical);
        if (canonical !== n) { out[n] = canonical; resolved++; log('alias ' + n + ' -> ' + canonical); }
      });
      log('alias resolved=' + resolved + '/' + pending.length + ' cached=' + cachedCount + ' renamed=' + Object.keys(out).length);
    } catch (e) {
      log('alias parse error ' + e + ' cached=' + cachedCount + ' pending=' + pending.length);
    }
    cb(out);
  });
}
// 给每部 meta 挂 _aliasMap（仅内存，不落盘）：覆盖新鲜刮削与缓存命中两条路径。
function attachAliasMaps(metas, cb) {
  if (!ALIAS_ENABLED) { log('alias disabled'); return cb(); }
  const names = [];
  Object.keys(metas || {}).forEach(function (code) {
    ((metas[code] && metas[code].actors) || []).forEach(function (a) {
      const n = String(a || '').replace(/♀/g, '').trim();
      if (n && names.indexOf(n) < 0) names.push(n);
    });
  });
  if (!names.length) { log('alias no actors'); return cb(); }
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
// 番号副本标记截断——文件名常见 "xxx(1)" / "xxx（1）" / "xxx_1" / "xxx_2"，
// 刮削前只取主体番号。必须在 normalizeCode 删除下划线之前处理，
// 否则 "KV-151_1" 会被黏成 "KV-1511"、"ABP-984(1)" 会因末尾非数字而匹配失败。
// 要点：① 先去文件扩展名，否则 "ADN-006(1).mp4" 的副本标记被扩展名挡在中间剥不到；
//       ② 副本括号内容必须纯数字（避免把 "[ADN-006]" 这类番号外壳当副本剥掉）；
//       ③ 下划线后缀只砍 1~2 位数字，避免误伤三位以上番号主体；
//       ④ 最后单独去掉包裹番号的外壳括号（如 [ADN-006] -> ADN-006）。
function stripCopySuffix(raw) {
  let s = String(raw == null ? '' : raw).trim();
  // ① 去文件扩展名（.mp4/.mkv/.avi/.m4v/.ts/.webm/.mov/.wmv/.flv/.rmvb ...）
  s = s.replace(/\.[A-Za-z][A-Za-z0-9]{0,4}\s*$/, '');
  for (let i = 0; i < 4; i++) {
    const t = s
      // ② 纯数字副本括号：(1) （1） [1] 【1】；内容必须纯数字
      .replace(/[\(（\[【]\s*\d{1,3}\s*[\)）\]】]\s*$/, '')
      // ③ 下划线数字后缀 _1 _2（1~2 位）
      .replace(/_\d{1,2}\s*$/, '')
      .trim();
    if (t === s) break;
    s = t;
  }
  // ④ 番号整体被方括号/圆括号包裹时去掉外壳（[ADN-006] / (ADN-006)）
  s = s.replace(/^[\(（\[【]\s*([A-Za-z][A-Za-z0-9\-_]{2,23})\s*[\)）\]】]$/, '$1');
  return s;
}
function normalizeCode(raw) {
  const s = stripCopySuffix(raw).toUpperCase().replace(/[\s_]+/g, '');
  let m = s.match(/^FC2-?(?:PPV-?)?(\d+)$/);
  if (m) return 'FC2-' + m[1].replace(/^0+(?=\d)/, '');
  m = s.match(/^(.*?)(\d+)$/);
  if (!m) return null;
  const letters = m[1].replace(/[^A-Z0-9]/g, '').replace(/^\d+/, '');
  if (letters.length < 2 || !/[A-Z]/.test(letters) || NOISE_LETTERS[letters]) return null;
  // 数字按字符串归一（去掉前导 0，不足 3 位补 0），不设位数上限、不走 parseInt，
  //   避免 GETCHU-4039073 这类 7 位番号被截断/丢精度。
  const digits = m[2].replace(/^0+(?=\d)/, '');
  return letters + '-' + (digits.length >= 3 ? digits : digits.padStart(3, '0'));
}
function extractCodeFromText(text) {
  if (!text) return null;
  const up = String(text).toUpperCase();
  // 数字位数不设上限：旧正则 \d{2,5} 会把 GETCHU-4039073 截成 GETCHU-40390 去搜导致 404。
  const re = /(FC2[-_ ]?(?:PPV[-_ ]?)?\d+|[A-Z0-9]{2,}[-_ ]\d+|[A-Z]{2,}\d+)/g;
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
  // 把单个「含 id/query/path 的条目」转成 codeItem。新版 SenPlayer 把番号挂在
  // item.members[] 上（type=tv, episode=N），老版直接挂在 item 上，两种都兼容。
  const addItem = function (it) {
    if (!it || !it.id) return;
    const found = extractCodeForItem(it);
    if (!found) return;
    out.push({
      id: it.id, code: found.code, raw: found.raw,
      language: it.language || 'zh-CN',
      type: it.type || 'movie',
      query: it.query || '', path: it.path || ''
    });
  };
  items.forEach(function (item) {
    if (!item) return;
    // 新版 match/batch 用 items[].members[] 嵌套，member.id 对应 results[].id。
    // 必须逐 member 识别，否则 item.id 不存在 -> 全部跳过 -> 根本不进源搜索。
    if (Array.isArray(item.members) && item.members.length) {
      item.members.forEach(addItem);
      return;
    }
    addItem(item);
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
// 某状态是否代表「后端故障」（需要冷却切换）。404=番号没收录、429=限流，都不算故障。
//   429 若误判为故障会冷却后端 10min——批处理并发偶尔撞限流就把整个后端打入冷宫，故排除。
function isBackendFailure(status) {
  return status === 0 || status === 401 || status === 403 || status === 503 || (status >= 500);
}
// 带故障切换的请求：可用后端挨个试；真故障才冷却切换，429 只换后端不冷却。
function doRequest(path, cb, extraTimeout) {
  const list = availableBackends();
  let idx = 0, lastStatus = 0, lastObj = null;
  const tryNext = function () {
    if (idx >= list.length) return cb(lastStatus, lastObj); // 全部后端试完，交上层决定兜底
    const cfg = list[idx++];
    httpJSON(cfg, path, function (status, obj) {
      if (status === 429) {
        // 限流不是故障：不冷却本后端，换下一个后端分散请求；都 429 则把 429 交上层走兜底。
        log('backend 429 rate-limited (no cooldown) -> try next (' + idx + '/' + list.length + ')');
        lastStatus = 429; lastObj = obj;
        return tryNext();
      }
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
// JSON GET（演员头像用）：纳入全局节流（与影片请求共享 _lastReqAt 游标），
//   避免一部片十几个演员头像瞬间并发全砸同一后端触发 429；头像优先级低，排在节流队列后段即可。
function getActorJSON(path, cb) {
  const fire = function () { doRequest(path, cb, 3000); };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  const slot = Math.max(now, _lastReqAt) + gap;
  _lastReqAt = slot;
  later(fire, slot - now);
}

// ---------- 图片防盗链/竖版海报修正 ----------
// javbus.com 图片有防盗链：请求不带 Referer 时 /pics/cover/*、/pics/sample/* 均 403；
// 带同源 Referer(https://www.javbus.com/) + 浏览器 UA 即可正常 200（与主流抓取器代理方案一致）。
// 不再置空丢弃，改为在回图(handleImage)时按域名补 Referer 取回字节。
function isJavbusImage(url) {
  return !!url && /javbus\.com/i.test(String(url));
}
// 回图请求头：javbus 防盗链图补同源 Referer + UA；其他源保持原样（空 headers）。
function imageHeaders(url) {
  if (!isJavbusImage(url)) return {};
  return {
    'Referer': 'https://www.javbus.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  };
}
// ---------- JavDB APP CDN 无水印封面（参考 laosiji-new.js） ----------
// JavDB 网页版 /covers/ /thumbs/ 图带水印；APP 用独立 CDN，返回「首字节 XOR」加密的图片，
// 解密后是无水印大图。已实测：https://tp.spfcas.com/rhe951l4q/covers/yn/YnY86.jpg
// 返回字节首字节 0x29，其余每字节 ^0x29 得 ffd8ffe0...(完整 JPEG)。失败一律降级原 URL。
const JDB_APP_CDN_HOST = 'tp.spfcas.com';
const JDB_APP_CDN_PREFIX = '/rhe951l4q';
// 把 JavDB 图片 URL 转成 APP CDN 无水印封面 URL；不是 JavDB 合法路径返回 ''。
// 输入域名：c0.jdbstatic.com / tp.spfcas.com（以及任意 *.jdbstatic.com）。
// 输入路径：/{covers|small_covers|thumbs}/<name>/<file>.jpg（可带 /rhe951l4q 前缀）。
// 输出：https://tp.spfcas.com/rhe951l4q/{covers|small_covers}/<name>/<file>.jpg
// 映射：covers->covers，thumbs/small_covers->small_covers（与 laosiji appUrlFrom 一致）。
function javdbAppCoverUrl(url) {
  const s = String(url || '');
  let host = '', path = '';
  const hm = s.match(/^https?:\/\/([^/]+)(\/[^?#]*)?/i);
  if (!hm) return '';
  host = hm[1].toLowerCase();
  path = hm[2] || '';
  if (host !== JDB_APP_CDN_HOST && host !== 'c0.jdbstatic.com' && !/\.jdbstatic\.com$/.test(host)) return '';
  const pm = path.match(/^\/(?:rhe951l4q\/)?(covers|small_covers|thumbs)\/([^/]+)\/([^/]+)\.jpg$/i);
  if (!pm) return '';
  const kind = pm[1].toLowerCase() === 'covers' ? 'covers' : 'small_covers';
  let name, file;
  try { name = decodeURIComponent(pm[2]).toLowerCase(); file = decodeURIComponent(pm[3]); } catch (e) { return ''; }
  if (!/^[a-z0-9_-]+$/i.test(name) || !/^[a-z0-9._~-]+$/i.test(file)) return '';
  return 'https://' + JDB_APP_CDN_HOST + JDB_APP_CDN_PREFIX + '/' + kind + '/' + encodeURIComponent(name) + '/' + encodeURIComponent(file) + '.jpg';
}
// 图片 magic：jpeg ffd8ff / png 89504e47 / webp RIFF....WEBP
function _jdbImgMime(b) {
  if (!b || b.length < 4) return '';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return '';
}
// 把 LOON 拿到的字节数据统一成 Uint8Array（兼容 Uint8Array / ArrayBuffer / 类数组字符串）。
function _jdbBytes(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer && ArrayBuffer.isView && ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data.length === 'number') {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = (typeof data[i] === 'number' ? data[i] : (data.charCodeAt ? data.charCodeAt(i) : 0)) & 0xff;
    return out;
  }
  return null;
}
// APP CDN 首字节 XOR 解密：若本身已是图片直接返回；否则 key=首字节，其余每字节 ^key。
// 解密后必须是合法图片，否则返回 null（触发降级）。
function decodeJavdbAppCover(data) {
  const bytes = _jdbBytes(data);
  if (!bytes || bytes.length < 4) return null;
  if (_jdbImgMime(bytes)) return bytes;
  const key = bytes[0];
  const out = new Uint8Array(bytes.length - 1);
  for (let i = 1; i < bytes.length; i++) out[i - 1] = (bytes[i] ^ key) & 0xff;
  return _jdbImgMime(out) ? out : null;
}
// DMM 的 *pl.jpg 是横版封面，*ps.jpg 才是竖版海报。
// FANZA 详情接口常把 thumb_url 也给成 pl.jpg（搜索结果里却是 ps.jpg），导致海报位显示横图。
function dmmPortrait(url) {
  const s = String(url || '');
  if (/pics\.dmm\.co\.jp/i.test(s) && /pl\.jpg/i.test(s)) return s.replace(/pl\.jpg/i, 'ps.jpg');
  return s;
}

// ---------- 演员名清洗 ----------
// 把单个原始 actors 串拆成干净艺名数组：去 ♀、去括号备注、丢弃广告 JS/URL 垃圾。
// 关键：MGS 单人格式是「名字 [备注] N歳/N代 身份」，年龄之后全是描述、一律截断丢弃
//（AV女優/大学生/OL 等身份词无穷举，靠年龄锚点最稳）；多人串不带年龄时按空格逐个拆。
function cleanActorNames(raw) {
  let s = String(raw == null ? '' : raw).replace(/[♀♂]/g, '');
  s = s.replace(/[\t\r\n\u3000]+/g, ' ').trim(); // 前导 tab/全角空格归一
  if (!s || ACTOR_JUNK_RE.test(s)) return [];
  s = s.replace(/[（(][^）)]*[）)]/g, ' ').replace(/[\s]+/g, ' ').trim(); // 河北彩花（河北彩伽）-> 河北彩花
  if (!s) return [];
  const out = [];
  const addName = function (t) {
    t = String(t || '').trim();
    if (!t || ACTOR_ATTR_RE.test(t) || /[0-9０-９]/.test(t) || t.length < 2 || t.length > 10) return;
    if (out.indexOf(t) < 0) out.push(t);
  };
  const toks = s.split(' ');
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (!tok) continue;
    const embedded = tok.match(/^(.*?)[0-9０-９]{1,3}\s*[歳代才]/);
    if (embedded) { addName(embedded[1]); break; }        // 名字+年龄粘连：取年龄前，之后全丢弃
    if (/^[0-9０-９]{1,3}\s*[歳代才]/.test(tok)) break;   // 纯年龄 token：名字在前面，之后全丢弃
    addName(tok);
  }
  return out;
}
// 清洗整个演员数组（拆多人 + 去重 + 保序）
function cleanActors(arr) {
  const out = [];
  (arr || []).forEach(function (raw) {
    cleanActorNames(raw).forEach(function (n) { if (out.indexOf(n) < 0) out.push(n); });
  });
  return out;
}
// 老缓存兼容：清洗 meta.actors，并把 actorImages 的脏名 key 迁到干净名，头像不丢。
function cleanMetaActors(meta) {
  if (!meta || !meta.actors) return;
  const before = meta.actors.slice();
  meta.actors = cleanActors(before);
  const imgs = meta.actorImages;
  if (!imgs || !Object.keys(imgs).length) return;
  before.forEach(function (raw) {
    const cleaned = cleanActorNames(raw);
    if (!cleaned.length) return;
    const url = imgs[raw];
    if (!url) return;
    cleaned.forEach(function (n) { if (!imgs[n]) imgs[n] = url; });
    if (cleaned.indexOf(raw) < 0) delete imgs[raw];
  });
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
    actors: cleanActors(m.actors),           // 从源头清洗脏演员名
    categories: pick(m.genres),
    studio: String(m.maker || '').trim(),
    series: String(m.series || '').trim(),
    director: String(m.director || '').trim(),
    cover: cover,
    posterThumb: thumb,                  // 竖图优先（DMM ps 图）
    previews: pick(m.preview_images),  // javbus 预览图带 Referer 回图，不再过滤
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
    // MetaTube 全部源都无结果时，改搜 JavDB 兜底（匿名网页抓取，请求量极小）。
    if (idx >= terms.length) {
      log('metatube all sources empty ' + code + ' -> javdb fallback');
      return fetchJavDBFallback(code, (terms[0] || code), function (meta) {
        if (meta) movieSet(code, meta); // 按番号缓存，JavDB 兜底结果同样复用
        cb(meta, meta ? 'javdb' : 'notfound');
      });
    }
    const term = terms[idx];
    let q = '/v1/movies/search?q=' + encodeURIComponent(term) + '&fallback=' + (MT_FALLBACK ? 'true' : 'false');
    if (MT_PROVIDER) q += '&provider=' + encodeURIComponent(MT_PROVIDER);
    getJSON(q, function (status, obj) {
      if (status !== 200 || !obj) {
        // 429/503 不再直接放弃整个番号——批处理并发时容易撞后端限流，
        // 直接 cb(null,'failed') 会让 KV-151/XV-463 这类依赖兜底的番号被丢弃。
        // 改为继续下一个查询词，最终走 JavDB 兜底。
        log('metatube search status=' + status + ' term=' + term + ' ' + code + ' -> next term/javdb');
        return doSearch(idx + 1);
      }
      let list = Array.isArray(obj.data) ? obj.data : (obj.data && Array.isArray(obj.data.results) ? obj.data.results : []);
      if (!list.length) {
        log('metatube search empty ' + code + ' term=' + term);
        return doSearch(idx + 1);
      }
      // fallback=true 会把数据库中「模糊命中」的其他番号也带回来
      //（实测查 BBI-174 会混入 ENDX-56x / NPS-4xx）。只保留番号精确匹配的项：
      // 既避免取错主源，也避免补预览图时从无关影片借图。
      // 没有精确项时不再保留模糊列表——否则查 KV-151 会错取 KVDD-151、
      // 查 XV-463 错取 PXVR-463，且不触发 JavDB 兜底。改为继续下一个查询词，
      // 所有词都无精确项时走 JavDB 兜底（见 doSearch 的 idx>=terms.length 分支）。
      const exact = list.filter(function (x) { return x && normalizeCode(x.number) === code; });
      if (exact.length) {
        if (exact.length < list.length) log('search filtered ' + code + ' exact=' + exact.length + '/' + list.length);
        list = exact;
      } else {
        log('search no exact number ' + code + ' -> skip ' + list.length + ' fuzzy result(s), next term/javdb');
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
        // FANZA 详情把 thumb_url 给成横版 pl.jpg，转成竖版 ps.jpg 才有海报缩略图。
        meta.posterThumb = dmmPortrait(meta.posterThumb);
        // javbus.com 图不再置空——回图层已自动补 Referer，原图可正常显示。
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
                  const usable = pickStrings(cm.preview_images);  // javbus 图可带 Referer 回图，不再排除
                  if (usable.length) {
                    meta.previews = usable;
                    log('preview filled from ' + c.provider + '/' + c.id + ' n=' + meta.previews.length + ' | ' + code);
                  }
                }
                if (!meta.cover && cm.cover_url) { meta.cover = cm.cover_url; log('cover filled from ' + c.provider + ' | ' + code); }
                if (!meta.posterThumb && (cm.thumb_url || cm.cover_url)) {
                  meta.posterThumb = dmmPortrait(cm.thumb_url || cm.cover_url);
                }
              }
              if (--left <= 0) finish();
            });
          });
        };
        // JavBus 预览图优先用 #sample-waterfall/a 的 href 大图，探测失效
        // （302 到 now_printing）才降级用 pics/sample 缩略图（自动刮削+手动匹配同走此逻辑）。
        const fixJavbusPreview = function (done) {
          const isJavbus = /^JavBus\//i.test(meta.slug || '') || /javbus\.com/i.test(meta.detailUrl || '');
          if (!isJavbus) return done();
          fetchJavbusSamples(meta.detailUrl || ('https://www.javbus.com/' + code), function (samples) {
            if (samples && samples.length) {
              log('javbus samples ' + code + ' n=' + samples.length);
              meta.previews = samples;
            } else {
              log('javbus samples empty ' + code + ' -> keep dmm previews');
            }
            done();
          });
        };
        // 详情补全后：先修 javbus 预览图 -> 缺图再跨源借 -> 取演员头像 -> 组装实体
        fixJavbusPreview(function () {
          fillPreviews(function () {
            fetchActorAvatars(meta.actors, function (imgs) {
              meta.actorImages = imgs;
              cb(meta, 'ok');
            });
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
function buildEntity(meta, item, forceCode, forceId) {
  const language = item.language || 'zh-CN';
  // id 可由调用方指定。手动匹配时传「用户查询番号」，保证 search 结果的
  // providerId 与 media/batch 的 entityKey/entities key 用同一个番号算，SenPlayer 才能
  // 按 id 在 entities 里找到实体（否则后端模糊返回别的番号会算出不同 id -> 保存失败）。
  // 多源时直接传 forceId（每个源独立伪 id），不再由番号 hash 推导。
  const fakeId = (typeof forceId === 'number' && isFinite(forceId))
    ? forceId
    : 900000000 + hashNum(forceCode || meta.code || '', 90000000);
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
  // 译文已在 translateMetas 固化到 meta 主字段，缓存只保留译文，不再读 _i18n。
  //   - 翻译开启且已翻译：主字段就是译文；翻译失败/open 关闭时主字段是原文或已固化译文。
  //   - 兼容存量旧缓存：若仍带 _i18n 且未固化，则优先取其中的译文（下次刮削会自动迁移）。
  const tr = (!meta._translated && translateEnabled() && meta._i18n && meta._i18n[DEEPL_TARGET]) || null;
  const tv = function (key, idx, fallback) {
    if (tr) {
      if (idx == null) return (tr[key] != null && tr[key] !== '') ? tr[key] : fallback;
      if (tr[key] && tr[key][idx]) return tr[key][idx];
    }
    return fallback; // 已固化时主字段本身即译文；未翻译时为原文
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
  // SenPlayer 简介弹窗会把 title 以 [title] 形式拼在 overview 前（实测确认，与 originalTitle 无关），
  // 故 overview 不再放番号+标题，否则番号标题会在弹窗里出现两遍。
  // 按需求去掉片商/系列——overview 只保留简介正文（简介：summary），不再写 片商：X；系列：X。
  const overviewParts = [];
  // 简介正文纳入翻译——优先用译文（tv('summary')），未翻译/关闭时回退原文。
  // 译文/原文都过同一份 flattenSummary（幂等），保证显示与送翻的文本一致、且始终单行。
  const summaryText = flattenSummary(tv('summary', null, meta.summary));
  if (summaryText) overviewParts.push(summaryText.indexOf('简介：') === 0 ? summaryText : '简介：' + summaryText);
  const now = Date.now();
  // 标题 = 番号 + 标题 + 分类（番号与标题空格分隔；分类 • 分隔）。
  let displayTitle = codeTitle;
  if (genreStr) displayTitle += ' ' + genreStr;
  let displayOverview = overviewParts.join('；'); // 全缺失时为空，弹窗只剩 SenPlayer 自拼的 [title]，不回填标题免重复
  // 标题/overview 里出现本片演员原名时替换为规范名（只替换本片演员，长名优先防部分重叠）。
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
    // originalTitle 用不带分类的「番号 标题」，与 title（含分类）区分开。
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
  // 演员头像按原名索引（meta.actorImages 的 key 是原名），显示名用 归一后的规范名；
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
  // 演职人员栏默认不显示导演（SHOW_DIRECTOR=false），只列演员。
  // 如需恢复导演，把 SHOW_DIRECTOR 改为 true 即可（导演名保留原名，不翻译）。
  const crew = (SHOW_DIRECTOR && meta.director)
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

// ============ 手动匹配：单番号重新刮削（修保存失败，列全部源） ============
// SenPlayer 手动匹配走两个独立端点，与自动刮削的 match/batch 不同：
//   1) GET  /api/scrape/v1/search?query=<名称>...   -> 搜索结果列表
//   2) POST /api/scrape/v1/media/batch  {items:[{id:<providerId>}]} -> 实体详情
// 只在 query 是「番号」时接管：search 用 MetaTube 结果替换；media/batch 用伪 id 映射
// 找回番号、生成实体。非番号关键词、未映射的 id 一律原样放行，不影响正常影片。
// 新版响应为 transportVersion 2：components 是 hash->内容 的字典、图片用 identity/sources。

// 严格番号识别：单 token、含数字、标准连字符番号(可多段)或短 字母+数字；
// 普通片名(含空格)与「片名-年份」放行（见文件末尾自测）。
function manualCodeFromQuery(query) {
  // 先截断 "xxx(1)" / "xxx_1" 副本后缀，再做 _ -> - 归一化，
  // 否则 "KV-151_1" 会变成 "KV-151-1" 被误判为多段番号。
  let s = stripCopySuffix(query).toUpperCase();
  if (!s) return null;
  let norm = s.replace(/[\s._]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (!norm || norm.length > 24) return null;
  if (!/\d/.test(norm)) return null;
  if (/^[A-Z]{3,12}-(?:19|20)\d{2}$/.test(norm)) return null; // Shinjuku-2009 之类
  const hasDash = norm.indexOf('-') >= 0;
  const compact = /^[A-Z]{2,8}\d+$/.test(norm);
  if (!hasDash && !compact) return null;
  const code = normalizeCode(norm);
  if (!code) return null;
  return { code: code, raw: norm };
}
// 取 meta：优先缓存，否则刮削并写缓存；统一清洗演员名 + 归一后回调。
// 严格番号校验——fetchMetaTube 的 fallback 模糊兜底可能返回别的番号
//（实测搜 ONED-314 返回 NHDTC-01401）。若刮到的番号与查询番号不一致，必须按未命中放行：
// 否则 search 结果的 providerId（用查询番号算）与 media/batch 的 entityKey（用返回番号算）
// 会用不同 id，SenPlayer 按 id 在 entities 里找不到实体 ->「匹配保存失败」。
function manualGetMeta(code, cb) {
  const hit = movieGet(code);
  const use = function (meta) {
    if (!meta) return cb(null);
    if (normalizeCode(meta.code) !== code) {
      log('manual meta mismatch ' + code + ' -> ' + meta.code + ' -> passthrough');
      return cb(null);
    }
    cleanMetaActors(meta);
    attachAliasMaps({ _m: meta }, function () { cb(meta); });
  };
  if (hit) return use(hit);
  fetchMetaTube(code, code, function (meta, status) {
    if (meta) movieSet(code, meta);
    use(meta);
  });
}
// 按番号拉 MetaTube 搜索到的「全部精确源」，不去详情、不设 provider 限制，供手动匹配列表选择。
// cb(sources) — sources: [{provider, sid, title, releaseDate, cover, thumb, home}]；番号无精确源时 cb([])。
// 抓 JavDB 并包装成 provider='JavDB' 候选源。手动匹配默认总是追加（不再仅在 MetaTube 无结果时兜底）。
function jdbSource(code, cb) {
  log('manual sources -> javdb ' + code);
  fetchJavDBFallback(code, code, function (meta) {
    if (!meta) return cb([]);
    movieSet(code, meta); // 缓存供 media/batch 直接复用，避免二次抓取
    cb([{
      provider: 'JavDB', sid: meta.slug || code, title: meta.title || code,
      releaseDate: meta.releaseDate || '', score: meta.rating,
      cover: meta.cover || '', thumb: meta.posterThumb || '', home: meta.detailUrl || ''
    }]);
  });
}
function manualSearchSources(code, cb) {
  const q = '/v1/movies/search?q=' + encodeURIComponent(code) + '&fallback=true';
  getJSON(q, function (status, obj) {
    let list = [];
    if (status === 200 && obj) {
      list = Array.isArray(obj.data) ? obj.data : (obj.data && Array.isArray(obj.data.results) ? obj.data.results : []);
    } else {
      log('manual sources search failed ' + code + ' status=' + status);
    }
    // 只留番号精确匹配的源（避免 fallback 混入别的番号，如搜 ONED-314 混进 NHDTC-01401）。
    list = list.filter(function (x) { return x && x.provider && x.id && normalizeCode(x.number) === code; });
    const seen = {}, sources = [];
    list.forEach(function (x) {
      const key = x.provider + '|' + x.id;
      if (seen[key]) return;
      seen[key] = 1;
      const cover = dmmPortrait(x.cover_url || '');
      const thumb = dmmPortrait(x.thumb_url || '');
      sources.push({
        provider: x.provider, sid: String(x.id), title: x.title || code,
        releaseDate: x.release_date || '', score: x.score,
        cover: cover, thumb: thumb, home: x.homepage || ''
      });
    });
    log('manual sources ' + code + ' -> ' + sources.length + ' exact metatube source(s)');
    // JavDB 作为兜底；改为默认总是追加（MetaTube 有/无结果都带上 JavDB）。抓取失败则保持 MetaTube 源不变。
    jdbSource(code, function (jdbSources) {
      const hasJdb = sources.some(function (s) { return s.provider === 'JavDB'; });
      const all = hasJdb ? sources : sources.concat(jdbSources);
      log('manual sources ' + code + ' -> ' + all.length + ' total source(s) (incl JavDB)');
      cb(all);
    });
  });
}
// 源专属伪 id = hash(番号|provider|源id)，冲突时顺延，保证每个源独立且可稳定找回。
function manualSourceId(code, provider, sid) {
  let id = 900000000 + hashNum(code + '|' + provider + '|' + sid, 90000000);
  let guard = 0;
  while (guard++ < 1000) {
    const occupied = storeRead(MANUAL_ID_KEY + id); // 已映射给别的源则顺延
    if (!occupied) break;
    if (occupied.code === code && occupied.provider === provider && occupied.sid === sid) break;
    id++;
  }
  return id;
}
// 按用户选中的源拉详情（绕过 fetchMetaTube 的「取首个源」），严格校验番号后回调 meta。
function manualGetMetaFromSource(code, provider, sid, cb) {
  // JavDB 兜底源优先复用搜索阶段缓存（movieGet(code)），无缓存再抓网页。
  let m = (provider === 'JavDB') ? movieGet(code) : movieGet(code + '|' + provider + '|' + sid);
  const use = function (meta) {
    if (!meta) return cb(null);
    if (normalizeCode(meta.code) !== code) { log('manual src meta mismatch ' + code + '/' + provider + ' -> ' + meta.code); return cb(null); }
    cleanMetaActors(meta);
    attachAliasMaps({ _m: meta }, function () { cb(meta); });
  };
  if (m) return use(m);
  if (provider === 'JavDB') {
    return fetchJavDBFallback(code, code, function (meta) {
      if (meta) movieSet(code, meta);
      use(meta);
    });
  }
  getJSON('/v1/movies/' + encodeURIComponent(provider) + '/' + encodeURIComponent(sid) + '?lazy=false', function (st, obj) {
    if (st !== 200 || !obj || !obj.data) { log('manual src detail fail ' + code + '/' + provider); return cb(null); }
    const meta = mapMovieInfo(obj.data, code);
    if (!meta.title || !meta.code) return cb(null);
    if (!meta.cover && obj.data.cover_url) meta.cover = dmmPortrait(obj.data.cover_url);
    if (!meta.posterThumb && obj.data.thumb_url) meta.posterThumb = dmmPortrait(obj.data.thumb_url);
    meta.posterThumb = dmmPortrait(meta.posterThumb);
    // javbus 图不再置空，回图层补 Referer 正常显示。
    // JavBus 优先用 href 大图，失效才降级 sample 缩略图。
    const finishManual = function () {
      movieSet(code + '|' + provider + '|' + sid, meta);
      use(meta);
    };
    if (/^JavBus$/i.test(provider)) {
      return fetchJavbusSamples(meta.detailUrl || ('https://www.javbus.com/' + code), function (samples) {
        if (samples && samples.length) { log('javbus samples(manual) ' + code + ' n=' + samples.length); meta.previews = samples; }
        finishManual();
      });
    }
    finishManual();
  });
}

// ============ JavDB HTML 源（兜底，手动匹配默认带上） ============
// 自动刮削：MetaTube 全部源都搜不到时作兜底；手动匹配：作为候选源之一默认加入。
// 从旧版 移植精简解析链路（匿名、不带 Cookie；请求量小，两域名轮换）。
// 复用本脚本的 normalizeCode / later / log / MIN_GAP_MS。函数统一 jdb 前缀避免冲突。
const JDB_BASES = ['https://javdb.com', 'https://javdb582.com']; // 主站优先，镜像兜底
const JDB_UA = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1';
function jdbUnescape(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}
function jdbStrip(text) {
  return jdbUnescape(String(text || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|span|a|strong)>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}
function jdbTitle(text) {
  const m = String(text || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? jdbUnescape(m[1].replace(/<[^>]+>/g, '')).trim() : '';
}
function jdbAbs(u) {
  u = jdbUnescape(String(u || '')).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf('//') === 0) return 'https:' + u;
  if (u.charAt(0) === '/') return JDB_BASES[0] + u;
  return u;
}
function jdbVariants(code, raw) {
  const set = {};
  const add = function (v) { if (v) { set[v] = 1; set[v.replace(/-/g, '')] = 1; } };
  add(code); add(raw);
  const m = code.match(/^(.*?)(\d+)$/);
  if (m && m[2].length <= 4) add(m[1] + m[2].padStart(4, '0'));
  const fc = code.match(/^FC2-(\d+)$/);
  if (fc) { add('FC2-PPV-' + fc[1]); add(fc[1]); }
  return Object.keys(set);
}
function jdbFindDetail(searchHtml, code, raw, base) {
  const variants = jdbVariants(code, raw);
  const re = /href=["'](\/v\/[A-Za-z0-9]+)["']/g;
  const matches = [];
  let m;
  while ((m = re.exec(searchHtml)) !== null) matches.push({ path: m[1], index: m.index });
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].index : searchHtml.length;
    const chunk = searchHtml.slice(matches[i].index, end);
    const plain = jdbUnescape(chunk.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, '').toUpperCase();
    for (let j = 0; j < variants.length; j++) {
      if (plain.indexOf(variants[j]) >= 0) return (base || JDB_BASES[0]) + matches[i].path;
    }
  }
  return null;
}
function jdbExtractCover(html) {
  const s = String(html || '');
  let m = s.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
    || s.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if (m && m[1]) return jdbAbs(m[1]);
  const imgRe = /<img\b[^>]*>/gi;
  let tag, fb = '';
  while ((tag = imgRe.exec(s)) !== null) {
    const um = tag[0].match(/(?:data-src|src)=["']([^"']+)["']/i);
    if (!um) continue;
    const url = jdbAbs(um[1]);
    if (/video-cover/i.test(tag[0])) return url;
    if (!fb && /(pics\.dmm\.co\.jp|dmm\.co\.jp|\/covers?\/|javdb)/i.test(url) && !/(logo|avatar|icon|sprite)/i.test(url)) fb = url;
  }
  return fb;
}
function jdbThumb(url) { return url && url.indexOf('/covers/') >= 0 ? url.replace('/covers/', '/thumbs/') : null; }
function jdbSearchThumb(searchHtml, detailUrl) {
  const pm = String(detailUrl).match(/\/v\/[A-Za-z0-9]+/);
  if (!pm) return '';
  const idx = searchHtml.indexOf(pm[0]);
  if (idx < 0) return '';
  const after = searchHtml.slice(idx, idx + 1200).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
  if (after) return jdbAbs(after[1]);
  const before = searchHtml.slice(Math.max(0, idx - 1200), idx);
  const imgs = before.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/gi);
  if (!imgs || !imgs.length) return '';
  const last = imgs[imgs.length - 1].match(/(?:data-src|src)=["']([^"']+)["']/i);
  return last ? jdbAbs(last[1]) : '';
}
function jdbPreviews(html) {
  const found = {};
  const re = /(https?:\/\/[^\s"']+?\/samples\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+_[sl]_(\d+)\.jpg)/gi;
  let m;
  while ((m = re.exec(html))) found[parseInt(m[2], 10)] = m[1].replace(/_s_(\d+)\.jpg/i, '_l_$1.jpg');
  return Object.keys(found).sort(function (a, b) { return a - b; }).map(function (k) { return found[k]; });
}
function jdbActorImages(html, cover) {
  const images = {};
  const hm = cover && cover.match(/^https?:\/\/[^/]+/i);
  const host = hm ? hm[0] : 'https://c0.jdbstatic.com';
  const re = /<a[^>]+href=["'][^"']*\/actors\/([A-Za-z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const name = jdbStrip(m[2]);
    const slug = m[1];
    if (name && slug.length >= 2 && !images[name]) images[name] = host + '/avatars/' + slug.slice(0, 2).toLowerCase() + '/' + slug + '.jpg';
  }
  return images;
}
// JavDB 只保留女演员，丢弃男演员。
// JavDB 详情页演员栏里，女演员名字前带 ♀ 符号或红色/粉色字体（has-text-danger/text-danger/
// is-danger/#ff3860/#e91e63/color:red），男演员带 ♂ 或无女性标记。判定依据来自同项目历史插件
// 对 JavDB 结构的实测。返回干净艺名数组（已去 ♀♂ 符号）；判定不到女演员时返回空数组，由调用方决定是否降级。
function jdbActressNames(html) {
  const out = [];
  const seen = {};
  const re = /(<a\b[^>]*href=["'][^"']*\/actors\/[A-Za-z0-9_-]+["'][^>]*>)([\s\S]*?)<\/a>([\s\S]{0,140}?)(?=<a\b[^>]*href=["'][^"']*\/actors\/|<\/div>|<\/span>|$)/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const name = jdbStrip(m[2]).replace(/[♀♂]/g, '').trim();
    if (!name || seen[name]) continue;
    const around = m[1] + m[2] + m[3];
    // 明确男演员（♂ / male / 火星图标）优先排除
    if (/♂|\bmale\b|fa-mars/i.test(around)) continue;
    // 女演员：♀ 符号或女性样式（红色/粉色字体）
    if (!/♀|female|fa-venus|has-text-danger|text-danger|is-danger|#ff3860|#e91e63|color:\s*red/i.test(around)) continue;
    seen[name] = 1;
    out.push(name);
  }
  return out;
}
const JDB_LABELS = ['番號', '番号', '日期', '片商', '製作商', '制作商', '發行商', '发行商', '發行', '演員', '演员', '類別', '类别', '評分', '评分', '導演', '导演', '系列', '時長', '时长'];
function jdbPanelFields(html) {
  const fields = {};
  const re = /<div[^>]*class=["'][^"']*panel-block[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const chunk = m[1];
    const sm = chunk.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
    if (!sm) continue;
    const label = jdbStrip(sm[1]).replace(/[:：\s]+$/g, '').trim();
    const valueHtml = chunk.slice(sm.index + sm[0].length);
    const links = [];
    const aRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(valueHtml)) !== null) { const n = jdbStrip(am[1]).trim(); if (n) links.push(n); }
    fields[label] = { value: jdbStrip(valueHtml).replace(/\s+/g, ' ').trim(), links: links };
  }
  return fields;
}
function jdbPanelValue(fields, labels) { for (let i = 0; i < labels.length; i++) { const f = fields[labels[i]]; if (f && f.value) return f.value; } return ''; }
function jdbPanelList(fields, labels) {
  for (let i = 0; i < labels.length; i++) { const f = fields[labels[i]]; if (f) return f.links.length ? f.links : String(f.value || '').split(/[\s,、/]+/).filter(Boolean); }
  return [];
}
function jdbParseDetail(html, code, detailUrl) {
  let title = jdbTitle(html).replace(/\s*\|\s*JavDB.*$/i, '').trim();
  if (!title) { const h = String(html || '').match(/<h2[^>]*>([\s\S]*?)<\/h2>/i); if (h) title = jdbUnescape(h[1].replace(/<[^>]+>/g, '')).trim(); }
  const f = jdbPanelFields(html);
  const gv = function (labels) { return jdbPanelValue(f, labels); };
  const gl = function (labels) { return jdbPanelList(f, labels); };
  const foundCode = normalizeCode(gv(['番號', '番号']));
  if (!foundCode || foundCode !== code) return null;
  const cover = jdbExtractCover(html);
  const rm = gv(['評分', '评分']).match(/(\d+(?:\.\d+)?)/);
  const rc = gv(['評分', '评分']).match(/(\d+)\s*(?:人|票|評價|评价)/);
  const tm = gv(['時長', '时长']).match(/(\d+)/);
  const slug = String(detailUrl).match(/\/v\/([A-Za-z0-9]+)/);
  // JavDB 只保留女演员。优先用性别标记（♀/红色字体）筛出女演员；
  // 若页面结构变化一个都没识别到，降级退回全演员并去符号，避免漏数据。
  const allActors = gl(['演員', '演员']).map(function (a) { return String(a).replace(/[♀♂]/g, '').trim(); }).filter(Boolean);
  const actresses = jdbActressNames(html);
  const actors = actresses.length ? actresses : allActors;
  if (actresses.length && allActors.length > actresses.length) {
    log('jdb actresses ' + code + ' ' + actresses.length + '/' + allActors.length + ' (drop ' + (allActors.length - actresses.length) + ' male)');
  }
  return {
    code: code, title: title || code, summary: '',
    cover: cover, posterThumb: jdbThumb(cover), previews: jdbPreviews(html),
    actorImages: jdbActorImages(html, cover),
    actors: actors,
    categories: gl(['類別', '类别']),
    studio: gv(['片商', '製作商', '制作商', '發行商', '发行商', '發行']) || '',
    director: gv(['導演', '导演']) || '', series: gv(['系列']) || '',
    releaseDate: (gv(['日期']) || '').slice(0, 10),
    rating: rm ? parseFloat(rm[1]) : 0, ratingCount: rc ? parseInt(rc[1], 10) : 0,
    runtime: tm ? parseInt(tm[1], 10) : 0,
    detailUrl: detailUrl, slug: slug ? slug[1] : code, source: 'JavDB'
  };
}
function jdbPageBad(status, text) {
  if (status !== 200 || !text) return true;
  const t = String(text);
  if (/(?:Attention Required|Sorry, you have been blocked|Just a moment|Checking your browser|Rate limit|Too Many Requests|请求频繁|访问过于频繁|访问频率|帳號已被(?:臨時)?停用|账号已被(?:临时)?停用)/i.test(t)) return true;
  if (/(?:會員登入|会员登录|請先登入|请先登录|登入以繼續|登录后继续)/i.test(t)) return true;
  const title = jdbTitle(t);
  if (/(?:登入|登錄|登录|Sign in|Log in)/i.test(title) && !/href=["']\/v\/[A-Za-z0-9]+/i.test(t)) return true;
  if (/type=["']password["']/i.test(t) && !/href=["']\/v\/[A-Za-z0-9]+/i.test(t)) return true;
  return false;
}
// JavBus 详情预览图——优先用 #sample-waterfall/a 的 href（点开的大图，质量高）。
// 只探测第一张大图：同一详情页的预览图来自同一批、状态一致，第一张失效
//（302 到 now_printing 占位图 / 404 / 超时）则整批降级用同 <a> 内 <img src> 的
// pics/sample/*.jpg（javbus 页面可正常显示的缩略图），否则整批用大图。自动刮削 + 手动匹配都走这里。
// 解析不到配对时退回整页扫 pics/sample（行为）。callback 返回最终 URL 数组，失败静默。
function fetchJavbusSamples(homepage, cb) {
  if (!homepage || !/javbus\.com/i.test(String(homepage))) return cb([]);
  const headers = {
    'User-Agent': JDB_UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'ja,zh;q=0.9,en;q=0.8',
    'Referer': 'https://www.javbus.com/',
    'Cookie': 'dv=1; existmag=all; age=verified'
  };
  let done = false;
  const finish = function (arr) {
    if (done) return;
    done = true;
    cb((arr || []).filter(function (u) { return !!u; }));
  };
  later(finish, 12000); // 整体超时兜底：抓不到就用原 DMM 预览图，绝不卡住主流程
  const origin = (String(homepage).match(/^(https?:\/\/[^/]+)/i) || ['https://www.javbus.com'])[0];
  const abs = function (u) {
    u = String(u || '').replace(/&amp;/g, '&').trim();
    if (/^\/\//.test(u)) return 'https:' + u;
    if (/^\//.test(u)) return origin + u;
    return u;
  };
  // 探测单个大图是否可用：200+字节(或 3xx 到非占位 CDN) 视为有效；
  // 302 到 now_printing / 4xx / 超时视为失效 -> 用 sample 缩略图。
  const probeBig = function (u, cb2) {
    let settled = false;
    const done2 = function (ok) { if (!settled) { settled = true; cb2(ok); } };
    later(function () { done2(false); }, 5000);
    try {
      $httpClient.get({ url: u, 'binary-mode': true, headers: imageHeaders(u), timeout: 4000 }, function (err, resp, data) {
        if (err || !resp) return done2(false);
        const st = resp.status;
        const loc = (resp.headers && (resp.headers.Location || resp.headers.location)) || '';
        if (st >= 300 && st < 400 && loc) {
          // 302 到 now_printing 占位图 = 失效；其余 3xx（如到 pics.dmm.com CDN）交给回图层跟随，算有效。
          if (/now_printing|now-printing|nowprinting|now_print/i.test(loc)) return done2(false);
          return done2(true);
        }
        done2(st === 200 && !!(data && data.length));
      });
    } catch (e) { done2(false); }
  };

  try {
    $httpClient.get({ url: String(homepage), headers: headers, timeout: 6000 }, function (err, resp, data) {
      if (err || !resp || resp.status !== 200 || !data) return finish([]);
      const html = String(data);
      // 解析每个 <a href="大图"> ... <img src=".../pics/sample/xxx.jpg"> ... </a> 配对。
      // pics/sample 路径只用于预览图、不会混入封面/头像，故扫整页即可（比按 div 边界截取更稳）。
      const pairs = [];
      const seen = {};
      const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let am;
      while ((am = aRe.exec(html)) !== null) {
        const im = am[2].match(/<img\b[^>]*src=["']([^"']+)["']/i);
        if (!im) continue;
        const big = abs(am[1]);
        const samp = abs(im[1]);
        if (!/\.(jpg|jpeg|webp)(?:\?|$)/i.test(big)) continue;
        if (!/\/pics\/sample\//i.test(samp) || !/\.(jpg|jpeg|webp)(?:\?|$)/i.test(samp)) continue;
        if (seen[big]) continue;
        seen[big] = 1;
        pairs.push({ big: big, sample: samp });
      }
      // 解析不到配对：退回整页扫 pics/sample（行为）
      if (!pairs.length) {
        const out = [];
        const seen2 = {};
        const re = /(?:https?:\/\/[^"'\s<>]+)?\/pics\/sample\/[^"'\s<>]+\.(?:jpg|jpeg|webp)/gi;
        let m;
        while ((m = re.exec(html)) !== null) {
          const u = abs(m[0]);
          if (seen2[u]) continue;
          seen2[u] = 1;
          out.push(u);
        }
        return finish(out);
      }
      // 只探测第一张大图。同一详情页的预览图来自同一批、状态一致，
      // 第一张有效则整批用大图，失效则整批用对应 sample 缩略图。最多 20 张。
      const list = pairs.slice(0, 20);
      probeBig(list[0].big, function (ok) {
        const out = list.map(function (p) { return ok ? p.big : p.sample; });
        finish(out);
      });
    });
  } catch (e) { finish([]); }
}

function jdbGetText(url, cb) {
  const gap = MIN_GAP_MS + Math.floor(Math.random() * 200);
  const slot = Math.max(Date.now(), _lastReqAt) + gap;
  _lastReqAt = slot;
  later(function () {
    try {
      $httpClient.get({ url: url, headers: { 'User-Agent': JDB_UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8', 'Referer': (String(url).match(/^https?:\/\/[^/]+/i) || [JDB_BASES[0]])[0] + '/', 'Upgrade-Insecure-Requests': '1' } }, function (err, resp, data) {
        cb(err ? 0 : (resp && resp.status ? resp.status : 0), data || '');
      });
    } catch (e) { cb(0, ''); }
  }, Math.max(0, slot - Date.now()));
}
// JavDB 兜底取数：搜索番号 -> 详情 -> 解析成与 mapMovieInfo 对齐的 meta。cb(meta|null)
// JavDB 兜底串行队列。批处理时多个无精确源番号（如 KV-151/XV-463）会同时
// 触发兜底，并发搜 JavDB 会撞限流挑战页(jdbPageBad)导致全部失败；串行执行并在两次
// 之间留间隔即可稳定命中。单独刮削无影响。
const JDB_QUEUE = [];
let JDB_RUNNING = false;
function fetchJavDBFallback(code, raw, cb) {
  JDB_QUEUE.push({ code: code, raw: raw, cb: cb });
  pumpJavDBQueue();
}
function pumpJavDBQueue() {
  if (JDB_RUNNING) return;
  const job = JDB_QUEUE.shift();
  if (!job) return;
  JDB_RUNNING = true;
  fetchJavDBFallbackRaw(job.code, job.raw, function (meta) {
    job.cb(meta);
    JDB_RUNNING = false;
    // 两次兜底之间留出间隔，进一步降低 JavDB 限流概率。
    later(pumpJavDBQueue, 700);
  });
}
function fetchJavDBFallbackRaw(code, raw, cb) {
  const terms = [];
  const addTerm = function (t) { if (t && terms.indexOf(t) < 0) terms.push(t); };
  const fc = code.match(/^FC2-(\d+)$/);
  if (fc) { addTerm(fc[1]); addTerm(code); } else { addTerm(raw || code); addTerm(code); }
  let bi = 0;
  const tryBase = function () {
    if (bi >= JDB_BASES.length) { log('jdb fallback notfound ' + code); return cb(null); }
    const base = JDB_BASES[bi++];
    let ti = 0;
    const tryTerm = function () {
      if (ti >= terms.length) return tryBase();
      const term = terms[ti++];
      jdbGetText(base + '/search?q=' + encodeURIComponent(term) + '&f=all', function (st, text) {
        if (jdbPageBad(st, text)) { log('jdb search bad ' + code + ' @' + base + ' st=' + st); return tryTerm(); }
        const detailUrl = jdbFindDetail(text, code, raw || code, base);
        if (!detailUrl) { log('jdb search no detail ' + code + ' term=' + term); return tryTerm(); }
        const posterThumb = jdbSearchThumb(text, detailUrl);
        jdbGetText(detailUrl, function (st2, text2) {
          let meta = (!jdbPageBad(st2, text2)) ? jdbParseDetail(text2, code, detailUrl) : null;
          if (!meta) return tryTerm();
          if (!meta.posterThumb && posterThumb) meta.posterThumb = jdbThumb(posterThumb) || posterThumb;
          meta.posterThumb = dmmPortrait(meta.posterThumb);
          cleanMetaActors(meta);
          log('jdb fallback hit ' + code + ' @' + base);
          cb(meta);
        });
      });
    };
    tryTerm();
  };
  tryBase();
}

// 40 位十六进制 revision（确定性，供 v2 components 引用）
function revisionHash(s) {
  let out = '', h = 2166136261;
  const str = String(s || '');
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i) + pass; h = Math.imul(h, 16777619) >>> 0; }
    out += ('00000000' + h.toString(16)).slice(-8);
  }
  return out.slice(0, 40);
}
// buildEntity 的旧图片 {$tmdb:[path,size]} -> transportVersion 2 的 identity/sources 对象
function tmdbToV2(img) {
  if (!img || !img.$tmdb || !img.$tmdb[0]) return null;
  const path = img.$tmdb[0], size = img.$tmdb[1] || 'w780';
  return {
    schemaVersion: 1, identity: 'tmdb:' + path, revision: '', scope: 'public:tmdb',
    variant: size + ':source', category: 'artwork', policy: 'single',
    sources: [{ role: 'primary', kind: 'http', base: 'absolute', url: 'https://image.tmdb.org/t/p/' + size + path }]
  };
}
// GET /api/scrape/v1/search：番号 -> 列出 MetaTube 全部精确源供选择；非番号/无精确源原样放行。
function handleManualSearch() {
  const resp = parseJSON(($response && $response.body) || '');
  if (!resp || !resp.data) return $done({});
  const url = String(($request && $request.url) || '');
  const qm = url.match(/[?&]query=([^&]+)/);
  let query = '';
  if (qm) { try { query = decodeURIComponent(qm[1].replace(/\+/g, ' ')); } catch (e) { query = qm[1]; } }
  const lm = url.match(/[?&]language=([^&]+)/);
  const lang = lm ? decodeURIComponent(lm[1]) : 'zh-CN';
  const found = manualCodeFromQuery(query);
  if (!found) { log('manual search passthrough (non-code) q=' + query); return $done({}); }
  const code = found.code;
  log('manual search code=' + code + ' q=' + query);
  manualSearchSources(code, function (sources) {
    if (!sources.length) { log('manual search no exact source ' + code + ' -> passthrough'); return $done({}); }
    const results = [], idx = storeRead(MANUAL_ID_INDEX) || [];
    sources.forEach(function (src) {
      const fakeId = manualSourceId(code, src.provider, src.sid);
      const id = String(fakeId);
      const relM = String(src.releaseDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      const year = relM ? parseInt(relM[1], 10) : 0;
      const releaseDate = relM ? relM[1] + '-' + relM[2] + '-' + relM[3] : '';
      // 标题带源标记，方便用户区分「同一番号不同源」；如 [FANZA] [MGS] [JAV321]。
      const tag = '[' + src.provider + ']';
      const dispTitle = tag + ' ' + code + ' ' + src.title;
      const poster = tmdbToV2({ $tmdb: ['/javdb/' + code + '-v311.jpg', 'w780'] });
      const backdrop = tmdbToV2({ $tmdb: ['/javdb/' + code + '-c-v311.jpg', 'w1280'] });
      results.push({
        provider: 'tmdb', providerId: id, type: 'movie', language: lang,
        title: dispTitle, originalTitle: code + ' ' + src.title,
        overview: '', releaseDate: releaseDate, year: year,
        images: { poster: poster, backdrop: backdrop, posterDetail: poster, backdropDetail: backdrop },
        revision: 2, popularity: 0, voteAverage: 0, voteCount: 0,
        genres: [], keywords: [], mediaId: fakeId
      });
      // 记下 源伪id -> {番号, provider, 源id}，供 media/batch 用选中源拉详情。
      storeWrite(MANUAL_ID_KEY + id, { code: code, provider: src.provider, sid: src.sid, lang: lang, ts: Date.now() });
      if (idx.indexOf(id) < 0) { idx.push(id); if (idx.length > 200) idx.shift(); }
    });
    storeWrite(MANUAL_ID_INDEX, idx);
    resp.data.results = results;
    resp.data.totalResults = results.length; resp.data.totalPages = 1; resp.data.page = 1;
    log('manual search replaced ' + code + ' -> ' + results.length + ' source(s)');
    $done({ body: JSON.stringify(resp) });
  });
}
// POST /api/scrape/v1/media/batch：只替换命中「伪id映射」的实体；其他 id 原样保留。
function handleManualMedia() {
  const resp = parseJSON(($response && $response.body) || '');
  if (!resp || !resp.data) return $done({});
  // 优先从当前 response 阶段的 request 读 items；读不到时用 request 阶段暂存的 ids 兜底。
  let req = parseJSON(($request && $request.body) || '');
  let items = (req && Array.isArray(req.items)) ? req.items : null;
  if (!items) {
    const stash = storeRead(MANUAL_ID_INDEX + '_req');
    items = (stash && Array.isArray(stash.ids)) ? stash.ids.map(function (id) { return { id: id }; }) : [];
  }
  const hits = {};
  items.forEach(function (it) {
    if (!it || !it.id) return;
    const rec = storeRead(MANUAL_ID_KEY + String(it.id));
    if (rec && rec.code && (Date.now() - (rec.ts || 0) < MANUAL_TTL_MS)) hits[String(it.id)] = rec;
  });
  const ids = Object.keys(hits);
  if (!ids.length) { log('manual media passthrough (no mapped id)'); return $done({}); }
  // 按「源伪 id」逐个取数（每个源独立），旧映射（无 provider）仍按番号取。
  const metas = {};
  let left = ids.length, emitted = false;
  const assemble = function () {
    if (emitted) return;
    emitted = true;
    const data = resp.data;
    // 协议自适应。后端两个端点/不同客户端版本会返回 v2（components 字典）
    // 或 v3（components 数组 + index）。旧版无条件强制成 v2，在 v3 请求下会把结构改坏。
    const isV3 = Number(data.transportVersion) === 3;
    if (!data.entities || typeof data.entities !== 'object' || Array.isArray(data.entities)) data.entities = {};
    if (isV3) {
      if (!Array.isArray(data.components)) data.components = [];
    } else {
      if (!data.components || typeof data.components !== 'object' || Array.isArray(data.components)) data.components = {};
    }
    if (!Array.isArray(data.results)) data.results = [];
    let replaced = 0;
    ids.forEach(function (id) {
      const rec = hits[id], meta = metas[id];
      if (!meta) return;
      // 身份基准按协议版本分流（见头部 说明）。
      //  - v3（6.zip / 新版）：SenPlayer 用 result.entityKey 字段定位实体，自动刮削(match/batch)
      //    也是 v3 且用「番号 hash」作身份。手动匹配若继续用源伪 id，就成了同一番号两套身份，
      //    再次刮削时客户端因残留身份判「已匹配跳过」。故 v3 下统一用「番号 hash」，
      //    与自动刮削完全一致（不传 forceId，buildEntity 走 hashNum(code) 分支）。
      //  - v2（4.zip / 旧版）：SenPlayer 用 result.id 拼 entityKey 定位实体，必须三者 id 一致，
      //    仍传 forceId=源伪 id（已验证可保存），避免重现 4.zip「匹配保存失败」。
      const built = isV3
        ? buildEntity(meta, { language: rec.lang || 'zh-CN' }, rec.code)
        : buildEntity(meta, { language: rec.lang || 'zh-CN' }, rec.code, Number(id));
      // 组件结构按协议分流——
      //  v3：components 是数组，实体内用 {name,index} 引用，图片用原始 {$tmdb}（与自动刮削 emit 完全一致，
      //      cap5 已验证 SenPlayer 按此结构保存成功，且 result.id≠entityKey.id 也能落库）；
      //  v2：components 是 hash->内容 字典，实体内用 {name,revision} 引用，图片用 tmdbToV2 的 identity/sources
      //      （4.zip 旧客户端结构，已验证可保存）。
      let cast, crew, images, compRefs;
      if (isV3) {
        cast = built.cast || [];
        crew = built.crew || [];
        images = built.images || {};
        const castIdx = data.components.push(cast) - 1;
        const crewIdx = data.components.push(crew) - 1;
        const imagesIdx = data.components.push(images) - 1;
        compRefs = [
          { name: 'cast', index: castIdx }, { name: 'crew', index: crewIdx }, { name: 'images', index: imagesIdx }
        ];
      } else {
        const imgs = built.images || {};
        images = {
          poster: tmdbToV2(imgs.poster), backdrop: tmdbToV2(imgs.backdrop),
          posterDetail: tmdbToV2(imgs.posterDetail), backdropDetail: tmdbToV2(imgs.backdropDetail),
          logo: null, logoDetail: null,
          backdrops: (imgs.backdrops || []).map(function (b) {
            return { detail: tmdbToV2(b.detail), width: 1280, height: 720, aspectRatio: 1.778 };
          })
        };
        cast = (built.cast || []).map(function (c) {
          return { id: c.id, name: c.name, character: c.character || '', image: tmdbToV2(c.image), order: c.order || 0 };
        });
        crew = (built.crew || []).map(function (c) {
          return { id: c.id, name: c.name, job: c.job, department: c.department, image: null };
        });
        const revBase = id; // 用源伪 id 作 revision 基准，避免同番号多源引用冲突
        const castRev = revisionHash(revBase + '|cast');
        const crewRev = revisionHash(revBase + '|crew');
        const imgRev = revisionHash(revBase + '|images');
        data.components[castRev] = cast; data.components[crewRev] = crew; data.components[imgRev] = images;
        compRefs = [
          { name: 'cast', revision: castRev }, { name: 'crew', revision: crewRev }, { name: 'images', revision: imgRev }
        ];
      }
      data.entities[built.entityKey] = { item: built.item, components: compRefs };
      let result = null;
      for (let i = 0; i < data.results.length; i++) {
        if (String(data.results[i] && data.results[i].id) === id) { result = data.results[i]; break; }
      }
      if (!result) { result = { id: id }; data.results.push(result); }
      // v3 下 entityKey 已统一为「番号 hash」（与自动刮削一致），与原始空壳的源伪 id
      // 实体不同；这里把旧空壳实体删掉，正是消除「已匹配跳过但无数据」的关键。
      // v2 下 entityKey 仍是源伪 id，与 result.id 一致，通常无旧键可清。
      const oldEntityKey = result.entityKey;
      if (oldEntityKey && oldEntityKey !== built.entityKey && data.entities[oldEntityKey]) {
        const stillUsed = data.results.some(function (r) { return r !== result && r && r.entityKey === oldEntityKey; });
        if (!stillUsed) { delete data.entities[oldEntityKey]; log('manual drop stale entity ' + oldEntityKey); }
      }
      result.entityKey = built.entityKey;
      if (!result.source) result.source = 'identity_mapping';
      if (!result.cache) result.cache = { state: 'miss' };
      replaced++;
    });
    if (!replaced) { log('manual media no replacement'); return $done({}); }
    // 不再强制改成 v2。v3 请求必须原样回 v3（保持 components 数组/index），
    // 否则 SenPlayer v3 客户端拿到 v2 结构会把实体判成空壳。后端原始版本是多少就回多少。
    log('manual media replaced=' + replaced + ' ver=' + data.transportVersion + ' entities=' + Object.keys(data.entities).length);
    $done({ body: JSON.stringify(resp) });
  };
  later(function () { if (!emitted) { try { assemble(); } catch (e) { log('manual media error ' + e); $done({}); } } }, WATCHDOG_MS);
  ids.forEach(function (id) {
    const rec = hits[id];
    const got = function (meta) {
      metas[id] = meta;
      left--;
      if (left <= 0) assemble();
    };
    if (rec.provider && rec.sid) {
      manualGetMetaFromSource(rec.code, rec.provider, rec.sid, got);
    } else {
      manualGetMeta(rec.code, got); // 兼容 旧映射（只有 code/lang）
    }
  });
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
  const isPreview = m[2] === 'p';   // -pN- 预览剧照受落盘开关控制；其余始终落盘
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
    // javbus 图已改为带 Referer 回图，不再需要「改用预览图兜底」；
    // 保留 cover 作为海报取图失败时的常规 fallback（302 前再试一次另一张图）。
    let fallback = isPoster && hit && hit.meta && hit.meta.cover && hit.meta.cover !== cover ? hit.meta.cover : null;
    log('image serve ' + code + (m[2] === 'a' ? ' actor' : '') +
      (isPreview ? (' preview/' + (artworkCacheOn() ? 'immutable' : 'no-store')) : ''));
    // javbus 图带同源 Referer + UA 回图（防盗链），其他源不带头。
    // 手动跟随 3xx 重定向——DMM 预览图(jp-N.jpg)常 302 到 pics.dmm.com 实际 CDN，
    //         旧版非 200 就 302 回原 URL 让 SenPlayer 直连（同样拿不到），详情预览图全挂。
    //         改为在 LOON 端跟到最终字节再回传；跨域名时按新 URL 重算 Referer。
    // 无水印封面响应头（APP CDN 解码后的字节可能是 jpeg/png/webp）。
    const imgDone = function (bytes, mime) {
      // 仅预览剧照(-pN-)在落盘开关关闭时发 no-store 让 SenPlayer 不落盘；
      // 竖版海报、横版封面(-c)、演员头像(-a)始终 immutable 落盘，不受开关影响。
      const noCache = isPreview && !artworkCacheOn();
      const headers = noCache
        ? {
            'Content-Type': mime || 'image/jpeg',
            'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
            'Expires': '0'
          }
        : {
            'Content-Type': mime || 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Expires': new Date(Date.now() + 31536000 * 1000).toUTCString()
          };
      return $done({ response: { status: 200, headers: headers, body: bytes } });
    };
    // JavDB 源图优先走 APP CDN 拿无水印封面（首字节 XOR 加密），
    // 成功则回解码后的无水印字节；任何失败降级原 URL 正常回图，绝不影响非 JavDB 源。
    const serveAppCover = function (origUrl, afterFail) {
      const appUrl = javdbAppCoverUrl(origUrl);
      if (!appUrl) return afterFail();
      $httpClient.get({ url: appUrl, 'binary-mode': true, headers: { 'Accept': 'image/jpeg', 'User-Agent': JDB_UA } }, function (e2, r2, d2) {
        const st2 = r2 && r2.status;
        if (!e2 && r2 && st2 === 200 && d2 && d2.length) {
          const dec = decodeJavdbAppCover(d2);
          if (dec && dec.length) {
            log('image app-cover ' + code + ' ' + dec.length);
            return imgDone(dec, _jdbImgMime(dec) || 'image/jpeg');
          }
        }
        log('image app-cover miss ' + code + ' status=' + st2 + ' -> fallback original');
        return afterFail();
      });
    };
    const serve = function (u, redirects) {
      const hops = redirects || 0;
      // 仅在本轮第一跳、且来源是 JavDB 图时尝试 APP CDN（避免 3xx/降级里重复尝试）。
      if (hops === 0) return serveAppCover(u, function () { serveOriginal(u, hops); });
      return serveOriginal(u, hops);
    };
    const serveOriginal = function (u, redirects) {
      const hops = redirects || 0;
      $httpClient.get({ url: u, 'binary-mode': true, headers: imageHeaders(u) }, function (err, resp, data) {
        const st = resp && resp.status;
        // 3xx 跟随：取 Location 重新请求（最多 3 跳，防循环）。
        if (!err && resp && st >= 300 && st < 400 && hops < 3) {
          let loc = resp.headers && (resp.headers.Location || resp.headers.location);
          if (loc) {
            // 相对 Location 补成绝对地址（LOON JSC 不保证有 URL 构造器）。
            if (/^\/\//.test(loc)) loc = (String(u).match(/^https?:/i) || ['https:'])[0] + loc;
            else if (/^\//.test(loc)) loc = (String(u).match(/^https?:\/\/[^/]+/i) || [''])[0] + loc;
            if (loc !== u) return serveOriginal(loc, hops + 1);
          }
        }
        if (!err && resp && st === 200 && data && data.length) {
          log('image bytes ' + code + ' ' + data.length);
          // 长期 immutable 缓存头，让 SenPlayer 把图缓存/落盘到本地，
          // 之后浏览不再请求 LOON；只有 SenPlayer 清掉自身图片缓存才重新触发回图。
          return imgDone(data, 'image/jpeg');
        }
        if (fallback && u !== fallback) return serve(fallback, 0);
        log('image fetch failed ' + code + ' status=' + st);
        $done({ response: { status: 302, headers: { Location: u }, body: '' } });
      });
    };
    serve(cover, 0);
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
    // 脏缓存自检——老版本"无精确项时保留模糊结果"会把 KVDD-151 当成 KV-151
    // 写进缓存。命中缓存时若 meta.code 能解析出番号且明确与查询不符，丢掉重刮。
    // 解析不出时信任缓存（避免 JavDB/特殊格式 meta 被反复误删）。
    const hitCode = hit && normalizeCode(hit.code || (hit.slug || '').split('/').pop());
    if (hit && hitCode && hitCode !== ci.code) {
      log('drop stale cache ' + ci.code + ' -> ' + hitCode);
      storeDelete(CACHE_PREFIX + ci.code);
      toFetch.push(ci.code);
    } else if (hit) metas[ci.code] = hit;
    else toFetch.push(ci.code);
  });

  // 先翻译（标题/简介字段/类别），再组装实体；译文随分片缓存，翻译失败保留原文。
  let emitted = false, translating = false;
  const finalize = function () {
    if (emitted || translating) return;
    // 组装实体前清洗演员名脏数据（新鲜刮削与缓存命中都覆盖，幂等）。
    // 随后做演员名归一，失败保持原名。
    const afterTranslate = function () {
      Object.keys(metas || {}).forEach(function (k) { cleanMetaActors(metas[k]); });
      attachAliasMaps(metas, function () { emit(); });
    };
    if (!translateEnabled() || _deeplDisabled) return afterTranslate();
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
  prefetchAliasTable(); // 有新片要刮时提前并行拉别名表，和刮削/翻译重叠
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
function stripParenContent(v) {
  let s = String(v == null ? '' : v);
  for (let i = 0; i < 4; i++) {
    const t = s.replace(/（[^（）]*）/g, '').replace(/\([^()]*\)/g, '');
    if (t === s) break;
    s = t;
  }
  return s.replace(/<span[^>]*>\s*<\/span>/g, '').replace(/^[\s　]+|[\s　]+$/g, '');
}
function statusRow(k, v) {
  return '<tr><td style="padding:6px 10px;border:1px solid #ddd;background:#fafafa;white-space:nowrap">' + k +
         '</td><td style="padding:6px 10px;border:1px solid #ddd;word-break:break-all">' + stripParenContent(v) + '</td></tr>';
}
function handleStatus() {
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  const actorIdx = storeRead(ACTOR_INDEX_KEY) || [];
  const rts = storeRead(RETRANS_STATE_KEY); // 未完成的补翻进度（用于「继续补翻」入口）
  const rtsActive = rts && rts.done < rts.total && Date.now() - (rts.ts || 0) <= 86400000;
  // 统计待翻译条目数——与一键补翻候选(retransCandidates)共用 needsTranslate：
  //   未翻译 + 分类残留日文的脏缓存，且存在可译内容。
  // 缓存数量按有效分片统计（索引可能残留已失效/失败的条目，不再直接数索引长度虚增）。
  let nCache = 0, nRetrans = 0;
  idx.forEach(function (code) {
    const m = movieGet(code);
    if (!m) return;
    nCache++;
    if (translateEnabled() && needsTranslate(m)) nRetrans++;
  });
  let nActor = 0;
  actorIdx.forEach(function (name) { if (actorGet(name)) nActor++; });
  const body = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>MetaTube 刮削状态</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">' +
    '<h2>MetaTube 刮削状态</h2>' +
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    statusRow('后端状态', backendLabel()) +
    statusRow('搜索源', MT_FALLBACK ? (MT_PROVIDER || '服务端默认（跨源优先级）') : (MT_PROVIDER || '指定源未设置')) +
    statusRow('演员头像', MT_ACTOR_AVATAR ? '开启' : '关闭') +
    statusRow('演员名归一', ALIAS_ENABLED ? '开启（自建别名表，JavDB 显示名）' : '关闭') +
    statusRow('翻译', (!translateEnabled() ? '关闭' : _deeplDisabled ? '已停用（失败）' : '开启 → ' + backendName() + '（标题/类别/简介正文 → ' + DEEPL_TARGET + '）') +
      '　<span style="color:#888;font-size:12px">（' + (pluginTranslateArgAvailable() ? '插件设置开关' : '代码常量') + '）</span>') +
    statusRow('待翻译', !translateEnabled() ? '—（翻译关闭）' :
      (nRetrans ? '<b style="color:#e65100">' + nRetrans + ' 部</b>' : '无')) +
    statusRow('影片缓存', nCache + ' 部') +
    statusRow('演员头像缓存', nActor + ' 位演员') +
    statusRow('预览剧照落盘', (artworkCacheOn()
      ? '<b style="color:#2e7d32">开启（immutable 落盘）</b>'
      : '<b style="color:#c62828">关闭（no-store，不落盘省空间）</b>') +
      '　<span style="color:#888;font-size:12px">（' + (pluginArtworkArgAvailable() ? '插件设置开关' : '默认值') +
      '；仅预览剧照，海报/封面/演员头像始终落盘）</span>') +
    statusRow('缓存有效期', '不限时（永久有效，仅手动清缓存生效）') +
    '</tbody></table>' +
    '<h3>操作</h3><p style="margin-top:8px">' +
    (translateEnabled() ? '<a href="' + NEW_BASE + '/retrans">🔁 一键补翻' + (nRetrans ? '（' + nRetrans + ' 部）' : '') + '</a>　·　' : '') +
    (translateEnabled() && rtsActive ? '<a href="' + NEW_BASE + '/retrans?auto=1">▶ 继续补翻（' +
      (rts.done + '/' + rts.total) + '）</a>　·　' : '') +
    '<a href="' + NEW_BASE + '/clear">🗑️ 清空缓存</a>　·　' +
    '<a href="' + STATUS_URL + '">刷新状态</a></p>' +
    (translateEnabled() && rtsActive ? '<p style="color:#888;font-size:13px"><b style="color:#e65100">上次进度 ' + rts.done + '/' + rts.total + '，点「继续补翻」从断点续传。</b></p>' : '') +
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
  const aliasIdx = storeRead(ALIAS_INDEX_KEY) || [];
  aliasIdx.forEach(function (name) { try { $persistentStore.write('', ALIAS_PREFIX + name); } catch (e) {} });
  const gfIdx = storeRead('gf_alias_index') || []; // 旧 Gfriends 归一缓存一并清掉
  gfIdx.forEach(function (name) { try { $persistentStore.write('', 'gf_alias_' + name); } catch (e) {} });
  storeWrite(CACHE_INDEX_KEY, []);
  storeWrite(ACTOR_INDEX_KEY, []);
  storeWrite(ALIAS_INDEX_KEY, []);
  storeWrite('gf_alias_index', []);
  storeDelete(ALIAS_STATE_KEY);
  storeDelete('gf_alias_state_v1');
  storeDelete(OLD_CACHE_KEY);
  storeDelete(OLD_ACTOR_KEY);
  storeDelete(REQ_KEY);
  storeDelete(RETRANS_STATE_KEY); // 清缓存时一并重置补翻进度，避免残留状态指向已清空的缓存
  // 手动匹配的 伪id->番号 映射是「身份索引」，不是刮削缓存，清缓存不再删除。
  // 删掉它会让已手动匹配的影片再点开时找不到番号 -> 空壳/再次判已匹配跳过。
  // 仅清掉 request 阶段临时暂存的 items（一次性数据），保留长期映射。
  storeDelete(MANUAL_ID_INDEX + '_req');
  storeDelete('smt_v11_migrated');
  log('cache cleared (movie/actor shards + index + stash; manual id mappings kept)');
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
      '<body style="font:16px -apple-system;padding:24px"><h2>缓存已清空</h2>' +
      '<p>影片、演员头像与暂存记录均已清除，回到 SenPlayer 重新刮削即可重新获取数据。</p>' +
      '<p style="color:#888;font-size:13px">手动匹配的身份映射已保留（不再随缓存清除），已手动匹配的影片不会被清空。</p>' +
      '<p><a href="' + STATUS_URL + '">查看状态</a></p></body></html>' } });
}
// 一键补翻——把缓存里未翻译(!_translated)的条目重新翻译并写回。
// 本轮补翻候选：未翻译、有可译内容、且本轮(_rtAt)未处理过的条目。
//   失败条目也打 _rtAt，本轮不再重复（防/死循环）；下一轮重开时 roundTs 变化可再试。
function retransCandidates(roundTs) {
  const out = [];
  (storeRead(CACHE_INDEX_KEY) || []).forEach(function (code) {
    const m = movieGet(code);
    if (needsTranslate(m) && m._rtAt !== roundTs) out.push(code);
  });
  return out;
}
// 补翻完成后清理各分片里的 _rtAt 标记（本轮痕迹，无需长期保留）。
//   只删标记、保留原 ts，不重建索引。清掉后下次「一键补翻」仍凭 _translated 判断：
//   成功条目靠 _translated=1 永久排除，失败条目无此标记天然仍是下一轮候选。
function clearRtAtMarks() {
  let n = 0;
  (storeRead(CACHE_INDEX_KEY) || []).forEach(function (code) {
    const key = CACHE_PREFIX + code;
    const rec = storeRead(key);
    if (rec && rec.meta && typeof rec.meta._rtAt !== 'undefined') {
      delete rec.meta._rtAt;
      storeWrite(key, rec); // 保留原 ts，仅去标记
      n++;
    }
  });
  log('retranslate cleanup: cleared _rtAt on ' + n + ' shards');
  return n;
}
// 补翻进度页：进度条 + 累计统计 + 自动续传（有 nextUrl 时 JS 自动跳下一批，并留「暂停」入口）。
function retransPage(title, color, st, batchMsg, nextUrl) {
  const pct = st.total ? Math.min(100, Math.round(st.done * 100 / st.total)) : 100;
  const bar = '<div style="background:#eee;border-radius:6px;height:22px;margin:10px 0;overflow:hidden">' +
    '<div style="width:' + pct + '%;background:#2e7d32;height:100%;color:#fff;text-align:center;' +
    'font-size:13px;line-height:22px">' + pct + '%</div></div>';
  const stat = '总进度 <b>' + st.done + ' / ' + st.total + '</b>　·　成功 ' + st.ok +
    '　·　失败 ' + st.fail + '　·　剩余 ' + Math.max(0, st.total - st.done) + '<br>' + (batchMsg || '');
  const nav = nextUrl
    ? '<p style="color:#888;font-size:12px">自动续传中，即将处理下一批…　<a href="' + STATUS_URL + '">⏸ 暂停</a></p>' +
      '<script>setTimeout(function(){location.href="' + nextUrl + '"},1500);</script>'
    : '<p><a href="' + STATUS_URL + '">查看状态</a></p>';
  return RETRANS_HTML_HEAD + '<h2 style="color:' + color + '">' + title + '</h2>' + bar +
    '<p>' + stat + '</p>' + nav + '</body></html>';
}
// 处理「未翻译」条目（含刮削时关翻译、翻译失败保留原文的）；分批自动续传，成功固化译文、失败保留待下轮。
function handleRetranslate() {
  const respond = function (html) {
    return $done({ response: { status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: html } });
  };
  if (!translateEnabled()) return respond(RETRANS_HTML_HEAD +
    '<h2 style="color:#c62828">翻译未开启</h2><p>请先在 LOON 插件设置页打开「翻译」开关（或把脚本 TRANSLATE_BACKEND 改为 index/deepl）后再补翻。</p></body></html>');

  const q = (reqUrl.split('?')[1] || '');
  const auto = /(?:^|&)auto=1(?:&|$)/.test(q);
  const nextUrl = NEW_BASE + '/retrans?auto=1';

  const noItemsHtml = RETRANS_HTML_HEAD +
    '<h2 style="color:#2e7d32">没有待翻译条目</h2><p>缓存里没有未翻译的影片（都已翻译或无可翻译内容）。</p>' +
    '<p><a href="' + STATUS_URL + '">查看状态</a></p></body></html>';

  let st = storeRead(RETRANS_STATE_KEY);
  const stale = !st || Date.now() - (st.ts || 0) > 86400000;

  // 首次点「一键补翻」(URL 无 auto)：初始化本轮后「立即」返回 0% 补翻进度页，JS 1.5s 后自动跳 ?auto=1 处理第一批。
  //   关键：LOON 脚本必须 $done() 浏览器才收到响应。翻译是异步的，若本跳直接翻第一批，
  //   浏览器会一直等到翻译结束才显示页面 → 用户感觉「点了没进进度页」。故本跳不翻译、直接出进度页。
  //   每次点「一键补翻」都新开一轮，符合「全部重来」语义；「继续补翻」走 auto=1 从断点续传。
  if (!auto) {
    const all = retransCandidates(0);
    if (!all.length) return respond(noItemsHtml);
    st = { roundTs: Date.now(), total: all.length, done: 0, ok: 0, fail: 0, ts: Date.now() };
    storeWrite(RETRANS_STATE_KEY, st);
    log('retranslate START total=' + st.total + ' page=' + RETRANS_PAGE);
    return respond(retransPage('补翻进度', '#e65100', st,
      '即将开始第一批（每批 ' + RETRANS_PAGE + ' 部），自动续传中…', nextUrl));
  }

  // auto=1：处理一批。state 缺失/过期(24h)（如直接点「继续补翻」但状态已失效）→ 新开一轮。
  if (stale) {
    const all = retransCandidates(0);
    if (!all.length) return respond(noItemsHtml);
    st = { roundTs: Date.now(), total: all.length, done: 0, ok: 0, fail: 0, ts: Date.now() };
    storeWrite(RETRANS_STATE_KEY, st);
  }
  // 只取本批（最多 RETRANS_PAGE 部），成功/失败都打 _rtAt 标记 → 下一批跳过，本轮不重复。
  const batchCodes = retransCandidates(st.roundTs).slice(0, RETRANS_PAGE);
  if (!batchCodes.length) {
    clearRtAtMarks(); // 补翻完成：清掉各分片的 _rtAt 痕迹
    storeDelete(RETRANS_STATE_KEY);
    return respond(RETRANS_HTML_HEAD + '<h2 style="color:#2e7d32">补翻完成</h2><p>全部 ' + st.total + ' 部已处理' +
      (st.fail ? '，其中 ' + st.fail + ' 部失败保留原文，可再点一次「一键补翻」重试' : '，已全部写入译文缓存') +
      '。</p><p><a href="' + STATUS_URL + '">查看状态</a></p></body></html>');
  }
  const metas = {};
  batchCodes.forEach(function (c) { const m = movieGet(c); if (m) { m._rtAt = st.roundTs; metas[c] = m; } });
  log('retranslate batch ' + (st.done + batchCodes.length) + '/' + st.total + ' n=' + batchCodes.length);

  let emitted = false;
  const finish = function (timeoutFlag) {
    if (emitted) return;
    emitted = true;
    let bok = 0;
    batchCodes.forEach(function (c) {
      const m = metas[c];
      // 成功判定用 !needsTranslate：脏缓存原本就带 _translated=1，若请求 504 失败仍会被误计成功；
      //   只有翻译后不再需要翻译（译文已回填且分类无残留假名）才算成功。
      if (m && !needsTranslate(m)) bok++;
      if (m) { m._rtAt = st.roundTs; movieSet(c, m); } // 打标落盘，本轮不再重复该条
    });
    st.done += batchCodes.length;
    st.ok += bok;
    st.fail += batchCodes.length - bok;
    st.ts = Date.now();
    storeWrite(RETRANS_STATE_KEY, st);
    const remain = st.total - st.done;
    const title = remain > 0 ? (timeoutFlag ? '本批超时，已记录进度' : '补翻进度') : '补翻完成';
    const color = remain > 0 ? '#e65100' : '#2e7d32';
    const msg = '本批成功 ' + bok + ' / ' + batchCodes.length +
      (remain > 0 ? '，剩 ' + remain + ' 部将在下一批继续。' : '，本轮全部处理完毕。');
    if (remain > 0) return respond(retransPage(title, color, st, msg, nextUrl));
    clearRtAtMarks(); // 补翻完成：清掉各分片的 _rtAt 痕迹
    storeDelete(RETRANS_STATE_KEY);
    return respond(retransPage(title, color, st, msg, ''));
  };
  // 看门狗：单批若底层卡住也要给结果页并推进进度，绝不无限挂起。
  later(function () { finish(true); }, RETRANS_WATCHDOG_MS);
  translateMetas(metas, function () { finish(false); },
    TRANS_TIMEOUT_RETRANS_MS, { batchSize: RETRANS_BATCH, concurrency: RETRANS_CONCURRENCY,
      maxChars: RETRANS_MAX_CHARS, ignoreFailCooldown: true, longRetry: TRANS_LONG_RETRY });
}

migrateOldCache();

log('v4.9.19 loaded | backends=' + MT_SERVERS.length + ' [' + backendLabel() + ']' +
    ' | provider=' + (MT_PROVIDER || 'DEFAULT') +
    ' | fallback=' + (MT_FALLBACK ? 'ON' : 'OFF') + ' | actorAvatar=' + (MT_ACTOR_AVATAR ? 'ON' : 'OFF') +
    ' | translate=' + (activeTranslateBackend() === 'index' ? INDEX_MODEL + '→' + DEEPL_TARGET :
                        activeTranslateBackend() === 'deepl' ? 'deepl/' + DEEPL_TARGET : 'OFF') +
                      '(' + (pluginTranslateArgAvailable() ? 'plugin' : 'legacy') + ')' +
    ' | alias=' + (ALIAS_ENABLED ? 'ON' : 'OFF') +
    ' | concurrency=' + MT_CONCURRENCY + ' gap=' + MIN_GAP_MS + '~' + (MIN_GAP_MS + GAP_JITTER_MS) + 'ms' +
    ' | cache=sharded-v11 | revision=31 | image=immutable-1y | cacheTTL=unlimited | artworkCache=' + (artworkCacheOn() ? 'ON' : 'OFF') +
      '(' + (pluginArtworkArgAvailable() ? 'plugin' : 'legacy') + ')' +
    ' | javbusReferer=ON | jdbAppCover=ON | director=' + (SHOW_DIRECTOR ? 'ON' : 'OFF'));

// ============ 顶层分发 ============
const reqUrl = String(($request && $request.url) || '');
const hasResp = !(typeof $response === 'undefined' || !$response || typeof $response.body === 'undefined');
const _hitHost = (reqUrl.match(/^https?:\/\/([^/?#]+)/i) || [null, '?'])[1];
const isManualSearch = reqUrl.indexOf('/api/scrape/v1/search') >= 0;
const isManualMedia = reqUrl.indexOf('/api/scrape/v1/media/batch') >= 0;
if (reqUrl.indexOf('/api/scrape/v1/match/batch') >= 0) {
  log('match/batch HIT | node=' + _hitHost + ' | stage=' + (hasResp ? 'response' : 'request'));
} else if (isManualSearch || isManualMedia) {
  log((isManualSearch ? 'manual search' : 'manual media') + ' HIT | node=' + _hitHost + ' | stage=' + (hasResp ? 'response' : 'request'));
}
const _isJavdbPage = function (p) {
  return new RegExp('^https?://javdb\\.com/' + p + '(?:[?#/]|$)', 'i').test(reqUrl);
};
const ctrlPath = _isJavdbPage('status') ? 'status' :
  _isJavdbPage('clear') ? 'clear' :
  _isJavdbPage('retrans') ? 'retrans' : '';
if (ctrlPath === 'status') {
  handleStatus();
} else if (ctrlPath === 'clear') {
  handleClearCache();
} else if (ctrlPath === 'retrans') {
  handleRetranslate();
} else if (reqUrl.indexOf('image.tmdb.org') >= 0) {
  handleImage();
} else if (isManualSearch) {
  if (hasResp) handleManualSearch(); else $done({});
} else if (isManualMedia) {
  if (hasResp) {
    handleManualMedia();
  } else {
    // request 阶段暂存 items 的 id，供 response 阶段 $request.body 读不到时兜底
    const req = parseJSON(($request && $request.body) || '');
    const items = (req && Array.isArray(req.items)) ? req.items : [];
    const ids = items.map(function (it) { return it && it.id; }).filter(function (x) { return x != null; });
    storeWrite(MANUAL_ID_INDEX + '_req', { ts: Date.now(), ids: ids });
    $done({});
  }
} else if (!hasResp) {
  handleRequest();
} else {
  handleResponse();
}
