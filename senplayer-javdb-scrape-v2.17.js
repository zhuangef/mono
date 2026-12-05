// senplayer-javdb-scrape.js v3.0.0 — LOON 脚本（http-request + http-response 共用）
// ★★★ v3.0.0：刮削源从 JavDB 换成 MetaTube Server（不再抓 javdb 网页）★★★
//   后端：https://metatube-server.hf.space（公开免费，无需 Token；可在 MT_SERVER 改）
//   流程：GET /v1/movies/search?q=<番号>&fallback=true -> 取服务端排序首个结果
//         -> GET /v1/movies/<provider>/<id>?lazy=false 补全详情 -> 映射成 SenPlayer 实体。
//   源优先级：沿用 MetaTube 服务端默认（FANZA 等官方源在前）；该公开后端 30 个源
//   不含 JavDB，故不再有 JavDB 的登录 Cookie / 限流 / 封号降级问题。
//   图片走各源站原始 URL（DMM 等），仍由 handleImage 本地回图；revision 升 30。
// ★★★ v2.19.2（刮削节点通配修复，重要）：★★★
//   SenPlayer 把 match/batch 节点从 scrape-sz.senmuse.com 换成了
//   scrape-hk.senmuse.com，而 lplugin 规则写死 scrape-sz，导致脚本
//   从不执行：抓包只有一条 200，没有任何 [JavDBScrape] 日志。
//   修复：lplugin [Script] 改为 ^https://[a-z0-9-]+\.senmuse\.com/...
//   （通配所有地区节点），[MITM] 增加 *.senmuse.com。
//   ★ 这次 lplugin 规则段已改，必须在 LOON 里「更新插件」或重新导入
//     一次才能生效；只覆盖 JS 同名文件不够。
//   脚本新增 match/batch HIT 诊断日志，会打印实际命中的节点域名。
//   revision 保持 28、图片路径仍 -v217，不重拉封面。
// v2.19.1：修复控制页入口。iOS 的 .local 是 Bonjour 保留域名，Safari 会绕过代理
// 直连不存在的主机并报「服务器已停止响应」。所有 status/set/clear 入口已改为
// https://javdb582.com/javdb-cookie/... （真实域名 + 已有 MITM/规则覆盖），
// lplugin 规则段一字未改；旧 .local 入口仍兼容。revision 保持 28 不重拉封面。
//
// ★★★ v2.19（账号风控自适应）：
//   1) 半速刮削：相邻请求间隔翻倍（700+400ms → 1400+800ms），整体抓取速率
//      降到原来 1/2，避免登录账号被判「浏览速度远超正常用户」。
//   2) 账号停用自动降级：识别「帐号已被临时停用 / 浏览速度远超正常用户 /
//      异常采集行为」提示页；带登录态却连续拿到 status=0（NO Response
//      Header）也判为账号级风控。命中后写本机降级标记，本次及后续所有 batch
//      一律【不回带登录 Cookie】，改以匿名模式半速续刮；按页面标注的恢复时间
//      到期自动切回登录态（解析不到则默认 24h），也可用
//      https://javdb582.com/javdb-cookie/status?restore=1 手动提前恢复。
//      已保存的 Cookie 绝不删除，只是运行时不使用。
//   3) Cookie 自动捕获加手动开关：默认【关闭】，浏览 JavDB 网页时完全旁路
//      （不读请求头、不写盘、不通知）。需要捕获时打开
//      https://javdb582.com/javdb-cookie/status?capture=on，捕获成功（弹通知）后用
//      ?capture=off 关回去。开关持久化；lplugin 规则无需任何改动。
//   4) 分类标签不再每 3 个分组，全部用「•」串成一整组；实体 revision 升 28，
//      图片路径仍用 -v217 后缀，避免整个媒体库重新拉取封面。
//
// ★ v2.18（通知增强）：捕获/保存登录态 Cookie 成功后，弹出 LOON 本地通知，
//   不用再翻日志确认。同一份 Cookie 去重 + 30 秒节流，防止浏览器打开一个
//   页面时并发触发多条规则导致通知轰炸；通知内容脱敏，绝不含完整 Cookie；
//   通知 API 全程 try/catch，失败也不影响请求原样放行。
//   可用 NOTIFY_ON_CAPTURE=false 关闭。元数据格式未变，故 revision 与
//   图片路径后缀刻意保持 v217，避免整个媒体库重新拉取封面。
//
// ★★ v2.17：登录态 Cookie 全自动捕获，无需手动复制粘贴。
//   只要在 Safari/浏览器里登录 JavDB（主站或任意镜像），之后随便打开任何一个
//   JavDB 页面，插件的 http-request 规则就会从「请求头 Cookie」里把设备当前
//   已登录的完整 Cookie 自动保存到本机 persistentStore，并自动跟随登录域名。
//   以后 SenPlayer 刮削直接回带它，登录会话不受匿名配额限制，可一次刮完整个文件夹。
//
//   ★ 关键：v2.15 试图从「响应头 Set-Cookie」抓会话，但 Loon Tunnel 不透传，
//     真机日志 session=no 证明它从未生效。v2.17 改为从「请求头 Cookie」抓 ——
//     这是浏览器/App 已经持有并随每个请求发出的登录态，MITM 解密后必定可读。
//   ★ 捕获完全旁路：脚本只读取 header 并存盘，随后 $done({}) 原样放行，
//     不改写任何请求/响应，不影响正常浏览 JavDB。
//   ★ 防降级：自动捕获不会用匿名 session 覆盖已确认的登录 Cookie；
//     用户重新登录（Cookie 变化）后会自动升级覆盖。
//
//   查看状态：Safari 打开 https://javdb582.com/javdb-cookie/status （脱敏显示）
//   清除重登：https://javdb582.com/javdb-cookie/clear
//   手动兜底：https://javdb582.com/javdb-cookie/set?c=<URL编码的完整Cookie>
//            或填下方「用户配置区」的 LOGIN_COOKIE（优先级最高）。
//   详见配套《v2.18-通知说明.md》。未捕获且未配置则退回匿名模式（约 70~80 部
//   仍会撞配额）；插件日志会明确提示去登录一次 JavDB。
// 作用：SenPlayer 刮削走 scrape-<地区>.senmuse.com（节点会变，如 hk/sz/sg）
//       的 /api/scrape/v1/match/batch，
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
// v2.13（限流初修，实测仍失败，已被 v2.14 取代）
//
// v2.14（真机抓包 403 / NO Response 定位后的重构）：
// 抓包显示 javdb.com/search 连续返回 403 与「NO Response Header ↓0B」，
// 且 6s/12s 退避重试后仍持续 403 —— JavDB/Cloudflare 封的是 IP 的「时间窗口」，
// 限速（把 200 次请求拉长到几十秒）并不能减少总请求量，窗口阈值照样触发；
// 短退避反复敲门只会不断刷新封禁窗口。故改为：
// 1) 单批总量上限 MAX_FETCH_PER_BATCH：一次刮削只新查少量番号（默认 10），
//    其余留到下次刮削；配合 30 天缓存，多刮几次即可把整个文件夹补齐。
// 2) 硬熔断：命中 403/429/挑战页/连接被断(status=0)立即停止本批所有 JavDB
//    请求，不再换词、不再退避重试；并把「封禁截止时刻」写入 persistentStore，
//    在 BLOCK_COOLDOWN_MS 内彻底跳过 JavDB 查询，只用缓存替换、其余原样放行。
// 3) 修复漏判：status=0（NO Response / 超时 / 被 RST）以前被当成普通失败
//    继续 tryTerm 换词猛发，现在直接判为限流信号并熔断。
// 4) 补齐浏览器请求头（Accept/Referer/Sec-Fetch 等），降低被判 bot 的概率；
//    并发降为 1，节流间隔适度加大。
// 5) 路径后缀 -v214、revision 提升，促使 SenPlayer 刷新实体。
//
// v2.15（真机抓包 [8581] 302 + 1.86KB 定位到"登录墙"）：
// v2.14 已解决 403，但 70 部之后 /search 返回 302 且带 1.86KB 登录页 ——
// 这是 JavDB 应用层对"匿名会话累计搜索配额"的软限制，与 Cloudflare 的
// 403（IP 时间窗口封禁）是两套机制：分批/冷却躲不开会话配额。
// v2.14 的 isRateLimited 不认 302，于是当成普通搜索失败继续换词撞墙，
// 直到整批超时，表现即"70 部之后全报错"。
// 修复（实测验证）：
// 1) 默认改走镜像站 javdb582.com（实测 /search 连续 200 并下发
//    _jdb_session 会话 Cookie，带该 Cookie 连续 3 次搜索/详情页均 200，
//    面板结构 12 个 panel-block 含「番號」，现有解析完全兼容）；主站作后备。
// 2) 会话 Cookie 持久化：从 Set-Cookie 提取 _jdb_session 存入
//    persistentStore 并在后续请求回带，避免每批都是新匿名会话反复撞配额。
// 3) 302/301/307/308 明确识别为登录墙 -> 立即熔断并刷新会话，
//    不再换词猛发；冷却期内只走缓存。
// 4) 保留 v2.14 的单批上限、节流、缓存续刮、浏览器请求头。
// 5) 路径后缀 -v215、revision 提升。
//
// v2.16（真机日志 session=no + COOLING 空转，改用登录态 Cookie 一次刮完）：
// 真机日志显示 Loon Tunnel 未透传 Set-Cookie，v2.15 的"自动捕获会话"从未
// 生效（session=no），仍是匿名会话累计配额，故 80 部左右必撞 302 登录墙；
// 更糟的是 v2.15 把"熔断冷却"写进 persistentStore 且全局生效 —— 一次撞墙
// 后，之后所有 batch 请求在 5 分钟内一律跳过，日志即
// "COOLING ... cache-only replace (0 cached)" -> "no javdb replacement"，
// 用户看到的就是"后面再刮什么都没有"。本版彻底纠正：
// 1) 登录态 Cookie：由用户在下方「用户配置区」直接填入浏览器登录后的完整
//    Cookie（含 _jdb_session），所有 JavDB 请求无条件回带。登录会话不再受
//    匿名搜索配额限制，302 登录墙消失 —— 这才是 70~80 部卡死的根因解。
// 2) 移除持久化全局冷却：熔断只在"本次脚本执行"内生效（进程内存），
//    绝不写盘。SenPlayer 把整个文件夹拆成几百个 batch，每个 batch 是独立
//    的脚本执行；去掉跨执行的冷却后，每个 batch 都能正常抓取，用户一次
//    刮削动作即可把上千部刮完（缓存命中项零请求、瞬间替换）。
// 3) 去掉单批上限 MAX_FETCH_PER_BATCH：登录态下无需人为分批，本批所有
//    未缓存番号一次抓完；每个 batch 本身只带几个番号，不会超时。
// 4) 登录墙不再熔断，改为"换站重试"并明确提示 Cookie 失效；只对
//    Cloudflare 403/429/503 与挑战页做进程内熔断（下个 batch 自动重试）。
// 5) 保留进程内节流、浏览器请求头、30 天缓存与即时落盘。
// 6) 路径后缀 -v216、revision 提升。
//
// v2.17（登录态 Cookie 全自动捕获，去掉所有手工复制步骤）：
// v2.16 要求用户手动复制 Cookie 粘进脚本或走 /set 注入，仍不够省事；而且
// LOGIN_HOST 要手填，用户在主站登录却填镜像站就会失效。本版：
// 1) 新增 http-request 规则拦截 JavDB 全域名（javdb.com / javdb\d*.com 镜像），
//    从「请求头 Cookie」读取设备已登录的完整 Cookie，自动存入 persistentStore；
//    只要用户曾在网页登录并打开过任一 JavDB 页面，插件即自动获得登录态。
// 2) 记录 Cookie 的来源域名 host，抓取时自动优先该域名，LOGIN_HOST 不再是必填项；
//    用户在哪个站登录就抓哪个站，换镜像也不用改脚本。
// 3) 「只升级不降级」：匿名 session 不会覆盖已确认登录的 Cookie；重新登录后
//    Cookie 变化会自动覆盖。登录标志（remember/token 类字段）用于确认与展示。
// 4) 新增 /status 脱敏状态页与 /clear 清除入口；/set 手动注入、LOGIN_COOKIE
//    常量保留为兜底（常量优先级最高，且不会被自动捕获写盘覆盖）。
// 5) captureSession 改为「仅在完全没有任何已保存 Cookie 时」才写匿名会话，
//    杜绝脚本自身请求的 Set-Cookie 冲掉设备登录态。
// 6) 路径后缀 -v217、revision 提升。

