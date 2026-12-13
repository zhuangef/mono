// Senplayer-AVScrape.js v4.8.5 — LOON 脚本（http-request + http-response 共用）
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
//   v3.7.2：演职人员栏导演名也保留原文（与演员栏一致，不翻译）。
//   v3.7.3：默认关闭 DeepL 翻译，不向任何第三方上传文本、清空明文 key；
//           即使旧缓存里已有译文也不再显示，标题/简介/类别全部保留日文原文。
//   v4.6.0：新增 B站 Index-Translate 免费公网 API（免 key、OpenAI 兼容、35B-A3B、日译中），
//           取代默认关闭且无 key 的 DeepL 成为默认翻译后端；TRANSLATE_BACKEND 可选 index/deepl/off。
//           用「N| 逐行锚定」一次翻多条并精确对齐，复用原有译文缓存/并发/失败降级；
//           关闭时(off)仍忽略旧缓存译文、不上传文本。注意 index 会把公开元数据上传公网第三方。
//   v4.7.0：翻译字段调整——移除 director/actors（其译文在 buildEntity 从未被读取，属白上传），
//           新增 summary 简介正文翻译（先压成单行避免破坏 N| 锚点；送翻与显示共用 flattenSummary）。
//           演员栏/导演栏仍按历史设计保留原名；标题/片商/系列/分类/简介正文走译文。
//   v4.7.1：演职人员栏默认不再显示导演（SHOW_DIRECTOR=false），只列演员；改 true 可恢复。
//   v4.8.0：缓存只保留译文——译文固化到 meta 主字段、删除 _i18n、标记 _translated；
//           旧缓存带 _i18n 者下次刮削自动重译并迁移；off 时不迁移、已固化条目仍显示译文。
//   v4.8.2：一键重译——翻译失败(_transFail)条目写回缓存持久化，状态页显示「待重译 N 部」并给
//           「一键重译」按钮，走 /javdb-cookie/retrans 批量重译写回；成功清标记、失败保留待下次。
//           重译有 60s 看门狗防卡死；翻译关闭时按钮隐藏。lplugin 需重新导入（新增 retrans 规则）。
//   v4.8.3：一键补翻——重译筛选从「仅 _transFail」放宽到「所有未翻译(!_translated)」条目，
//           刮削时关翻译(off)的条目也能开翻译后单独补翻；用 collectTranslatable 排除无内容条目。
//           状态页「待重译」改名「待翻译」、按钮改名「一键补翻」；路径/retrans 不变，不用重新导入 lplugin。
//   v4.8.4：翻译开关移入 LOON 插件设置页原生 [Argument] switch（translate，默认 true=开启）。
//           脚本读 $argument.translate 经 activeTranslateBackend() 统一：关→off、开→用代码常量后端、
//           未传参(未重导 lplugin)→回退常量。启动日志 translate=...(plugin/legacy)。lplugin 需重新导入（新增 [Argument] + 各规则 argument）。
//   v4.8.5：预览剧照落盘开关移入 LOON 插件设置页原生 [Argument] switch（artworkCache，默认 true=落盘）。
//           只控制详情页预览剧照(-pN-)：开→immutable 落盘、关→no-store 不落盘省空间；
//           posterThumb 竖版海报 / cover 横版封面(-c) / 演员头像(-a) 始终落盘不受影响。
//           脚本经健壮的 pluginArg() 读取（兼容 $argument 为对象/数组/标量），优先级插件开关>默认值true。
//           lplugin 需重新导入（新增 artworkCache switch + 各规则 argument 追加第二参数）；状态页显示当前值。
//   v4.8.1：简介(overview)不再写入片商/系列，只保留「简介：summary」正文（标题/分类不变）。
//   v3.7.6：标题 = 番号 + 标题 + 分类；SenPlayer 简介弹窗会自拼 [title] 在 overview 前，
//           故 overview 不放番号+标题，避免重复。
//   v3.7.8：summary 含换行时压成单行再拼进 overview（中日文断行直接接上，西文断行补空格，<br> 去掉）。
//   v3.7.14：演员名归一走自建别名表 actor-aliases.txt（JavDB 有码+无码演员列表提取，规范名=JavDB 显示名）；
//           未覆盖/歧义名保持原名，结果按演员逐个缓存，拉取失败保持原名、不阻断刮削。
//   v3.7.15：清洗演员名脏数据：FANZA 括号别名「河北彩花（河北彩伽）」（连混入的广告 JS 一并剔除），
//           MGS「白鳥麻央 22歳 大学生」(名字+年龄+身份)、多人空格串；按空格拆多人、去年龄/身份/括号备注，
//           头像与别名归一走干净名，新刮削与老缓存都生效（头像 key 同步迁移）。
//   v3.7.16：MGS 身份词改为以年龄锚点截断，不再依赖身份词表穷举：
//           「瀧本雫葉さん 27歳 AV女優」->「瀧本雫葉さん」（AV女優/OL 等身份在年龄后一律丢弃），
//           前导 tab 一并归一；多人串(不带年龄)仍按空格逐个拆。
//   v3.8.0：新增「手动匹配」单番号重新刮削：拦截 search + media/batch 两个端点，
//           仅当搜索词是番号(严格识别)时用 MetaTube 结果替换；非番号关键词原样放行、不影响正常影片。
//           media/batch 用 search 阶段写入的 伪id->番号 映射找回番号、生成 transportVersion 2 实体。
//           lplugin 需重新导入（新增 AVScrape-Search/MediaReq/MediaResp 三条规则）。
//   v3.8.1：修复手动匹配点击搜索结果「匹配保存失败」：search 的 providerId 用查询番号算、
//           但 buildEntity 用后端返回番号算 entityKey，番号被模糊匹配成别的片时两者 id 不一致，
//           SenPlayer 按 id 找不到实体。现统一用查询番号作 id 基准；并对刮到的番号做严格校验，
//           与查询番号不符一律放行（如搜 ONED-314 返回 NHDTC-01401 不再错配）。
//   v3.9.0：手动匹配搜索改为列出 MetaTube 全部精确源（FANZA/MGS/JAV321/JavBus…）供选择，
//           每个源独立伪 id = hash(番号|provider|源id)，标题带 [源名] 标记；点击后用选中源
//           拉详情生成实体，entityKey 直接用该伪 id（与 results[0].id 一致）。非番号/无精确源放行。
//   v4.0.0：新增 JavDB 网页兜底源。MetaTube 全部源都搜不到番号时（自动刮削 fetchMetaTube 的
//           notfound 分支、手动匹配 manualSearchSources 无精确源），改用 JavDB 匿名网页抓取
//           （/search 找详情 -> /v/<slug> 解析标题/演员/封面/预览/片商/评分），解析成与 mapMovieInfo
//           对齐的 meta 后走原有 buildEntity。两域名(javdb.com/javdb582.com)轮换、结果按番号缓存。
//           兜底请求量极小，不引入 Cookie 捕获。
//   v4.1.0：手动匹配改为默认总是把 JavDB 结果加入候选列表（不再只在 MetaTube 无精确源时才兜底）：
//           manualSearchSources 拉完 MetaTube 全部精确源后，无条件再抓一次 JavDB 追加为 [JavDB] 候选，
//           用户可在多个源之间自由选择；JavDB 抓取失败则保持 MetaTube 源列表不变。自动刮削的 JavDB
//           兜底逻辑不变（仍仅在 MetaTube 全部无结果时触发）。
//   v4.2.0：JavBus 图片不再置空丢弃。javbus.com 是防盗链 403——请求带同源 Referer 即可正常 200，
//           故改为在图片回图(handleImage)时按域名补 Referer + UA 取回字节，封面/竖图/详情页预览图
//           全部保留；移除 isBlockedImage 的各处置空与过滤逻辑。
//   v4.2.1：① 回图手动跟随 3xx 重定向（DMM jp-N.jpg 预览图 302 到 pics.dmm.com，旧版当失败）；
//           ② 搜索无精确番号时不再保留模糊结果，改为继续下一查询词并最终走 JavDB 兜底
//           （避免 KV-151 错取 KVDD-151、XV-463 错取 PXVR-463 且不兜底）。
//   v4.2.2：① JavDB 兜底改串行队列（批处理多番号同时兜底会撞 JavDB 限流而全部失败，
//           导致 KV-151/XV-463 单刮成功、合刮被丢弃）；429/503 也改走兜底而非直接放弃。
//           ② JavBus 源从详情页 #sample-waterfall 抓可正常显示的 pics/sample 预览图，
//           覆盖 MetaTube 返回的失效 DMM jp-N.jpg 占位图（如 MSFH-007）。
//   v4.2.3：番号末尾副本标记截断——文件名带 "(1)" / "（1）" / "_1" / "_2" 时，
//           刮削只取括号/下划线之前的主体番号（如 KV-151_1 -> KV-151、ABP-984(1) -> ABP-984）。
//           在 normalizeCode 删除下划线、manualCodeFromQuery 把 _ 换成 - 之前先剥离，
//           避免被黏成 KV-1511 或误判成多段番号；自动刮削与手动匹配均生效。
//   v4.2.4：副本截断补强——先去文件扩展名（ADN-006(1).mp4 的 (1) 否则被扩展名挡在中间剥不到）；
//           副本括号只认纯数字内容（避免把 [ADN-006] 番号外壳当副本剥掉），并在末尾单独去外壳括号。
//   v4.2.5：兼容新版 SenPlayer 的 match/batch 请求结构 items[].members[]（type=tv, episode=N）——
//           番号与 member.id 都挂在 member 上，旧代码只认 item 上的字段导致全部跳过、根本不进源搜索。
//           现在逐 member 识别番号、member.id 对应 results[].id，老结构仍兼容。
//   v4.2.6：JavBus 预览图改为优先用 #sample-waterfall/a 的 href 大图（高质量），
//           探测失效（302 到 now_printing / 404 / 超时）才降级用同 <a> 内 pics/sample 缩略图；
//           自动刮削 + 手动匹配都走 fetchJavbusSamples。解析不到配对则退回整页扫 sample。
//   v4.2.7：预览图状态判定从「逐张探测」改为「只探测第一张大图」——同一详情页预览图来自同一批、
//           状态一致，第一张有效则整批用大图、失效则整批降级 sample，省去 19 次多余探测请求。
//   v4.2.8：JavDB 源只保留女演员——用 ♀ 符号/红色字体 class 判定女演员，丢弃男演员；
//           一个女演员都识别不到时降级退回全演员，避免页面结构变化导致漏数据。
//   v4.2.9：统一手动匹配与自动刮削的实体身份——手动匹配 entityKey 从「hash(番号|源)」
//           改回「hash(番号)」，与自动刮削一致，消除同一番号双实体（删除不干净、再次刮削
//           「已匹配跳过」但媒体库无数据）。result.id 仍用源伪 id 供点选、revision 仍按源区分。
//   v4.3.0：修复 v4.2.9 引入的「匹配保存失败」回归。SenPlayer 手动匹配按 result.id 拼
//           tmdb:movie:<id>:<lang> 去 entities 找实体，要求 entityKey 的 id == result.id。
//           v4.2.9 把 entityKey 改成番号 hash 破坏等式（4.zip 抓包：请求 id=962548440，
//           替换后 entityKey 却成 956455873），SenPlayer 找不到实体 -> 保存失败。
//           现回退：手动匹配 entityKey 恢复用源伪 id（与 result.id 一致）。双实体的副作用
//           改由「删除时按番号清理同组实体」处理，不再牺牲 entityKey 一致性。
//   v4.4.0：修复「手动匹配的视频再次自动刮削被判『已匹配跳过』但媒体库无数据」。
//           根因（5.zip/6.zip 抓包）：① 身份分裂——自动刮削(match/batch, v3)用「番号 hash」
//           作 entityKey，手动匹配 v4.3.0 用「源伪 id」，同一番号两套身份，客户端据残留身份
//           判『已匹配』跳过；② 协议不匹配——manual media 强制 transportVersion=2 且把
//           components 写成字典，而 v3 请求要的是 components 数组 + {name,index} 引用，
//           结构被改坏 -> 空壳；③ LOON App「清除脚本数据」抹掉 伪id->番号 映射后不可还原。
//           修复：按 transportVersion 分流——v3 下手动匹配 entityKey 统一用「番号 hash」
//           （与自动刮削同一身份），components 用数组/index、图片用原始 $tmdb；v2 下保持
//           源伪 id + 字典/revision + tmdbToV2（4.zip 已验证）；不再强制改 transportVersion。
//           同时去掉伪id映射 24h 过期、状态页清缓存不再删身份映射，降低映射丢失概率。
//   v4.5.0：JavDB 源图片替换为「JavDB APP CDN 无水印封面」（参考 laosiji-new.js）。
//           JavDB 网页版 /covers/ /thumbs/ 图带水印；APP 走独立 CDN，返回「首字节 XOR」加密图片。
//           handleImage 回图时，JavDB 图片 URL 先转 https://tp.spfcas.com/rhe951l4q/{covers|small_covers}/<name>/<file>.jpg，
//           取回字节后按首字节 XOR 解密得无水印大图（magic bytes 校验），成功即回图；失败/非 JavDB 源一律降级原流程。
//           实测 YnY86：CDN 200(136150B)，首字节 0x29，XOR 解码得完整 800x536 无水印 JPEG。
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
// ---- 翻译（v3.7 DeepL / v4.6.0 新增 B站 Index-Translate 免费 API） ----
// TRANSLATE_BACKEND：'index'=B站免费API(默认) / 'deepl'=DeepL / 'off'=关闭。
//   'off' 时不向任何第三方上传文本；未翻译过的条目保留原文。
// - 把 MetaTube 返回的日文 标题 / 片商·系列 / 类别标签 / 简介正文 翻成简体中文（演员/导演名保留原名）。
// - v4.8.0：译文直接固化到 meta 主字段，缓存只保留译文（不再原文+译文双份）；同一部片只翻一次，
//   失败保留原文不阻断。旧缓存带 _i18n 者下次刮削自动迁移为只留译文。
// B站 Index-Translate（https://github.com/bilibili/Index-Translate）：
//   免费公网、免 key、OpenAI 兼容；35B-A3B 旗舰，覆盖 150 语种含日语。
//   端点 chat/completions；用「N| 逐行锚定」提示词一次翻多条并精确对齐。
//   注意：这是公网第三方服务，开启后会把公开元数据(番号/片商/演员等)上传。
const TRANSLATE_BACKEND = 'index';    // 'index' | 'deepl' | 'off'（代码默认/兜底后端）
// v4.8.4：翻译开关可在 LOON 插件设置页用原生 [Argument] switch 控制（translate，默认 true=开启）。
//   为避免「二态开关」与「三态常量」冲突，统一走 activeTranslateBackend()：
//   - 插件开关关(false) → 强制 off（零上传、保留原文）
//   - 插件开关开(true)  → 用代码常量 TRANSLATE_BACKEND 选后端（默认 index）
//   - 未传该参数（未重导 lplugin / 老环境）→ 回退代码常量（保持默认开启现状）
//   这样普通用户不用改 JS，在插件界面即可一键开关翻译；脚本常量仍是高级兜底与后端选择。
// v4.8.5：健壮读取插件 [Argument] 传参。LOON 不同版本/不同参数个数下 $argument 形态不一：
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

