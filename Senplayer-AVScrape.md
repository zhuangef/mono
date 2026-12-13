# Senplayer-AVScrape v4.12.0 — MetaTube 源 + JavDB 兜底（B站免费翻译默认开启）

> **部署方式**：v4.12.0 只改 js 内翻译失败处理逻辑，**直接覆盖同名 js 即可生效，无需重新导入 lplugin**（规则未变）。
> ⚠️ 若你还没导入 v4.11.0 的 lplugin（含 `[Argument]` 落盘开关），可一并删旧插件重新导入一次以启用插件设置里的落盘开关；仅修本次「刮削慢」不用动 lplugin。
> ⚠️ 历史上 v3.8.0 起就必须重新导入 lplugin（新增了 3 条手动匹配规则，仅覆盖 js 不生效）。

## v4.12.0：修复「翻译失败拖垮批量刮削」（慢 / 超时无响应）

**症状**：批量刮削明显变慢甚至超时无响应，日志出现 `index translate retry status=0` / `index translate failed status=0 n=22`。

**根因**：`status=0` 是网络层失败（DNS / TLS / 连接失败 / 超时，你的设备到 B站翻译域名不通，脚本侧无法修复网络）。但旧逻辑把它当可重试错误——重试最多 2 次、每次超时 `TRANS_TIMEOUT_MS=30000`，且翻译同步阻塞在 `finalize()→emit()→$done()` 前**没有独立看门狗**。于是一次翻译最坏卡 60 秒，多个批次还会累积，直接把整批刮削拖到 LOON 全局超时 108s。

**修复**（只改 js）：
1. **网络失败不重试**：`status=0` 直接降级保留原文，并熔断本次运行内后续翻译（避免多批次反复卡）；仅服务端可恢复的 `429/5xx` 保留 1 次重试。
2. **超时 30s → 10s**：单次翻译 `TRANS_TIMEOUT_MS=10000`。
3. **总预算看门狗**：`translateMetas` 加 `TRANS_BUDGET_MS=14000` 看门狗，即便底层 `$httpClient` 卡住不回调，到点也强制放行 `emit()`，绝不因翻译阻断刮削结果。
4. **并发批次熔断**：已调度但尚未发出的请求检测到熔断后直接降级，不再产生多余请求。

**效果**：翻译 API 不通时，单批刮削最多多等约 10s（原 60s+），且后续批次零等待；翻译成功路径（你的网络能通时）完全不受影响。译文照旧缓存、下次刮削零请求。启动日志新增 `transTimeout=10000ms/14000ms` 便于核对。

> 想彻底零上传、零翻译等待：把脚本配置区 `TRANSLATE_BACKEND` 改为 `'off'` 即可（标题/简介/类别保留日文原文）。

## v4.11.0：落盘开关移入 LOON 插件设置界面（原生开关）

预览剧照落盘开关现在是真正的 **LOON 插件设置项**，不再靠手改 JS 或状态页按钮：

1. 在 LOON 的**插件列表 → 本插件设置页**，会出现一个开关「**预览剧照落盘**」（默认开启）。
2. **开启**（默认）：预览剧照带 `immutable` 落盘头；**关闭**：预览剧照改发 `no-store`，SenPlayer 不落盘、每次浏览重新回图省空间。
3. 切换**即时生效**，下一次回图即按新值；建议清一次 SenPlayer 自身图片缓存再实测。状态页会显示当前值，并标注「由插件设置控制」。

实现（参考官方插件写法）：`lplugin` 用 `[Argument]` 声明 `artworkCache = switch,true,...`，各规则 `argument=[{artworkCache}]` 传参，脚本读 `$argument.artworkCache`（Boolean，兼容老式传参的字符串 `true/false/1/0`）。

**优先级**：`$argument`（插件设置） > v4.10.0 的持久化值（状态页按钮） > 脚本默认值 `true`。即重新导入 lplugin 后，插件设置开关为准；没重新导入时，旧状态页按钮仍可用（状态页会自动识别并显示对应入口）。

> 只作用于详情页预览剧照（`-pN-`）；竖版海报、横版封面（`-c`）、演员头像（`-a`）始终落盘，不受影响。落盘与否最终仍取决于 SenPlayer 图片库是否遵守 `Cache-Control`。

## v4.10.0：落盘开关改为插件主页一键切换（v4.11.0 起改由插件设置控制，此方式保留作兼容）

预览剧照落盘开关现在可以在 **LOON 插件界面快捷设置**，不必编辑脚本文件：

1. 在 LOON 插件列表打开本插件的**主页**（即状态页 `javdb.com/javdb-cookie/status`）。
2. 页面底部「预览剧照落盘」一行有切换按钮：当前开启时显示「关闭（不落盘，省空间）」，关闭时显示「开启（落盘）」。
3. 点一下按钮即写入持久化（`$persistentStore`，key `avs_artwork_cache_v1`）并自动回到状态页，状态行、启动日志 `artworkCache=` 都会同步显示当前值，**下一次回图立即生效，无需重新刮削**。

实现细节：开关值默认取脚本里的 `ARTWORK_LOCAL_CACHE_DEFAULT`（`true`），一旦在状态页切换过就以持久化值为准；回图时 `artworkCacheOn()` 实时读取。切换路径 `javdb.com/javdb-cookie/setartwork?on=1|0` 由脚本接管（不真正访问该网站），配套新增了一条 lplugin 规则，所以本版需要重新导入 lplugin。

> 已经落盘的旧预览剧照不会因切换自动删除——想让「关闭」完全生效，需在 SenPlayer 端清掉自身图片缓存；新请求到的剧照即按新头处理。

## v4.9.0：预览剧照落盘开关（ARTWORK_LOCAL_CACHE，v4.10.0 起改为状态页切换）

> 以下为 v4.9.0 引入的落盘机制说明；v4.10.0 起开关的**设置入口**已移到状态页按钮（见上节），底层响应头行为不变。

新增开关 `ARTWORK_LOCAL_CACHE`（默认 `true`），**只控制预览剧照**（伪路径 `-pN-`，即详情页那组横版剧照/预览图）是否让 SenPlayer 落盘缓存：

| 值 | 预览剧照回图响应头 | 效果 |
|---|---|---|
| `true`（默认） | `Cache-Control: public, max-age=31536000, immutable` + `Expires` 一年 | 保持现状：SenPlayer 落盘，浏览不再请求 LOON |
| `false` | `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` + `Pragma: no-cache`（无 `Expires`） | 不落盘：每次浏览该片都重新走 LOON 回图，省本地空间 |

**不受影响、始终 immutable 落盘的图**：竖版海报（poster）、横版封面（`-c`）、演员头像（`-a`）。开关只作用于 `-pN-` 预览剧照一类。

- 关掉落盘后，预览剧照流会持续占用 LOON 回图请求（每次打开详情都重新取图），本地空间与请求量二选一，按需设置。
- 落盘与否最终取决于 SenPlayer 图片库是否遵守 `Cache-Control`；切换开关后建议清一次 SenPlayer 自身图片缓存再实测。

> 生效说明：回图响应头在 SenPlayer 请求图片时实时生成，**无需重新刮削**。但已经落盘的旧预览剧照不会自动删除——想让「关闭」完全生效，需在 SenPlayer 端清掉已缓存的图片；新请求到的剧照即按新头处理。状态页「预览剧照落盘」一行显示当前值，并可一键切换。

## v4.8.0：内部缓存只保留译文（不再原文 + 译文双份）

翻译后的结果现在**直接固化到 meta 主字段**（标题/片商/系列/分类/简介正文），并删除译文副本 `_i18n`、标记 `_translated`。缓存体积约省一半，且不再留存日文原文。

- **同一部片只翻一次**：缓存命中时已固化条目直接跳过翻译；翻译失败则保留原文、下次重试。
- **旧缓存自动迁移**：v4.8.0 之前带 `_i18n` 的存量缓存，主字段仍是原文——下次刮削会自动重新翻译一次并固化（顺带补上 v4.7.0 新增的简介正文译文），之后即只留译文。
- **关闭翻译（off）**：不触发迁移；未翻译过的条目显示原文，已固化条目仍显示译文（原文已丢弃，无法回退）。

> 生效说明：让影片重新刮削一次即可完成迁移并只留译文；新刮削的影片直接生效。演员/导演名、番号、图片等非翻译字段不受影响。

## v4.7.1：演职人员栏不再显示导演

演职人员栏（credits）现在只列演员，不再显示导演。实现为开关 `SHOW_DIRECTOR = false`（默认关闭）；如以后想恢复导演显示，把脚本常量改为 `true` 即可，导演名保留原名不翻译。

> 生效说明：该字段在刮削时写入实体，**需要让影片重新刮削一次**（或清掉对应缓存）才会更新已缓存的旧数据；新刮削的影片直接生效。

## v4.7.0：翻译字段调整（简介正文纳入翻译，移除导演/演员）

对 v4.6.0 的翻译字段做了两处修正：

- **新增：简介正文 `summary` 也翻译**。之前简介正文（`简介：…`）保留日文原文，现纳入翻译范围。简介常含换行/`<br>`，若原样送进「N| 逐行锚定」会被当成多条导致错位，因此**先把简介压成单行**再送翻；收集与最终显示共用同一个 `flattenSummary()`，保证送翻文本与显示文本一致。
- **移除：导演 `director`、演员 `actors` 不再翻译**。这两个字段的译文在 `buildEntity()` 里从未被读取（演员栏/导演栏按历史设计一直显示原名，演员头像还依赖原名索引），送去翻译只是白白上传文本+消耗额度。移除后界面显示不变。