// ==================== 用户配置区（可选，一般留空即可） ====================
// ★ v2.17 默认全自动：先在 Safari 登录 JavDB 并打开任一页面，插件会自动
//   捕获并保存登录态 Cookie（含来源域名），无需在此填任何东西。
//   打开 https://javdb582.com/javdb-cookie/status 可查看自动捕获是否成功。
//
// 仅当不方便在网页登录时，才用下面两项手动兜底：
//   LOGIN_COOKIE：完整 Cookie 串（形如 "_jdb_session=xxxx; ..."）。
//     优先级最高，且不会被自动捕获覆盖。公开仓库里填真实 Cookie 会泄露凭证，
//     若要用请先私有化仓库；更推荐用 https://javdb582.com/javdb-cookie/set?c=... 注入。
// ★ v3.0.0 MetaTube 配置（唯一需要改的地方）★
// 公开免费后端；若不稳定可换成自建 MetaTube Server（如 https://xxx.koyeb.app）。
// 可用 curl <server>/v1/providers 查看该后端启用了哪些源。
const MT_SERVER = 'https://metatube-server.hf.space';
const MT_TOKEN = '';                 // 公开后端留空；自建后端若设了 TOKEN 就填这里
const MT_FALLBACK = true;             // true=跨源搜索（沿用服务端优先级）；false=仅指定源
const MT_PROVIDER = '';               // 留空=服务端默认优先级；指定如 FANZA 则只查该源
const MT_TIMEOUT_MS = 20000;          // 单次 API 超时（靠外层看门狗兜底）
const LOGIN_COOKIE = '';
const NEW_BASE = 'https://javdb582.com/javdb-cookie';   // v2.19.1: 控制页入口（真实域名，iOS Safari 可打开）
//   LOGIN_HOST：仅当「还没有任何自动捕获的 Cookie」时的默认抓取域名。
//     一旦捕获到设备 Cookie，脚本自动用捕获时的 host，忽略本项。
const LOGIN_HOST = 'https://javdb582.com';
// ★ v2.19 半速：相邻请求间隔从 700~1100ms 翻倍到 1400~2200ms（速率减半）。
// 账号级风控按「单位时间浏览页数」判定，降速是最直接的规避手段。
// 想再慢就把两个值继续等比放大（例如 2100/1200 ≈ 1/3 速）；
// 想恢复原速改回 700/400。调太小容易触发 Cloudflare 403（与登录态无关）。
const MIN_GAP_MS = 1400;
const GAP_JITTER_MS = 800;
// ★ v2.19 自动捕获开关：默认【关闭】。改成 true 可让脚本默认就捕获
// （不建议，等于长期拦截所有 JavDB 网页请求）；运行时用
// https://javdb582.com/javdb-cookie/status?capture=on|off 切换，状态持久化。
const AUTO_CAPTURE_ENABLED_BY_DEFAULT = false;
// 账号停用降级：页面里解析不到恢复时间时，降级持续多久（默认 24 小时）
const DEGRADE_FALLBACK_MS = 24 * 3600 * 1000;
// v2.18: 捕获/保存 Cookie 成功后是否弹出 LOON 通知（不想被打扰就改 false）。
// 账号停用降级告警不受此项限制，始终会尝试弹一次。
const NOTIFY_ON_CAPTURE = true;
// v2.18: 同一份 Cookie 的最小通知间隔（毫秒）。浏览器打开一个 JavDB 页面会
// 并发触发多条 http-request 规则，靠这个 + Cookie 指纹去重防止通知轰炸。
const NOTIFY_MIN_INTERVAL_MS = 30 * 1000;
// ==================================================================