// ============ 预览剧照落盘开关（v4.8.5） ============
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
const INDEX_BATCH = 30;               // 单次请求最多文本条数（逐行锚定，不宜过大）
// DeepL（保留兼容：TRANSLATE_BACKEND='deepl' 时启用，需自己填 key）
const DEEPL_KEY = '';                 // DeepL 明文 key：不提交公开仓库
const DEEPL_API = 'https://api-free.deepl.com/v2/translate';
const DEEPL_TARGET = 'ZH-HANS';       // 译文缓存 key（两个后端共用该槽位）
const DEEPL_SOURCE = 'JA';            // DeepL 强制源语言，避免日文人名误判成中文
const DEEPL_BATCH = 50;               // DeepL 单请求文本条数上限
const TRANS_CONCURRENCY = 3;          // 同时发出的翻译请求数（避免被风控/限流）
const TRANS_MIN_GAP_MS = 120;         // 相邻翻译请求最小间隔
const TRANS_TIMEOUT_MS = 30000;       // 单次翻译超时（大模型 30s 更稳）
const SHOW_DIRECTOR = false;          // v4.7.1：演职人员栏是否显示导演；默认关闭，只显示演员
// ---- 演员名归一（v3.7.14，自建别名表） ----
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
// ---- 演员名清洗（v3.7.16）----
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
// 手动匹配伪 id -> {code, provider, sid, lang, ts}。v3.9.0 起每个源独立伪 id；
// 旧映射只有 {code, lang, ts}（无 provider），media 阶段自动兼容走单源逻辑。
const MANUAL_ID_KEY = 'avs_manual_id_v1_';
const MANUAL_ID_INDEX = 'avs_manual_id_v1_index';         // 手动匹配伪 id 索引（仅统计用，v4.4.0 起清缓存不再删它）
// v4.4.0：伪 id->番号 映射是「手动匹配的身份索引」，不是刮削缓存。旧版 24h 过期会让
// 手动匹配隔天在 media/batch 找不到映射 -> passthrough -> 空壳。改为长期有效（随覆盖更新）。
const MANUAL_TTL_MS = 3650 * 24 * 3600 * 1000;           // 伪 id 映射有效期 10 年（等同长期）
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