**现在实际翻译的字段**：标题、片商、系列、分类、**简介正文**（共 5 类）；番号、演员名、导演名、日期/评分/图片等非文本字段不翻译。翻译仍按番号缓存（同一部只翻一次），关闭翻译（`TRANSLATE_BACKEND='off'`）时一律保留原文、零上传。

> 生效说明：译文按番号缓存，已缓存过的旧片仍是旧数据——让影片**重新刮削一次**即可看到简介译文（新刮削的影片自动生效）。

## v4.6.0：接入 B站 Index-Translate 免费 API 做翻译

把标题 / 片商 / 系列 / 分类从日文翻成简体中文（v4.7.0 起另加简介正文；导演/演员保留原名）。原来默认关闭的 DeepL（无 key）替换为**B站 Index-Translate 免费公网 API**，现在**默认开启**。

### 为什么换
- 免费、免 key、免本地 GPU，OpenAI 兼容；旗舰模型 `Index-Translate-35B-A3B`，覆盖 150 语种含日语，AV 垂直领域有专门评测。
- 服务端请求（LOON `$httpClient.post`），不受浏览器 CORS/WAF 限制，无需本地桥接代理。

### 开关与后端（`TRANSLATE_BACKEND`）
| 值 | 行为 |
|---|---|
| `'index'`（默认） | B站免费 API，日译中 |
| `'deepl'` | 原有 DeepL（需自己填 `DEEPL_KEY`） |
| `'off'` | 关闭翻译，保留日文原文，不上传任何文本，忽略旧缓存译文 |

### 实现要点
- **逐行锚定批量翻译**：一次请求翻多条（每批 `INDEX_BATCH=30` 条），提示词要求每行保留 `N| ` 编号；解析时按锚点还原顺序，乱序归位、缺行保留原文、异常/超时/限流(429/5xx)重试 2 次后仍失败则整批保留原文。
- **完全复用原有翻译管线**：`collectTranslatable` 收集字段、`applyTranslated` 回填、`meta._i18n` 番号级缓存（同一部只翻一次）、并发 3 + 间隔 120ms 节流、失败降级——都未改动，只替换了底层发送函数。
- `enable_thinking:false`，无思考链污染，直接出译文。

### 实测验证
用插件的确切提示词模板真实调用 API：5 行日文（虎山円光/処女宮/発売日…/监督…/人気メーカー…）全部正确译中并按锚点精确还原；测试桩覆盖三态开关、乱序归位、缺行保留、异常降级、请求体（免 key / thinking 关闭）。

### ⚠️ 隐私提示
B站 API 是**公网第三方服务**，开启后会把公开元数据（番号/片商/演员等）上传翻译。这些是公开信息、非个人隐私；若你不希望上传任何文本，把 `TRANSLATE_BACKEND` 改为 `'off'` 即可，插件将完全保留原文、零上传。

---

## v4.5.0：JavDB 源图片替换为 APP CDN 无水印封面

### 效果

JavDB 源的封面/竖图原本取自网页版 `/covers/`、`/thumbs/`（带水印）。v4.5.0 在回图时（`handleImage`）把 JavDB 图片 URL 改走 **JavDB APP 的 CDN**，取回后解密得到**无水印封面**，其余处理不变。

### 原理（参考 [laosiji-new.js](https://github.com/ZiPenOk/scripts) 的 `__LAOSIJI_JAVDB_APP_COVER__`）

1. **URL 转换** `javdbAppCoverUrl()`：`c0.jdbstatic.com/{covers|thumbs}/<name>/<file>.jpg` → `https://tp.spfcas.com/rhe951l4q/{covers|small_covers}/<name>/<file>.jpg`（`thumbs`→`small_covers`）。
2. **解密** `decodeJavdbAppCover()`：APP CDN 返回的是**首字节 XOR 加密**数据——首字节是密钥，其余每字节 XOR 密钥才是真实图片；若返回本身已是图片（magic bytes 命中）则直接用。解密后校验 magic bytes（JPEG/PNG/WebP），非图片判失败。
3. **集成**：`handleImage` 回图时，JavDB 图片先试 APP CDN；成功回无水印字节（带正确 `Content-Type` 和 immutable 缓存头），失败/非 JavDB 源一律降级原 URL 流程，**绝不影响其他源**。

### 实测验证

`YnY86`（SHKD-415 的 JavDB id）：APP CDN 返回 200/136150B，首字节 `0x29`，XOR 解码得 `ffd8ffe0...` 完整 800×536 无水印 JPEG。

### 降级保证

- 非 JavDB 域名（FANZA/JavBus/DMM/MGS 等）URL 不转换，走原流程。
- APP CDN 请求失败 / 非 200 / 解密后非图片 → 自动降级原 URL 正常回图，不空白、不报错。
- 无水印封面同样带 `immutable` 缓存头，SenPlayer 会落盘缓存。

---

## v4.4.0：修复「手动匹配的影片再次自动刮削被判已匹配跳过、但媒体库无数据」

### 问题现象

10 部影片自动刮削后，对其中 3 部做了手动匹配；删除 SenPlayer 与 LOON 缓存后再次自动刮削，**这 3 部被判「已匹配跳过」**，媒体库里却没有数据（点开是空壳）。

### 根因（5.zip / 6.zip 抓包实证）

| 证据 | 抓包事实 | 说明 |
|---|---|---|
| 5.zip 再次自动刮削 | `match/batch` 请求只剩 7 个番号，缺那 3 个手动匹配的 | 客户端在发请求前就因残留身份把它们判「已匹配跳过」，脚本收不到请求、无法补救 |
| 6.zip 那 3 个详情 | `media/batch`，`transportVersion=3`，请求 id 是**源伪 id**（`904737694` 等），实体是空壳 | 手动匹配写入的身份是源伪 id，与自动刮削的番号 hash 分裂成两套 |
| 身份分裂 | 自动刮削 entityKey=`hash(番号)`（如 `IPZ-722`→`tmdb:movie:922612733`）；手动匹配=`hash(番号\|源)` | 同一番号两个身份，删除只清其一，再次刮削凭残留身份误判「已匹配」 |
| 协议不匹配 | 手动匹配 media/batch 强制 `transportVersion=2`、`components` 写成字典 | v3 请求要的是 components **数组** + `{name,index}`，被改成 v2 结构后 SenPlayer 读成空壳 |
| 映射丢失 | LOON App「清除脚本数据」抹掉 伪id→番号 映射，且旧版有 24h 过期 | 映射是不可逆 hash，一旦丢失 media/batch 无法还原番号 → passthrough 空壳 |

### 修复

1. **身份统一（v3）**：手动匹配在 `transportVersion=3` 下 entityKey 改回**番号 hash**，与自动刮削同一身份；同一番号只有一个实体，删除干净、不再残留误判。
2. **协议自适应**：按 `transportVersion` 分流——v3 用 components 数组 + `{name,index}` + 原始 `{$tmdb}` 图片（与自动刮削 emit() 完全一致）；v2 保留源伪 id + 字典 + `{name,revision}` + `tmdbToV2`（4.zip 旧客户端）。**不再强制改 transportVersion**。
3. **映射长期化**：伪id→番号 映射有效期从 24h 延到 10 年；状态页「清缓存」不再删除身份映射（它是索引不是缓存），只清临时 items。
4. **验证**：用 6.zip（v3）/4.zip（v2）真实抓包跑桩，两分支共 17 项断言全通过——v3 下 entityKey=番号hash、components 数组/index 指向真实 `$tmdb` 图、旧空壳被清理、transportVersion 保持 3；v2 下 entityKey==result.id、字典/revision、图片 identity/sources，保持 2。

> **⚠️ 重要说明（务必看）**：脚本是被动拦截 http 请求，**无法强迫 SenPlayer 客户端对已被它标记「已匹配」的影片重新发刮削请求**（5.zip 里那 3 个根本没进请求）。v4.4.0 保证的是：今后再手动匹配不会产生身份分裂、不会残留空壳。
> **要救回当前这 3 部**，请在 SenPlayer 端对它们执行一次「取消匹配 / 删除元数据 / 重新刮削」（清缓存不会清媒体库的匹配状态），触发新的 `match/batch` 请求后即可正常刮出；之后 v4.4.0 不会再让它们分裂。

---

## v4.3.0：修复手动匹配「匹配保存失败」（v4.2.9 回归）

### 问题现象

手动匹配点选源后，SenPlayer 提示 **「匹配保存失败，请重试」**，媒体库记录未被更新。

### 根因（4.zip 抓包实证）

| 项目 | 值 | 说明 |
|---|---|---|
| media/batch 请求 `items[0].id` | `962548440` | search 阶段脚本返回的源伪 id = `hash(DSOD-060\|JavDB\|e8Nwnp)` |
| 原始响应 `results[0].entityKey` | `tmdb:movie:962548440:zh-CN` | id == 请求 id（SenPlayer 的查找铁律） |
| v4.2.9 替换后 `entityKey` | `tmdb:movie:956455873:zh-CN` | v4.2.9 改成番号 hash，`956455873 = 900000000+hash(DSOD-060)` |