const JAVDB_BASE = 'https://javdb.com';   // v3.0: 仅外链用，抓取已不再访问       // 主站（后备 / 外链用）
const JAVDB_MIRROR = 'https://javdb582.com';   // 镜像站（后备 / 外链用）
const JAVDB_UA = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1';
const REQ_KEY = 'senplayer_javdb_req_v2';
const CACHE_KEY = 'senplayer_metatube_cache_v9';   // v3.0: 换源，独立缓存空间
const SESSION_KEY = 'senplayer_javdb_session_v1'; // v2.17: 登录态 Cookie（沿用旧键，兼容 v2.16 注入值）
const NOTIFY_KEY = 'senplayer_javdb_notify_v1';   // v2.18: 上次通知的 Cookie 指纹/时间，用于去重节流
const CAPTURE_SWITCH_KEY = 'senplayer_javdb_capture_switch_v1'; // v2.19: 自动捕获开关
const DEGRADE_KEY = 'senplayer_javdb_degrade_v1';               // v2.19: 账号停用降级状态
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
// v2.17: 自动捕获匹配的 JavDB 域名（主站 javdb.com + javdb5.com/javdb582.com 等数字镜像）
const JAVDB_HOST_RE = /^https?:\/\/(?:[\w-]+\.)?javdb\d*\.com\//i;
// Cookie 字段名里出现这些词视为「登录标志」（勾了记住我 / 持久 token 等）；
// 仅按等号左边的 key 判定，不扫 _jdb_session 的值（那是加密串，会误判）。
const LOGIN_MARKER_RE = /remember|token|auth|user|account|session_id/i;
const FETCH_CONCURRENCY = 1;
const SOFT_FAIL_TRIP = 2;
const WATCHDOG_MS = 108000;

// 运行时状态（全部为进程内，不跨脚本执行持久化，避免一次失败拖垮后续批次）
let _lastReqAt = 0;
let _tripped = false;
let _softFail = 0;
// v2.16: 不再从 persistentStore 恢复冷却；保留该变量仅为兼容下方判断式。
const _blockedUntil = 0;

// ============ 登录态来源（v2.17） ============
// 优先级：LOGIN_COOKIE 常量(const) > 手动 /set 注入(manual) > 自动捕获(auto)
//         > 脚本自身响应里的匿名会话(anon，仅在完全没有任何 Cookie 时)
// SESSION_KEY 存储结构：{ value, host, ts, source, login, fields }
//   source: auto(网页请求头自动捕获) / manual(/set 注入) / anon(旧的 Set-Cookie 会话)
//   login : true=检测到登录标志字段；false/undefined=有 session 但无标志
//           （可能未勾「記住我」的登录态，也可能是匿名，故不能当未登录直接丢弃）
// 兼容 v2.16 的旧注入值 { value, ts, login:true } —— 缺字段时按 manual 处理。
const FIXED_COOKIE = String(LOGIN_COOKIE || '').trim();
let _sessionCookie = FIXED_COOKIE;
let _cookieHost = '';                                  // 捕获/注入时的来源域名
let _cookieSource = FIXED_COOKIE ? 'const' : '';
let _loginVerified = FIXED_COOKIE ? true : false;     // 是否确认登录态
if (!FIXED_COOKIE) {
  try {
    const s = storeRead(SESSION_KEY);
    if (s && s.value) {
      _sessionCookie = s.value;
      _cookieHost = s.host || '';
      _cookieSource = s.source || 'manual';
      _loginVerified = !!s.login;
    }
  } catch (e) {}
}

// ============ v2.19: 捕获开关 + 账号停用降级（跨执行持久化） ============
// 开关默认关闭，只有用户手动打开 ?capture=on 才会读取网页请求头 Cookie。
let _captureEnabled = !!AUTO_CAPTURE_ENABLED_BY_DEFAULT;
try {
  const _sw = storeRead(CAPTURE_SWITCH_KEY);
  if (_sw && typeof _sw.enabled === 'boolean') _captureEnabled = _sw.enabled;
} catch (e) {}

// 降级只影响"运行时是否回带 Cookie"，绝不删除盘里的登录态：
// 账号恢复后无需重新登录、重新捕获，到点自动切回。
let _degraded = false;
let _degradeUntil = 0;
let _savedSessionCookie = _sessionCookie;   // 降级前的原始 Cookie（captureSession 保护用）
try {
  const _dg = storeRead(DEGRADE_KEY);
  if (_dg && _dg.until && Date.now() < _dg.until) {
    _degraded = true;
    _degradeUntil = _dg.until;
    _sessionCookie = '';
    log('DEGRADED (no-cookie) until ' + new Date(_dg.until).toISOString() +
        ' -> 匿名模式半速运行；到期自动恢复登录态，或访问 https://javdb582.com/javdb-cookie/status?restore=1 提前恢复');
  }
} catch (e) {}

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
// ============ v2.19: 账号级风控识别与自动降级 ============
// 繁简/中英都覆盖；只匹配成句的停用提示，避免误伤正常影片页。
function isAccountSuspended(text) {
  const s = String(text || '');
  if (/帳號已被臨時停用|帳號已被停用|帳號被暫時停用|账号已被临时停用|账号已被停用|账号被暂时停用|賬號已被臨時停用/i.test(s)) return true;
  if (/瀏覽速度遠超正常用戶|浏览速度远超正常用户|異常採集行為|异常采集行为|判定為異常採集|判定为异常采集/i.test(s)) return true;
  if (/temporarily suspended|temporarily disabled|unusual (?:browsing|traffic|activity)|automated (?:scraping|access)|scraping behavior/i.test(s)) return true;
  return false;
}
// 从停用页解析「将于 2026-12-06 22:08（UTC+08:00）自动恢复」的绝对时间戳。
// 页面标 UTC+08:00 -> Date.UTC(...) - 8h；解析不到返回 0，由调用方用默认时长。
function parseResumeAt(text) {
  const s = String(text || '');
  const d = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!d) return 0;
  const t = s.slice(d.index + d[0].length).match(/(\d{1,2}):(\d{2})/);
  if (!t) return 0;
  let offHours = 8;
  const off = s.match(/UTC\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/i);
  if (off) offHours = (off[1] === '-' ? -1 : 1) * (parseInt(off[2], 10) + (off[3] ? parseInt(off[3], 10) / 60 : 0));
  const ts = Date.UTC(parseInt(d[1], 10), parseInt(d[2], 10) - 1, parseInt(d[3], 10),
                      parseInt(t[1], 10), parseInt(t[2], 10)) - offHours * 3600 * 1000;
  return ts > Date.now() ? ts : 0;
}
// 命中账号停用 -> 写盘降级（跨执行生效），运行时立即清空 Cookie 回带。
// 已保存的登录态保留在 SESSION_KEY，恢复后自动继续用。
function markAccountSuspended(text, status) {
  const resumeAt = parseResumeAt(text);
  const until = resumeAt || (Date.now() + DEGRADE_FALLBACK_MS);
  let prev = null;
  try { prev = storeRead(DEGRADE_KEY); } catch (e) {}
  const already = !!(prev && prev.until && Date.now() < prev.until);
  _degradeUntil = already ? prev.until : until;
  if (!already) {
    try {
      storeWrite(DEGRADE_KEY, { until: _degradeUntil, ts: Date.now(), status: status,
        reason: 'account temporarily suspended / abnormal browsing speed' });
    } catch (e) {}
  }
  _degraded = true;
  _savedSessionCookie = _savedSessionCookie || _sessionCookie;
  _sessionCookie = '';                       // 本次执行后续请求不再回带登录 Cookie
  if (!already) {
    log('ACCOUNT SUSPENDED status=' + status + ' -> AUTO DEGRADE to NO-COOKIE mode until ' +
        new Date(_degradeUntil).toISOString() + ' (' + (resumeAt ? '页面标注的恢复时间' : '默认 24h') +
        ')；登录态已保留，到期自动恢复；半速继续以匿名模式续刮');
    postLoonNotification('⚠️ JavDB 账号被临时停用', '已自动降级为无 Cookie 模式',
      '系统判定浏览速度异常。脚本已停止回带登录 Cookie，改以匿名模式半速刮削；' +
      new Date(_degradeUntil).toISOString() + ' 后自动切回登录态。' +
      '已保存的 Cookie 未删除。可打开 https://javdb582.com/javdb-cookie/status?restore=1 手动提前恢复。', true);
  }
}