// ============ 翻译统一层（v4.6.0 / v4.8.4 支持插件开关） ============
// 是否启用翻译：受 activeTranslateBackend() 决定（插件开关 + 代码常量）。
function translateEnabled() { const b = activeTranslateBackend(); return b === 'index' || b === 'deepl'; }
function backendName() {
  const b = activeTranslateBackend();
  return b === 'index' ? 'B站Index-Translate' :
         b === 'deepl' ? 'DeepL' : '关闭';
}
// 统一入口：按后端分发；失败统一返回 null（调用方保留原文）。
function translateTexts(texts, cb) {
  const b = activeTranslateBackend();
  if (b === 'index') return indexTranslate(texts, cb);
  if (b === 'deepl') return deeplTranslate(texts, cb);
  return cb(null);
}

// B站 Index-Translate 免费 API：OpenAI chat/completions，逐行锚定批量翻译。
// 提示词要求「每行只输出译文、保持 N| 锚点」；解析时按 ^\s*N\| 还原顺序与行号。
// 行数不符/缺锚点时尽力按锚点回填，实在对不上返回 null（保留原文，不阻断刮削）。
function indexTranslate(texts, cb) {
  if (_deeplDisabled || !texts || !texts.length || typeof $httpClient === 'undefined' || typeof $httpClient.post !== 'function') return cb(null);
  const lines = texts.map(function (t, i) { return (i + 1) + '| ' + String(t); }).join('\n');
  const prompt = '把下面每一行文本翻译为' + INDEX_TARGET + '。逐行对应输出，保留每行的 "N| " 编号前缀，' +
                 '每行只输出该行的译文，不要解释、不要合并行、不要改变行数。\n\n' + lines;
  const body = JSON.stringify({
    model: INDEX_MODEL,
    enable_thinking: false,
    temperature: 0,
    messages: [{ role: 'user', content: prompt }]
  });
  let attempt = 0, settled = false;
  const finish = function (out) { if (settled) return; settled = true; cb(out); };
  const retryOrFail = function (status) {
    if (attempt < 2 && (status === 0 || status === 429 || status >= 500)) {
      log('index translate retry status=' + status + ' attempt=' + attempt);
      return later(send, 600 * attempt);
    }
    log('index translate failed status=' + status + ' n=' + texts.length);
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
    const outs = texts.map(function (t, i) {
      const v = byNo[i + 1];
      return (v && v !== '') ? v : t; // 缺行/空行保留原文
    });
    return outs;
  };
  const send = function () {
    attempt++;
    let done = false;
    later(function () { if (!done) { done = true; retryOrFail(0); } }, TRANS_TIMEOUT_MS);
    try {
      $httpClient.post({
        url: INDEX_API,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Senplayer-AVScrape/4.6'
        },
        body: body,
        timeout: TRANS_TIMEOUT_MS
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

// ============ DeepL 翻译（v3.7，TRANSLATE_BACKEND='deepl' 时兼容保留） ============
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
    later(function () { if (!done) { done = true; retryOrFail(0); } }, TRANS_TIMEOUT_MS);
    try {
      $httpClient.post({
        url: DEEPL_API,
        headers: {
          'Authorization': 'DeepL-Auth-Key ' + DEEPL_KEY,
          'Content-Type': 'application/json',
          'User-Agent': 'Senplayer-AVScrape/4.6'
        },
        body: body,
        timeout: TRANS_TIMEOUT_MS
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
// v4.7.0：抽成共用函数——收集翻译与最终显示都走它，保证「送翻的文本」与「显示的文本」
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
// 从 meta 收集需要翻译的短文本，保留位置以便回填。
// v4.7.0：
//   · 移除 director / actors —— 这两类译文在 buildEntity 里从未被读取（演员栏/导演栏
//     按历史设计保留原名），送去翻译只是白上传+耗额度，故不再收集。
//   · 新增 summary（简介正文）—— 先压成单行，避免内嵌换行破坏 index 的「N| 逐行锚定」
//     （一条多行文本会被当成多条、导致译文错位/丢失）。
function collectTranslatable(meta) {
  const out = [];
  const add = function (key, idx, val) {
    const s = String(val == null ? '' : val).trim();
    if (s) out.push({ key: key, idx: idx, text: s });
  };
  add('title', -1, meta.title);
  add('studio', -1, meta.studio);
  add('series', -1, meta.series);
  add('summary', -1, flattenSummary(meta.summary));
  (meta.categories || []).forEach(function (g, i) { add('categories', i, g); });
  return out;
}
// v4.8.0：译文直接固化到 meta 主字段（缓存只保留译文，不再另存原文+译文两份）。
//   - 写回后删除 _i18n，并标记 _translated=1，避免缓存命中时被重复翻译。
//   - 未返回/为空的项保留原值（原文），不丢数据。
//   - 演员/导演名从不翻译，主字段本就是原名，不受影响。
function applyTranslated(meta, list, outs) {
  list.forEach(function (x, i) {
    const t = String(outs[i] == null ? '' : outs[i]).trim() || x.text;
    if (x.key === 'categories') {
      if (!Array.isArray(meta.categories)) meta.categories = [];
      meta.categories[x.idx] = t;
    } else if (x.key === 'actors') {
      // 兼容旧调用（现已不收集 actors）：演员名保持原名，不写入译文。
    } else {
      meta[x.key] = t; // title / studio / series / summary
    }
  });
  if (meta._i18n) delete meta._i18n;
  if (meta._transFail) delete meta._transFail; // v4.8.2：翻译成功后清除失败标记
  meta._translated = 1;
}
// 批量翻译 metas（含缓存命中与本次新刮的），按批次切块、TRANS_CONCURRENCY 并发。
function translateMetas(metas, cb) {
  if (!translateEnabled() || _deeplDisabled) return cb();
  const batchSize = activeTranslateBackend() === 'deepl' ? DEEPL_BATCH : INDEX_BATCH;
  const codes = Object.keys(metas).filter(function (c) {
    const m = metas[c];
    // v4.8.0：只跳过已固化译文的条目（_translated）。旧缓存虽带 _i18n 但主字段仍是
    //   原文，需重新翻译一次把译文固化到主字段并删除 _i18n（顺带补上 summary 译文）。
    return m && !m._translated;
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
    if (cur.length && curN + e.list.length > batchSize) { chunks.push(cur); cur = []; curN = 0; }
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
    translateTexts(texts, function (outs) {
      try {
        if (outs) {
          let p = 0;
          chunk.forEach(function (e) {
            applyTranslated(metas[e.code], e.list, outs.slice(p, p + e.list.length));
            p += e.list.length;
            movieSet(e.code, metas[e.code]); // 译文随分片缓存，下次刮削零请求
          });
        } else {
          log('translate skip for ' + chunk.length + ' movies (keep original)');
          // v4.8.2：翻译失败条目打 _transFail 标记并写回缓存，供状态页统计「待重译」与一键重译。
          chunk.forEach(function (e) {
            const m = metas[e.code];
            if (m) { m._transFail = 1; movieSet(e.code, m); }
          });
        }
      } catch (e) { log('translate apply error ' + e); }
      if (--left <= 0) return done();
      run();
    });
  };
  const n = Math.min(TRANS_CONCURRENCY, chunks.length);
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
// ============ 演员名归一（v3.7.14，自建别名表 actor-aliases.txt） ============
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
  fetchAliasTable(function (text) {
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
// v4.2.4：番号副本标记截断——文件名常见 "xxx(1)" / "xxx（1）" / "xxx_1" / "xxx_2"，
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
    // v4.2.5：新版 match/batch 用 items[].members[] 嵌套，member.id 对应 results[].id。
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

// ---------- 图片防盗链/竖版海报修正（v4.2.0） ----------
// javbus.com 图片有防盗链：请求不带 Referer 时 /pics/cover/*、/pics/sample/* 均 403；
// 带同源 Referer(https://www.javbus.com/) + 浏览器 UA 即可正常 200（与主流抓取器代理方案一致）。
// v4.2.0 起不再置空丢弃，改为在回图(handleImage)时按域名补 Referer 取回字节。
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
// ---------- JavDB APP CDN 无水印封面（v4.5.0，参考 laosiji-new.js） ----------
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

// ---------- 演员名清洗（v3.7.16） ----------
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
    actors: cleanActors(m.actors),           // v3.7.16：从源头清洗脏演员名
    categories: pick(m.genres),
    studio: String(m.maker || '').trim(),
    series: String(m.series || '').trim(),
    director: String(m.director || '').trim(),
    cover: cover,
    posterThumb: thumb,                  // 竖图优先（DMM ps 图）
    previews: pick(m.preview_images),  // v4.2.0：javbus 预览图带 Referer 回图，不再过滤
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
    // v4.0.0：MetaTube 全部源都无结果时，改搜 JavDB 兜底（匿名网页抓取，请求量极小）。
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
        // v4.2.2：429/503 不再直接放弃整个番号——批处理并发时容易撞后端限流，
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
      // v3.7.1：fallback=true 会把数据库中「模糊命中」的其他番号也带回来
      //（实测查 BBI-174 会混入 ENDX-56x / NPS-4xx）。只保留番号精确匹配的项：
      // 既避免取错主源，也避免补预览图时从无关影片借图。
      // v4.2.1：没有精确项时不再保留模糊列表——否则查 KV-151 会错取 KVDD-151、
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
        // v3.7.1：FANZA 详情把 thumb_url 给成横版 pl.jpg，转成竖版 ps.jpg 才有海报缩略图。
        meta.posterThumb = dmmPortrait(meta.posterThumb);
        // v4.2.0：javbus.com 图不再置空——回图层已自动补 Referer，原图可正常显示。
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
                  const usable = pickStrings(cm.preview_images);  // v4.2.0：javbus 图可带 Referer 回图，不再排除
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
        // v4.2.6：JavBus 预览图优先用 #sample-waterfall/a 的 href 大图，探测失效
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
  // v3.8.1：id 可由调用方指定。手动匹配时传「用户查询番号」，保证 search 结果的
  // providerId 与 media/batch 的 entityKey/entities key 用同一个番号算，SenPlayer 才能
  // 按 id 在 entities 里找到实体（否则后端模糊返回别的番号会算出不同 id -> 保存失败）。
  // v3.9.0：多源时直接传 forceId（每个源独立伪 id），不再由番号 hash 推导。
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
  // v4.8.0：译文已在 translateMetas 固化到 meta 主字段，缓存只保留译文，不再读 _i18n。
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
  // v3.7.6：SenPlayer 简介弹窗会把 title 以 [title] 形式拼在 overview 前（实测确认，与 originalTitle 无关），
  // 故 overview 不再放番号+标题，否则番号标题会在弹窗里出现两遍。
  // v4.8.1：按需求去掉片商/系列——overview 只保留简介正文（简介：summary），不再写 片商：X；系列：X。
  const overviewParts = [];
  // v4.7.0：简介正文纳入翻译——优先用译文（tv('summary')），未翻译/关闭时回退原文。
  // 译文/原文都过同一份 flattenSummary（幂等），保证显示与送翻的文本一致、且始终单行。
  const summaryText = flattenSummary(tv('summary', null, meta.summary));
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
  // v4.7.1：演职人员栏默认不显示导演（SHOW_DIRECTOR=false），只列演员。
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

// ============ 手动匹配：单番号重新刮削（v3.8.0，v3.8.1 修保存失败，v3.9.0 列全部源） ============
// SenPlayer 手动匹配走两个独立端点，与自动刮削的 match/batch 不同：
//   1) GET  /api/scrape/v1/search?query=<名称>...   -> 搜索结果列表
//   2) POST /api/scrape/v1/media/batch  {items:[{id:<providerId>}]} -> 实体详情
// 只在 query 是「番号」时接管：search 用 MetaTube 结果替换；media/batch 用伪 id 映射
// 找回番号、生成实体。非番号关键词、未映射的 id 一律原样放行，不影响正常影片。
// 新版响应为 transportVersion 2：components 是 hash->内容 的字典、图片用 identity/sources。

// 严格番号识别：单 token、含数字、标准连字符番号(可多段)或短 字母+数字；
// 普通片名(含空格)与「片名-年份」放行（见文件末尾自测）。
function manualCodeFromQuery(query) {
  // v4.2.3：先截断 "xxx(1)" / "xxx_1" 副本后缀，再做 _ -> - 归一化，
  // 否则 "KV-151_1" 会变成 "KV-151-1" 被误判为多段番号。
  let s = stripCopySuffix(query).toUpperCase();
  if (!s) return null;
  let norm = s.replace(/[\s._]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (!norm || norm.length > 24) return null;
  if (!/\d/.test(norm)) return null;
  if (/^[A-Z]{3,12}-(?:19|20)\d{2}$/.test(norm)) return null; // Shinjuku-2009 之类
  const hasDash = norm.indexOf('-') >= 0;
  const compact = /^[A-Z]{2,8}\d{2,6}$/.test(norm);
  if (!hasDash && !compact) return null;
  const code = normalizeCode(norm);
  if (!code) return null;
  return { code: code, raw: norm };
}
// 取 meta：优先缓存，否则刮削并写缓存；统一清洗演员名 + 归一后回调。
// v3.8.1：严格番号校验——fetchMetaTube 的 fallback 模糊兜底可能返回别的番号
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
// v3.9.0：按番号拉 MetaTube 搜索到的「全部精确源」，不去详情、不设 provider 限制，供手动匹配列表选择。
// cb(sources) — sources: [{provider, sid, title, releaseDate, cover, thumb, home}]；番号无精确源时 cb([])。
// v4.1.0：抓 JavDB 并包装成 provider='JavDB' 候选源。手动匹配默认总是追加（不再仅在 MetaTube 无结果时兜底）。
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
    // v4.0.0：JavDB 作为兜底；v4.1.0：改为默认总是追加（MetaTube 有/无结果都带上 JavDB）。抓取失败则保持 MetaTube 源不变。
    jdbSource(code, function (jdbSources) {
      const hasJdb = sources.some(function (s) { return s.provider === 'JavDB'; });
      const all = hasJdb ? sources : sources.concat(jdbSources);
      log('manual sources ' + code + ' -> ' + all.length + ' total source(s) (incl JavDB)');
      cb(all);
    });
  });
}
// v3.9.0：源专属伪 id = hash(番号|provider|源id)，冲突时顺延，保证每个源独立且可稳定找回。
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
// v3.9.0：按用户选中的源拉详情（绕过 fetchMetaTube 的「取首个源」），严格校验番号后回调 meta。
function manualGetMetaFromSource(code, provider, sid, cb) {
  // v4.0.0：JavDB 兜底源优先复用搜索阶段缓存（movieGet(code)），无缓存再抓网页。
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
    // v4.2.0：javbus 图不再置空，回图层补 Referer 正常显示。
    // v4.2.6：JavBus 优先用 href 大图，失效才降级 sample 缩略图。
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

// ============ JavDB HTML 源（v4.0.0 兜底，v4.1.0 手动匹配默认带上） ============
// 自动刮削：MetaTube 全部源都搜不到时作兜底；手动匹配：作为候选源之一默认加入。
// 从旧版 v2.17 移植精简解析链路（匿名、不带 Cookie；请求量小，两域名轮换）。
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
// v4.2.8：JavDB 只保留女演员，丢弃男演员。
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
  // v4.2.8：JavDB 只保留女演员。优先用性别标记（♀/红色字体）筛出女演员；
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
// v4.2.7：JavBus 详情预览图——优先用 #sample-waterfall/a 的 href（点开的大图，质量高）。
// 只探测第一张大图：同一详情页的预览图来自同一批、状态一致，第一张失效
//（302 到 now_printing 占位图 / 404 / 超时）则整批降级用同 <a> 内 <img src> 的
// pics/sample/*.jpg（javbus 页面可正常显示的缩略图），否则整批用大图。自动刮削 + 手动匹配都走这里。
// 解析不到配对时退回整页扫 pics/sample（v4.2.2 行为）。callback 返回最终 URL 数组，失败静默。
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
      // 解析不到配对：退回整页扫 pics/sample（v4.2.2 行为）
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
      // v4.2.7：只探测第一张大图。同一详情页的预览图来自同一批、状态一致，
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
// v4.2.2：JavDB 兜底串行队列。批处理时多个无精确源番号（如 KV-151/XV-463）会同时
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
  // v3.9.0：按「源伪 id」逐个取数（每个源独立），旧映射（无 provider）仍按番号取。
  const metas = {};
  let left = ids.length, emitted = false;
  const assemble = function () {
    if (emitted) return;
    emitted = true;
    const data = resp.data;
    // v4.4.0：协议自适应。后端两个端点/不同客户端版本会返回 v2（components 字典）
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
      // v4.4.0：身份基准按协议版本分流（见头部 v4.4.0 说明）。
      //  - v3（6.zip / 新版）：SenPlayer 用 result.entityKey 字段定位实体，自动刮削(match/batch)
      //    也是 v3 且用「番号 hash」作身份。手动匹配若继续用源伪 id，就成了同一番号两套身份，
      //    再次刮削时客户端因残留身份判「已匹配跳过」。故 v3 下统一用「番号 hash」，
      //    与自动刮削完全一致（不传 forceId，buildEntity 走 hashNum(code) 分支）。
      //  - v2（4.zip / 旧版）：SenPlayer 用 result.id 拼 entityKey 定位实体，必须三者 id 一致，
      //    仍传 forceId=源伪 id（v4.3.0 已验证可保存），避免重现 4.zip「匹配保存失败」。
      const built = isV3
        ? buildEntity(meta, { language: rec.lang || 'zh-CN' }, rec.code)
        : buildEntity(meta, { language: rec.lang || 'zh-CN' }, rec.code, Number(id));
      // v4.4.0：组件结构按协议分流——
      //  v3：components 是数组，实体内用 {name,index} 引用，图片用原始 {$tmdb}（与自动刮削 emit() 完全一致，
      //      cap5 已验证 SenPlayer 按此结构保存成功，且 result.id≠entityKey.id 也能落库）；
      //  v2：components 是 hash->内容 字典，实体内用 {name,revision} 引用，图片用 tmdbToV2 的 identity/sources
      //      （4.zip 旧客户端结构，v4.3.0 已验证可保存）。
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
        const revBase = id; // v3.9.0：用源伪 id 作 revision 基准，避免同番号多源引用冲突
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
      // v4.4.0：v3 下 entityKey 已统一为「番号 hash」（与自动刮削一致），与原始空壳的源伪 id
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
    // v4.4.0：不再强制改成 v2。v3 请求必须原样回 v3（保持 components 数组/index），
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
      manualGetMeta(rec.code, got); // 兼容 v3.8.1 旧映射（只有 code/lang）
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
  const isPreview = m[2] === 'p';   // v4.8.5：-pN- 预览剧照受落盘开关控制；其余始终落盘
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
    // v4.2.0：javbus 图已改为带 Referer 回图，不再需要「改用预览图兜底」；
    // 保留 cover 作为海报取图失败时的常规 fallback（302 前再试一次另一张图）。
    let fallback = isPoster && hit && hit.meta && hit.meta.cover && hit.meta.cover !== cover ? hit.meta.cover : null;
    log('image serve ' + code + (m[2] === 'a' ? ' actor' : '') +
      (isPreview ? (' preview/' + (artworkCacheOn() ? 'immutable' : 'no-store')) : ''));
    // v4.2.0：javbus 图带同源 Referer + UA 回图（防盗链），其他源不带头。
    // v4.2.1：手动跟随 3xx 重定向——DMM 预览图(jp-N.jpg)常 302 到 pics.dmm.com 实际 CDN，
    //         旧版非 200 就 302 回原 URL 让 SenPlayer 直连（同样拿不到），详情预览图全挂。
    //         改为在 LOON 端跟到最终字节再回传；跨域名时按新 URL 重算 Referer。
    // v4.5.0：无水印封面响应头（APP CDN 解码后的字节可能是 jpeg/png/webp）。
    const imgDone = function (bytes, mime) {
      // v4.8.5：仅预览剧照(-pN-)在落盘开关关闭时发 no-store 让 SenPlayer 不落盘；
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
    // v4.5.0：JavDB 源图优先走 APP CDN 拿无水印封面（首字节 XOR 加密），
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
    // v4.2.1：脏缓存自检——老版本"无精确项时保留模糊结果"会把 KVDD-151 当成 KV-151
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

  // v3.7：先翻译（标题/简介字段/类别），再组装实体；译文随分片缓存，翻译失败保留原文。
  let emitted = false, translating = false;
  const finalize = function () {
    if (emitted || translating) return;
    // v3.7.16：组装实体前清洗演员名脏数据（新鲜刮削与缓存命中都覆盖，幂等）。
    // v3.7.9：随后做演员名归一，失败保持原名。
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
  // v4.8.3：统计待翻译条目数——所有未翻译且有可翻译内容的条目（含刮削时没开翻译的）
  let nRetrans = 0;
  if (translateEnabled()) idx.forEach(function (code) {
    const m = movieGet(code);
    if (m && !m._translated && collectTranslatable(m).length) nRetrans++;
  });
  const body = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>MetaTube 刮削状态</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">' +
    '<h2>MetaTube 刮削状态</h2>' +
    '<p style="padding:10px;border-radius:8px;background:#e3f2fd">刮削源为 <b>MetaTube Server</b>：' +
    MT_SERVERS.length + ' 个后端自动故障切换。演员头像来自 Gfriends。</p>' +
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    statusRow('后端状态', backendLabel()) +
    statusRow('搜索源', MT_FALLBACK ? (MT_PROVIDER || '服务端默认（跨源优先级）') : (MT_PROVIDER || '指定源未设置')) +
    statusRow('演员头像', MT_ACTOR_AVATAR ? '开启' : '关闭') +
    statusRow('演员名归一', ALIAS_ENABLED ? '开启（自建别名表，JavDB 显示名）' : '关闭') +
    statusRow('翻译', (!translateEnabled() ? '关闭' : _deeplDisabled ? '已停用（失败）' : '开启 → ' + backendName() + '（标题/片商/系列/类别/简介正文 → ' + DEEPL_TARGET + '）') +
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
    statusRow('缓存有效期', '30 天') +
    '</tbody></table>' +
    '<h3>操作</h3><p style="margin-top:8px">' +
    (translateEnabled() ? '<a href="' + NEW_BASE + '/retrans">🔁 一键补翻' + (nRetrans ? '（' + nRetrans + ' 部）' : '') + '</a>　·　' : '') +
    '<a href="' + NEW_BASE + '/clear">🗑️ 清空缓存（强制重新刮削）</a>　·　' +
    '<a href="' + NEW_BASE + '/status">刷新状态</a></p>' +
    (translateEnabled() ? '<p style="color:#888;font-size:13px">一键补翻：把所有未翻译的影片（刮削时关翻译的、翻译失败保留原文的）重新翻译并写入缓存，成功后下次打开即为中文，无需重新刮削。</p>' : '') +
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
  // v4.4.0：手动匹配的 伪id->番号 映射是「身份索引」，不是刮削缓存，清缓存不再删除。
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
      '<p><a href="' + NEW_BASE + '/status">查看状态</a></p></body></html>' } });
}
// v4.8.2：一键重译——把缓存里翻译失败(_transFail)的条目重新翻译并写回。
// 处理所有「未翻译」条目（含刮削时关翻译、翻译失败保留原文的）；成功固化译文，失败保留待下次。
function handleRetranslate() {
  const htmlHead = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>补翻结果</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">';
  const done = function (title, color, msg) {
    return $done({ response: { status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      body: htmlHead + '<h2 style="color:' + color + '">' + title + '</h2><p>' + msg + '</p>' +
        '<p><a href="' + NEW_BASE + '/status">查看状态</a></p></body></html>' } });
  };
  if (!translateEnabled()) return done('翻译未开启', '#c62828', '请先在 LOON 插件设置页打开「翻译」开关（或把脚本 TRANSLATE_BACKEND 改为 index/deepl）后再补翻。');
  const idx = storeRead(CACHE_INDEX_KEY) || [];
  const metas = {};
  idx.forEach(function (code) {
    const m = movieGet(code);
    // v4.8.3：筛选放宽到所有「未翻译」条目——不再只认 _transFail。
    //   刮削时翻译关闭(off)的条目既无 _translated 也无 _transFail，本次一并补翻；
    //   同时用 collectTranslatable 排除没有可翻译字段的条目，避免统计虚高/空跑。
    if (m && !m._translated && collectTranslatable(m).length) metas[code] = m;
  });
  const codes = Object.keys(metas);
  if (!codes.length) return done('没有待翻译条目', '#2e7d32', '缓存里没有未翻译的影片（都已翻译或无可翻译内容）。');
  log('retranslate start n=' + codes.length);
  let emitted = false;
  // 看门狗：重译涉及网络，若底层卡住也要给结果页，绝不无限挂起。
  later(function () {
    if (emitted) return;
    emitted = true;
    done('补翻超时', '#e65100', '本次补翻超时，可能有条目未翻成功，稍后可再点一次重试。');
  }, 60000);
  translateMetas(metas, function () {
    if (emitted) return;
    emitted = true;
    const ok = codes.filter(function (c) { return metas[c] && metas[c]._translated; }).length;
    const left = codes.length - ok;
    log('retranslate done ok=' + ok + ' left=' + left);
    done('补翻完成', '#2e7d32', '成功 ' + ok + ' / ' + codes.length + ' 部' +
      (left ? '（' + left + ' 部仍失败，保留原文，稍后可再点一次）' : '，全部已写入译文缓存。'));
  });
}

migrateOldCache();

log('v4.8.5 loaded | backends=' + MT_SERVERS.length + ' [' + backendLabel() + ']' +
    ' | provider=' + (MT_PROVIDER || 'DEFAULT') +
    ' | fallback=' + (MT_FALLBACK ? 'ON' : 'OFF') + ' | actorAvatar=' + (MT_ACTOR_AVATAR ? 'ON' : 'OFF') +
    ' | translate=' + (activeTranslateBackend() === 'index' ? INDEX_MODEL + '→' + DEEPL_TARGET :
                        activeTranslateBackend() === 'deepl' ? 'deepl/' + DEEPL_TARGET : 'OFF') +
                      '(' + (pluginTranslateArgAvailable() ? 'plugin' : 'legacy') + ')' +
    ' | alias=' + (ALIAS_ENABLED ? 'ON' : 'OFF') +
    ' | concurrency=' + MT_CONCURRENCY + ' gap=' + MIN_GAP_MS + '~' + (MIN_GAP_MS + GAP_JITTER_MS) + 'ms' +
    ' | cache=sharded-v11 | revision=31 | image=immutable-1y | artworkCache=' + (artworkCacheOn() ? 'ON' : 'OFF') +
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
const _cm = reqUrl.match(/\/javdb-cookie\/(status|clear|retrans)/);
const ctrlPath = _cm ? _cm[1] : '';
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