SenPlayer 手动匹配按 `result.id` 拼出 `tmdb:movie:<result.id>:<lang>` 去 `entities` 里找实体，要求 **entityKey 的 id == result.id == entities key 三者一致**。v4.2.9 为消除"双实体"把 entityKey 改成番号 hash，破坏了这条等式，SenPlayer 找不到对应实体 → 保存被拒。这与 v3.8.1 曾修复过的问题是同一类回归。

### 修复

- 手动匹配 `buildEntity(...)` 恢复传入 `forceId = 源伪 id`（v3.9.0~v4.2.8 的正确行为），entityKey 回到 `tmdb:movie:<源伪id>:<lang>`，与 result.id、原始响应完全一致。
- revision 仍按源区分（换源可刷新），多源选源逻辑不变。
- 验证：`manualSourceId('DSOD-060','JavDB','e8Nwnp') = 962548440`，修复后 `entityKey = tmdb:movie:962548440:zh-CN`，与请求 id 一致 ✅。

> 注：v4.2.9 想解决的"双实体导致删除残留"问题，其处理方式（统一为番号 hash）与 SenPlayer 的协议冲突、不可用。手动匹配的实体身份必须与点选的源伪 id 绑定，不能与自动刮削强行统一——两者本就是不同流程、不同后端协议（v3/v2）。

---

## v4.2.9：统一手动匹配与自动刮削的实体身份（已被 v4.3.0 回退）

### 两条路径的数据结构差异

| 维度 | 自动刮削 (match/batch) | 手动匹配 (search + media/batch) |
|---|---|---|
| 后端协议 | v3（components 数组 + index） | v2（components 字典 + revision） |
| entityKey id | `hash(番号)` | 旧版 `hash(番号\|provider\|源id)` |
| result.source | `identity_mapping` | 旧版不设置 |

协议版本差异是后端设计（抓包证实后端两个端点分别返回 v3/v2），无需统一；真正的问题是 **entityKey 用了两套 id**。

### 问题现象与根因

自动刮削的影片再手动匹配后，同一番号在 SenPlayer 里存在**两个实体身份**（A=`hash(番号)`、B=`hash(番号|源)`）。删除时只清其一，再次刮削凭残留映射被判「已匹配跳过」但媒体库无数据。历史成功抓包（v3.8.x）证实：当时 `result.id` 用伪 id、`entityKey` 用番号 hash，两者本就不同且 SenPlayer 正常保存——v3.9.0 改 entityKey 为源伪 id 才引入双实体。

### 修复

- 手动匹配写入的 **entityKey 改回 `hash(番号)`**，与自动刮削完全一致 → 同一番号只有一个实体身份，删除干净。
- `result.id` 仍用源伪 id（点选/请求定位不变），`revision` 仍按源区分（换源可刷新），多源选源照常。
- 替换时清理该伪 id 原有的「源 hash」旧实体，避免残留双实体。
- `result.source` 补齐 `identity_mapping`，与自动刮削一致。

9 项针对性测试通过（entityKey 一致、伪 id 保留、旧实体清理、多源独立、自动刮削回归）。

## v4.2.8：JavDB 源只保留女演员

JavDB 详情页演员栏混有女演员和男演员，旧版 `jdbParseDetail` 男女通吃。现改为**只保留女演员**：

- 用性别标记判定：演员链接附近带 `♀` 符号、或红色/粉色字体 class（`has-text-danger`/`text-danger`/`is-danger`/`#ff3860`/`#e91e63`/`color:red`）= 女演员；带 `♂`/`male` = 男演员直接排除。
- 艺名去掉 `♀♂` 符号后入库，头像映射不受影响。
- **降级保护**：若页面结构变化导致一个女演员都没识别到，退回原来的全演员逻辑，避免漏数据。自动刮削兜底与手动匹配 JavDB 结果都覆盖。

10 项针对性测试通过（女演员筛选、♂ 排除、降级、集成）。

## v4.2.7：JavBus 预览图只探测第一张

v4.2.6 是「逐张探测每张 href 大图」——同一详情页 20 张图要发 20 次探测请求，慢且浪费。现改为**只探测第一张大图**：同一详情页的预览图来自同一批、状态一致，用第一张的结果决定整批：

1. 从详情页解析每个 `<a href="大图"><img src="pics/sample/缩略图"></a>` 配对；
2. **只探测第一张 href 大图**：
   - 返回 200+字节、或 302 到非占位 CDN（如 `pics.dmm.com`）→ **整批都用大图 href**；
   - 302 到 `now_printing.jpg` 占位图、404、超时 → **整批都用配对 sample 缩略图**；
3. 解析不到配对时退回整页扫 `pics/sample`（v4.2.2 行为）。探测请求从最多 20 次降到 **1 次**。

自动刮削（`fixJavbusPreview`）与手动匹配（JavBus 源分支）都调用同一个 `fetchJavbusSamples`，两处同时生效。降级后的 sample 图走 javbus 域名带 Referer 回图，大图走既有 3xx 跟随回图。9 项针对性测试全通过（探测次数=1、有效/失效/404/CDN/无配对/非 javbus）。

## v4.2.6：JavBus 预览图优先大图、失效才降级缩略图

v4.2.2 起对 JavBus 源无条件用详情页 `pics/sample/*.jpg` 缩略图（分辨率低）。v4.2.6 改为优先用高质量大图、逐张探测失效才降级——v4.2.7 进一步优化为只探测第一张。

1. 从详情页解析每个 `<a href="大图"><img src="pics/sample/缩略图"></a>` 配对；
2. 探测 href 大图：200+字节或 302 到非占位 CDN 保留大图；302 到 `now_printing.jpg`/404/超时降级 sample；
3. 解析不到配对时退回整页扫 `pics/sample`（v4.2.2 行为）。

## v4.2.5：兼容新版 match/batch 的 members 结构（根治"不进源搜索"）

上游 SenPlayer 更新后，match/batch 请求结构从 `items[]`（番号直接挂在 item 上）改为 **`items[].members[]`** 嵌套——番号、`id`、`type=tv`、`episode` 都挂在 member 上，响应 `results[].id` 也是 member.id。

**根因**：旧 `codeItemsFromRequest` 只认 `item.id`/`item.query`/`item.path`，遇到 `members` 结构时 `item.id` 不存在，全部条目被跳过 → `codeItems` 为空 → **脚本直接放行，根本不发起任何源搜索**。（这也解释了为什么之前几版副本截断修复看似"无效"——请求压根没进刮削流程。）

**修复**：`codeItemsFromRequest` 逐 `member` 识别番号（`member.id` 对齐 `results[].id`），老结构继续兼容。用用户实抓的 10 番号批次（全为 `XXX-000(1).mp4`）验证：10 个番号全部正确截断识别、id 对齐、生成 10 个实体。老结构与批处理测试全部回归通过。

## v4.2.4：副本截断补强（扩展名 / 包裹符）

v4.2.3 对纯 `ADN-006(1)` 有效，但实测两类仍失败：
- **`ADN-006(1).mp4`**：副本标记被文件扩展名挡在中间、不在末尾，剥不到 → 拼成 `ADN0061MP-004`；
- **`[ADN-006](1)`**：方括号包裹番号时，旧正则把整个 `[ADN-006]` 当副本剥掉变空。

**修复**（`stripCopySuffix`）：
- 先去文件扩展名（`.mp4/.mkv/.avi/.m4v/.ts/.webm/...`），让副本标记回到末尾；
- 副本括号**只认纯数字内容**（`(1)`/`（1）`/`[1]`），避免误剥 `[ADN-006]` 这类番号外壳；
- 末尾再单独去掉包裹番号的外壳括号（`[ADN-006]` → `ADN-006`）。

现 `ADN-006(1)`、`ADN-006(1).mp4`、`ADN-006_1.mp4`、`[ADN-006](1)` 全部识别为 `ADN-006`，两位数合法番号（`ABC-01`）仍不误伤。29 项测试全通过。

## v4.2.3：番号副本后缀截断

文件名番号带副本标记时刮削会取错番号：`KV-151_1` 被 `normalizeCode` 删掉下划线黏成 `KV-1511`、`ABP-984(1)` 因末尾非数字导致番号解析失败返回 null。

**修复**：新增 `stripCopySuffix()`，在归一化**之前**先剥离末尾的副本标记，只保留主体番号：
- 括号类：`(1)`、`（1）`、`[1]`、`【1】`（内容不限，全半角都支持）
- 下划线类：`_1`、`_2`…（仅 1~2 位数字，避免误伤 `ABC-01` 这类两位数字合法番号）
- 叠加后缀如 `MSFH-007_1(1)` 反复剥离最多 3 层。

接入两个入口，**自动刮削**（`normalizeCode`）与**手动匹配**（`manualCodeFromQuery` 在 `_`→`-` 转换前调用）均生效。`KV-151_1` / `KV-151(1)` → 都按 `KV-151` 刮削；正常番号不受影响。20 项针对性测试全通过。

## v4.2.2：批处理兜底串行 + JavBus 真实预览图

**① KV-151/XV-463 合刮被丢弃**。v4.2.1 单刮能兜底 JavDB 成功，但和别的番号一起刮时被丢弃。根因：批处理时多个无精确源番号同时触发 JavDB 兜底，并发搜 JavDB 撞上限流挑战页（`jdbPageBad` 专门检测），两个兜底全部失败；加上 429/503 会直接 `cb(null,'failed')` 放弃整个番号。