// 识别 JavDB/Cloudflare 的封禁信号。
// v2.15 新增 3xx：抓包 [8581] 显示匿名搜索配额耗尽时 /search 返回 302
// + 1.86KB 登录页。v2.14 不认 302，把它当普通搜索失败继续换词撞墙。
function isRateLimited(status, text) {
  if (status === 0) return true;
  if (status === 429 || status === 403 || status === 502 || status === 503 || status === 504) return true;
  if (status === 301 || status === 302 || status === 307 || status === 308) return true; // v2.15 登录墙
  const s = String(text || '');
  if (isAccountSuspended(s)) return true; // v2.19: 账号被临时停用页
  if (/Attention Required|Sorry, you have been blocked|Just a moment|Checking your browser|Rate limit|Too Many Requests|请求频繁|访问过于频繁|访问频率/i.test(s)) return true;
  return false;
}
// v2.15: 登录墙内容识别。LOON 可能自动跟随 302，此时脚本收到的是登录页
// 的 200；只靠状态码会漏判，必须看页面内容。
function isLoginWall(text) {
  const s = String(text || '');
  if (/登入|登錄|登录|Sign in|Log in|請先登入|请先登录/i.test(pageTitle(s))) return true;
  if (/會員登入|会员登录|登入以繼續|登录后继续|需要登入|需要登录/i.test(s)) return true;
  // 登录页通常没有搜索结果卡片，且有密码输入框
  if (/type=["']password["']/i.test(s) && !/href=["']\/v\/[A-Za-z0-9]+/i.test(s)) return true;
  return false;
}
function pageFailed(status, text) {
  if (status !== 200 || !text) return true;
  if (isAccountSuspended(text)) return true; // v2.19
  if (isRateLimited(status, text)) return true;
  if (isLoginWall(text)) return true;
  return false;
}
// v2.16: 熔断只在"本次脚本执行"内生效（进程内标记），绝不写 persistentStore。
// SenPlayer 把整个文件夹拆成几百个 batch，每个 batch 是独立的脚本执行；
// v2.15 那种跨执行的持久化冷却，会让一次撞墙演变成后续几百个 batch
// 全部空转（真机日志：COOLING ... -> no javdb replacement）。进程内熔断
// 已足够阻止本次剩余请求继续撞墙，而下一个 batch 会自动重新开始。
function tripCircuit(status) {
  if (_tripped) return;
  _tripped = true;
  log('CIRCUIT OPEN (this batch only) status=' + status +
      ' -> skip remaining requests in THIS batch; next batch retries automatically (no persistent cooldown)');
}
// v2.15: 从响应头提取 _jdb_session 会话 Cookie 并持久化。
// LOON 的响应头可能是对象或字符串，做兼容处理。
function captureSession(resp) {
  // v2.17: 只要已有任何 Cookie（自动捕获 / 手动注入 / 常量），就绝不拿脚本
  // 自身请求返回的匿名 Set-Cookie 去覆盖 —— 否则会把设备登录态冲掉。
  // 仅在"完全没有任何 Cookie"时才留一条匿名会话，供无登录态时尽量维持会话。
  // v2.19: 降级期间 _sessionCookie 被清空，必须用降级前的原始值判断，
  //        否则脚本自身响应的匿名 Set-Cookie 会把设备登录态覆盖掉。
  if (_savedSessionCookie || _degraded) return;
  try {
    const h = resp && resp.headers ? resp.headers : null;
    if (!h) return;
    let raw = '';
    if (typeof h === 'string') raw = h;
    else if (Array.isArray(h['Set-Cookie'])) raw = h['Set-Cookie'].join('; ');
    else raw = h['Set-Cookie'] || h['set-cookie'] || '';
    const m = String(raw).match(/_jdb_session=([^;,\s]+)/);
    const cookieVal = m && m[1] ? '_jdb_session=' + m[1] : '';
    if (cookieVal && cookieVal !== _sessionCookie) {
      _sessionCookie = cookieVal;
      _cookieSource = 'anon';
      _cookieHost = '';
      try { storeWrite(SESSION_KEY, { value: _sessionCookie, ts: Date.now(), source: 'anon', login: false }); } catch (e) {}
      log('anonymous session cookie refreshed (no device login cookie yet)');
    }
  } catch (e) {}
}
// 补齐浏览器常见请求头；v2.15 按目标站动态设 Referer，并回带会话 Cookie。
function javdbHeaders(url) {
  const hostM = String(url || '').match(/^https?:\/\/[^/]+/i);
  const origin = hostM ? hostM[0] : JAVDB_MIRROR;
  const head = {
    'User-Agent': JAVDB_UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
    'Referer': origin + '/',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin',
    'Cache-Control': 'max-age=0'
  };
  // v2.17: 设备自动捕获 / 手动注入 / 常量的登录态 Cookie 对所有 JavDB 域名
  // 无条件回带。哪个域名认这份 Cookie 就在那个域名返回正常搜索页；不认的会
  // 撞登录墙，由抓取层自动换后备。
  if (_sessionCookie) head['Cookie'] = _sessionCookie;
  return head;
}
// v2.16 节流闸门：进程内预约时隙，保证本次执行内相邻请求间隔。
// 登录墙(3xx / 被自动跟随成 200 的登录页)不再熔断，交由抓取层换后备；
// 仅 Cloudflare 403/429/503、挑战页与连续连接异常触发"本次执行内"熔断。
function getText(url, cb) {
  if (_tripped) return cb(0, '');
  const done = function (err, resp, data) {
    const status = err ? 0 : (resp && resp.status ? resp.status : 0);
    const text = data || '';
    const is3xx = status === 301 || status === 302 || status === 307 || status === 308;
    const loginWall = is3xx || (status === 200 && isLoginWall(text));
    // v2.19: 账号停用页优先级最高；命中即写盘降级并熔断本批，
    //        下个 batch 会自动以无 Cookie 匿名模式重新尝试。
    if (isAccountSuspended(text)) {
      markAccountSuspended(text, status);
      tripCircuit(status);
    } else if (status === 200 && !loginWall) {
      captureSession(resp);
      _softFail = 0;
    } else if (loginWall) {
      // 登录墙 = 该域名不认当前 Cookie（或匿名配额耗尽）。不熔断、不清登录态，
      // 让抓取层换后备；已配 Cookie 时明确提示可能已失效。
      log('login wall status=' + status + ' | cookie source=' + (_cookieSource || 'none') +
          ' -> 请在 Safari 登录 JavDB 后打开任一 JavDB 页面以刷新登录态（插件自动捕获）；' +
          '若已登录请勾选「記住我」，并确认 /status 显示 login=yes');
    } else if (isRateLimited(status, text) || status === 0) {
      _softFail++;
      const hard = status === 403 || status === 429 || status === 503 ||
        /Attention Required|Sorry, you have been blocked|Just a moment/i.test(text);
      // v2.19: 带登录态却连续拿到 status=0（NO Response Header / 连接被断），
      // 是账号级风控的典型表现（提示页只有浏览器能看到，脚本侧拿不到正文）。
      // 此时自动降级到无 Cookie 模式，不再继续用被停用的账号撞墙。
      if (status === 0 && _sessionCookie && _softFail >= SOFT_FAIL_TRIP && !_degraded) {
        markAccountSuspended('', 0);
        log('status=0 x' + _softFail + ' with login cookie -> treat as account-level throttle');
      }
      if (hard || _softFail >= SOFT_FAIL_TRIP) tripCircuit(status);
      log('blocked status=' + status + ' softFail=' + _softFail + (hard ? ' hard' : '') + (_tripped ? ' -> circuit open' : ''));
    }
    cb(status, text);
  };
  const fire = function () {
    if (_tripped) return cb(0, '');
    try {
      $httpClient.get({ url: url, headers: javdbHeaders(url) }, done);
    } catch (e) {
      try { $httpClient.get(url, done); } catch (e2) { cb(0, ''); }
    }
  };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  const slot = Math.max(now, _lastReqAt) + gap;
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
// ---------- v3.0.0: MetaTube Server JSON API ----------
function mtHeaders() {
  const h = { 'Accept': 'application/json', 'User-Agent': 'MetaTube-Loon/3.0' };
  if (MT_TOKEN) h['Authorization'] = 'Bearer ' + MT_TOKEN;
  return h;
}
// 通用 JSON GET：带半速节流、超时兜底（外层看门狗再兜一层）。cb(status, obj)
function getJSON(path, cb, _try) {
  const url = MT_SERVER.replace(/\/+$/, '') + path;
  const fire = function () {
    let settled = false;
    const finish = function (status, obj) {
      if (settled) return;
      settled = true;
      cb(status, obj);
    };
    const timer = later(function () { finish(0, null); }, MT_TIMEOUT_MS + 5000);
    try {
      $httpClient.get({ url: url, headers: mtHeaders(), timeout: MT_TIMEOUT_MS }, function (err, resp, data) {
        const status = err ? 0 : (resp && resp.status ? resp.status : 0);
        let obj = null;
        if (status === 200) {
          try { obj = parseJSON(typeof data === 'string' ? data : JSON.stringify(data || '')); } catch (e) { obj = null; }
        }
        finish(status, obj);
      });
    } catch (e) {
      finish(0, null);
    }
  };
  const now = Date.now();
  const gap = MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
  const slot = Math.max(now, _lastReqAt) + gap;
  _lastReqAt = slot;
  later(fire, slot - now);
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
    rating: score,                       // MetaTube score 是 5 分制，buildEntity 里按 <=5 换算为 10 分制
    ratingCount: 0,
    actors: pick(m.actors),
    categories: pick(m.genres),
    studio: String(m.maker || '').trim(),
    series: String(m.series || '').trim(),
    director: String(m.director || '').trim(),
    cover: cover,
    posterThumb: thumb,                  // 竖图优先（DMM ps 图）
    previews: pick(m.preview_images),
    actorImages: {},                     // 详情 API 不含演员图，留空避免额外请求
    slug: String(m.provider || '') + '/' + String(m.id || ''),
    detailUrl: String(m.homepage || ''),
    runtime: parseInt(m.runtime || 0, 10) || 0,
    source: String(m.provider || 'MetaTube')
  };
}

// 按番号搜索 -> 取服务端排序首个 -> 拉详情补全。cb(meta, status)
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
      // 沿用服务端返回顺序（MetaTube 前端也是取 FirstOrDefault，见 MovieProvider.GetMetadata）
      const first = list[0];
      const provider = first.provider, id = first.id;
      if (!provider || !id) return doSearch(idx + 1);
      log('metatube hit ' + code + ' -> ' + provider + '/' + id + ' (' + list.length + ' results)');
      // 详情补全（lazy=false 保证摘要/演员/标签齐全，与 Jellyfin 插件一致）
      getJSON('/v1/movies/' + encodeURIComponent(provider) + '/' + encodeURIComponent(id) + '?lazy=false', function (st2, obj2) {
        let m = (st2 === 200 && obj2 && obj2.data) ? obj2.data : first;
        const meta = mapMovieInfo(m, code);
        if (!meta.title || !meta.code) return cb(null, 'failed');
        // 详情缺失封面时用搜索结果的封面兜底
        if (!meta.cover && first.cover_url) meta.cover = first.cover_url;
        if (!meta.posterThumb && first.thumb_url) meta.posterThumb = first.thumb_url;
        cb(meta, 'ok');
      });
    });
  };
  doSearch(0);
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
    ratings.push({ source: 'metatube', label: (meta.source || 'MetaTube'), value: voteAverage, score: Math.round(voteAverage * 10), votes: meta.ratingCount || 0, scale: 10 });
  }
  const categories = [];
  (meta.categories || []).forEach(function (name) { if (name && categories.indexOf(name) < 0) categories.push(name); });
  // v2.19: 分类不再分组，全部用 • 串成一整个标签；片商与系列不写入分类。
  const genreGroups = categories.length ? [categories.join('•')] : [];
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
    revision: 30,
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
    metadataSync: { schema: 1, revision: 'metatube-v300-' + (meta.slug || meta.code), checkedAt: now, nextCheckAt: now + CACHE_TTL_MS },
    detailState: { resources: ['base', 'images', 'videos', 'recommendations', 'credits', 'ratings'], seasons: [], complete: true, updatedAt: new Date(now).toISOString() },
    detailSchema: 6,
    ratings: ratings
  };
  const cast = (meta.actors || []).map(function (name, i) {
    const img = meta.actorImages && meta.actorImages[name] ? { $tmdb: ['/javdb/' + meta.code + '-a' + i + '-v301.jpg', 'w185'] } : null;
    const displayName = meta.actorGenders && meta.actorGenders[name] === '♀' ? '♀' + name : name;
    return { id: String(900000000 + hashNum(name, 90000000)), name: displayName, character: '', image: img, order: i };
  });
  const crew = meta.director
    ? [{ id: String(900000000 + hashNum(meta.director, 90000000)), name: meta.director, job: 'Director', department: 'Directing', image: null }]
    : [];
  // SenPlayer 只认原生 $tmdb 图片编码，普通 URL 字符串不显示（v1.2 抓包证实）。
  // 封面编码为 /javdb/<番号>.jpg 伪路径，SenPlayer 请求 image.tmdb.org 时
  // 由本插件拦截并重定向到缓存里的 JavDB 封面（见 handleImage）。
  const imgPath = '/javdb/' + meta.code + '-v301.jpg';
  const coverPath = meta.cover ? '/javdb/' + meta.code + '-c-v301.jpg' : null;
  const previewPaths = (meta.previews || []).map(function (_, i) { return '/javdb/' + meta.code + '-p' + i + '-v301.jpg'; });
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
  // v2.16: 去掉单批上限。登录态下不再人为分批，本批所有未缓存番号一次抓完。
  // SenPlayer 自己会把整个文件夹拆成多个 batch（每个只带几个番号），
  // 每个 batch 独立执行一次本脚本，因此单次执行请求量始终很小、不会超时。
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
    // v2.14: 只清理"已成功替换"的暂存条目；未完成的番号必须留在 stash，
    // 否则下次刮削（尤其请求体读不到时靠 stash 兜底）就找不到它们，无法续刮。
    const stashNow = storeRead(REQ_KEY);
    if (stashNow && stashNow.byId) {
      codeItems.forEach(function (ci) { if (metas[ci.code]) delete stashNow.byId[ci.id]; });
      storeWrite(REQ_KEY, { ts: Date.now(), byId: stashNow.byId });
    }
    if (!replaced) { log('no metatube replacement'); return $done({}); }
    data.entitiesCount = Object.keys(data.entities).length;
    // identities/files/units 是原始计数（未匹配时 identities 仍为条目数），保持不变。
    log('replaced=' + replaced + ' entities=' + data.entitiesCount);
    $done({ body: JSON.stringify(resp) });
  };

  // v2.16: 已移除持久化冷却段。缓存命中项在 finish() 里照常替换（零请求），
  // 未缓存项一律进入本批抓取队列，绝不再因上一次撞墙而整批空转。
  if (!fetchList.length) return finish();
  let active = 0, next = 0, finished = 0, doneFlag = false;
  const finishOnce = function () {
    if (doneFlag) return;
    doneFlag = true;
    storeWrite(CACHE_KEY, cache);
    finish();
  };
  // 看门狗：个别请求挂住时以已取结果先行替换，不整批丢失。
  later(function () { log('watchdog finish'); finishOnce(); }, WATCHDOG_MS);
  // v2.16: 单轮串行执行，失败不重试（IP 封禁下重试有害）。熔断只结束
  // 本次执行；下一个 batch 是全新执行，会重新尝试所有未缓存的番号。
  const pump = function () {
    if (doneFlag) return;
    // 熔断后立即收尾，剩余番号不再发起请求
    if (_tripped) {
      log('circuit open -> finish with ' + Object.keys(metas).length + ' fetched; rest deferred');
      return finishOnce();
    }
    while (active < FETCH_CONCURRENCY && next < fetchList.length) {
      const code = fetchList[next++];
      active++;
      fetchMetaTube(code, rawByCode[code], function (meta, status) {
        if (doneFlag) return;
        active--; finished++;
        log('metatube ' + code + ' ' + status + (meta ? ' source=' + (meta.source || '?') + ' cover=' + (meta.cover ? 'yes' : 'no') + ' actors=' + meta.actors.length : ''));
        if (meta) {
          metas[code] = meta;
          cache[code] = { ts: Date.now(), meta: meta };
          storeWrite(CACHE_KEY, cache); // v2.14: 每个成功结果立即落盘
        }
        if (finished >= fetchList.length) return finishOnce();
        pump();
      });
    }
  };
  pump();
}