**修复**：
- JavDB 兜底改为**串行队列**（`fetchJavDBFallback` → 队列 → `fetchJavDBFallbackRaw`），两次之间留 700ms 间隔，避免并发限流。单刮无影响。
- MetaTube 搜索遇 429/503 不再直接放弃，继续下一个查询词并最终走 JavDB 兜底。

**② JavBus 预览图是失效占位图**。实测 MSFH-007 在 javbus 详情页有正常预览图，但刮到的是 DMM 失效图。根因：MetaTube 的 javbus provider 抓的是 `#sample-waterfall/a` 的 `href`（点开的大图，指向 `pics.dmm.co.jp/...jp-N.jpg`），这些图多已失效（302 到 `now_printing.jpg` 占位图）；而 javbus 页能正常显示的是 `<img src>` 的 `pics/sample/*.jpg` 缩略图。

**修复**：JavBus 主源（自动刮削 + 手动匹配）改从详情页 `homepage` 抓 `#sample-waterfall` 里可正常显示的 `pics/sample/*.jpg` 覆盖 DMM 预览图（支持绝对/相对路径、jpg/webp），带 6s 超时兜底，抓不到就用原图不卡流程。这些图仍走回图层带 Referer + immutable 落盘。

桩测试 10 项全通过（sample 解析/相对路径/串行队列/429 走兜底）；`node --check` 通过。

## v4.2.1：详情预览图 302 修复 + 番号模糊命中不误取

两个问题：

**① 详情预览图失败**。MetaTube 的 JavBus 源 `preview_images` 实际是 DMM 的 `pics.dmm.co.jp/...jp-N.jpg`，这些 URL 会 **302 重定向**到 `pics.dmm.com` 实际 CDN。旧版回图 `serve()` 只认 `status===200`，302 被当失败，随即 302 回原 URL 让 SenPlayer 直连（同样拿不到）→ 详情里预览图全空。而 v4.2.0 修的封面/竖图是 javbus 域名 + Referer 直接 200，所以只有预览图挂。

**修复**：`serve()` 在 LOON 端手动跟随 3xx（最多 3 跳防循环），跨域名时按新 URL 重算 Referer（javbus→DMM 不再误带 javbus Referer），跟到最终 200 字节再回传。

**② KV-151 / XV-463 取错源、不兜底**。抓包实测：请求 `KV-151`，MetaTube `fallback=true` 返回 6 条全是模糊番号（KVDD-151、KKV-1151、NKKVR-151…），**无精确项**；旧版逻辑是"无精确项就保留模糊列表"，于是选了第一条 KVDD-151，且因为有结果就不触发 JavDB 兜底。`XV-463` 同理错取 PXVR-463。

**修复**：
- 搜索无精确番号时不再保留模糊结果，改为继续下一个查询词；所有词都无精确项时走 JavDB 兜底（`doSearch` 的 `idx>=terms.length` 分支）。
- 增加**脏缓存自检**：命中缓存时若 `meta.code` 能解析出番号且明确与查询不符（KV-151 缓存成 KVDD-151），自动删掉缓存重新刮。这样即使之前已写入错片缓存，升级后重开也会自动纠正，无需手动清缓存。

桩测试 10 项全通过（3xx 跟随/跨域名 Referer/JavDB 兜底/有精确项不误伤/脏缓存清除）；`node --check` 通过。

## v4.2.0：JavBus 图片改为带 Referer 正常回图（不再置空）

旧版（v3.7.1～v4.1.0）把 `javbus.com` 的封面/缩略图识别为不可用并**置空丢弃**，因为裸请求返回 403。本次改为在**回图层补同源 Referer 取回原图**，封面、竖图、**详情页预览图**全部保留：

- **根因**：JavBus 图片是防盗链——请求不带 `Referer` 时 `/pics/cover/*`、`/pics/sample/*` 都返回 403；带同源 `Referer: https://www.javbus.com/` + 浏览器 UA 即可正常 200（与 OpenAver、Jellyfin PhoenixAdult 等抓取器的图片代理方案一致）。
- **改动**：`handleImage` 的 `serve()` 现在按域名决定请求头——`javbus.com` 图带 `Referer` + `User-Agent`，其他源保持原样；移除所有 `isBlockedImage()` 置空/过滤逻辑（改名 `isJavbusImage()` 仅用于判断是否补头）。
- **效果**：手动匹配里选 JavBus 源、或自动刮削主源命中 JavBus 时，`posterThumb` / `cover` / 预览图不再为空；`ARM-738`、`BGN-040` 这类只有 JavBus 精确源的番号也能正常显示海报和预览图。
- **缓存头不变**：回图仍是 `immutable` 长期缓存，由 SenPlayer 落盘，不重复请求 LOON。
- 桩测试：javbus 图带 Referer+UA、其他源不带、javbus 预览图不再被过滤，全部通过；`node --check` 通过。

## v4.1.0：手动匹配默认带上 JavDB 结果

此前（v4.0.0）JavDB 只在 MetaTube **完全没有精确源**时才兜底出现。本次改为：手动匹配搜索番号时，**无论 MetaTube 有没有结果，都默认把 JavDB 结果作为 `[JavDB]` 候选追加进列表**，你可以和其他源一起自由挑选：

- **默认追加**：`manualSearchSources` 拉完 MetaTube 全部精确源后，无条件再抓一次 JavDB，追加为 `[JavDB]` 候选；点选后按 JavDB 详情生成实体（与其他源同样的 entityKey 一致性保证）。
- **失败不影响**：JavDB 抓取失败/撞登录墙时，MetaTube 源列表照常返回，不受影响；两边都没结果时才放行。
- **自动刮削不变**：自动刮削路径的 JavDB 兜底仍只在 MetaTube 全部无结果时触发（本次只改手动匹配）。

桩测试：手动匹配默认含 JavDB 场景全部通过；`node --check` 通过。

## v4.0.0：JavDB 兜底源（MetaTube 全部源无结果时）
>（历史行为：v4.0.0 的手动匹配仅在无精确源时才兜底 JavDB；v4.1.0 起改为默认带上。）

当 MetaTube 所有源都搜不到某番号时，自动改用 **JavDB 网页抓取**兜底，避免番号刮不出来：

- **触发时机**：① 自动刮削 `fetchMetaTube` 全部搜索词都无结果；② 手动匹配 `manualSearchSources` 无精确源。MetaTube 有结果时不触发，完全走原逻辑。
- **抓取链路**：`/search?q=<番号>` 找到详情页 → `/v/<slug>` 解析标题、番號校验、片商/系列/导演、演员、类别、评分、时长、封面、竖版缩略图、samples 预览图。解析成与 `mapMovieInfo` 对齐的 meta，复用 `buildEntity`，标题/简介/演员分组规则一致。
- **手动匹配呈现**：兜底源作为一个 `[JavDB]` 候选出现在搜索列表里（与 MetaTube 各源并列），点选后按 JavDB 详情生成实体。
- **域名与稳健性**：`javdb.com` 主站、`javdb582.com` 镜像轮换；匿名抓取（不带 Cookie，兜底请求量极小）；登录墙/风控页自动跳过；结果按番号分片缓存，重复刮削不重复抓。
- **放行**：JavDB 也搜不到或撞登录墙时，与原逻辑一致放行，不影响正常影片。

桩测试：JavDB 兜底 10/10、自动刮削兜底 4/4、多源 15/15，全部通过。

## v3.9.0：手动匹配列出全部源供选择

此前手动匹配搜索一个番号只返回**单个结果**（固定取 MetaTube 首个源），无法选其他源。本次改为：

- **列出全部精确源**：搜索番号时调 MetaTube search，把 `number` 精确等于该番号的**所有源**（如 `ABP-984` 实测有 FANZA×2、MGS、JAV321、JavBus 等）全部列成候选，标题带 `[源名]` 前缀（`[FANZA]`/`[MGS]`/`[JAV321]`…）便于区分；每个源有**独立伪 id** `hash(番号|provider|源id)`（冲突自动顺延）。
- **按选中源刮削**：点选任一候选后，media/batch 用映射里记录的 `provider + 源id` 拉**该源**详情（演员、简介、预览图、评分按该源），实体 `entityKey` 直接用该源伪 id，与 `results[0].id`/搜索 `providerId` 三者一致（不重蹈 v3.8.0 保存失败）。
- **安全放行**：非番号关键词、`number` 无精确匹配的源（如搜 `ONED-314` 只模糊命中 `NHDTC-01401`）一律不注入，保持原样，不影响正常影片。
- 旧映射（v3.8.1 只有番号、无源信息）自动兼容，仍按单源逻辑处理。

桩测试 15/15 通过（多源列表、独立 id、按源取详情、演员清洗、id 一致、错番号放行）。

## v3.8.1：修复手动匹配点击搜索结果「匹配保存失败，请重试」

点击搜索结果保存时报错，根因是**实体 id 与请求 id 对不上**：

- search 阶段的 `providerId` 用**用户查询番号**算（`900000000+hash`），但 `buildEntity` 用**后端返回番号**算 `entityKey`。
- 当 MetaTube `fallback=true` 把番号模糊匹配成别的片（实测搜 `ONED-314` 返回 `NHDTC-01401`）时，两者算出的 id 不同：`results[0].id=971403911` 却指向 `entityKey=tmdb:movie:942519672:zh-CN`，`entities` 里还残留一个空的原始实体。SenPlayer 按 id 找不到对应实体 → 保存失败。