// ==================== v2.17: 设备登录态自动捕获 / 状态 / 清除 ====================
// 从「请求头 Cookie」读取浏览器已持有的 JavDB 登录态（LOON MITM 解密 HTTPS 后
// 必定可读），保存到 persistentStore。与 v2.15 从「响应头 Set-Cookie」抓匿名
// 会话有本质区别：这里抓的是用户已在网页登录后的真实会话 Cookie。
// 捕获全程旁路：只读 header + 存盘，随后 $done({}) 原样放行，不改写任何请求。

// 大小写不敏感读取请求头（LOON 里可能是 Cookie / cookie / COOKIE）
function readHeader(headers, name) {
  if (!headers) return '';
  const target = String(name).toLowerCase();
  for (const k in headers) {
    if (String(k).toLowerCase() === target) {
      const v = headers[k];
      return Array.isArray(v) ? v.join('; ') : String(v == null ? '' : v);
    }
  }
  return '';
}
function normalizeCookie(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}
// 按 Cookie 的「字段名」判定登录标志，不扫 _jdb_session 的加密值以免误判。
// 匿名态实测只有 list_mode / theme / locale / _jdb_session 四个字段；
// 登录后若勾了「記住我」会多出 remember_user_token 之类的持久字段。
function cookieMeta(value) {
  const keys = String(value || '').split(';').map(function (p) {
    return String(p).split('=')[0].trim().toLowerCase();
  }).filter(Boolean);
  const marker = keys.some(function (k) {
    return k !== '_jdb_session' && k !== 'list_mode' && k !== 'theme' &&
           k !== 'locale' && LOGIN_MARKER_RE.test(k);
  });
  return { fields: keys.length, login: marker };
}
function cookieScore(rec) {
  return (rec && rec.login ? 100 : 0) + (rec && rec.fields ? rec.fields : 0);
}
// 只升级不降级：已确认登录的 Cookie 不会被匿名 session 覆盖；重新登录后
// 带登录标志的新 Cookie 可以覆盖任何旧值（包括手动注入的过期 Cookie）。
function shouldSaveCookie(prev, next) {
  if (!prev || !prev.value) return true;
  if (prev.value === next.value && prev.host === next.host) return false; // 去重，避免每个请求都写盘
  if (next.login) return true;
  if (prev.login) return false;
  return cookieScore(next) >= cookieScore(prev);
}