修复：
- **统一 id 基准**：`buildEntity` 新增 `forceCode` 参数，手动匹配 search/media-batch 两处都用「查询番号」算 `providerId`/`entityKey`/`mediaId`，保证三者与映射 key、请求 id 完全一致，`entities` 里只生成可被按 id 命中的实体。
- **严格番号校验**：手动匹配刮到的 `meta.code` 与查询番号不一致时一律放行（不再把错番号内容写进搜索结果）。即 `ONED-314` 这类元数据里查不到的番号，保持原样不误刮，而不是错配成别的片。
- 自动刮削（`match/batch`）路径不受影响，仍用原逻辑。

## v3.8.0：手动匹配 —— 单番号视频重新刮削

在媒体库选中一个视频 →「手动匹配」时，用番号重新刮削。原流程中手动匹配走的是**两个和自动刮削完全不同的端点**，此前插件未覆盖，番号片搜不到或匹配到错误 TMDB 结果。本次新增对这两个端点的接管：

| 端点 | 方法 | 处理 |
|---|---|---|
| `/api/scrape/v1/search?query=<名称>` | GET | 搜索词是番号时，用 MetaTube 结果替换搜索列表；**非番号关键词原样放行** |
| `/api/scrape/v1/media/batch` | POST | 只对命中「伪 id→番号」映射的条目生成实体；其他 id 原样放行，不影响正常影片 |

关键点：
- **番号严格识别**：单 token、含数字、标准连字符番号（可多段，如 `HARAMASE-HAKAI-0010`、`259LUXU-1900`）或短「字母+数字」（`ABP984`）。普通片名（含空格，如截图里的 `Shinjuku Incident`）、片名+年份（`Taken-2008`）、纯数字年份统统放行。
- **两阶段映射**：search 命中番号时把 `伪id(900000000+hash) → 番号` 写入持久化存储；media/batch 用请求里的 id 找回番号刮削，生成响应。映射 24h 过期、清缓存时一并清除。
- **新版响应格式**：search 结果与 media/batch 实体按 SenPlayer 6.4.99 的 **transportVersion 2** 构造——`components` 是 hash→内容 的字典，实体用 `{name, revision}` 引用，图片用 `identity/sources` 对象（封面/预览/演员头像仍走 `/javdb/<番号>-...-v311.jpg` 本地回图，复用 immutable 缓存）。标题/简介/演员分组逻辑与自动刮削完全一致。
- **不影响正常影片**：非番号 query、未映射的 media/batch id、MetaTube 查不到的番号，一律 `$done({})` 原样放行。

**验证**：桩测试 12 项全通过（非番号放行、番号替换搜索、v2 图片、映射写入、未映射放行、实体注入、components hash、演员清洗、标题含番号、entityKey 指向）；`node --check` 通过。

**生效方式**：需重新导入 lplugin（见顶部说明），导入后手动匹配番号片即生效。

## v3.7.16：MGS 身份词改年龄锚点截断

v3.7.15 靠身份词表丢弃 MGS 的名字+年龄+身份串，但身份词（如 `AV女優`）无法穷举：`瀧本雫葉さん 27歳 AV女優` 会被拆成 `瀧本雫葉さん` 和 `AV女優` 两个演员。本次改为**以年龄 token（`N歳/N代/N才`）为分界**：MGS 单人串格式固定是「名字 [备注] 年龄 身份」，年龄及其后内容一律截断丢弃，不再依赖词表是否收录该身份词；年龄粘在名字后（`まおさん(仮)23歳…`）则取年龄前的部分。前导 tab / 全角空格一并归一。多人串（不带年龄，如 `白鳥麻央 河北彩花`）仍按空格逐个拆成多位演员。FANZA 括号别名与广告垃圾清洗不变。

**生效方式**：LOON 更新插件即可；新刮削立即生效，已缓存片子下次浏览组装实体时就地清洗（老缓存头像 key 自动迁移），无需清缓存。

## v3.7.15：清洗演员名脏数据（FANZA 括号别名 / MGS 年龄身份串）

MetaTube 上游演员字段会混入非姓名内容，直接当演员名用会导致头像查不到、别名归一只命中原名、演职栏出现脏串。本次在 `mapMovieInfo`（新刮削入口）与 `finalize`（缓存命中入口，幂等）两处统一清洗，头像与别名归一都走干净名，老缓存的 `actorImages` key 同步迁移、头像不丢。

- **FANZA 括号别名**：`河北彩花（河北彩伽）`、`小日向みゆう（清原みゆう）`、`みなみ羽琉（みなと羽琉）` → 取括号外主名 `河北彩花` / `小日向みゆう` / `みなみ羽琉`（随后照常走别名表归一到中文规范名）。
- **FANZA 混入的广告垃圾**：演员数组里混进的 `＼最大70%OFF！…／`、`2026/12/18(金)まで`、`セール会場へ`、`閉じる`、`$(document).ready(function(){…})` 等整条丢弃。
- **MGS 名字+年龄+身份**：单人 `白鳥麻央 22歳 大学生` → `白鳥麻央`；`まおさん(仮)23歳 自称ドM現役高●教師` → `まおさん`。按空格拆词后剔除 `N歳/N代/才` 及身份职业词（大学生/OL/教師/看護師/主婦…）。
- **多人空格串**：`白鳥麻央 河北彩花` → 拆成两位演员，分别查头像、分别归一。

清洗规则集中在脚本配置区 `ACTOR_ATTR_RE` / `ACTOR_JUNK_RE`。**生效方式**：LOON 更新插件后，新刮削立即生效；已缓存的片子下次浏览组装实体时会就地清洗（老缓存头像 key 自动迁移），无需清缓存。

## v3.7.12：演员名归一改拉自建别名表

归一数据源由 Gfriends 索引直查改为自建别名表 `actor-aliases.txt`（与插件同仓库，JavDB 有码+无码演员列表批量提取，1112 个带别名演员；规范名 = JavDB 显示名，即通行中文名）。Gfriends 组内带中文名的演员太少（用户 871 个缓存演员仅 18 个会改名），自建表同批命中 342 人、263 人改名为中文名。插件拉表走 jsdelivr 镜像优先、raw 兜底；整表不落盘，有未缓存演员才拉一次，解析结果逐个缓存（缓存键换 `alias_<原名>`，旧 `gf_alias_` 结果不再使用；正 30 天、负 7 天），拉取失败保持原名、不阻断刮削，失败 1 小时内不重试。表里没有的演员与同名对应多个规范名的歧义名保持原名、不补。日志改名逐个打印 `alias <原名> -> <规范名>`，未命中打印 `alias miss <原名>`。演员 id 按规范名、同片多名去重、头像按原名、标题/简介原名同步替换等行为不变。开关 `ALIAS_ENABLED` 在脚本配置区。更新别名表只需推送新的 `actor-aliases.txt`（负缓存 7 天内新补的演员可能仍显示原名，清缓存可立即生效）。

## v3.7.8：summary 压成单行

真机确认弹窗方括号段确为 `title`、不是 `originalTitle` 回退，弹窗显示分类这点暂时不处理。`summary` 本身含换行时，组装 `overview` 前先压成单行：中日文断行直接接上，西文单词断行补一个空格，`<br>` 一并去掉。处理在组装阶段，旧缓存里的换行 summary 删片重匹配即生效，无需清缓存。

## v3.7.6：标题/简介最终结构（简介弹窗拼 [title]）

真机实测确认 SenPlayer 简介弹窗拼在 `overview` 前的是 `[title]`。标题保持 `番号 标题 分类`；`overview` 不放番号+标题，只留 `片商：X；系列：X；简介：summary`（缺失字段跳过，全缺失时 overview 为空、弹窗只剩 `[title]`）。弹窗最终显示为 `[番号 标题 分类] 片商：X；系列：X；简介：summary`，番号标题只出现一遍。`originalTitle` 用不带分类的「番号 标题」。

> **生效方式**：LOON 更新插件后，已刮过的片子需在 SenPlayer 删片重匹配（或状态页清缓存后重刮）才会换成新简介。

## v3.7.3：默认关闭 DeepL 翻译，不上传任何文本

出于隐私与额度考虑，**翻译默认关闭**：`DEEPL_ENABLED = false`，`DEEPL_KEY` 已清空。脚本不再向 DeepL 或任何第三方上传标题、片商、演员、类别等文本，标题/简介/类别全部保留日文原文。即使旧缓存里已有译文，也**不再显示**（`buildEntity` 在关闭态忽略 `meta._i18n`）。

关于 DeepL 免费政策：老的「API Free 每月 50 万字符」已于 2026-07 停售，现改为 Developer 方案**一次性 100 万字符、用完不重置**；想继续用得上 Growth 付费方案。脚本保留翻译代码框架,将来若想重新开启：把 `DEEPL_ENABLED` 改回 `true`、在 `DEEPL_KEY` 填入你自己的 key（**不要提交到公开仓库**）即可。默认关闭时状态页显示「DeepL 翻译：关闭」。

## v3.7.2：演职人员栏导演名也保留日文原文