// ==================== v2.18：LOON 本地通知 ====================
// 用 Cookie 的轻量指纹（只存长度+hash，绝不存原文）做去重：同一份 Cookie
// 在 NOTIFY_MIN_INTERVAL_MS 内不重复弹。浏览器打开一个页面会并发触发多条
// http-request 规则，只靠 shouldSaveCookie 去重仍可能竞态，故通知层再兜一层。
function cookieFingerprint(value) {
  const s = String(value || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return s.length + '-' + h.toString(36);
}
// 底层发送：Loon 官方 $notification.post(title, subtitle, content, [attach], [delay])。
// 全程 try/catch —— 通知权限没开、API 不存在、参数报错都不得影响 $done 放行。
function postLoonNotification(title, subtitle, content, force) {
  // v2.19: force=true 用于账号停用等重要告警，不受 NOTIFY_ON_CAPTURE 限制。
  if (!NOTIFY_ON_CAPTURE && !force) return false;
  try {
    if (typeof $notification !== 'undefined' && $notification && typeof $notification.post === 'function') {
      $notification.post(title, subtitle, content);
      return true;
    }
    if (typeof $notify === 'function') { $notify(title, subtitle, content); return true; } // 兼容 QX 风格
    log('notify: no notification API available (skip)');
  } catch (e) {
    log('notify: post failed (ignored) ' + (e && e.message ? e.message : e));
  }
  return false;
}
// 捕获/保存成功后的通知。内容一律脱敏：不含完整 Cookie，只有域名/字段数/状态。
// mode: auto(网页自动捕获) / update(重新登录后升级覆盖) / manual(手动注入)
function notifyCookieCaptured(rec, mode) {
  if (!NOTIFY_ON_CAPTURE) return;
  try {
    const fp = cookieFingerprint(rec.value);
    const now = Date.now();
    const last = storeRead(NOTIFY_KEY) || {};
    // 无条件短时间窗口：浏览器打开一个页面会并发触发几十条 http-request 规则，
    // 甚至跨镜像域名（Cookie 相同但 host 不同也会各写一次盘），必须挡住轰炸。
    // /clear 会清空本记录，保证重新登录后能立刻再弹。
    if (last.ts && (now - last.ts) < NOTIFY_MIN_INTERVAL_MS) {
      // 唯一例外：Cookie 确实变了（重新登录升级）才允许在窗口内补一条
      if (last.fp === fp) return;
    }
    const host = rec.host ? String(rec.host).replace(/^https?:\/\//i, '') : '未知域名';
    const verified = !!rec.login;
    const modeText = mode === 'manual' ? '手动保存' : (mode === 'update' ? '已更新' : '自动捕获');
    const title = verified
      ? '✅ JavDB 登录态' + modeText
      : '⚠️ JavDB 会话' + modeText + '（未确认登录）';
    const subtitle = host + ' · ' + (rec.fields ? rec.fields + ' 个字段' : 'Cookie 已保存');
    const content = verified
      ? '已捕获登录 Cookie 并保存到本机，SenPlayer 刮削时自动回带，不再受匿名配额(302 登录墙)限制，可一次刮完整个文件夹。通知不含凭证；查看状态：https://javdb582.com/javdb-cookie/status'
      : '已捕获会话 Cookie，但未检测到登录标志（可能没勾「記住我」）。若刮削仍撞登录墙，请在网页退出后重新登录并勾选「記住我」，再刷新任一页面。查看状态：https://javdb582.com/javdb-cookie/status';
    const sent = postLoonNotification(title, subtitle, content);
    storeWrite(NOTIFY_KEY, { fp: fp, ts: now, host: host, verified: verified, mode: mode });
    log('notify ' + (sent ? 'sent' : 'skipped') + ' | mode=' + mode + ' | verified=' + verified +
        ' | host=' + host + ' | fp=' + fp);
  } catch (e) {
    log('notifyCookieCaptured error (ignored): ' + (e && e.message ? e.message : e));
  }
}
function handleAutoCookie() {
  // v2.19: 手动开关。默认关闭时完全旁路 —— 不读请求头、不写盘、不通知，
  // 浏览 JavDB 网页与没装这条规则时完全一样。
  if (!_captureEnabled) return $done({});
  const u = String(($request && $request.url) || '');
  const cookie = normalizeCookie(readHeader($request && $request.headers, 'Cookie'));
  const hostM = u.match(/^(https?:\/\/[^/]+)/i);
  const host = hostM ? hostM[0] : '';
  if (cookie && /_jdb_session=/i.test(cookie)) {
    // LOGIN_COOKIE 常量优先级最高，自动捕获不写盘覆盖它
    if (FIXED_COOKIE) return $done({});
    const info = cookieMeta(cookie);
    const prev = storeRead(SESSION_KEY);
    const next = {
      value: cookie, host: host, ts: Date.now(),
      source: 'auto', login: info.login, fields: info.fields
    };
    if (shouldSaveCookie(prev, next)) {
      storeWrite(SESSION_KEY, next);
      log('auto-cookie CAPTURED host=' + host + ' fields=' + info.fields +
          ' login=' + (info.login ? 'yes' : 'unknown') + ' len=' + cookie.length +
          ' -> 后续刮削自动回带');
      // v2.18: 捕获成功即弹 LOON 通知（内部已脱敏/去重/节流/异常保护）
      notifyCookieCaptured(next, (prev && prev.value && prev.value !== next.value) ? 'update' : 'auto');
    }
  }
  return $done({}); // 完全旁路，原样放行
}

function statusRow(k, v) {
  return '<tr><td style="padding:6px 10px;border:1px solid #ddd;background:#fafafa;white-space:nowrap">' + k +
         '</td><td style="padding:6px 10px;border:1px solid #ddd;word-break:break-all">' + v + '</td></tr>';
}
// 状态页：脱敏展示当前登录态，绝不回显完整 Cookie（防截图泄露）
function handleCookieStatus() {
  const reqU = String(($request && $request.url) || '');
  // v2.19: 手动开关与降级恢复都复用 /status 路径（lplugin 规则无需改动）
  let switchMsg = '';
  if (/[?&]capture=on(?:&|$)/.test(reqU)) {
    _captureEnabled = true;
    storeWrite(CAPTURE_SWITCH_KEY, { enabled: true, ts: Date.now() });
    log('auto-capture switch -> ON (手动开启；捕获完成后建议关回去)');
    switchMsg = '✅ <b>已开启自动捕获开关</b>。现在请在 Safari 登录 JavDB 并打开任一页面；捕获成功会弹通知，之后建议点「关闭捕获开关」。';
  } else if (/[?&]capture=off(?:&|$)/.test(reqU)) {
    _captureEnabled = false;
    storeWrite(CAPTURE_SWITCH_KEY, { enabled: false, ts: Date.now() });
    log('auto-capture switch -> OFF');
    switchMsg = '✅ <b>已关闭自动捕获开关</b>。此后浏览 JavDB 网页不再被读取 Cookie；已保存的登录态仍会用于刮削。';
  }
  let restoreMsg = '';
  if (/[?&]restore=1(?:&|$)/.test(reqU)) {
    storeWrite(DEGRADE_KEY, {});
    _degraded = false; _degradeUntil = 0;
    _sessionCookie = _savedSessionCookie;
    log('degrade restored manually -> back to login cookie mode');
    restoreMsg = '✅ <b>已手动恢复登录态 Cookie 模式</b>。若账号实际仍被停用，脚本再次检测到停用页会自动重新降级。';
  }
  // v2.18: ?notifytest=1 发送一条测试通知，用于验证 LOON 通知权限是否开启
  const testNotify = /[?&]notifytest=1(?:&|$)/.test(reqU);
  let testResult = '';
  if (testNotify) {
    const sent = postLoonNotification('🔔 JavDB 通知测试', '看到这条说明通知已开启',
      '捕获到 JavDB 登录 Cookie 时会用同样方式弹通知。脚本里 NOTIFY_ON_CAPTURE=false 可关闭。');
    testResult = sent
      ? '✅ 已发送测试通知，请查看通知栏。若没收到，请检查 iOS 系统设置 → 通知 → Loon 是否允许。'
      : '⚠️ 未能发送（通知被关闭或当前环境不支持），请检查脚本里的 NOTIFY_ON_CAPTURE 与 LOON 通知权限。';
    log('notify test -> ' + (sent ? 'sent' : 'skipped'));
  }
  const s = storeRead(SESSION_KEY);
  const nRec = storeRead(NOTIFY_KEY) || {};
  const val = FIXED_COOKIE || (s && s.value) || '';
  const srcMap = { auto: '网页自动捕获', manual: '手动 /set 注入', anon: '匿名会话（未登录态）' };
  const src = FIXED_COOKIE ? '脚本常量 LOGIN_COOKIE（最高优先）'
    : (s && s.value ? (srcMap[s.source] || s.source || '未知来源') : '无');
  const host = FIXED_COOKIE ? LOGIN_HOST + '（常量配置）'
    : ((s && s.host) ? s.host : '未知 → 将使用默认 ' + LOGIN_HOST);
  const verified = FIXED_COOKIE ? 'yes（常量）'
    : (s && s.login ? 'yes（检测到登录标志字段）'
      : (s && s.value ? 'unknown（有 session 但未检测到登录标志：可能未勾「記住我」，也可能仍是匿名）' : 'no（未获取到 Cookie）'));
  const masked = val ? val.slice(0, 10) + ' … ' + val.slice(-6) + '（共 ' + val.length + ' 字符，已隐藏）' : '—';
  let ts = '—';
  try { if (s && s.ts) ts = new Date(s.ts).toISOString(); } catch (e) {}
  let notifyTs = '—';
  try { if (nRec && nRec.ts) notifyTs = new Date(nRec.ts).toISOString(); } catch (e) {}
  const ok = !!val;
  const body = '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>MetaTube 刮削状态</title></head><body style="font:15px -apple-system;padding:20px;line-height:1.7;max-width:680px">' +
    '<h2>MetaTube 刮削状态（v3.0.0）</h2><p style="padding:10px;border-radius:8px;background:#e3f2fd">当前刮削源为 <b>MetaTube Server</b>（' + MT_SERVER + '），已不再抓取 JavDB 网页；下方 Cookie 相关设置仅作兼容保留，不影响刮削。</p>' +
    (switchMsg ? '<p style="padding:10px;border-radius:8px;background:#e8f5e9">' + switchMsg + '</p>' : '') +
    (restoreMsg ? '<p style="padding:10px;border-radius:8px;background:#e8f5e9">' + restoreMsg + '</p>' : '') +
    (testResult ? '<p style="padding:10px;border-radius:8px;background:#e3f2fd">' + testResult + '</p>' : '') +
    (_degraded ? '<p style="padding:10px;border-radius:8px;background:#fff3e0">⚠️ 当前为<b>无 Cookie 降级模式</b>（账号被临时停用）。已停止回带登录 Cookie，以匿名模式半速续刮；' + new Date(_degradeUntil).toISOString() + ' 后自动恢复登录态。</p>' : '') +
    '<p style="padding:10px;border-radius:8px;background:' + (ok ? '#e8f5e9' : '#fff3e0') + '">' +
      (ok ? '✅ 已获取到设备 Cookie' + (_degraded ? '（已保存，降级期间暂不回带）' : '，刮削时会自动回带') + '。' : '⚠️ 尚未获取到 Cookie，请开启捕获开关后在 Safari 登录 JavDB 并打开任一 JavDB 页面。') + '</p>' +
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    statusRow('来源', src) + statusRow('登录域名', host) + statusRow('登录确认', verified) +
    statusRow('Cookie（脱敏）', masked) + statusRow('捕获时间', ts) +
    statusRow('自动捕获开关', _captureEnabled ? '🟢 已开启（会读取网页请求头 Cookie）' : '🔴 已关闭（默认，网页请求完全旁路）') +
    statusRow('运行模式', _degraded ? '⚠️ 无 Cookie 降级（' + new Date(_degradeUntil).toISOString() + ' 后自动恢复）' : '✅ 正常（回带登录态 Cookie）') +
    statusRow('刮削速度', '半速：相邻请求间隔 ' + MIN_GAP_MS + '~' + (MIN_GAP_MS + GAP_JITTER_MS) + 'ms（v2.17 为 700~1100ms）') +
    statusRow('LOON 通知', NOTIFY_ON_CAPTURE ? '开启（捕获成功时弹出）' : '已关闭（NOTIFY_ON_CAPTURE=false）') +
    statusRow('上次通知', notifyTs + (nRec && nRec.mode ? '（' + nRec.mode + '）' : '')) +
    '</tbody></table>' +
    '<h3>操作</h3><p style="margin-top:8px">' +
    '<a href="https://javdb582.com/javdb-cookie/status?capture=on">🟢 开启捕获开关</a>　·　' +
    '<a href="https://javdb582.com/javdb-cookie/status?capture=off">🔴 关闭捕获开关</a>　·　' +
    '<a href="https://javdb582.com/javdb-cookie/status?restore=1">♻️ 恢复登录态模式</a>　·　' +
    '<a href="https://javdb582.com/javdb-cookie/status?notifytest=1">🔔 测试通知</a>　·　' +
    '<a href="https://javdb582.com/javdb-cookie/status">刷新状态</a></p>' +
    '<h3>捕获 Cookie 的步骤（开关默认关闭）</h3><ol>' +
    '<li>点上面「🟢 开启捕获开关」。</li>' +
    '<li>在 <b>Safari 登录 JavDB</b>（主站或你常用的镜像站），建议勾选「記住我 / Remember me」；登录后随便打开一个 JavDB 页面或刷新一次。</li>' +
    '<li>插件自动捕获并保存登录态，<b>弹出 LOON 通知</b>；刷新本页确认「来源 / 登录确认」。</li>' +
    '<li>点「🔴 关闭捕获开关」把开关关回去（已保存的 Cookie 不受影响，刮削照常回带）。</li>' +
    '<li>回到 SenPlayer 刮削即可。</li></ol>' +
    '<p>若 <b>登录确认 = unknown</b> 且刮削仍撞登录墙：请在 JavDB 退出后重新登录并勾选「記住我」，再刷新任一页面。</p>' +
    '<p>若 Cookie 过期或换了账号：<a href="https://javdb582.com/javdb-cookie/clear">清除已保存的 Cookie</a>，再按上面步骤开启开关、重新登录网页捕获。</p>' +
    '<p>若账号被临时停用：脚本会自动降级为无 Cookie 模式，到期后自动恢复；也可点「♻️ 恢复登录态模式」提前恢复。</p>' +
    '<p style="color:#888;font-size:13px">凭证只存在本机 LOON 持久化存储，不会写入 GitHub 仓库；本页不显示完整 Cookie。</p>' +
    '<p style="color:#888;font-size:13px">入口为真实 JavDB 域名下的专用路径，LOON 在请求阶段直接返回本页，不会真正访问网站、不消耗刮削配额。若 javdb582.com 打不开，把链接里的域名换成 javdb.com 即可。</p>' +
    '</body></html>';
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: body } });
}
function handleClearCookie() {
  storeWrite(SESSION_KEY, { value: '', host: '', ts: Date.now(), source: 'auto', login: false, fields: 0 });
  storeWrite(NOTIFY_KEY, {}); // v2.18: 清通知去重记录，重新登录捕获后能立刻再弹
  storeWrite(DEGRADE_KEY, {}); // v2.19: 一并解除无 Cookie 降级
  _degraded = false; _degradeUntil = 0;
  log('cookie cleared -> 重新在网页登录并刷新任一 JavDB 页面即可自动重新捕获');
  postLoonNotification('🗑️ JavDB Cookie 已清除', '重新登录后会自动再弹通知',
    '请在 Safari 重新登录 JavDB（建议勾选「記住我」），然后刷新任一页面，插件会自动重新捕获并通知。');
  return $done({ response: { status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
      '<body style="font:16px -apple-system;padding:24px"><h2>已清除已保存的 JavDB Cookie</h2>' +
      '<p>请在 Safari 重新登录 JavDB（建议勾选「記住我」），然后打开任一 JavDB 页面，插件会自动重新捕获。</p>' +
      '<p><a href="https://javdb582.com/javdb-cookie/status">查看状态</a></p></body></html>' } });
}