承接 v3.7.1「演员名不翻译」，`crew[].name`（导演）也改回原名（如 `若菜`），与演员栏一致，不再用 DeepL 译文。改动仅一行：`crew` 里 `name: director` → `name: meta.director`。已刮过的片子下次浏览回图不受影响；要应用新的演职人员栏文案需在 SenPlayer 删片重刮（或状态页清缓存重刮）。

## v3.7.1：番号精确过滤 / 竖版海报 / 演员名不翻译

针对你截图和反馈的四个问题：

### 1. 搜番号为什么返回别的番号？会刮错吗？

`fallback=true` 的语义是「**各源搜不到时，回退到服务端本地数据库做模糊匹配**」，所以数据库里标题相似或关键词沾边的旧记录也会被带回来。实测 `BBI-174` 返回 6 条：前 2 条是精确命中（JavBus / JAV321），后面几条 DUGA 是 `ENDX-56x`、`NPS-4xx` 等**完全不同的番号**。

**有风险，v3.7.1 已加保险**：脚本现在按 `normalizeCode(结果.number) === 目标番号` 精确过滤，只用精确命中的结果。这样既不会选错主源，v3.6 的「跨源借预览图」也不会从无关影片借图。日志可见 `search filtered BBI-174 exact=2/6`。若某番号所有结果都不带精确番号，则保留原列表兜底（避免完全搜不到）。

### 2. JavBus 源（如 BBI-174）没封面缩略图

**原因：JavBus 图片防盗链**。实测 `https://www.javbus.com/pics/thumb/4hnf.jpg` 和 `.../pics/cover/4hnf_b.jpg` 裸请求 GET 都返回 **403**（HTML 挑战页），LOON 回图失败、SenPlayer 直连也加载不了，所以缩略图空。

**修复（v4.2.0 起）**：不再置空丢弃 JavBus 图，而是在回图层 `handleImage.serve()` 对 `javbus.com` 图片自动补 `Referer: https://www.javbus.com/` + 浏览器 UA，取回字节再回传（带 immutable 缓存头）。这样封面、竖图、详情页预览图都直接用 JavBus 原图显示，不再依赖跨源借图；只有 JavBus 精确源的番号（如 ARM-738、BGN-040）也能正常出图。

>（旧行为 v3.7.1～v4.1.0：识别 `javbus.com` 图置空，让跨源补图从精确命中的候选源 JAV321 借 DMM 官方图 `bbi00174pl.jpg` / `bbi00174ps.jpg`，并过滤 javbus 预览图。该策略已由 v4.2.0 的 Referer 回图取代。）

### 3. ABP-984 没有竖屏封面缩略图

**原因：FANZA 详情接口把 `thumb_url` 也给成了横版 `pl.jpg`**（搜索结果里其实是竖版 `ps.jpg`）。脚本按详情优先取 `thumb_url`，于是海报位拿到横版大图，看起来「没有竖屏缩略图」。

**修复**：新增 `dmmPortrait()`，把 DMM 图片 URL 的 `pl.jpg` 自动转成 `ps.jpg`（竖版海报）。该转换同时作用于**老缓存的回图**，所以已刮过的 ABP-984 不用清缓存也能立刻显示竖版海报。

### 4. 演职人员栏演员名不翻译

`cast[].name` 改回日文原名（如 `皆瀬あかり`），不再用 DeepL 译文；演员头像仍按原名索引，不受影响。导演（crew）在 v3.7.2 起同样保留日文原名。**注**：v3.7.3 起翻译默认关闭，简介/标题/类别也全部为日文原文；以下「简介/标题用译文」的描述仅在手动开启翻译时成立。

## v3.7.0：DeepL 翻译 + 标题/简介调整

按你的要求做了三处改动：

1. **简介去掉番号**：以前 `overview` 是 `FC2-1228911；片商：虎山円光；演员：皆瀬あかり`，现在变成 `片商：虎山圆光；演员：皆濑明里`——番号前缀删掉，其余照旧（片商/系列/导演/演员，没有这些字段时回退为标题）。**（注：v3.7.4 起简介已重新组合为「番号；标题；片商；系列；summary」，见文首。）**
2. **类别标签复制一份到标题后**：标题格式变成 `番号 标题 类别1•类别2…`，例如 `FC2-1228911 迷人的美少女 苗条•荡妇`。`genres` 标签本身仍保留（单组 `•` 分隔），标题后只是**多复制一份**，方便在列表里直接看到类别。
3. **DeepL 翻译**：标题、简介里的片商/系列/导演/演员、类别标签，都经 DeepL API 翻成**简体中文**（`ZH-HANS`）。

### DeepL 实现要点

| 项 | 说明 |
|---|---|
| 端点 | `https://api-free.deepl.com/v2/translate`（key 以 `:fx` 结尾必须走 free 端点；付费 key 改 `DEEPL_API` 为 `api.deepl.com`） |
| 鉴权 | `Authorization: DeepL-Auth-Key <KEY>`，POST JSON `{"text":[...],"target_lang":"ZH-HANS","source_lang":"JA"}` |
| 为何强制 `source_lang=JA` | 实测自动检测会把「虎山円光」这类日文人名误判成中文而原样输出；强制日文后能正确译成「虎山圆光」 |
| 批量 | 一部片的所有文本（标题+片商+系列+导演+演员+类别）合并成**一次**请求，多部片按 `DEEPL_BATCH=50` 切块、`DEEPL_CONCURRENCY=3` 并发 |
| 缓存 | 译文写进该番号的片断缓存 `meta._i18n[ZH-HANS]`，**同一部片只翻译一次**；状态页清缓存后会重新翻译 |
| 失败兜底 | 网络错/429/529/5xx 最多重试 2 次；401/403/456（配额超限）本次运行内停用翻译；任何失败都**保留原文**，不阻断刮削 |
| 演员头像 | 头像仍按**日文原名**索引（`meta.actorImages` 的 key 是原名），只是显示名换成译文，头像不会丢 |
| 额度 | 该 key 实测 `character_limit=1,000,000`。每部片约几百字符，上千部足够；用完会返回 456 并自动停翻（刮削照常） |

> **已刮过的片子怎么生效**：脚本在响应阶段对缓存命中的片也会补翻译，所以只要 SenPlayer 重新发起 `match/batch`（在媒体库里删除那几部重新匹配，或状态页清缓存后重刮）就会得到译文+新标题结构。已落盘的封面/预览图不受影响。
>
> 想关掉翻译：`DEEPL_ENABLED = false`；想改繁体：`DEEPL_TARGET = 'ZH-HANT'`；想换 key：改 `DEEPL_KEY`（付费 key 记得同步改 `DEEPL_API`）。

## v3.6.0：主源缺预览图时跨源补全

有些番号主源（FANZA）详情里 `preview_images` 是空的，导致只有封面没有剧照，例如 **ABP-984**：FANZA 源返回 0 张，但搜索结果里的 JavBus / JAV321 源有 13 张（同样是 DMM 官方 `pics.dmm.co.jp` 的图，质量一致）。

v3.6 的处理：详情补全后若发现 `previews` 为空，就从搜索结果里的**其他候选源**逐个查详情，借它们的预览图（和封面的兜底）补进 meta：

- **只借图片，不换主源**：标题、简介、演员、评分等仍用主源数据，仅预览图/封面被补。
- **最多查 2 个候选源**，避免拖慢；候选详情失败静默跳过，不影响刮削。
- 主源本身有预览图时**完全不查候选**，零额外开销。
- 日志出现 `preview filled from JavBus/ABP-984 n=13` 即表示补全成功。

> 注意：补全只影响**新刮**的番号。已缓存的旧片（如之前刮的 ABP-984）需要清掉该片缓存重刮才会补——状态页 `https://javdb.com/javdb-cookie/status` 可清空缓存，但会全部重刮；只想补个别片子的话，在 SenPlayer 里删除那几部重新匹配即可。

## v3.5.0：双后端自动故障切换

换成你自建的两个后端，第一个连不上/报错时**自动切到第二个**，无需手动干预：

| 顺序 | 后端 | Token |
|---|---|---|
| 1（主） | `https://metatube-server-r2w52yin-zhuangef.cloady.io` | 已内置 |
| 2（备） | `https://metatube-server-xz3h.onrender.com` | 已内置 |

切换机制（都在脚本顶部配置区）：

- **请求级重试**：每个 API 请求按顺序试可用后端；遇到网络错误、401/403、429、503、5xx 就标记该后端故障并立即改用下一个重试同一次请求。404（番号没收录）不算故障，不切换。
- **故障冷却持久化**：故障后端冷却 `BACKEND_FAIL_COOLDOWN_MS = 10 分钟` 后才重试，状态存在 LOON 持久化存储里，跨脚本执行有效——避免每次都先撞那个挂掉的后端（实测自建后端冷启动要 5~12 秒，冷却太短会误判）。
- **自动恢复**：冷却期满后若后端重新可用，会自动清掉故障标记恢复使用。状态页 `https://javdb.com/javdb-cookie/status` 会显示两个后端当前的 OK/COOLING 状态。
- **超时放宽**：`MT_TIMEOUT_MS` 从 20s 提到 25s，适配自建后端冷启动。

> 实测：两个后端都能正常返回 search/detail/演员头像；cloady 首次请求约 12 秒、render 约 4 秒（冷启动），之后会快很多。若某个后端长期不用想临时摘掉，把它从 `MT_SERVERS` 数组注释掉即可。

## v3.4.0：刮削并发提速

之前每批 10 个番号是**串行**处理的：一个接一个，每部要 `search` + `detail` 两次请求，每次间隔 400~700ms，且后端单次请求 RTT 约 1.8 秒——一批下来约 40~50 秒。瓶颈是**网络等待被串行叠加**，不是后端扛不住（实测公开后端并发 20 请求零 429）。

v3.4 改了两点：

- **番号并发**：每批用 `MT_CONCURRENCY = 5` 个 worker 同时刮，让网络等待重叠，而不是排队。10 部一批约从 40~50 秒降到 10~15 秒（视后端响应速度）。
- **请求间隔下调**：`MIN_GAP_MS` / `GAP_JITTER_MS` 从 `400/300` 降到 `150/150`。全局节流仍会把每个请求排到不同时隙，**并发不会瞬间打爆后端**。

启动时日志变为：`v3.4.0 loaded ... concurrency=5 gap=150~300ms`，处理批次时多一行 `concurrency start workers=5 codes=10`。

**想调整速度**（脚本顶部「速度配置」区）：

| 需求 | 改法 |
|---|---|
| 更稳（后端偶发 429/503） | `MT_CONCURRENCY` 调小到 2~3，`MIN_GAP_MS`/`GAP_JITTER_MS` 调大到 300~500 |
| 更快（自建后端/网络好） | `MT_CONCURRENCY` 调大到 8~10，`MIN_GAP_MS`/`GAP_JITTER_MS` 可保持 150 |
| 回到老的串行保守模式 | `MT_CONCURRENCY = 1` |

> 关于「每 10 个视频一个 `match/batch`」：这是 **SenPlayer 客户端自己**的批量大小，脚本无法也不必改动——脚本是在响应阶段拦截并改写这 10 个结果。提速的正确做法是把批内这 10 个并发处理（v3.4 已做），而不是改批量大小。

## v3.3.0：图片彻底落盘 SenPlayer + 回图不检查 TTL

之前封面/艺术图/演员头像走 LOON 本地回图，响应头是 `Cache-Control: no-store`，导致**每次浏览都重新请求 LOON**，删了 LOON 缓存或片子过 30 天就会变空图。v3.3 改了两点：

- **回图不检查 TTL**：新增 `movieGetForImage()`，电影分片只要在就回图（不按 30 天过期判定），避免 SenPlayer 清了图片缓存而分片又过期时回图失败。刮削元数据仍按 30 天 TTL 刷新，互不影响。
- **图片长期缓存头**：回图响应从 `no-store` 改为 `Cache-Control: public, max-age=31536000, immutable`（+ `Expires` 一年），让 SenPlayer 把图片缓存/落盘到本地。**落盘后浏览不再请求 LOON**；只有 SenPlayer 清掉自己的图片缓存，才会重新走 LOON 回图。

> **注意**：插件只能提供"允许长期缓存"的响应头，是否真正落盘取决于 SenPlayer 的图片加载库是否遵守 `Cache-Control`（主流实现基本都遵守）。是否落盘请实测：关闭 LOON 后打开已刮的片子，封面/头像仍在即说明已落盘成功。
>
> 实体结构未变（revision 31 / `-v311`），**已刮好的媒体库无需刷新**；之前没被 SenPlayer 缓存的图会在下次浏览时回图一次并落盘。

## v3.2.0：修复刮到 1000 部左右 LOON 不停自动重启

**根因不是网络拥堵，而是脚本缓存设计导致内存溢出（OOM）**。v3.1 把上千部影片的完整元数据存在**一个大 JSON 对象**里，于是：

- 每成功刮一部，就 `JSON.stringify` 整个大对象写盘一次（`handleResponse`）——O(n²)，到 1000 部时内存/磁盘开销爆炸；
- 每张封面/预览图/头像请求（上千部 ≈ 上万张图）都把整个大对象 `JSON.parse` 一遍（`handleImage`）；
- LOON 的 `$persistentStore.write` 对单个 value 有大小上限，写几 MB 字符串会失败/截断，进一步造成读取异常。

iOS 的 LOON 网络扩展内存受限，上述叠加触发系统 Jetsam 杀进程 → 表现为 LOON 自动重启、刮削中断。截图里 1576 匹配 / 460 失败就是在这个阶段崩的。

**修复：缓存改为按番号分片**（`smt_v11_<番号>` 一部一个 key）：

- 写：每部只写自己那一小条，不再整体序列化；
- 读：图片请求只读当前这一部，不再 parse 整个大对象；
- 演员头像同样按演员名分片；
- 索引只存番号字符串数组（很小），用于状态页计数和清缓存；
- **一次性迁移**：首次加载自动把 v3.0/v3.1 的旧大对象缓存拆成分片，**已刮的 1000 部结果保留，不用重刮**；
- `REQ_KEY` 暂存加 5 分钟过期 / 80 条上限，防止失败批次的 id 累积成大对象。

实体结构未变（revision 31 / 图片后缀 `-v311`），已刮好的媒体库无需刷新。

## v3.1.0 相对 v3.0 的变化

1. **清理旧代码/注释**：删除换源后已无用的 JavDB 网页抓取与 HTML 解析、登录 Cookie 捕获、账号停用降级、LOON 通知、半速风控等整段遗留逻辑，以及 v1.x～v2.x 的十几段版本注释。脚本从 1647 行精简到约 640 行，只保留「番号识别 → MetaTube API → 实体组装 → 本地回图」主链路。状态页精简为「MetaTube 状态 + 清缓存」。
2. **标题前统一加番号**：所有番号（不再只 FC2）的标题与简介前都加番号前缀，已带则不重复。
3. **演员头像**：详情补全后按演员名调 MetaTube `/v1/actors/search?q=<演员名>`（Gfriends 源）取头像，写入 `cast.image` 走本地回图；按演员名缓存 30 天，同演员跨片零请求，取图失败不影响刮削。可用 `MT_ACTOR_AVATAR=false` 关闭。
4. **元数据刷新**：缓存键升 `metatube-v10`、revision 31、图片后缀 `-v311`，SenPlayer 会重新拉一次元数据/封面/头像。

## 这次改了什么：刮削源整条换掉

之前插件是自己抓 **JavDB 网页**（搜索页 + 详情页 HTML 解析），所以一直在和 JavDB 的限流、登录墙、账号封禁搏斗。v3.0 彻底换了思路：

> **不再访问 JavDB**，改为调用 **MetaTube Server 的 JSON API**。MetaTube 是 Jellyfin/Emby 生态里成熟的番号刮削后端，一个后端聚合 30 个数据源，自带缓存和图片代理。

### MetaTube 的刮削原理（你问的部分）

MetaTube 分两层：

| 层 | 角色 | 本项目对应 |
| --- | --- | --- |
| **Server（Go 后端）** | 真正去各源站爬取、缓存到数据库、提供统一 REST API | `metatube-server.hf.space`（本次用的公开免费后端） |
| **Plugin（Jellyfin/Emby 插件）** | 只调 Server 的 API，把返回的元数据写进媒体库 | 本 Loon 脚本相当于这个角色 |

**关键 API**（插件源码 `ApiClient.cs`）：

```
GET /v1/providers                          查看后端启用了哪些源
GET /v1/movies/search?q=<番号>&fallback=true&provider=<可选>
                                           搜索，返回按源优先级排序的结果数组
GET /v1/movies/<provider>/<id>?lazy=false  取详情（简介/演员/标签/片商/系列/评分/封面/预览图）
GET /v1/images/primary/<provider>/<id>     图片代理（裁剪/压缩/加水印）
```

**刮削源优先级**怎么设：

1. **服务端**（主要）：每个 provider 有 `Priority` 常量，FANZA = 1000+1、JavDB = 1000−3 等，数字越大越优先。可用环境变量覆盖，如 `MT_MOVIE_PROVIDER_FANZA__PRIORITY=1000`、`...JAVBUS__PRIORITY=0`（0 = 禁用该源）。
2. **插件端**（本 Loon 脚本采用）：Jellyfin 插件的 `MovieProvider.GetSearchResults` 逻辑是——拿 `fallback=true` 搜索结果（服务端已排好序），再按 `RawMovieProviderFilter`（逗号分隔、从左到右优先级递减）过滤重排，最后取第一个。本脚本**沿用服务端默认顺序、不额外重排**，即 `MT_PROVIDER=''` + `fallback=true`，行为和插件默认一致。

本次用的公开后端 `https://metatube-server.hf.space` 启用了 30 个源（实测）：

```
10musume, 1Pondo, AVE, C0930, Caribbeancom, CaribbeancomPR, DAHLIA, DUGA, FALENO,
FANZA, FC2, FC2PPVDB, Gcolle, Getchu, H0930, H4610, HEYZO, HeyDouga, JAV321,
JAVFREE, JavBus, KIN8, MGS, MURAMURA, MYWIFE, PACOPACOMAMA, Pcolle, SOD,
TOKYO-HOT, fc2hub
```

**里面没有 JavDB**，所以彻底不再碰 JavDB —— 之前的登录 Cookie、限流、封号降级那一整套逻辑在 v3.1.0 已全部删除，不再参与刮削。

演员头像走独立的 `GET /v1/actors/search?q=<演员名>`，返回 Gfriends 头像数组（`data[].images[]`），带括号的演员名也能命中；脚本优先取 name 精确匹配项的头像，按演员名缓存 30 天。