// v2.17 手动兜底注入入口（自动捕获不成功时使用，凭证只存本机）：
//   Safari 打开 https://javdb582.com/javdb-cookie/set?c=<URL编码的完整Cookie>&h=<登录域名，可选>
function handleSetCookie() {
  const u = String(($request && $request.url) || '');
  const m = u.match(/[?&]c=([^&]+)/);
  const hm = u.match(/[?&]h=([^&]+)/);
  const htmlHead = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
  if (!m) {
    log('setcookie: missing c= param');
    return $done({ response: { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'missing c=' } });
  }
  let val = m[1];
  try { val = decodeURIComponent(val); } catch (e) {}
  val = normalizeCookie(val);
  if (val.indexOf('_jdb_session=') < 0) {
    log('setcookie: cookie has no _jdb_session, rejected');
    return $done({ response: { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'cookie must contain _jdb_session=' } });
  }
  let host = String(LOGIN_HOST).replace(/\/+$/, '');
  if (hm) {
    try { const h = decodeURIComponent(hm[1]).replace(/\/+$/, ''); if (/^https?:\/\//i.test(h)) host = h; } catch (e) {}
  }
  const info = cookieMeta(val);
  const savedRec = { value: val, host: host, ts: Date.now(), source: 'manual', login: true, fields: info.fields };
  storeWrite(SESSION_KEY, savedRec);
  log('setcookie: manual login cookie saved host=' + host + ' (' + val.length + ' chars)');
  notifyCookieCaptured(savedRec, 'manual'); // v2.18
  return $done({ response: { status: 200, headers: htmlHead,
    body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
      '<body style="font:16px -apple-system;padding:24px"><h2>JavDB 登录 Cookie 已保存到本机</h2>' +
      '<p>凭证只存在这台设备的 LOON 持久化存储里，没有写入 GitHub 仓库。</p>' +
      '<p>域名：' + host + '。现在回到 SenPlayer 重新刮削即可。</p>' +
      '<p><a href="https://javdb582.com/javdb-cookie/status">查看状态</a> · v2.19 的网页自动捕获默认关闭，需先在状态页开启「捕获开关」。</p></body></html>' } });
}

// v2.19 启动日志：LOON 脚本日志搜 [JavDBScrape] 应能看到这一行。
// auto-capture=OFF(by switch) 是正常默认状态；speed=HALF 表示半速；
// DEGRADED 表示账号被停用，正在无 Cookie 模式运行。
// 看到 v2.19.1 或更早，说明 LOON 还在跑缓存的旧脚本，需更新插件。
log('v3.0.0 loaded | backend=' + MT_SERVER + ' | provider=' + (MT_PROVIDER || 'DEFAULT') +
    ' | fallback=' + (MT_FALLBACK ? 'ON' : 'OFF') +
    ' | speed=HALF(gap=' + MIN_GAP_MS + '~' + (MIN_GAP_MS + GAP_JITTER_MS) + 'ms)' +
    ' | batch=unlimited | cache=metatube-v9');
if (_degraded) {
  log('DEGRADE ACTIVE -> 账号级风控，暂不回带登录 Cookie；' + new Date(_degradeUntil).toISOString() +
      ' 后自动恢复。手动恢复：https://javdb582.com/javdb-cookie/status?restore=1');
} else if (!_sessionCookie) {
  log('WARNING: 尚未获取到登录态 Cookie -> 先在状态页开启捕获开关，再在 Safari 登录 JavDB 并打开任一页面；打开 https://javdb582.com/javdb-cookie/status 可查看状态。未登录时约 70~80 部会撞配额。');
}

// ============ 顶层分发 ============
const reqUrl = String(($request && $request.url) || '');
const hasResp = !(typeof $response === 'undefined' || !$response || typeof $response.body === 'undefined');
// v2.19.2 命中诊断：确认 LOON 规则是否匹配到当前刮削节点，换节点时一眼可见。
if (reqUrl.indexOf('/api/scrape/v1/match/batch') >= 0) {
  const _hitHost = (reqUrl.match(/^https?:\/\/([^/?#]+)/i) || [null, '?'])[1];
  log('match/batch HIT | node=' + _hitHost + ' | stage=' + (hasResp ? 'response' : 'request'));
}
// v2.19.1 控制页入口修复：
//   .local 是 iOS Bonjour/mDNS 保留域名，Safari 会绕过 LOON 代理直连一台不存在的
//   主机，导致「服务器已停止响应」。改用已在 [MITM] hostname 内的真实 JavDB 域名
//   + /javdb-cookie/ 路径，由现有 http-request 规则（javdb*.com）直接触发，
//   lplugin 规则段无需任何改动。旧 .local 入口仍保留兼容。
const _cm = reqUrl.match(/\/javdb-cookie\/(set|status|clear)/) ||
            reqUrl.match(/javdb-cookie\.local\/(set|status|clear)/);
const ctrlPath = _cm ? _cm[1] : '';
if (ctrlPath === 'set') {
  handleSetCookie();
} else if (ctrlPath === 'status') {
  handleCookieStatus();
} else if (ctrlPath === 'clear') {
  handleClearCookie();
} else if (reqUrl.indexOf('image.tmdb.org') >= 0) {
  handleImage();
} else if (!hasResp && JAVDB_HOST_RE.test(reqUrl)) {
  handleAutoCookie();                 // v2.19: 设备登录态自动捕获（受手动开关控制，默认关闭）
} else if (JAVDB_HOST_RE.test(reqUrl)) {
  $done({});                          // JavDB 响应一律原样放行，绝不误解析
} else if (!hasResp) {
  handleRequest();
} else {
  handleResponse();
}