## 实测效果

`IPZZ-415` 搜索返回 `FANZA`（首选）、`JAV321`；详情补全后字段齐全：

| 字段 | 示例 |
| --- | --- |
| title | キレイなお姉さんのえぐいフェラチオと凄まじい顔面ザーメンシャワー 楓カレン |
| summary | 完整日文简介 |
| actors | 楓カレン |
| genres | スレンダー / 痴女 / 顔射 / 単体作品 / フェラ / … |
| maker / label / series | アイデアポケット / ティッシュ / … |
| score | 4.39（5 分制，脚本换算为 8.8/10 显示） |
| cover / thumb | DMM 原始图片 URL（脚本本地回图） |

## 你可能需要改的配置

脚本顶部「v3.0.0 MetaTube 配置」区：

```js
const MT_SERVERS = [                 // 后端列表，按顺序用，挂了自动切下一个
  { server: 'https://metatube-server-r2w52yin-zhuangef.cloady.io', token: '...' },
  { server: 'https://metatube-server-xz3h.onrender.com', token: '...' }
];
const MT_FALLBACK = true;            // true=跨源搜索（服务端优先级）
const MT_PROVIDER = '';              // 留空=默认；填 'FANZA' 则只用 FANZA
const MT_ACTOR_AVATAR = true;        // 演员头像开关；省请求可设 false
const MT_TIMEOUT_MS = 25000;         // 单次超时（自建后端冷启动慢，放宽）
const BACKEND_FAIL_COOLDOWN_MS = 10*60*1000; // 故障后端冷却 10 分钟
const MT_CONCURRENCY = 5;            // 每批并发刮削的番号数（1=串行；越大越快）
const MIN_GAP_MS = 150;              // 相邻 MetaTube 请求间隔下限（防后端限流）
const GAP_JITTER_MS = 150;           // 抖动上限
const DEEPL_ENABLED = true;          // DeepL 翻译开关（关掉则保留日文原文）
const DEEPL_KEY = '...:fx';          // DeepL API key（:fx=免费账户）
const DEEPL_API = 'https://api-free.deepl.com/v2/translate'; // 付费账户改 api.deepl.com
const DEEPL_TARGET = 'ZH-HANS';      // ZH-HANS=简体 / ZH-HANT=繁体 / ZH=不区分
const DEEPL_SOURCE = 'JA';           // 强制日文源（留空自动检测会误判日文人名）
const DEEPL_BATCH = 50;              // 单次翻译请求最多文本条数
const DEEPL_CONCURRENCY = 3;         // 同时发出的 DeepL 请求数
```

- **加/换后端**：直接改 `MT_SERVERS` 数组，每项填 `{ server, token }`；公开后端 token 留空。想临时摘掉某后端，把它那行注释掉即可。
- **想自建后端**：Docker 一行命令部署，把地址加进 `MT_SERVERS`：
  ```
  docker run -d -p 8080:8080 --name metatube ghcr.io/metatube-community/metatube-server:latest
  ```
  若设了 TOKEN，填在对应项的 `token` 字段。局域网用 `http://<你的IP>:8080` 即可（注意 LOON 需允许 HTTP）。
- **想只用某个源**：`MT_PROVIDER = 'FANZA'`，同时把 `MT_FALLBACK` 改 `false`。
- **不想请求演员头像**：`MT_ACTOR_AVATAR = false`（头像栏留空，但请求更少、刮削更快）。
- **想再快/再慢**：优先调 `MT_CONCURRENCY`（并发数），必要时配合 `MIN_GAP_MS` / `GAP_JITTER_MS`；详见顶部 v3.4 速度章节。

## 部署与验证

1. 用 `Senplayer-AVScrape.lplugin` 重新导入插件（因文件名与状态页域名变更），脚本为同名 `Senplayer-AVScrape.js`。
2. LOON 里「更新插件」，随便刮一个文件夹。
3. 日志搜 `[AVScrape]` 应看到：
   ```
   v3.7.4 loaded | backends=2 [#1OK:...cloady.io | #2OK:...onrender.com] | provider=DEFAULT | fallback=ON | actorAvatar=ON | deepl=OFF | concurrency=5 gap=150~300ms | cache=sharded-v11 | revision=31 | image=immutable-1y
   match/batch HIT | node=scrape-xxx.senmuse.com | stage=response
   concurrency start workers=5 codes=10
   metatube hit IPZZ-415 -> FANZA/ipzz00415 (2 results)
   metatube IPZZ-415 ok source=FANZA cover=yes actors=1 avatars=1
   replaced=N entities=M
   image serve ABP-001 / image bytes ABP-001 58234
   ```
   出现 `metatube hit` 即说明新源生效；`avatars=N` 是成功取到的演员头像数；`image serve` / `image bytes` 是回图落盘日志。翻译失败时日志会有 `deepl failed status=...` 或 `deepl skip translation ...`，此时保留日文原文，不影响刮削成功。

> 状态/清缓存入口：`https://javdb.com/javdb-cookie/status`（javdb 永久域名，由 LOON 直接返回本页，不会真正访问该网站）。元数据 `revision` 31、图片后缀 `-v311`、分片缓存键 `smt_v11_*`，已刮好的媒体库无需刷新。

## 验证情况

- `node --check` 语法通过。
- **v3.7 翻译专项 34 项全通过**：标题=番号+译文标题+译文类别、简介去番号且用译文、genres 单组 `•` 标签、DeepL 请求格式（free 端点/鉴权头/`ZH-HANS`+`source_lang=JA`）、456 停用、429 重试、批量切块与译文分片缓存、缓存命中零请求、端到端替换且 `$done` 仅一次、翻译失败保留原文、状态页显示 DeepL 行。真实调用 DeepL API 返回 200（`虎山円光→虎山圆光`、`皆瀬あかり→皆濑明里`），额度 `1,000,000` 字符。
- **v3.7.1 修复专项通过（24 项）**：番号精确过滤（BBI-174 混合结果只留 2 条精确项，DUGA 干扰项被剔除）、`dmmPortrait()` 把 FANZA `pl.jpg` 转 `ps.jpg`、javbus 403 图剔除后从 JAV321 借 DMM 图、老缓存回图自动兜底、演职人员栏演员名保留日文原文。实测 JavBus 图片 403、DMM `ps.jpg` / `pl.jpg` 均 200。
- **v3.7.2 导演名专项通过**：`crew[].name` 保留原名（与演员栏一致），不翻译。
- **标题/简介最终结构专项通过**：标题=番号+标题+分类；简介=片商；系列；简介：summary（弹窗自拼 `[title]`，故简介不含番号标题，避免重复；缺失字段跳过、summary 压单行、演员导演不入简介）；开启翻译时标题/片商/系列用译文而 summary 保留原文，关闭/失败时全部原文；v3.7 专项 45 项、v3.7.1 专项 25 项全通过。
- **v3.7.3 关闭翻译专项通过**：源码默认 `DEEPL_ENABLED=false`、`DEEPL_KEY` 清空；端到端零 DeepL 请求；旧缓存带译文时标题/简介/类别仍全部显示日文原文。
- **历史回归**：v3.6（18/20）、v3.5（23/25）、v3.4（16/18）、v3.3（28/29）、v3.2（25/27）剩余失败项均为旧测试里写死的版本号 `v3.6.0` 断言，以及 v3.2 断言「标题不含类别」（v3.7 按要求在标题后追加类别），属预期变更，非功能回退。
- **v3.6 预览图补全专项 20 项全通过**：ABP-984 场景（FANZA 无预览图 → JavBus 补全 13 张）、只借图片不改主源标题/演员、主源有图时不查候选、候选失败静默跳过；实测两个后端 search/detail/演员头像接口均 200。
- **v3.5 双后端故障切换专项 25 项全通过**：配置与 token、后端状态机（标记故障/冷却持久化/恢复）、请求级切换（首个 503 自动换第二个并成功刮削）、404 不触发切换；真实联调两个后端 search/detail/演员头像接口均 200。
- **v3.4 并发专项 18 项全通过**：并发 worker 配置、并发下 6 部全部替换且 `$done` 只一次、分片写入、10 部并发耗时显著低于串行基线；实测公开后端并发 20 请求零 429/503。
- **v3.3 回图专项 29 项全通过**：回图不检查 TTL（过期 40 天分片仍可回图）、刮削仍按 30 天 TTL、回图响应头为 `public, max-age=31536000, immutable` + Expires、演员头像同缓存头、302 兜底不变、控制页 `no-store` 保留。
- **v3.2 分片缓存专项 27 项全通过**：分片读写、旧大对象缓存迁移（含二次加载不重复迁移）、1000 部规模下图片只读单片且单片 <1KB、无 >100KB 的整体写盘、stash 上限保护。
- **v3.2 端到端 10 项全通过**：40 部批量刮削全部替换、每部独立分片写入、缓存命中零 API 请求、图片按番号回图。
- **MetaTube 专项 33 项全通过**：配置、字段映射（标题/简介/日期/评分/演员/标签/片商/系列/导演/封面/预览图）、API 流程（search + info 两次调用、fallback/lazy 参数）、真实后端连通性与非 JavDB 源验证。
- **端到端 21 项全通过**：5 批 × 4 部共 20 部全部替换、缓存命中零请求续刮、图片回显。
- **回归全通过**：v2.19 全量 49、入口专项 39、通知/Cookie 12。
