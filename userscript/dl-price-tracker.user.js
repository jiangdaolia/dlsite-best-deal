// ==UserScript==
// @name         DLsite 最优买法 + 史低
// @namespace    https://github.com/jiangdaolia/dlsite-best-deal
// @version      0.6.106
// @description  在 DLsite 页面显示平台现价与史低、比较语言版本，并按官方优惠券提供分单建议
// @author       Syoius & Cassandra-fox; coupon insights maintained by jiangdaolia; purchasing improvements by Reyanna0o0
// @license      MIT
// @match        https://www.dlsite.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @inject-into  content
// @connect      dlwatcher.com
// @connect      data.jsdelivr.com
// @connect      api.github.com
// @homepageURL  https://github.com/jiangdaolia/dlsite-best-deal
// @supportURL   https://github.com/jiangdaolia/dlsite-best-deal/issues
// 更新地址必须是「会移动」的地址，不能钉死某个版本：
// 之前写成 @v0.6.90 这种固定 tag，脚本里记的地址永远指向它自己，
// 于是「检查更新」永远看到同一版本 → 表现为「油猴无法更新」。
// 也不要用 jsDelivr 的 @latest：它的 tag 解析缓存很顽固，实测同一时刻
// 能返回 0.6.87、0.6.90 等好几版之前的文件（2026-10-25）。这里用 GitHub
// 官方的「最新 release 附件」永久地址，内容永远指向最新一版、没有任何解析缓存。
// @updateURL    https://github.com/jiangdaolia/dlsite-best-deal/releases/latest/download/dl-price-tracker.user.js
// @downloadURL  https://github.com/jiangdaolia/dlsite-best-deal/releases/latest/download/dl-price-tracker.user.js
// ==/UserScript==

(function () {
  "use strict";

  // Directly derived from syoius/dlTracker4TamperMonkey, which is itself
  // derived from Cassandra-fox/dlTracker. See README and LICENSE for details.

  const APP_NAME = "DL Price Tracker";
  const APP_VERSION = "0.6.106";
  const saleHistoryRequests = new Map();
  const SALE_HISTORY_NOT_FOUND_TTL_MS = 10 * 60 * 1000;

  const DLWATCHER_BASE = "https://dlwatcher.com/product";
  const FAVORITE_API_PATH = "/girls/load/favorite/product";

  const BATCH_SIZE = 10;
  const BATCH_INTERVAL_MS = 1000;
  const REQUEST_TIMEOUT_MS = 10000;
  const SAME_ORIGIN_TIMEOUT_MS = 15000;
  const CART_RENDER_CONCURRENCY = 4;
  const BROWSE_RENDER_CONCURRENCY = 4;
  const BULK_RULE_FETCH_CONCURRENCY = 3;
  // 结构无法识别的活动页只做短期退避，避免一次改版让活动整天消失。
  const BULK_RULE_RETRY_INTERVAL_MS = 10 * 60 * 1000;
  const RETRYABLE_FETCH_ATTEMPTS = 1;
  const RETRY_BASE_DELAY_MS = 450;
  const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const BULK_RULE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const MAX_FAVORITES = 500;
  const ENABLE_WISHLIST_ACTION_PANEL = false;
  const ENABLE_CART_DIAGNOSTIC_PANEL = false;
  const BUY_LATER_SORT_STORAGE_KEY = "dltracker-buy-later-sort-enabled";
  const BUY_LATER_SORT_MODE_STORAGE_KEY = "dltracker-buy-later-sort-mode";
  const BUY_LATER_SORT_MODE_LOWEST = "lowest";
  const BUY_LATER_SORT_MODE_DISCOUNT = "discount";
  const BUY_LATER_SORT_MODE_PRICE = "price";
  const BUY_LATER_SORT_MODE_PLATFORM_EXPIRY = "platform-expiry";
  const BROWSE_SORT_MODE_STORAGE_KEY = "dltracker-browse-sort-mode";
  const BROWSE_SORT_MODE_FAVORITE_STORAGE_KEY = "dltracker-browse-sort-mode-favorite";
  const LOWEST_FIRST_STORAGE_KEY = "dltracker-lowest-first";
  const COUPON_DETAILS_STORAGE_KEY = "dltracker-show-coupon-details";
  const BROWSE_FILTER_STORAGE_KEY = "dltracker-browse-bundle-filter";
  const BROWSE_ACTIVITY_FILTER_STORAGE_KEY = "dltracker-browse-activity-filter";
  const BROWSE_COUPON_FILTER_STORAGE_KEY = "dltracker-browse-coupon-filter";
  const BROWSE_COUPON_CATEGORY_STORAGE_KEY = "dltracker-browse-coupon-categories";
  const BROWSE_HIDE_PURCHASED_STORAGE_KEY = "dltracker-browse-hide-purchased";
  const BROWSE_HIDE_CARTED_STORAGE_KEY = "dltracker-browse-hide-carted";
  const BROWSE_SORT_MODE_NATIVE = "native";
  const UPDATE_NOTICE_SEEN_VERSION_KEY = "dltracker-update-notice-seen-version";
  const UPDATE_REPO = "jiangdaolia/dlsite-best-deal";
  const UPDATE_BANNER_CLASSNAME = "dltracker-update-banner";
  const UPDATE_CHECK_STORAGE_KEY = "dltracker-update-check-at";
  const UPDATE_DISMISSED_VERSION_KEY = "dltracker-update-dismissed-version";
  const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
  // 两个源都可能被缓存到旧版本（实测同时取到 0.6.90 与 0.6.92），所以都查、取更大的那个。
  // GitHub API 排前面：它返回的是 release 本身，不受 jsDelivr 的 tag 解析缓存影响。
  const UPDATE_LATEST_SOURCES = [
    {
      url: `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`,
      pick: (json) => json?.tag_name,
    },
    {
      url: `https://data.jsdelivr.com/v1/packages/gh/${UPDATE_REPO}/resolved?specifier=latest`,
      pick: (json) => json?.version,
    },
  ];
  const DEAL_PLANNER_STORAGE_KEY = "dltracker-deal-planner-v1";
  const DEAL_PLANNER_MAX_ITEMS = 12;
  const DEAL_PLANNER_MAX_COUPONS = 8;
  const DLSITE_COUPON_API_PATH = "/books/mypage/coupon/list/ajax";
  const DLSITE_PRODUCT_INFO_PATH = "/maniax/product/info/ajax";
  const PRODUCT_METADATA_TTL_MS = 30 * 60 * 1000;
  const DEAL_CACHE_STORAGE_KEY = "dltracker-deal-insight-cache-v4";
  const CART_SNAPSHOT_STORAGE_KEY = "dltracker-cart-snapshot-v5";
  const ACCOUNT_INDEX_STORAGE_KEY = "dltracker-account-index-v1";
  const ACCOUNT_INDEX_LOCK_STORAGE_KEY = "dltracker-account-index-lock-v1";
  const LANGUAGE_FAMILY_CACHE_STORAGE_KEY = "dltracker-language-family-cache-v2";
  const LANGUAGE_DIALOG_RESTORE_STORAGE_KEY = "dltracker-language-dialog-restore-v1";
  const ACCOUNT_REFRESH_COOLDOWN_MS = 60 * 1000;
  const LANGUAGE_FAMILY_TTL_MS = 24 * 60 * 60 * 1000;
  const ACCOUNT_METADATA_BATCH_SIZE = 40;
  const ACCOUNT_METADATA_BATCH_PAUSE_MS = 10 * 1000;
  const ACCOUNT_INDEX_REQUEST_VERSION = 12;
  const ACCOUNT_INDEX_LOCK_TTL_MS = 60 * 1000;
  const ACCOUNT_READ_PREEMPTED_TEXT = "本页读取已被另一页面接管";
  const DLSITE_MEMBER_STATUS_PATH = "/load/member/status";
  const DLSITE_BOUGHT_PRODUCTS_PATH = "/load/bought/product";
  const PRODUCT_CODE_REGEX = /\b([RBV]J\d{6,})\b/i;
  const DEAL_INSIGHT_CLASSNAME = "dltracker-deal-insight";
  const DEAL_PROCESSED_ATTRIBUTE = "data-dltracker-deal-processed";
  const MAX_PRODUCT_METADATA_BATCH = 100;
  const MAX_PRODUCT_METADATA_ENTRIES = 2000;
  const RELEASE_NOTES = {
    "0.6.106": [
      "修复简中等翻译作品点击史低返回404：译者购买子编号改查同语言作品父编号，弹窗明确标注两个编号，不借用日语原版历史",
      "真正未收录时显示暂无记录，不再提示稍后重试；缺失结果缓存10分钟，避免反复请求",
    ],
    "0.6.105": [
      "点击列表、收藏、详情和购物车的史低，查看年度打折天数、近期打折间隔与折扣记录",
      "历史数据复用史低接口并缓存24小时；样本不足不推算频率，不预测下次打折日期",
    ],
    "0.6.103": [
      "收藏夹页（mypage/wishlist）现在和搜索/分类/排行页一样支持史低优惠计算、优惠助手（优惠券与平台活动筛选）、排序与隐藏已购买/隐藏购物车：收藏夹卡片并入统一浏览分析管线，不再单独渲染",
      "收藏夹默认保持 DLsite 原顺序，排序控件照常提供、手动选择后才重排你的精选列表，且排序选择单独记录、不影响其他列表页",
    ],
    "0.6.102": [
      "修手机端「算算亏了多少」弹窗里冒出「算算亏了多少」「数量对不上？」两个按钮：弹窗自己的明细表也有作品链接，被当成了页面价格表，工具栏于是挂进了弹窗表头",
      "解析已购页时现在会跳过脚本自己弹窗里的表格、作品链接与列表，只认 DLsite 页面上真正的价格表/作品列表",
      "弹窗打开期间不再重挂工具栏：此时页面的 DOM 变动（懒加载、广告位）与已购列表无关，不必跟着重算",
    ],
    "0.6.101": [
      "手机端（maniax-touch 等 xxx-touch）的「購入履歴」页现在也有「算算亏了多少」：以前只认桌面版的 <table> 价格表头，手机版是每部作品一张卡片、根本没有表格，按钮因此从未出现",
      "手机版按卡片解析：作品编号取自作品链接，实付金额拼 work_price_base + work_price_suffix，作品类型取自卡片上的 icon_MNG/icon_SOU 等图标，结算与弹窗和桌面版完全一致",
      "手机端工具栏挂在作品列表上方；标签仍写在每一部的价格处，翻页/重绘后会自动补回",
    ],
    "0.6.100": [
      "另一个 DLsite 页面崩溃或被强杀、既不释放租约也不发跨页事件时，本页点「接管读取」照样能接到手：接管是单方面的，不看对方是否还活着",
      "对面页面留下的租约到期时自动重绘界面，「另一页面正在读取」不会因为对方不响应而一直挂着",
    ],
    "0.6.99": [
      "另一个 DLsite 页面正在读取账号信息时，本页按钮会变成「接管读取」，点一下直接由本页接手，不用再等一分钟租约过期",
      "接管会立刻中断原页面正在进行的账号请求（购物车、已购清单、已购页翻页），原页面以中性提示「本页读取已被另一页面接管」收尾，不再显示红色报错",
      "多页面同时接管以最新一次点击为准：锁记录带时间戳与令牌，旧页面无法把自己写回去",
      "冷却只对本页连点生效；存在其他页面读取时，接管会跳过冷却，避免被对方的 lastManualAt 挡住",
    ],
    "0.6.98": [
      "「切到全部」光改下拉不生效、还得再点一次「表示」——脚本现在直接算出这次提交的地址并同源抓一遍，等于替你点了那次「表示」，不再依赖页面上有没有「全期間」链接",
      "加了一条不依赖页面结构的兜底：页面列出的条数明显少于已购接口（不足六成且至少差 5 条）时，一律按接口全量统计并读取，绝不会再因为页面被筛成 3 条就把「已购买」显示成 3 部",
      "账号信息的「已购页」一行现在总是给出两个数字（列出 N 条 / 接口 M 条），一眼能分清是页面被筛了还是接口本来就只有这么多",
      "「已购清单核对」的诊断里新增「页面口径」一行（是否只列出部分、页面条数、页面自己写的合计、说明），下次对不上直接看这行",
      "页面只少几条时（例如页面 39 条、接口 43 条）仍以页面为准，那是已下架/旧编号，不会被改回接口全量",
    ],
    "0.6.97": [
      "修正「读取账号信息后还是只有当月几部」：已购买页的月份筛选走的是地址路径（/mypage/userbuy/=/year/2026/month/10/），不在查询串里，之前只判断查询串，结果把「只看 10 月」的 3 条当成了全量",
      "读取账号信息时一律从未筛选的已购买页地址开始，不再继承当前页的月份、类型、关键词筛选",
      "读到的第一页如果还停在某个月，会自动找到「全期間 / すべて」入口改读那一份，并在面板上写「已切到「全期間」读取」",
      "实在找不到「全期間」（页面结构不同）时不再拿当月几条当全量：改用已购接口的全量条数，并写明「已购页停在 2026年10月（3 条），已改用接口全量 43 条」",
      "「算算亏了多少」在带筛选的页面上会提示「本页有筛选，只结算这 N 条」，避免又以为只买了这么点",
    ],
    "0.6.96": [
      "点「算算亏了多少」时会先把购买历史展开到全部：反复点原站的「もっと見る」直到点不出新行，再结算，不再只算眼前显示的那几条",
      "展开时会在工具栏显示进度（第几次、已经多少条），展开完再开始读史低；点了没新行就立刻收手，不会无限点",
      "展开用的是「先挡住默认跳转再点」的方式，链到下一页的链接不会把整页带走；最多点 30 次、60 秒",
      "「已购清单核对」和读取账号信息时如果就在已购买作品页，也会先展开再读；远程读到的页面若还需要展开，会提示「页面需展开才能读全」",
      "翻页上限从 6 页放宽到 12 页，条目多的账号不会在翻页阶段被截断",
    ],
    "0.6.95": [
      "读取账号信息时，会先同源读一次「已购买作品页」（含翻页），只针对页面上真正列出的作品读取：接口里多出来的跨分区、已下架、被 302 到主编号的旧编号不再进读取队列，也不计入「已购买」数量",
      "账号信息里的「已购买」现在和页面上看到的条数一致；多出来的条目单独标成「页面未列 N 条」，并附上页面自己写的「全 N 件」和已购页读取状态",
      "已购页读不到（未登录、结构变化、风控）时自动退回接口全量，不会把已购买算成 0",
      "「已购清单核对」优先用读取时已经抓到的页面编号，不再重复翻页请求；接口全量清单仍完整保留在那里做差集",
    ],
    "0.6.94": [
      "「算算亏了多少」的实付、史低、差额三列现在都同时给日元和人民币：主行是金额本身，下一行小字是折算值，不用自己按汇率换算",
      "人民币界面下实付仍保留页面原文（¥62.00）做主行，小字给折算日元；日元界面反过来，主行日元、小字给人民币",
      "合计行与「多花 / 省下 / 合计差额」也一并双币种，复制的文本版同步（三列都写成「1,455円（≈¥61.98）」）",
      "估不出汇率时只显示日元，不留空括号",
    ],
    "0.6.93": [
      "更新地址换成 GitHub 官方的「最新 release 附件」永久地址（releases/latest/download/...）：内容永远指向最新一版，没有任何解析缓存；jsDelivr 的 @latest 实测会在不同节点返回 0.6.87、0.6.90 这种好几版之前的文件",
      "自检不再只信一个源：GitHub API 与 jsDelivr 版本接口都查，取两者里更新的那个，任一源被缓存成旧版本都不会导致「明明有新版却不提示」",
      "本版请手动装一次（旧版本里存的地址改不掉），装好后右下角有新版会自动提示",
    ],
    "0.6.92": [
      "新增「自己检查新版本」：油猴的检查更新只会说「已是最新」，看不出是 CDN 缓存旧版还是真没新版；脚本现在每 6 小时自己问一次最新版本，只有真的有新版时才在右下角出一条可关闭的小提示",
      "提示里的「更新」链接钉到具体版本（@v0.6.92 这种），不走 tag 解析、点开一定能装到那一版；装完后提示自动消失",
      "检查走 jsDelivr 的版本接口，失败再退回 GitHub API，两条都不通就静默跳过，不影响任何现有功能",
    ],
    "0.6.91": [
      "修「油猴无法更新」：v0.6.89/0.6.90 把 @updateURL 钉成了固定版本地址（@v0.6.90），脚本里记的更新地址永远指向它自己，检查更新只会看到同一版本，所以后面发版一概收不到",
      "更新地址改回 jsDelivr 的 @latest（跟随最新 tag），以后发版无需再改地址；刚发版时新 tag 需要几分钟被 CDN 解析到，属正常延迟",
      "本次仍要手动装一次（旧版本里存的死地址改不掉），装好后版本号应显示 0.6.91",
    ],
    "0.6.90": [
      "「算算亏了多少」的「差额」列同时给出人民币：以前只写日元（+1,076円），和页面上的金额对不上，现在写成「+1,076円 ≈ +¥45.84」",
      "汇总里的「多花」「省下」「合计差额」也一并折成人民币，人民币按本地商品估算的汇率折算，弹窗末尾只留「1 元 ≈ N 円」的说明",
      "复制的文本版同步带上人民币差额，方便直接贴出来核对",
    ],
    "0.6.89": [
      "更新地址改用显式版本 tag（@v0.6.89），不再依赖 jsDelivr 的 @latest：@latest 有约 12 小时解析缓存，刚发版时会一直检查不到新版本",
      "以后每个版本都会把 @updateURL/@downloadURL 指到自己的 tag，发出即可用；本次需要手动装一次，之后沿新地址自动更新",
    ],
    "0.6.88": [
      "「算算亏了多少」明细表新增「类型」列：按 DLsite 的 work_type 标出音声/漫画/游戏/CG·插画/小说/动画/音乐/工具等，光看编号分不清买的是什么",
      "类型来自商品元数据，缓存里没有的编号在点按钮时批量补一次（不超过 100 条，本身带 30 分钟缓存），失败只是该行显示「-」，不影响结算",
      "不认识的类型代码原样显示（例如 ET3），不静默吞掉；文本版同步加「类型」列，未计入的行也一并标类型",
    ],
    "0.6.87": [
      "修史低标签被塞进「支付方式」列：以前只按表头文字算价格列在第几列，数据行的列序和表头错开一格时就整体偏移，标签和按钮都挂错了列",
      "价格列改为逐行按「哪一格真的有金额」定位，表头列号只用于在多个候选之间排序；带币种的金额优先，裸数字只在整格就是一个短数字时才认",
      "「算算亏了多少」按钮也按表头里的「価格/价格/價格」那一格挂；已经挂错列的工具栏会被自动搬回价格列",
      "价格列原文诊断块增加表头各列标题与整行各列原文，列序再错位也能一眼看出金额落在第几列",
    ],
    "0.6.86": [
      "修「表格里的数和最后算的合计对不上」：实付与史低现在都先取整成整数円再逐行相减、逐行累加，表格「差额」列加起来一定等于合计差额",
      "修二次解析被污染：史低标签注入价格格后，「史低379 JPY」会被当成实付金额，导致该行差额变 0；现在把价格原文记在行属性上，解析只读原文",
      "明细表不再隐去未计入的行：没读到史低、价格没解析出来的作品也会列在表格末尾并标注「未计入」，本页行数 = 计入 + 未计入",
      "实付列同时显示原币与折算日元（¥62.00 ≈ 1,455円），汇率改用多条商品的中位数估算，并在汇总里写出「1 元 ≈ N 円」",
      "汇总增加自检：明细差额之和与合计差额不一致时会直接标红提示，方便第一时间发现口径问题",
    ],
    "0.6.85": [
      "「算算亏了多少」不再被禁用：以前只要价格列解析不到金额（例如中文界面按人民币显示 ¥62.00），整个按钮就是灰的点不动，看起来像坏了",
      "价格列支持人民币写法（¥62.00 / 62.00元 / CNY 1,234.50 / JPY 1980），按本地 CNY/JPY 比例折成日元再和史低比，估不出汇率时该行标为未解析",
      "解析不到金额也照常开弹窗，并把价格列原文（表头位置 + 前 5 行单元格文本）摊出来，可一键复制反馈",
      "点击监听改挂在工具栏上，页面重绘克隆按钮也不会丢；读取卡住 120 秒后允许重新点击，不再永久锁死",
    ],
    "0.6.84": [
      "更新源从 raw.githubusercontent.com 换成 jsDelivr（指向最新 tag）：国内网络经常连不上 raw，脚本管理器会表现为「检查更新」永远没有新版本",
      "本次需要手动重装一次才会切到新的更新源，之后就能自动更新了（同一脚本就地升级，不会出现两份）",
      "jsDelivr 有约 12 小时 CDN 缓存，刚发布的版本最迟半天内能检查到；急用可以直接下 Releases 里的附件",
    ],
    "0.6.83": [
      "差异「原因」列不再说「作品页已被 DLsite 删除」：作品页 404 时改用作品信息接口取标题，按作品键认出同一部作品当前在售的另一个编号，写成「原版销售页已下架，同一作品的 RJxxxx 仍在售/可下载（购买记录不受影响）」",
      "只有确实找不到同作品编号时才写「销售页已下架（404）」，并提示购买记录仍在「購入履歴」、2016 年后停售作品官方仍可再下载",
      "弹窗汇总新增「原版下架·简中版在售」分类，说明不管是哪种情况，已买的东西都不会因为页面消失而失效",
      "用真实数据核对：8 条差异编号全部命中页面上已在列的编号（RJ01010333→RJ01011067 等 4 组）",
    ],
    "0.6.82": [
      "「已购买」改为按作品计数：已购接口返回的是购买过的编号，同一部作品可能同时有日本語原版和簡体/繁體中文版两个编号，页面只显示一条，所以编号数会比实际作品数多",
      "账号面板同时给出作品数与编号数（例如「39 部（43 条编号）」），并列出是哪些作品有多个编号",
      "「数量对不上？」逐条判定差异原因：同源探测作品页跳转目标（同一作品的改号/语言版）与 HTTP 404（作品页已被 DLsite 删除，已购页不再显示），不再靠推测",
      "对比结果新增「原因」列与「同一作品的多个编号」清单，43 与 39 的每一处差异都能对上",
    ],
    "0.6.81": [
      "已购买作品页新增「数量对不上？」：把本页（含翻页）实际列出的作品和已购接口清单逐条对比，直接列出页面少显示的编号、标题与站点",
      "对比沿用当前地址上的月份/类型筛选，并读出页面自称的「全 N 件」总数，用来判断是筛选、分页还是聚合口径造成的差异",
      "统计范围限定为主表格，推荐位里的作品不再被算进清单（之前可能让差集算错）",
    ],
    "0.6.80": [
      "已购买作品页改为「点击后才算」：进页面不再自动读取史低、不发任何请求，价格列保持原样",
      "点「算算亏了多少」才去取史低，并逐行在价格（含税）下显示「史低379 JPY / 16.16 RMB」",
      "史低记录命中本地缓存时点一下即出结果；读不到人民币汇率时只显示日元",
      "翻页或改筛选后标签随旧表格一起消失，需要重新点一次按钮",
    ],
    "0.6.79": [
      "已购买作品页「价格（含税）」列补上历史最低价，直接标出比史低贵多少、省多少",
      "价格列表头新增「算算亏了多少」按钮：逐条对比本页实付与史低，列出差额排行并汇总多花/省下的金额",
      "史低先读本地缓存，缺的再小批量补请求 DLwatcher，结果落库供下次直接复用",
      "已购页翻页或改筛选后自动重新计算，只统计当前页列出的作品",
    ],
    "0.6.78": [
      "已购清单核对新增「已购买作品页」对比：脚本同源读取已购买作品页，把页面实际列出的作品与已购接口清单做差集，并标出页面没有显示的条目",
      "对比结果同时输出页面上的筛选下拉/月份条件与翻页数，用于判断页面是否只显示了部分记录",
      "遵循既有约束：不在已购买作品页注入任何界面",
    ],
    "0.6.77": [
      "已购清单核对的文本版补上站点、价格，并统计站点分布、0 円条目和跨分区条目数",
    ],
    "0.6.76": [
      "账号信息面板新增「已购清单核对」：列出脚本从 DLsite 已购接口读到的全部编号、标题、价格和站点，便于核对已购数量差异",
      "支持一键复制核对结果（只含编号与计数，不含账号、Cookie 和标题）",
    ],
    "0.6.75": [
      "修复本地存储配额超限：商品元数据缓存按 30 分钟 TTL 自动淘汰过期条目并设 2000 条上限，从源头阻止 dltracker-deal-insight-cache-v3 无限增长",
      "账号索引写入配额不足时先淘汰过期元数据，并在缓存自身过大时持续裁剪直至写入成功，不再把错误错位报成「账号索引存储失败」",
    ],
    "0.6.74": [
      "同一 coupon_id 的多条投放记录合并为一张券，不再在筛选里显示成两张",
      "同力度同进度的券追加适用范围（TL/BL 等）或券名，便于区分",
    ],
    "0.6.73": [
      "支持「3件999円」这类定额型多件活动，按整组计价、余数按原价",
      "活动页结束时间可识别「10/29 13:59まで」写法，活动到期立即停用",
      "读取失败的活动页不再每次重算都重复请求",
    ],
    "0.6.72": [
      "优惠券筛选项改为「力度·条件｜进度」紧凑格式，类别只由多选框表达",
    ],
    "0.6.71": [
      "筛选弹窗的优惠券旁新增类别多选框，勾选哪几类就只看哪几类的券",
      "首次默认勾选同人和女性向，勾选状态会记住；全不勾等于不选券",
    ],
    "0.6.70": [
      "修复筛选、账号等按钮偶发点击无反应：点击监听不再等页面初始化完成才安装",
      "筛选弹窗读取选项失败时给出提示，不再静默失效",
    ],
    "0.6.69": [
      "优惠券筛选项改为「券·分区类别｜力度·条件｜进度」紧凑格式，不再重复显示券名",
    ],
    "0.6.68": [
      "优惠券筛选项标注券的分区类别（同人、漫画、游戏、手机游戏、AI生成、女性向等），与官网券列表筛选口径一致",
    ],
    "0.6.67": [
      "所有价格框统一为「标签 人民币/日元 NNOFF」格式，史低与本次徽章补齐人民币金额",
      "部分优惠未确认会标明具体缺失的数据（优惠券、购物车快照、作品信息或平台活动）",
      "价格框不再显示无折扣占位，没有折扣时只保留标签和金额",
    ],
    "0.6.66": [
      "价格框标签统一为两字并去掉人民币前的约字，节省横向空间",
    ],
    "0.6.65": [
      "账号读取后的重算阶段明显提速：活动规则并发读取、缓存解析结果复用、循环内不再逐卡渲染",
      "同源请求新增15秒超时，单个挂死请求不再让重算长时间停在97%",
      "重算阶段显示读取活动规则、重建优惠分析等子进度，停止键在该阶段同样生效",
    ],
    "0.6.64": [
      "购物车页新增「读取账号信息」悬浮按钮，带进度条并可随时停止",
      "账号信息改为完全手动读取与差分更新，页面加载不再自动读取账号数据",
      "每次读取完成后自动用新优惠券和购物车数据重算当前页全部优惠金额",
    ],
    "0.6.63": [
      "手机端购物车立即购买和稍后再买都不再显示已在购物车或已在稍后再买",
      "这两区仍保留已购买提醒，购物车底部推荐卡不受影响",
    ],
    "0.6.62": [
      "修复选择理论低价优先后被后续重绘改回最高可达到折扣的问题",
      "排序选择会立即保留在当前页面，即使浏览器暂时无法写入本地存储",
    ],
    "0.6.61": [
      "优惠券筛选项直接显示DLsite券名，可辨认漫画券、游戏券、音声券等内容类别",
      "券名缺失时根据结构化作品类型生成内容类别作为回退",
    ],
    "0.6.60": [
      "优惠券筛选项新增全作品、指定作品、指定社团、指定站点、指定分类等类别",
      "固定满减券在筛选中显示真实满减金额，不再只显示折算OFF",
    ],
    "0.6.59": [
      "购物车刷新时先显示平台价格、优惠券和活动，史低与趋势随后原位补齐",
      "DLwatcher请求不再阻塞购物车本地优惠信息的首次渲染",
    ],
    "0.6.58": [
      "购物车作品不再重复提示已在购物车或已在稍后再买",
      "删除或移动作品后立即清理失效的优惠分析和语言比较入口",
    ],
    "0.6.57": [
      "DLsite已购买作品页完全保留原站界面，不再追加优惠分析或操作",
      "从其他页面进入已购买页时会清理助手残留界面，不处理购买记录列表",
    ],
    "0.6.56": [
      "语言比较会忽略DLsite残留的失效译者SKU，仍有在售译者时继续报价",
      "部分译者信息未取得时在备注提示，不再让整个语言版本读取失败",
    ],
    "0.6.55": [
      "优惠筛选改为按钮弹窗，平台活动和优惠券可以各选一种",
      "活动与券按交集筛选，两项都不选时显示全部作品",
    ],
    "0.6.54": [
      "具体优惠券和平台活动按显示的优惠力度从高到低排列",
      "同力度优惠保持稳定顺序，四个总筛选入口仍固定在顶部",
    ],
    "0.6.53": [
      "浏览筛选改为优惠券和平台活动，支持分别查看全部券或全部活动",
      "每一种有效优惠券都可单独筛选，不再只显示凑件券",
    ],
    "0.6.52": [
      "浏览卡完成计算后不再退回读取中，相同结果不重复重绘",
      "单张史低读取失败会结束该卡任务，不再触发整页循环刷新",
    ],
    "0.6.51": [
      "同一平台活动页24小时内最多读取一次",
      "活动到期后立即停用，但不会因到期在当天重复请求",
    ],
    "0.6.50": [
      "浏览卡史低并行补全，慢请求不再逐张堵住整个列表",
      "账号提醒复用整页缓存，不再为陌生浏览卡逐个读取详情页",
    ],
    "0.6.49": [
      "隐藏购物车/稍后再买改为按同作品语言版理论价比较",
      "当前卡片更便宜或价格未读全时保留，同价或更贵才隐藏",
    ],
    "0.6.48": [
      "已购索引不再把历史译者SKU当成独立作品或日语版",
      "公开资料已清空时按同社团同标题找回原作家族，仅保留购买SKU作为已购凭证",
    ],
    "0.6.47": [
      "兼容RJ01212161这类详情已下架但作品接口仍可识别的多语言单SKU",
      "语言选项同时包含日语与其他语言时按日语原作归类，不再误补读404详情页",
    ],
    "0.6.46": [
      "批量作品接口缺失的账号作品改为匿名读取一次公开详情页，尽量补回语言家族",
      "语言索引未取得项目时直接显示作品编号，方便确认已下架或不可访问的作品",
    ],
    "0.6.45": [
      "兼容RJ01285872这类被作品接口标为原作、实际却是非日语版本的独立翻译作品",
      "仅对关系不明确的非日语原作匿名读取公开语言选择器并缓存，恢复跨语言已购提醒",
    ],
    "0.6.44": [
      "购物车立即购买与稍后再买卡片也显示已购买或已购买其他语言版本提醒",
      "账号提醒优先复用当页作品分析数据，元数据缓存清理后也不会漏掉提醒",
      "兼容DLsite已购接口的bought.boughts嵌套结构，修复已购买集合为空导致漏标",
    ],
    "0.6.43": [
      "修复浏览器存储配额不足时只留下读取阶段、作品索引却一直为0的问题",
      "索引写入不足时仅清理可重新获取的旧作品元数据并重试，仍失败则显示原因",
    ],
    "0.6.42": [
      "账号索引新增跨标签页租约，同一时间只有一个DLsite页面能写入进度",
      "语言索引显示当前读取阶段，页面离开时释放租约供新页面续接",
    ],
    "0.6.41": [
      "账号索引改为在当页优惠分析结束时必定调度，中途异常也不会留0/88未完成",
    ],
    "0.6.40": [
      "账号索引的任何网络、HTTP或解析失败都持久显示具体步骤和原因",
      "没有失败原因的中断状态改为未完成，不再误标已暂停",
    ],
    "0.6.39": [
      "账号索引使用独立请求会话，不再被优惠券或当页分析的停止状态误伤",
      "语言索引暂停进度直接显示具体接口、HTTP状态或验证页原因",
    ],
    "0.6.38": [
      "公开作品信息批量请求不再携带登录Cookie，旧的0/88暂停状态会自动匿名重试一次",
      "账号索引与账号提醒改为页面优惠渲染完成后的后台任务，不再阻塞购物车和浏览页",
    ],
    "0.6.37": [
      "账号语言索引改为每批40部且批间等待10秒，避免88部单请求被DLsite拒绝",
    ],
    "0.6.36": [
      "账号语言索引恢复每批最多100部，减少请求次数并持久显示安全暂停原因",
      "浏览隐藏开关改用页面级点击代理，并新增隐藏购物车与稍后再买作品",
    ],
    "0.6.35": [
      "自动续接被页面刷新或跳转中断的账号语言索引，并显示暂停原因与剩余数量",
      "浏览优惠区重绘时迁移现有购买状态节点，彻底避免已购买按钮闪烁",
    ],
    "0.6.34": [
      "浏览列表与稍后再买新增平台折扣失效时间排序，最早失效优先",
      "账号信息按钮在列表节点复用或页面缓存恢复后重新绑定弹窗事件",
      "浏览控制区新增隐藏已购买按钮，并记住用户的显示选择",
    ],
    "0.6.33": [
      "账号提醒改为异步完成后原子替换，修复浏览页已购买标记闪烁",
      "账号语言索引改为每批 10 部串行读取，并明确区分读取中与未取得项",
    ],
    "0.6.32": [
      "账号清单读取后立即更新面板，并明确显示读取中或读取失败状态",
    ],
    "0.6.31": [
      "把桌面语言比较入口收回原生操作容器，修复标题竖排和原生按钮被挤走",
    ],
    "0.6.30": [
      "桌面语言比较按钮与原生稍后再买或放回按钮左边缘对齐，保持真正正上方",
    ],
    "0.6.29": [
      "桌面购物车入口实时跟随原生操作按钮宽高，手机入口改为其左侧文字链接",
      "语言比较弹窗异步刷新时保留现有内容，修复弹窗闪烁",
      "购物车页加购刷新后自动恢复原语言比较弹窗",
    ],
    "0.6.28": [
      "缩小购物车的语言版本比较入口，使其与 DLsite 原生操作按钮协调",
      "语言版本加入购物车后自动刷新购物车页，无需手动刷新",
      "按实际语言商品编号精确执行移出操作，并在确认中明确语言与编号",
    ],
    "0.6.27": [
      "新增同一作品各语言版本的理论最低价、平台折扣与独立史低比较",
      "新增账号信息索引，在浏览卡提示已购买及购物车中的其他语言版本",
      "购物车和详情页新增比较语言版本入口，并支持单件加入、放回或移出",
    ],
    "0.6.26": [
      "购物车前三个价格框改用人民币/日元紧凑格式，为状态与趋势释放空间",
    ],
    "0.6.25": [
      "保留 DLsite 横向卡为封面预留的原生内容缩进，避免优惠框挤入图片区域",
      "仅用自动宽度消除整宽与缩进相加造成的越界，不改动原生图片列",
    ],
    "0.6.24": [
      "清除助手宿主继承的 DLsite 横向卡内容缩进，修复本次可到与史低框仍然越界",
      "宿主宽度改由原生卡片自动计算，不使用固定像素且不改变原生作品布局",
    ],
    "0.6.23": [
      "按 DLsite 移动路由和触控输入特征适配普通作品卡，不再扩大固定像素断点",
      "普通作品卡沿用 DLsite 的自然收缩与长文案换行，修复手机横向卡片溢出",
    ],
    "0.6.22": [
      "手机普通作品卡的本次可到、史低与趋势改为一行一个框",
      "优惠券与平台活动拆为可自适应换行的独立内容组",
      "修复从作品详情返回浏览列表后已选筛选未重新生效",
    ],
    "0.6.21": [
      "调整手机普通作品卡的优惠分析间距，使其更贴近本卡并远离下一张卡",
    ],
    "0.6.20": [
      "压缩普通作品卡的趋势框，为本次可到和史低释放更多宽度",
      "横向普通作品卡显示本次可到与史低的人民币（日元），窄卡只显示折扣",
      "三框字体、间距与内边距进一步缩小，避免金额和折扣文字被截断",
      "修复指定条件搜索页误选加载骨架，恢复优惠筛选和横向卡片分析",
      "手机购物车五框改为两行摘要条，弱化边框与整块高亮",
      "需凑单推荐表改用人民币/日元与现在/平台/史低的紧凑斜杠格式",
      "需凑单推荐表的表头与内容统一垂直居中、左对齐",
    ],
    "0.6.19": [
      "修复部分语言和手机端拼单推荐的加购物车按钮无法点击",
      "优先复用 DLsite 原生 link_move_cart 操作，按钮文字仅作兼容兜底",
      "购物车底部推荐卡新增史低、本次可到、优惠券和平台活动分析",
    ],
    "0.6.18": [
      "手机端优惠信息移到完整原生作品行之后，不再改变 DLsite 原生布局",
      "手机端状态按钮与价格趋势改为同一行",
      "需凑单推荐表新增看详情与单作品放回购物车按钮",
      "本单优惠券移到方案总结，其他同档券与适用活动并入备注",
    ],
    "0.6.17": [
      "调整购物车价格框顺序为史低优先于平台折扣",
      "需凑单推荐表改为按内容自适应列宽并支持横向滚动",
      "购物车原生价格后不再重复追加日元价格",
      "本次可到与史低改为只高亮更便宜的一方",
      "本次可到弹窗明确显示比史低贵或便宜的人民币与日元差额",
      "本次可到弹窗的节省额改为相对平台当前折扣价",
      "购物车可用优惠券默认显示前两种并可展开其余券",
    ],
    "0.6.16": [
      "重做购物车作品卡片为五框价格状态行",
      "优惠券与平台活动改为各自独立的自适应表格",
      "把原计算弹窗拆为理论价格与购物车状态两个入口",
      "移除自动拆单展示并新增窄屏单框单行布局",
    ],
    "0.6.15": [
      "修正满额券方案的优惠前总计口径",
      "优惠前改为平台折扣或平台活动后的价格合计",
      "优惠后再扣除满1200减400等本单优惠券",
    ],
    "0.6.14": [
      "修正购物车占位原价覆盖接口真实原价的问题",
      "平台折扣优先使用结构化 official_price 与当前日元价计算",
      "修正拼单表把平台30OFF错误显示为无折扣的问题",
      "压缩拼单表内容并让六列随弹窗宽度自适应",
      "合并三种折扣并高亮其中折扣力度最大的项目",
    ],
    "0.6.13": [
      "修正人民币估算混用其他作品换算比例的问题",
      "优先使用当前作品同源的结构化 CNY/JPY 现价",
      "避免购物车划线原价或含糊的 ¥ 数值污染汇率",
    ],
    "0.6.12": [
      "重写拼单推荐：限定范围、史低门槛与券层高低严格匹配",
      "件数券和平台活动改为六列候选清单，默认显示前10部",
      "满额券改为少超额优先，同超额优先更多作品并提供3个方案",
      "同时需要平台活动与优惠券时只推荐逐部都命中的交集作品",
      "修正 macOS Chrome 排序下拉菜单展开后立即关闭的问题",
    ],
    "0.6.11": [
      "修正点击‘本次可到’后计算弹窗频繁闪烁的问题",
      "弹窗改为后台计算完成后一次更新，相同数据不重复渲染",
      "修正稍后再买作品缺少本次可到和可用优惠券的问题",
    ],
    "0.6.10": [
      "拼单只推荐当前已达或低于史低的稍后再买作品",
      "推荐总计改为简洁文字行，不再使用表格",
      "修正手机版作品一览缺少凑单优惠筛选的问题",
    ],
    "0.6.9": [
      "‘稍后再买’新增与浏览列表相同的凑单优惠筛选",
      "满额券拼单会同时考虑多部作品合计达到门槛的方案",
      "拼单推荐改为逐作品价格、折扣、史低与总计表格",
    ],
    "0.6.8": [
      "默认隐藏购物车右下角诊断按钮",
    ],
    "0.6.7": [
      "满额券拼单优先用更少作品达到门槛，并尽量减少超额",
      "拼单分别推荐全员最优方案和预计总价最低方案",
      "还差条件只显示当前作品真正适用的活动与优惠券",
      "修正满额固定减免券把理论最低错误算成 0 的问题",
      "打开本次可到弹窗时锁定背景页面滚动",
    ],
    "0.6.6": [
      "修正 DLsite 隐藏购物车副本被计入立即购买门槛的问题",
      "修正浏览列表凑单筛选框反复重建造成的闪烁",
    ],
    "0.6.5": [
      "购物车诊断改为右下角固定悬浮面板，避免被页面重绘移除",
    ],
    "0.6.4": [
      "购物车诊断支持下载 JSON 文件和调起系统面板分享到微信",
    ],
    "0.6.3": [
      "购物车页新增一键复制脱敏诊断 JSON",
    ],
    "0.6.2": [
      "严格按立即购买/稍后再买所在区域计算购物车门槛",
      "本次可到的价格计算步骤改为每步单独一行",
      "复用 DLwatcher 史低数据中的声优资料，并为音声列表原生名字补上声优标签",
    ],
    "0.6.1": [
      "修正折扣商品原价被误计入购物车满减门槛",
      "移除与价格栏重复的‘当前 N円’标签",
    ],
    "0.6.0": [
      "点击‘本次可到’查看作品与购物车计算、拆单和拼单建议",
      "浏览列表新增最高可达折扣、理论低价排序和凑件优惠筛选",
      "列表补充声优与‘单买即最优’提示，并修正活动结束时间解析",
    ],
    "0.5.1": [
      "本次可到价不高于史低时用金黄色，高于史低时用蓝灰色",
      "移入、移出、删除或移到稍后再买后立即重算门槛",
      "进一步隔离稍后再买与立即购买的金额和件数",
    ],
    "0.5.0": [
      "“本次可到”改为价格加圆形 OFF 标签，与史低同格式",
      "满1200减400和三件活动的门槛不再计入稍后再买作品",
      "移除需要手填规则的最优拆单规划器",
      "浏览列表的活动和优惠券放在价格趋势下方",
    ],
    "0.4.6": [
      "所有页面的“本次可到”都与史低拆框换行，并防止移动端溢出",
    ],
    "0.4.5": [
      "折后日元价简化为“880円”格式",
    ],
    "0.4.4": [
      "中文等本地货币价格后紧跟显示折后日元价",
    ],
    "0.4.3": [
      "详情页强制将“本次可到”与史低拆成上下两个独立框",
    ],
    "0.4.2": [
      "作品详情页将“本次可到”独立放在史低标签下方",
      "多张可用优惠券改为每种单独一行显示",
    ],
    "0.4.1": [
      "优惠券读取结果改为 5 秒临时提示，并同时显示张数与合并种类",
      "购物车和详情页改用紧凑的活动框与优惠券框",
      "稍后再买支持史低、本次可到和假设低价三种排序",
    ],
    "0.4.0": [
      "浏览列表与作品详情页显示可用优惠券和三件折扣活动",
      "史低标签后追加满足条件时的“本次可到”折扣",
      "按事件更新购物车进度，并限制作品信息为每页一次批量请求",
    ],
    "0.3.1": [
      "安装说明不再把 Tampermonkey 作为唯一运行方式",
      "补充 Via 等内置用户脚本浏览器的安装入口",
      "明确直接来源与间接上游的署名关系",
    ],
    "0.3.0": [
      "打开 DLsite 优惠券页时自动导入可用优惠券",
      "自动解析指定作品、类型和站点等适用范围",
      "支持期限内可重复使用的优惠券参与多次拆单",
    ],
    "0.2.0": [
      "购物车新增最优买法面板",
      "支持仅限指定 RJ/BJ 作品的百分比券与满减券",
      "支持三件折扣、优惠互斥和多张券拆单计算",
    ],
    "0.1.1.2": [
      "支持购物车页面显示提示标签",
      "新增【稍后再买】列表的智能排序（史低优先）开关+次级排序模式设置（低价优先/折扣优先）",
      "新增标签【无折扣记录】",
    ],
  };

  const RJ_CODE_REGEX = /\b([RB]J\d{6,})\b/i;
  const UI_CLASSNAME = "dltracker-lowest-price-card";
  const STYLE_ID = "dltracker-userscript-style";

  const DB_NAME = "dltracker-userscript";
  const DB_VERSION = 1;
  const STORE_PRICES = "prices";
  const STORE_FAVORITES = "favorites";

  const PRODUCT_PRICE_HOST_SELECTORS = [
    "#work_price .work_buy_container",
    "#work_price",
    "#work_buy",
    ".c-purchaseBox__priceInfo",
    ".c-purchaseBox__value",
    ".work_buy_container",
    ".work_buy_content",
    ".work_price_wrap",
    '[data-testid*="price"]',
  ];

  const WISHLIST_CARD_SELECTORS = [
    "#wishlist_work article",
    "#wishlist_work li",
    '[id*="wishlist"] article',
    '[id*="wishlist"] li',
    ".wishlist_work article",
    ".wishlist_work li",
  ];

  const CART_ITEM_SELECTORS = [
    "li.cart_list_item._cart_items",
    "li.cart_list_item[id^='buy_now_']",
    "li.cart_list_item[id^='buy_later_']",
    "li.cart_list_item[data-workno]",
    "li.n_work_list_item._cart_item",
    "li.n_work_list_item[id^='buy_now_']",
    "li.n_work_list_item[id^='buy_later_']",
    "li.n_work_list_item[data-workno]",
    ".__buy_now_target",
    ".__buy_later_target",
  ];
  const BUY_LATER_AREA_SELECTOR = [
    "div.buy_later",
    "section.buy_later",
    "li.buy_later",
    ".buy_later",
    ".cart_hold",
    "[id^='buy_later_']",
    "[data-cart-area='later']",
    "[data-area='later']",
  ].join(",");
  const BUY_NOW_AREA_SELECTOR = [
    "div.buy_now",
    "section.buy_now",
    "li.buy_now",
    ".buy_now",
    "li[id^='buy_now_']",
    "[data-cart-area='active']",
    "[data-area='active']",
  ].join(",");

  let dbPromise = null;
  const recordInFlight = new Map();
  const canonicalRjCache = new Map();
  const pendingRecommendationRestoreIds = new Set();
  let couponImportInFlight = null;
  let dealCouponFetchInFlight = null;
  let importedCouponPageUrl = "";
  let dealSessionStopped = false;
  let dealSessionStopReason = "";
  let accountIndexSessionStopped = false;
  let accountIndexSessionStopReason = "";
  let accountIndexBackgroundScheduled = false;
  const accountIndexTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let insightBootstrapInFlight = null;
  const dealInsightById = new Map();
  const browseRecordById = new Map();
  let latestDealContext = {
    coupons: [],
    cartSnapshot: { loaded: false, active: [], later: [], updatedAt: 0 },
    bulkRules: new Map(),
    partial: false,
    partialReasons: [],
  };
  let openReachProductId = "";
  let openReachDialogMode = "price";
  let openReachRenderToken = 0;
  let reachDialogScrollLock = null;
  let browseNativeSortPending = false;
  let browseSortModeRuntime = null;
  const lowestFirstRuntime = new Map();
  let couponDetailsRuntime = null;
  let pendingCartAdd = null;
  let cartRefreshInFlight = null;
  let dealToastTimer = null;
  let lastCartSnapshotFingerprint = "";
  let accountIndexRefreshInFlight = null;
  let accountIndexRuntimeFingerprint = "";
  let accountIndexRuntimeError = "";
  let accountSessionEpoch = 0;
  let accountLockClaim = null;
  let accountLockExpiryWatchTimer = null;
  let lastAccountLockOwner = "";
  const accountRequestControllers = new Set();
  let accountReadFlowInFlight = null;
  let accountReadStopRequested = false;
  let accountReadFabDismissed = false;
  let lastAccountIndexStorageStamp = "";
  const accountReadRuntime = {
    running: false,
    phase: "",
    detail: "",
    summary: "",
    error: "",
  };
  const accountReminderRenderTokens = new WeakMap();
  let openLanguageDialogState = null;

  function nowIso() {
    return new Date().toISOString();
  }

  function getSeenUpdateVersion() {
    try {
      return String(localStorage.getItem(UPDATE_NOTICE_SEEN_VERSION_KEY) || "");
    } catch {
      return "";
    }
  }

  function setSeenUpdateVersion(version) {
    try {
      localStorage.setItem(UPDATE_NOTICE_SEEN_VERSION_KEY, String(version));
    } catch {
      // noop
    }
  }

  function showUpdateNoticeIfNeeded() {
    if (getSeenUpdateVersion() === APP_VERSION) return;

    const notes = Array.isArray(RELEASE_NOTES[APP_VERSION])
      ? RELEASE_NOTES[APP_VERSION]
      : ["本次版本包含功能优化与问题修复。"];
    const message = [
      `${APP_NAME} 已更新到 v${APP_VERSION}`,
      "",
      ...notes.map((x) => `- ${x}`),
    ].join("\n");

    console.info(message);
    setSeenUpdateVersion(APP_VERSION);
  }

  // ---- 版本自检 -----------------------------------------------------------
  // 油猴自己的「检查更新」不透明：updateURL 被 CDN 缓存到旧版本时，它只会说
  // 「已是最新」，用户完全看不出是缓存问题还是真没新版。这里自己问一次最新版本，
  // 只在真的有新版时才在右下角出一条可关闭的提示；提示里的安装链接**钉到该版本**
  // （@vX.Y.Z 不走 tag 解析，点开一定能装到那一版）。
  function versionTuple(value) {
    return String(value || "")
      .replace(/^v/i, "")
      .trim()
      .split(".")
      .map((part) => {
        const number = Number.parseInt(part, 10);
        return Number.isFinite(number) ? number : 0;
      });
  }

  function versionIsNewer(candidate, baseline) {
    const left = versionTuple(candidate);
    const right = versionTuple(baseline);
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      const a = left[index] || 0;
      const b = right[index] || 0;
      if (a !== b) return a > b;
    }
    return false;
  }

  function updateInstallUrl(version) {
    return `https://cdn.jsdelivr.net/gh/${UPDATE_REPO}@v${version}` +
      "/userscript/dl-price-tracker.user.js";
  }

  function getDismissedUpdateVersion() {
    try {
      return String(localStorage.getItem(UPDATE_DISMISSED_VERSION_KEY) || "");
    } catch {
      return "";
    }
  }

  function setDismissedUpdateVersion(version) {
    try {
      localStorage.setItem(UPDATE_DISMISSED_VERSION_KEY, String(version));
    } catch {
      // noop
    }
  }

  function showUpdateBanner(version) {
    if (!versionIsNewer(version, APP_VERSION)) return;
    if (getDismissedUpdateVersion() === version) return;
    if (document.querySelector(`.${UPDATE_BANNER_CLASSNAME}`)) return;
    injectStyle();
    const bar = document.createElement("div");
    bar.className = UPDATE_BANNER_CLASSNAME;
    const text = document.createElement("span");
    text.textContent = `有新版本 v${version}（当前 v${APP_VERSION}）`;
    const link = document.createElement("a");
    link.href = updateInstallUrl(version);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "去更新";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", () => {
      setDismissedUpdateVersion(version);
      bar.remove();
    });
    bar.append(text, link, close);
    document.body.appendChild(bar);
  }

  async function fetchLatestPublishedVersion() {
    let newest = "";
    for (const source of UPDATE_LATEST_SOURCES) {
      try {
        const json = await gmRequestJson(source.url, REQUEST_TIMEOUT_MS);
        const version = String(source.pick(json) || "").replace(/^v/i, "").trim();
        if (!/^\d+\.\d+\.\d+$/.test(version)) continue;
        // 任一源被缓存到旧版本都不能当成结论：取两个源里更大的那个。
        if (!newest || versionIsNewer(version, newest)) newest = version;
      } catch (error) {
        console.warn(`[${APP_NAME}] update check failed:`, source.url, error);
      }
    }
    return newest;
  }

  // 成功后记时间戳，失败不记：网络恢复后下次打开页面还能重试。
  async function checkForNewVersion() {
    let stamp = 0;
    try {
      stamp = Number(localStorage.getItem(UPDATE_CHECK_STORAGE_KEY) || 0);
    } catch {
      stamp = 0;
    }
    if (Number.isFinite(stamp) && Date.now() - stamp < UPDATE_CHECK_INTERVAL_MS) {
      return;
    }
    const version = await fetchLatestPublishedVersion();
    if (!version) return;
    try {
      localStorage.setItem(UPDATE_CHECK_STORAGE_KEY, String(Date.now()));
    } catch {
      // noop
    }
    showUpdateBanner(version);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function mapWithConcurrency(items, limit, worker) {
    if (!Array.isArray(items) || !items.length) return;
    const concurrency = Math.max(1, Math.min(limit || 1, items.length));
    let cursor = 0;

    const run = async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index], index);
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => run()));
  }

  function toYen(value) {
    if (typeof value !== "number" || Number.isNaN(value)) return "-";
    return `${Math.round(value).toLocaleString("ja-JP")}円`;
  }

  function safeNumber(value) {
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : undefined;
  }

  function hasEffectiveDiscount(record) {
    const discountRate = safeNumber(record?.discountRate);
    if (typeof discountRate === "number" && discountRate > 0) return true;

    const regularPrice = safeNumber(record?.regularPrice);
    const lowestPrice = safeNumber(record?.lowestPrice);
    if (
      typeof regularPrice === "number" &&
      typeof lowestPrice === "number" &&
      regularPrice - lowestPrice > 0.01
    ) {
      return true;
    }

    return false;
  }

  function parseNumberish(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const cleaned = value.replace(/,/g, "").trim();
      if (!cleaned) return undefined;
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  }

  // <deal-optimizer-core>
  function plannerYen(value, fallback = 0) {
    const parsed = parseNumberish(value);
    if (typeof parsed !== "number" || parsed < 0) return fallback;
    return Math.round(parsed);
  }

  function normalizePlannerItems(rawItems) {
    const seen = new Set();
    return (Array.isArray(rawItems) ? rawItems : []).map((raw, index) => {
      const id = String(raw?.id || `ITEM-${index + 1}`).toUpperCase();
      if (seen.has(id)) throw new Error(`作品编号重复：${id}`);
      seen.add(id);
      const regularPrice = plannerYen(raw?.regularPrice);
      const parsedSetPrice = parseNumberish(raw?.setPrice);
      const setPrice =
        typeof parsedSetPrice === "number" && parsedSetPrice >= 0
          ? Math.round(parsedSetPrice)
          : null;
      const bundleSize = plannerYen(raw?.bundleSize, 0);
      const bundleTotal = plannerYen(raw?.bundleTotal, 0);
      return {
        id,
        title: String(raw?.title || id),
        regularPrice,
        setPrice,
        setGroup: String(raw?.setGroup || "").trim(),
        setMinCount: Math.max(1, plannerYen(raw?.setMinCount, 3)),
        setAutomatic: raw?.setAutomatic === true,
        setCouponCompatible: raw?.setCouponCompatible !== false,
        // 定额型活动：每 bundleSize 件合计 bundleTotal，余数按原价。
        bundleSize: bundleSize > 1 ? bundleSize : 0,
        bundleTotal: bundleTotal > 0 ? bundleTotal : 0,
      };
    });
  }

  function normalizePlannerCoupons(rawCoupons, itemIds) {
    const allItemIds = new Set(itemIds);
    return (Array.isArray(rawCoupons) ? rawCoupons : []).map((raw, index) => {
      const eligibleIds = Array.isArray(raw?.eligibleIds)
        ? raw.eligibleIds
            .map((id) => String(id).toUpperCase())
            .filter((id) => allItemIds.has(id))
        : [];
      const parsedValue = parseNumberish(raw?.value);
      return {
        id: String(raw?.id || `COUPON-${index + 1}`),
        name: String(raw?.name || `优惠券 ${index + 1}`),
        type: raw?.type === "fixed" ? "fixed" : "percent",
        value: raw?.type === "fixed"
          ? plannerYen(raw?.value)
          : Math.max(0, typeof parsedValue === "number" ? parsedValue : 0),
        minSpend: plannerYen(raw?.minSpend),
        minEligibleCount: Math.max(1, plannerYen(raw?.minEligibleCount, 1)),
        maxDiscount: plannerYen(raw?.maxDiscount),
        scope: raw?.scope === "one" ? "one" : "all",
        minSpendScope:
          raw?.minSpendScope === "eligible" ? "eligible" : "order",
        stackMode: ["after", "replace-target", "exclude-target"].includes(
          raw?.stackMode,
        )
          ? raw.stackMode
          : "after",
        allEligible:
          raw?.allEligible === true ||
          (raw?.allEligible === undefined && eligibleIds.length === 0),
        repeatable: raw?.repeatable === true,
        maxUses: raw?.repeatable === true
          ? Number.POSITIVE_INFINITY
          : Math.max(0, plannerYen(raw?.maxUses, 1)),
        requireAllEligible: raw?.requireAllEligible !== false,
        bulkStackable: raw?.bulkStackable === true,
        eligibleIds,
      };
    });
  }

  function selectedPlannerIndexes(mask, count) {
    const indexes = [];
    for (let index = 0; index < count; index += 1) {
      if (mask & (1 << index)) indexes.push(index);
    }
    return indexes;
  }

  // 定额型活动按整组分配：组合价覆盖组内较贵的作品，余数保持原价，
  // 因此「3 件 999 円」在 4 件时得到 999 + 第 4 件原价。
  function plannerBundlePriceMap(items, selected, targetSet, coupon) {
    const groups = new Map();
    for (const index of selected) {
      const item = items[index];
      if (!item.setGroup || !(item.bundleSize > 1) || !(item.bundleTotal > 0)) continue;
      // 被 replace/exclude 类券指定的作品不参与整组，避免余数凑不够一组还按组合价算。
      if (coupon && coupon.stackMode !== "after" && targetSet.has(index)) continue;
      if (!groups.has(item.setGroup)) groups.set(item.setGroup, []);
      groups.get(item.setGroup).push(index);
    }
    const prices = new Map();
    for (const indexes of groups.values()) {
      const size = items[indexes[0]].bundleSize;
      const bundleTotal = items[indexes[0]].bundleTotal;
      if (indexes.length < size) continue;
      const bundled = Math.floor(indexes.length / size) * size;
      if (!bundled) continue;
      const ordered = [...indexes].sort((a, b) =>
        items[b].regularPrice - items[a].regularPrice || a - b);
      const slots = ordered.slice(0, bundled);
      const bundles = bundled / size;
      const slotsRegular = slots.reduce(
        (sum, index) => sum + items[index].regularPrice,
        0,
      );
      // 组合价不得高于这一组原价合计，否则不该按活动价买。
      const automatic = items[indexes[0]].setAutomatic;
      const pool = automatic ? bundles * bundleTotal
        : Math.min(slotsRegular, bundles * bundleTotal);
      if (!(pool > 0) || !(slotsRegular > 0)) continue;
      // 按原价比例分摊，低价作品不会被摊到高于自身价格，合计仍然精确。
      const shares = new Map();
      let leftover = pool;
      for (const index of slots) {
        const share = Math.floor(pool * items[index].regularPrice / slotsRegular);
        shares.set(index, share);
        leftover -= share;
      }
      for (const index of slots) {
        if (leftover <= 0) break;
        const headroom = automatic ? leftover : items[index].regularPrice - shares.get(index);
        const added = Math.min(headroom, leftover);
        if (added <= 0) continue;
        shares.set(index, shares.get(index) + added);
        leftover -= added;
      }
      for (const [index, price] of shares) prices.set(index, price);
    }
    return prices;
  }

  function quotePlannerSelection(items, selected, coupon = null, mask = null) {
    if (!selected.length) return null;

    const eligible = coupon
      ? selected.filter(
          (index) =>
            coupon.allEligible ||
            coupon.eligibleIds.includes(items[index].id),
        )
      : [];
    if (coupon && !eligible.length) return null;
    if (coupon && coupon.requireAllEligible && eligible.length !== selected.length) return null;
    if (coupon && coupon.maxUses === 0) return null;
    if (coupon && eligible.length < coupon.minEligibleCount) return null;

    const targetSets = !coupon
      ? [[]]
      : coupon.scope === "one"
        ? eligible.map((index) => [index])
        : [eligible];
    let best = null;

    for (const targets of targetSets) {
      const targetSet = new Set(targets);
      const groupCounts = new Map();
      for (const index of selected) {
        const item = items[index];
        const excluded =
          coupon?.stackMode === "exclude-target" && targetSet.has(index);
        if (!item.setGroup || excluded) continue;
        groupCounts.set(item.setGroup, (groupCounts.get(item.setGroup) || 0) + 1);
      }

      const bundlePrices = plannerBundlePriceMap(items, selected, targetSet, coupon);
      const lines = selected.map((index) => {
        const item = items[index];
        const bundleItem = item.bundleSize > 1 && item.bundleTotal > 0;
        const bundlePrice = bundleItem ? bundlePrices.get(index) : undefined;
        const dealApplied = Boolean(
          item.setGroup && (
            Number.isFinite(bundlePrice)
              ? item.setAutomatic || bundlePrice < item.regularPrice
              : !bundleItem &&
                item.setPrice !== null &&
                (item.setAutomatic || item.setPrice < item.regularPrice) &&
                (groupCounts.get(item.setGroup) || 0) >= item.setMinCount
          ),
        );
        let price = dealApplied
          ? (Number.isFinite(bundlePrice) ? bundlePrice : item.setPrice)
          : item.regularPrice;
        if (
          targetSet.has(index) &&
          coupon &&
          coupon.stackMode !== "after"
        ) {
          price = item.regularPrice;
        }
        return {
          id: item.id,
          title: item.title,
          price,
          dealApplied:
            dealApplied &&
            !(targetSet.has(index) && coupon?.stackMode !== "after"),
          couponTarget: targetSet.has(index),
        };
      });
      if (coupon && !coupon.bulkStackable && lines.some((line, index) =>
        line.dealApplied && !items[selected[index]].setCouponCompatible)) continue;
      const subtotal = lines.reduce((sum, line) => sum + line.price, 0);
      const couponBase = lines
        .filter((line) => line.couponTarget)
        .reduce((sum, line) => sum + line.price, 0);
      const thresholdBase =
        coupon?.minSpendScope === "eligible" ? couponBase : subtotal;
      if (coupon && thresholdBase < coupon.minSpend) continue;

      let discount = 0;
      if (coupon) {
        discount =
          coupon.type === "fixed"
            ? Math.min(coupon.value, couponBase)
            : Math.floor((couponBase * coupon.value) / 100);
        if (coupon.maxDiscount > 0) {
          discount = Math.min(discount, coupon.maxDiscount);
        }
        discount = Math.max(0, Math.min(discount, subtotal));
      }
      const quote = {
        mask,
        subtotal,
        discount,
        total: subtotal - discount,
        couponId: coupon?.id || null,
        couponName: coupon?.name || null,
        targetIds: lines
          .filter((line) => line.couponTarget)
          .map((line) => line.id),
        lines,
      };
      if (
        !best ||
        quote.total < best.total ||
        (quote.total === best.total && quote.discount > best.discount)
      ) {
        best = quote;
      }
    }

    return best;
  }

  function quotePlannerOrder(items, mask, coupon = null) {
    return quotePlannerSelection(
      items,
      selectedPlannerIndexes(mask, items.length),
      coupon,
      mask,
    );
  }

  function betterPlannerPlan(candidate, current) {
    if (!current) return true;
    if (candidate.total !== current.total) return candidate.total < current.total;
    if (candidate.orders.length !== current.orders.length) {
      return candidate.orders.length < current.orders.length;
    }
    return candidate.discount > current.discount;
  }

  function quoteBestSingleOrder(rawItems, rawCoupons) {
    const items = normalizePlannerItems(rawItems);
    if (!items.length) throw new Error("购物车中没有可计算的作品");
    const coupons = normalizePlannerCoupons(
      rawCoupons,
      items.map((item) => item.id),
    );
    const selected = items.map((_, index) => index);
    let best = quotePlannerSelection(items, selected);
    for (const coupon of coupons) {
      const quote = quotePlannerSelection(items, selected, coupon);
      if (!quote) continue;
      if (!best || quote.total < best.total ||
        (quote.total === best.total && quote.discount > best.discount)) {
        best = quote;
      }
    }
    return best;
  }

  function optimizeDealPlan(rawItems, rawCoupons) {
    const items = normalizePlannerItems(rawItems);
    if (!items.length) throw new Error("购物车中没有可计算的作品");
    if (items.length > DEAL_PLANNER_MAX_ITEMS) {
      throw new Error(
        `精确计算最多支持 ${DEAL_PLANNER_MAX_ITEMS} 部作品，请先减少购物车作品`,
      );
    }
    const coupons = normalizePlannerCoupons(
      rawCoupons,
      items.map((item) => item.id),
    );
    if (coupons.length > DEAL_PLANNER_MAX_COUPONS) {
      throw new Error(
        `精确计算最多支持 ${DEAL_PLANNER_MAX_COUPONS} 张券，请删除暂时不用的券`,
      );
    }

    const fullMask = (1 << items.length) - 1;
    const baseQuotes = new Map();
    const couponQuotes = coupons.map(() => new Map());
    const getBaseQuote = (mask) => {
      if (!mask) return null;
      if (!baseQuotes.has(mask)) {
        baseQuotes.set(mask, quotePlannerOrder(items, mask));
      }
      return baseQuotes.get(mask);
    };
    const getCouponQuote = (couponIndex, mask) => {
      const cache = couponQuotes[couponIndex];
      if (!cache.has(mask)) {
        cache.set(
          mask,
          quotePlannerOrder(items, mask, coupons[couponIndex]),
        );
      }
      return cache.get(mask);
    };

    const basePlanMemo = new Map();
    const solveBase = (mask) => {
      if (!mask) return { total: 0, discount: 0, orders: [] };
      if (basePlanMemo.has(mask)) return basePlanMemo.get(mask);
      const firstBit = mask & -mask;
      const whole = getBaseQuote(mask);
      let best = { total: whole.total, discount: 0, orders: [whole] };
      // 活动成立时可能覆盖更便宜的单品直降；不用券的剩余作品也必须允许拆单。
      for (let subset = (mask - 1) & mask; subset; subset = (subset - 1) & mask) {
        if (!(subset & firstBit)) continue;
        const quote = getBaseQuote(subset);
        const rest = solveBase(mask ^ subset);
        const candidate = { total: quote.total + rest.total, discount: 0,
          orders: [quote, ...rest.orders] };
        if (betterPlannerPlan(candidate, best)) best = candidate;
      }
      basePlanMemo.set(mask, best);
      return best;
    };
    const memo = new Map();
    const solve = (couponPosition, remainingMask, usesRemaining = null) => {
      const key = `${couponPosition}:${remainingMask}:${usesRemaining ?? "new"}`;
      if (memo.has(key)) return memo.get(key);
      if (couponPosition >= coupons.length) {
        const result = solveBase(remainingMask);
        memo.set(key, result);
        return result;
      }

      const coupon = coupons[couponPosition];
      const allowedUses = usesRemaining ?? Math.min(
        items.length,
        Number.isFinite(coupon.maxUses) ? coupon.maxUses : items.length,
      );
      let best = solve(couponPosition + 1, remainingMask, null);
      if (allowedUses <= 0) {
        memo.set(key, best);
        return best;
      }
      for (
        let orderMask = remainingMask;
        orderMask > 0;
        orderMask = (orderMask - 1) & remainingMask
      ) {
        const quote = getCouponQuote(couponPosition, orderMask);
        if (!quote || quote.discount <= 0) continue;
        const rest = allowedUses > 1
          ? solve(couponPosition, remainingMask ^ orderMask, allowedUses - 1)
          : solve(couponPosition + 1, remainingMask ^ orderMask, null);
        const candidate = {
          total: quote.total + rest.total,
          discount: quote.discount + rest.discount,
          orders: [quote, ...rest.orders],
        };
        if (betterPlannerPlan(candidate, best)) best = candidate;
      }
      memo.set(key, best);
      return best;
    };

    const baselineQuote = getBaseQuote(fullMask);
    const best = solve(0, fullMask, null);
    return {
      items,
      coupons,
      baseline: baselineQuote.total,
      total: best.total,
      savings: baselineQuote.total - best.total,
      discount: best.discount,
      orders: best.orders,
    };
  }
  // </deal-optimizer-core>

  function toCsvCell(raw) {
    if (raw === undefined || raw === null) return "";
    const value = String(raw);
    const formulaPrefix = /^[=+\-@\t\r]/.test(value) ? "'" : "";
    if (
      formulaPrefix ||
      value.includes(",") ||
      value.includes('"') ||
      value.includes("\n")
    ) {
      return `"${formulaPrefix}${value.replace(/"/g, '""')}"`;
    }
    return value;
  }

  function extractRjCodeFromUrl(url) {
    const pathMatch = url.match(/product_id\/([RB]J\d{6,})/i);
    if (pathMatch) return pathMatch[1].toUpperCase();
    const matched = url.match(RJ_CODE_REGEX);
    return matched ? matched[1].toUpperCase() : null;
  }

  function isProductPage(url) {
    return /\/product_id\/[RBV]J\d+/i.test(url);
  }

  function isFavoritePage(url) {
    return /\/(favorites?|wishlist)(?:[/?#]|$)/i.test(url);
  }

  function isCartPage(url) {
    return /\/cart(?:[/?#]|$)/i.test(url);
  }

  function isCouponPage(url) {
    return /\/mypage\/coupon(?:\/|[?#]|$)/i.test(url);
  }

  function isPurchasedWorksPage(url) {
    return /\/mypage\/userbuy(?:\/|[?#]|$)/i.test(String(url || ""));
  }

  function isTouchPath(url) {
    return /-touch\//i.test(url);
  }

  function shouldStackBrowseAnalysis() {
    if (isTouchPath(location.href)) return true;
    try {
      const pointerQuery = window.matchMedia("(hover: none) and (pointer: coarse)");
      if (typeof pointerQuery?.matches === "boolean") return pointerQuery.matches;
    } catch {
      // Older engines can lack matchMedia; maxTouchPoints is the semantic fallback.
    }
    return Number(window.navigator?.maxTouchPoints || 0) > 0;
  }

  function isNarrowViewport() {
    try {
      return window.matchMedia("(max-width: 900px)").matches;
    } catch {
      return window.innerWidth <= 900;
    }
  }

  function firstElementBySelectors(selectors, root) {
    for (const selector of selectors) {
      const found = root.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  function findProductPriceHost() {
    const direct = firstElementBySelectors(
      PRODUCT_PRICE_HOST_SELECTORS,
      document,
    );
    if (direct) return direct;

    const fuzzyCandidates = document.querySelectorAll(
      '[id*="price"], [class*="price"]',
    );
    for (const el of fuzzyCandidates) {
      const text = (el.textContent || "").replace(/\s+/g, " ");
      if (/円|jpy|rmb/i.test(text)) {
        return el;
      }
    }

    return null;
  }

  function ensureMobileProductRenderHost() {
    if (!isTouchPath(location.href) && !isNarrowViewport()) return null;

    const purchaseInner = document.querySelector(".c-purchaseBox__inner");
    if (!purchaseInner) return null;

    // 清理旧版本可能插在 c-purchaseBox 外层的容器，避免结构污染。
    const purchaseBox = document.querySelector(".c-purchaseBox");
    if (
      purchaseBox?.previousElementSibling?.classList?.contains(
        "dltracker-mobile-product-host",
      )
    ) {
      purchaseBox.previousElementSibling.remove();
    }

    const purchaseSection =
      purchaseInner.querySelector(":scope > .c-purchaseBox__purchase") ||
      purchaseInner.querySelector(".c-purchaseBox__purchase");
    if (!purchaseSection) return null;

    const allHosts = document.querySelectorAll(
      ".dltracker-mobile-product-host",
    );
    let host =
      purchaseSection.querySelector(
        ":scope > .dltracker-mobile-product-host",
      ) || purchaseSection.querySelector(".dltracker-mobile-product-host");

    if (!host) {
      host = document.createElement("div");
      host.className = "dltracker-mobile-product-host";
    }

    // 固定插在购买模块顶部（优惠券区前），确保单独一行且不影响上方价格/评分布局。
    if (
      host.parentElement !== purchaseSection ||
      host !== purchaseSection.firstElementChild
    ) {
      purchaseSection.prepend(host);
    }

    // 去重：只保留当前宿主，避免 SPA 场景重复注入。
    for (const node of allHosts) {
      if (node !== host) node.remove();
    }

    return host;
  }

  function findProductRenderHost() {
    // 移动端优先：插在 c-purchaseBox__purchase 顶部（优惠券区前），确保单独一行。
    const mobileHost = ensureMobileProductRenderHost();
    if (mobileHost) return mobileHost;
    return findProductPriceHost();
  }

  function hasProductContainer() {
    return !!(
      findProductPriceHost() ||
      document.querySelector(".c-purchaseBox") ||
      document.querySelector(".c-purchaseBox__inner") ||
      document.querySelector(".c-purchaseBox__purchase")
    );
  }

  function getWishlistCards() {
    for (const selector of WISHLIST_CARD_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      if (nodes.length > 0) return [...nodes];
    }

    // 移动端兜底：按作品链接回溯到卡片容器。
    const links = document.querySelectorAll('a[href*="product_id/"]');
    if (!links.length) return [];

    const seen = new Set();
    const cards = [];
    for (const link of links) {
      const card = link.closest("article, li, .item, .product-item, .work");
      if (!card) continue;
      if (seen.has(card)) continue;
      seen.add(card);
      cards.push(card);
    }

    if (cards.length > 0) return cards;
    return [];
  }


  function findFavoritePanelAnchor() {
    const wishlistRoot = firstElementBySelectors(
      [
        "#wishlist_work",
        '[id*="wishlist_work"]',
        '[id*="wishlist"]',
        ".wishlist_work",
      ],
      document,
    );
    if (wishlistRoot) {
      return {
        parent: wishlistRoot.parentElement || document.body,
        before: wishlistRoot,
      };
    }

    const mainInner = document.querySelector("#main_inner");
    if (mainInner) {
      return {
        parent: mainInner,
        before: mainInner.firstChild,
      };
    }

    const main = document.querySelector("main");
    if (main) {
      return {
        parent: main,
        before: main.firstChild,
      };
    }

    return {
      parent: document.body,
      before: document.body.firstChild,
    };
  }

  function hasWishlistContainer() {
    return (
      getWishlistCards().length > 0 ||
      !!firstElementBySelectors(
        ["#wishlist_work", '[id*="wishlist"]'],
        document,
      )
    );
  }

  function getCartItems() {
    const items = [];
    const seen = new Set();
    const selectors = [...CART_ITEM_SELECTORS, "li.cart_list_item"];
    const listItemSelector = "li.cart_list_item, li.n_work_list_item";
    const cartTargetSelector = ".__buy_now_target, .__buy_later_target";

    for (const selector of selectors) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        const item =
          node.closest(listItemSelector) ||
          node.closest(cartTargetSelector) ||
          node;
        if (seen.has(item)) continue;
        seen.add(item);
        items.push(item);
      }
    }

    return items;
  }

  function hasCartContainer() {
    return getCartItems().some((item) => isRenderableCartItem(item));
  }

  function findCartPriceHost(item) {
    const selectors = [
      ".__buy_now_target .n_work_price_wrap",
      ".__buy_later_target .n_work_price_wrap",
      ".n_work_price_wrap",
      ".__buy_now_target .work_price",
      ".__buy_later_target .work_price",
      ".work_price",
    ];
    for (const selector of selectors) {
      const node = item.querySelector(selector);
      if (node) return node;
    }
    return null;
  }

  function findCartOperationAnchor(item) {
    const inner =
      item.querySelector(".__buy_now_target .cart_list_item_inner") ||
      item.querySelector(".__buy_later_target .cart_list_item_inner") ||
      item.querySelector(".cart_list_item_inner") ||
      item;
    if (inner !== item && inner.parentElement) {
      return { parent: inner.parentElement, before: inner.nextSibling };
    }
    return { parent: item, before: null };
  }

  function ensureCartRenderHost(item) {
    const existed = item.querySelector(".dltracker-cart-host");
    const placement = findCartOperationAnchor(item);
    if (existed) {
      existed.dltrackerPriceOwner = item;
      const oldParent = existed.parentElement;
      oldParent?.classList.remove("dltracker-cart-layout-parent");
      const needsMove = placement.parent && placement.before !== existed && (
        oldParent !== placement.parent ||
        existed.nextSibling !== placement.before
      );
      if (needsMove) {
        placement.parent.insertBefore(existed, placement.before);
      }
      return existed;
    }

    const host = document.createElement("div");
    host.className = "dltracker-cart-host";
    host.dltrackerPriceOwner = item;
    if (placement.parent) {
      placement.parent.insertBefore(host, placement.before);
      return host;
    }

    item.appendChild(host);
    return host;
  }

  function ensureCartPriceRenderHost(item) {
    let priceHost = findCartPriceHost(item);
    if (priceHost?.tagName === "SPAN" && priceHost.parentElement) priceHost = priceHost.parentElement;
    const parent = priceHost || item.querySelector(".cart_list_item_inner") || item;
    let host = item.querySelector(".dltracker-cart-price-host");
    if (!host) {
      host = document.createElement("div");
      host.className = "dltracker-cart-price-host";
    }
    if (host.parentElement !== parent) parent.appendChild(host);
    return host;
  }

  function extractRjCodeFromCartItem(item) {
    const concrete = concreteCartProductId(item);
    if (concrete) return concrete;
    const fromData =
      item.getAttribute("data-workno") ||
      item.getAttribute("data-product-id") ||
      item.getAttribute("data-pack-parent-id");
    if (fromData && isValidProductCode(fromData)) return fromData.toUpperCase();

    const link = item.querySelector('a[href*="product_id/"]');
    const href = link?.getAttribute("href") || "";
    const productMatched = `${fromData || ""} ${href}`.match(/product_id\/([RBV]J\d{6,})/i);
    return productMatched ? productMatched[1].toUpperCase() : null;
  }

  function parseTranslationInfo(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    const normalized = raw.replace(/&quot;/g, '"');
    try {
      return JSON.parse(normalized);
    } catch {
      return null;
    }
  }

  function extractFallbackRjCodesFromCartItem(item, primaryRjCode) {
    const result = [];
    const seen = new Set([String(primaryRjCode || "").toUpperCase()]);
    const add = (value) => {
      if (!isValidRjCode(value)) return;
      const code = String(value).toUpperCase();
      if (seen.has(code)) return;
      seen.add(code);
      result.push(code);
    };

    const info = parseTranslationInfo(
      item.getAttribute("data-translation_info"),
    );
    add(info?.parent_workno);
    add(info?.original_workno);

    const fromData = [
      item.getAttribute("data-pack-parent-id"),
      item.getAttribute("data-product-id"),
      item.getAttribute("data-workno"),
    ];
    for (const code of fromData) add(code);

    const productLink = item.querySelector('a[href*="product_id/"]');
    if (productLink) {
      const href = productLink.getAttribute("href") || "";
      add(extractRjCodeFromUrl(href));
      try {
        const url = new URL(href, location.origin);
        add(url.searchParams.get("translation"));
      } catch {
        // noop
      }
    }

    return result;
  }

  async function resolveCanonicalRjCodeFromProductHref(productHref) {
    if (typeof productHref !== "string" || !productHref.trim()) return null;
    const href = productHref.trim();
    if (canonicalRjCache.has(href)) {
      return canonicalRjCache.get(href) || null;
    }

    try {
      const response = await fetch(href, {
        method: "GET",
        credentials: "include",
        redirect: "follow",
      });
      const resolved = extractRjCodeFromUrl(response.url || href);
      const code = isValidRjCode(resolved) ? resolved : null;
      canonicalRjCache.set(href, code);
      return code;
    } catch (error) {
      console.warn(`[${APP_NAME}] resolve canonical RJ failed:`, error);
      canonicalRjCache.set(href, null);
      return null;
    }
  }

  function isRenderableCartItem(item) {
    if (!item) return false;
    const ownerItem =
      item.closest("li.cart_list_item, li.n_work_list_item") || item;
    if (isHiddenOrRemovedCartItem(ownerItem)) return false;
    const hasCartTarget =
      ownerItem.matches?.(".__buy_now_target, .__buy_later_target") ||
      !!ownerItem.querySelector(".__buy_now_target, .__buy_later_target");
    if (!hasCartTarget) return false;
    return true;
  }

  function removeStaleCartEnhancements() {
    const selectors = [
      ".dltracker-cart-host",
      ".dltracker-cart-price-host",
      ".dltracker-language-entry-cart",
    ].join(",");
    const ownerSelector = [
      "li.cart_list_item",
      "li.n_work_list_item",
      ".__buy_now_target",
      ".__buy_later_target",
    ].join(",");
    for (const node of document.querySelectorAll(selectors)) {
      const owner = node.closest(ownerSelector);
      if (!owner || !isRenderableCartItem(owner)) node.remove();
    }
  }

  function getPlannerState() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(DEAL_PLANNER_STORAGE_KEY) || "null",
      );
      return {
        coupons: Array.isArray(parsed?.coupons) ? parsed.coupons : [],
        itemOverrides:
          parsed?.itemOverrides && typeof parsed.itemOverrides === "object"
            ? parsed.itemOverrides
            : {},
        lastCouponImport:
          parsed?.lastCouponImport && typeof parsed.lastCouponImport === "object"
            ? parsed.lastCouponImport
            : null,
      };
    } catch {
      return { coupons: [], itemOverrides: {}, lastCouponImport: null };
    }
  }

  function savePlannerState(state) {
    try {
      localStorage.setItem(DEAL_PLANNER_STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      console.warn(`[${APP_NAME}] save deal planner state failed:`, error);
    }
  }

  // <coupon-import-core>
  function firstNumberish(objects, keys, fallback = 0) {
    for (const object of objects) {
      if (!object || typeof object !== "object") continue;
      for (const key of keys) {
        const parsed = parseNumberish(object[key]);
        if (typeof parsed === "number") return parsed;
        for (const token of conditionTokens(object[key])) {
          const nested = parseNumberish(token);
          if (typeof nested === "number") return nested;
        }
      }
    }
    return fallback;
  }

  function conditionTokens(value) {
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap(conditionTokens);
    if (typeof value === "object") {
      return Object.values(value).flatMap(conditionTokens);
    }
    return [String(value)];
  }

  function inferRepeatableCoupon(raw, combinedText) {
    const booleanFields = [
      "unlimited",
      "is_unlimited",
      "repeatable",
      "is_multiple_use",
      "repeat_flg",
      "reuse_flg",
      "use_unlimited_flg",
    ];
    for (const field of booleanFields) {
      if (!(field in raw)) continue;
      const value = raw[field];
      if (value === true || value === 1 || value === "1") return true;
      if (value === false || value === 0 || value === "0") return false;
    }
    if (
      /期[間间]中.{0,8}何度でも|何度でも利用|回数制限なし|無制限|不限次数|无限使用/i.test(
        combinedText,
      )
    ) {
      return true;
    }
    return false;
  }

  function normalizeDlsiteCoupon(raw, index) {
    const conditions =
      raw?.conditions && typeof raw.conditions === "object"
        ? raw.conditions
        : {};
    const conditionType = String(raw?.condition_type || "").toLowerCase();
    const combinedText = [
      raw?.coupon_name,
      raw?.description,
      raw?.info,
      raw?.condition_info,
      raw?.notes,
      JSON.stringify(raw),
    ]
      .filter(Boolean)
      .join(" ");
    const discountType = String(raw?.discount_type || "").toLowerCase();
    if (!['rate', 'price'].includes(discountType)) return null;

    const textThreshold = combinedText.match(/([\d,]+)\s*円以上/i);
    const textMaximum = combinedText.match(/(?:最大|上限)\s*([\d,]+)\s*円/i);
    const minSpend = firstNumberish(
      [raw, conditions],
      [
        "minimum_applicable_price",
        "minimum_order_amount",
        "minimum_price",
        "min_price",
        "lower_limit_price",
        "price_sum",
      ],
      textThreshold ? Number(textThreshold[1].replace(/,/g, "")) : 0,
    );
    const maxDiscount = firstNumberish(
      [raw, conditions],
      ["maximum_discount_price", "max_discount", "discount_limit"],
      textMaximum ? Number(textMaximum[1].replace(/,/g, "")) : 0,
    );
    const eligibleIds = conditionType === "id_all"
      ? conditionTokens(conditions.product_all)
          .map((id) => String(id).toUpperCase())
          .filter((id) => /^[RBV]J\d{6,}$/i.test(id))
      : [];
    const unrestricted = ["all", "all_product", "product_all", "payment"].includes(
      conditionType,
    );
    const repeatable = inferRepeatableCoupon(raw, combinedText);
    const usageLimit = plannerYen(raw?.limited_usage_limit);
    const remainingUses = usageLimit > 0
      ? Math.max(0, usageLimit - plannerYen(raw?.limited_usage_count))
      : repeatable ? Infinity : 1;
    const warnings = [];
    if (
      !unrestricted &&
      !["id_all", "custom_genre", "site_ids", "worktype", "common", "payment"].includes(
        conditionType,
      )
    ) {
      warnings.push(`暂不认识适用条件 ${conditionType || "（空）"}`);
    }
    if (
      !repeatable &&
      !/(?:1回|一回|一度|一枚|一次のみ|一度のみ)/i.test(combinedText)
    ) {
      warnings.push("未发现明确的使用次数字段，暂按一次性券计算");
    }

    const expiresNumber = parseNumberish(raw?.limit_date);
    const expiresAt = typeof expiresNumber === "number"
      ? new Date(expiresNumber > 1e12 ? expiresNumber : expiresNumber * 1000).toISOString()
      : null;
    return {
      id: `dlsite-${String(raw?.coupon_id || index + 1)}`,
      source: "dlsite",
      sourceCouponId: String(raw?.coupon_id || ""),
      sourceConditionType: conditionType,
      sourceConditions: conditions,
      name: String(raw?.coupon_name || `DLsite 优惠券 ${index + 1}`),
      type: discountType === "price" ? "fixed" : "percent",
      value: plannerYen(raw?.discount),
      minSpend: plannerYen(minSpend),
      minEligibleCount: Math.max(
        1,
        plannerYen(conditions?.post_condition?.count, 1),
      ),
      maxDiscount: plannerYen(maxDiscount),
      scope:
        /(?:1作品|1本|1点|一作品|一商品)/i.test(combinedText)
          ? "one"
          : "all",
      minSpendScope: "order",
      stackMode: "after",
      repeatable: repeatable && usageLimit === 0,
      maxUses: remainingUses,
      allEligible: unrestricted,
      requireAllEligible: true,
      eligibleIds: [...new Set(eligibleIds)],
      expiresAt,
      autoWarnings: warnings,
    };
  }

  function couponArrayFromPayload(payload) {
    if (Array.isArray(payload)) return payload;
    for (const key of ["coupons", "items", "data", "values"]) {
      if (Array.isArray(payload?.[key])) return payload[key];
    }
    return [];
  }
  // </coupon-import-core>

  // <deal-insight-core>
  function dealNumber(value, fallback = 0) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const parsed = Number(value.replace(/,/g, "").trim());
      if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
  }

  function dealTokens(value) {
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap(dealTokens);
    if (typeof value === "object") return Object.values(value).flatMap(dealTokens);
    return [String(value)];
  }

  function dealPlainText(value) {
    return String(value || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function cartAreaFromMarkerText(value) {
    const marker = String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_");
    if (/(?:^|_)(?:buy_later|cart_hold)(?:_|$)/.test(marker) ||
      /(?:^|_)later(?:_|$)/.test(marker)) {
      return "later";
    }
    if (/(?:^|_)buy_now(?:_|$)/.test(marker) ||
      /(?:^|_)active(?:_|$)/.test(marker)) {
      return "active";
    }
    return "unknown";
  }

  function lastYenPriceFromText(value) {
    const matches = [...String(value || "")
      .replace(/,/g, "")
      .matchAll(/(\d{1,8}(?:\.\d{1,2})?)\s*(?:円|JPY)/gi)];
    return matches.length ? Number(matches.at(-1)[1]) : null;
  }

  function lastCnyPriceFromText(value) {
    const text = String(value || "").replace(/,/g, "");
    const explicit = [...text.matchAll(
      /(?:RMB|CNY|CN\s*[¥￥]|人民币)\s*(\d{1,8}(?:\.\d{1,2})?)/gi,
    )];
    if (explicit.length) return Number(explicit.at(-1)[1]);
    // 中文站点有时只显示货币符号。只接受带小数的本地价，避免把
    // “¥1100”一类日元原价或划线价误当成人民币。
    const symbolic = [...text.matchAll(/[¥￥]\s*(\d{1,8}\.\d{1,2})/g)];
    return symbolic.length ? Number(symbolic.at(-1)[1]) : null;
  }

  function dealNormalizedSite(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/-touch$|touch$/g, "")
      .replace(/-/g, "");
  }

  function dealDateMillis(value) {
    const numeric = dealNumber(value, NaN);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric > 1e12 ? numeric : numeric * 1000;
    }
    const japanDate = String(value || "").match(
      /^(20\d{2})[-\/]([01]?\d)[-\/]([0-3]?\d)[ T]([0-2]?\d):([0-5]\d)(?::([0-5]\d))?$/,
    );
    if (japanDate) {
      return Date.UTC(
        Number(japanDate[1]),
        Number(japanDate[2]) - 1,
        Number(japanDate[3]),
        Number(japanDate[4]) - 9,
        Number(japanDate[5]),
        Number(japanDate[6] || 0),
      );
    }
    const parsed = Date.parse(String(value || "").replace(" ", "T"));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function platformDiscountExpiryMillis(product, now = Date.now()) {
    const raw = product?.raw && typeof product.raw === "object"
      ? product.raw
      : product || {};
    const price = dealNumber(product?.price ?? raw?.price, 0);
    const officialPrice = dealNumber(
      product?.officialPrice ?? raw?.official_price ?? raw?.regular_price,
      price,
    );
    const explicitlyDiscounted = raw?.is_discount === true ||
      raw?.is_discount === 1 ||
      String(raw?.is_discount || "").toLowerCase() === "true" ||
      dealNumber(raw?.discount_rate, 0) > 0;
    if (!(price > 0 && officialPrice > price) && !explicitlyDiscounted) {
      return Number.POSITIVE_INFINITY;
    }
    const value = product?.platformDiscountExpiresAt ??
      raw?.discount_end_date ?? raw?.discount_end_at ?? raw?.discount_to_date;
    const short = String(value || "").trim().match(
      /^(\d{1,2})[\/-](\d{1,2})\s+(\d{1,2}):(\d{2})$/,
    );
    let expiresAt;
    if (short) {
      const japanNow = new Date(now + 9 * 60 * 60 * 1000);
      let year = japanNow.getUTCFullYear();
      expiresAt = Date.UTC(
        year,
        Number(short[1]) - 1,
        Number(short[2]),
        Number(short[3]) - 9,
        Number(short[4]),
        0,
      );
      if (expiresAt < now - 180 * 24 * 60 * 60 * 1000) {
        year += 1;
        expiresAt = Date.UTC(
          year,
          Number(short[1]) - 1,
          Number(short[2]),
          Number(short[3]) - 9,
          Number(short[4]),
          0,
        );
      }
    } else {
      expiresAt = dealDateMillis(value);
    }
    return Number.isFinite(expiresAt) && expiresAt > now
      ? expiresAt
      : Number.POSITIVE_INFINITY;
  }

  function normalizeDealCoupon(raw, index = 0) {
    if (!raw || typeof raw !== "object") return null;
    const discountKind = String(raw.discount_type || "").toLowerCase();
    if (!['rate', 'price'].includes(discountKind)) return null;
    const conditions = raw.conditions && typeof raw.conditions === "object"
      ? raw.conditions
      : {};
    const conditionType = String(raw.condition_type || "").toLowerCase();
    const combinedText = dealPlainText([
      raw.coupon_name,
      raw.info,
      raw.condition_info,
    ].filter(Boolean).join("\n"));
    const textMinimum = combinedText.match(/([\d,]+)\s*(?:円|엔|日元|JPY)(?:以上|이상|起)?/i);
    const minimumValue = conditions.price_sum ??
      raw.minimum_applicable_price ?? raw.minimum_order_amount;
    const minSpend = dealNumber(
      dealTokens(minimumValue)[0],
      textMinimum ? dealNumber(textMinimum[1]) : 0,
    );
    const postCondition = conditions.post_condition || {};
    const minCount = Math.max(1, Math.round(dealNumber(dealTokens(postCondition.count)[0], 1)));
    const repeatable = raw.is_multiple_use === true ||
      raw.is_multiple_use === 1 || raw.is_multiple_use === "1" ||
      /何回でも|回数制限なし|不限次数|无限使用|무제한|횟수 제한 없음/i.test(combinedText);
    const expiresAt = dealDateMillis(raw.limit_date ?? raw.end_date);
    const productIds = dealTokens(conditions.product_all)
      .map((value) => String(value).toUpperCase())
      .filter((value) => /^[RBV]J\d{6,}$/i.test(value));
    const coupon = {
      id: String(raw.coupon_id || `coupon-${index + 1}`),
      name: dealPlainText(raw.coupon_name) || `优惠券 ${index + 1}`,
      info: dealPlainText(raw.info),
      conditionInfo: dealPlainText(raw.condition_info),
      conditionType,
      discountType: discountKind === "rate" ? "percent" : "fixed",
      discount: Math.max(0, dealNumber(raw.discount)),
      maxDiscount: Math.max(0, dealNumber(dealTokens(
        raw.maximum_discount_price ?? raw.max_discount ??
        conditions.maximum_discount_price ?? conditions.max_discount,
      )[0])),
      minSpend: Math.max(0, minSpend),
      minCount,
      maxPrice: Math.max(0, dealNumber(dealTokens(
        conditions.maximum_applicable_price ?? conditions.maximum_price,
      )[0])),
      productIds: [...new Set(productIds)],
      makerIds: [...new Set(dealTokens(conditions.maker_id))],
      siteIds: [...new Set(dealTokens(conditions.site_ids).map(dealNormalizedSite))],
      customGenres: [...new Set(dealTokens(conditions.custom_genre))],
      workTypes: [...new Set(dealTokens(conditions.worktype).map((x) => String(x).toLowerCase()))],
      distributeTargets: [...new Set(dealTokens(raw.distribute_targets).map(dealNormalizedSite))],
      repeatable,
      usageCount: Math.max(0, dealNumber(raw.limited_usage_count)),
      usageLimit: Math.max(0, dealNumber(raw.limited_usage_limit)),
      expiresAt,
      relativeExpiry: raw.is_static_limit === false,
      ruleIssues: dealCouponRuleIssues(conditions, conditionType),
      // 不从未知 API 字段推断活动叠加；只采用券自身明确的官方说明。
      bulkStackable: /(?:まとめ買い|セット割|多件活动|组合活动).{0,24}(?:併用可能|併用できます|併用可|可叠加)/i.test(combinedText) &&
        !/(?:併用不可|併用できません|不可叠加)/i.test(combinedText),
      raw,
    };
    coupon.remainingUses = coupon.usageLimit > 0
      ? Math.max(0, coupon.usageLimit - coupon.usageCount)
      : repeatable ? Number.POSITIVE_INFINITY : 1;
    return coupon;
  }

  function dealCouponRuleIssues(conditions, conditionType) {
    const supportedTypes = ["all", "all_product", "product_all", "payment",
      "id_all", "common", "site_ids", "custom_genre", "worktype"];
    const issues = [];
    if (!supportedTypes.includes(conditionType)) {
      issues.push(`适用范围未确认：${conditionType || "未提供"}`);
    }
    const known = new Set(["product_all", "maker_id", "site_ids", "custom_genre",
      "worktype", "price_sum", "post_condition", "maximum_applicable_price",
      "maximum_price", "maximum_discount_price", "max_discount"]);
    for (const key of Object.keys(conditions || {})) {
      if (!known.has(key) && dealTokens(conditions[key]).length) {
        issues.push(`尚未识别的条件：${key}`);
      }
    }
    for (const key of Object.keys(conditions?.post_condition || {})) {
      if (!["count", "price"].includes(key)) issues.push(`尚未识别的件数条件：${key}`);
    }
    // price 字段的非默认语义尚无可核实资料，不能把它当成无限制。
    const postPrice = dealNumber(conditions?.post_condition?.price, 1);
    if (postPrice !== 1) issues.push("尚未确认的 post_condition.price 条件");
    const numericConditions = [
      ["price_sum", conditions?.price_sum],
      ["maximum_applicable_price", conditions?.maximum_applicable_price],
      ["maximum_price", conditions?.maximum_price],
      ["post_condition.count", conditions?.post_condition?.count],
    ];
    for (const [key, value] of numericConditions) {
      if (value === undefined || value === null) continue;
      const tokens = dealTokens(value);
      if (tokens.length !== 1 || !Number.isFinite(dealNumber(tokens[0], NaN)) ||
        dealNumber(tokens[0]) < 0) issues.push(`无法确认金额或件数条件：${key}`);
    }
    return issues;
  }

  function dealCouponGroupKey(coupon) {
    const sorted = (values) => [...values].sort().join(",");
    // 每条投放记录内部是 AND，多条记录之间是 OR。只比较合并后的社团、
    // 站点数组会丢失配对，把 X=(1,girls)|(2,maniax) 与 Y=(1,maniax)|(2,girls)
    // 当作同一范围，进而错误地共享两张券的使用次数。
    const scopeSignature = (variant) => JSON.stringify([
      variant.conditionType,
      ...["productIds", "makerIds", "siteIds", "customGenres", "workTypes"]
        .map((field) => [...new Set(variant[field] || [])].sort()),
      variant.maxPrice || 0,
    ]);
    const variants = coupon.scopeVariants?.length ? coupon.scopeVariants : [coupon];
    const scopeKey = JSON.stringify([...new Set(variants.map(scopeSignature))].sort());
    return [
      scopeKey,
      coupon.discountType,
      coupon.discount,
      coupon.maxDiscount,
      coupon.minSpend,
      coupon.minCount,
      coupon.maxPrice,
      sorted(coupon.productIds),
      sorted(coupon.makerIds),
      sorted(coupon.siteIds),
      sorted(coupon.customGenres),
      sorted(coupon.workTypes),
      sorted(coupon.distributeTargets),
      coupon.repeatable ? "repeat" : "single",
      coupon.relativeExpiry ? "relative" : "fixed-expiry",
      coupon.bulkStackable ? "bulk-stack" : "bulk-unconfirmed",
      (coupon.ruleIssues || []).join(","),
    ].join("|");
  }

  // DLsite 对同一张券可能按站点/发放渠道返回多条记录（coupon_id 相同）。
  // 这些记录的条件字段只差适用范围，直接分组会显示成两张一模一样的券。
  function mergeSameCouponRecords(coupons) {
    const ordered = [];
    const byId = new Map();
    for (const coupon of Array.isArray(coupons) ? coupons : []) {
      if (!coupon) continue;
      const existing = byId.get(coupon.id);
      if (!existing) {
        const copy = { ...coupon, scopeVariants: [coupon] };
        byId.set(copy.id, copy);
        ordered.push(copy);
        continue;
      }
      const terms = (entry) => [entry.discountType, entry.discount, entry.maxDiscount,
        entry.minSpend, entry.minCount, entry.maxPrice, entry.repeatable, entry.remainingUses,
        entry.bulkStackable].join("|");
      if (terms(existing) !== terms(coupon)) {
        existing.ruleIssues = [...new Set([...(existing.ruleIssues || []), "同一券编号的条件记录冲突"])];
        continue;
      }
      existing.scopeVariants.push(coupon);
      existing.ruleIssues = [...new Set([...(existing.ruleIssues || []), ...(coupon.ruleIssues || [])])];
      for (const field of [
        "productIds",
        "makerIds",
        "siteIds",
        "customGenres",
        "workTypes",
        "distributeTargets",
      ]) {
        existing[field] = [...new Set([
          ...(existing[field] || []),
          ...(coupon[field] || []),
        ])];
      }
      if (coupon.expiresAt && (
        !Number.isFinite(existing.expiresAt) ||
        coupon.expiresAt < existing.expiresAt
      )) {
        existing.expiresAt = coupon.expiresAt;
      }
    }
    return ordered;
  }

  function groupDealCoupons(rawCoupons, now = Date.now()) {
    const groups = new Map();
    mergeSameCouponRecords(
      (Array.isArray(rawCoupons) ? rawCoupons : [])
        .map(normalizeDealCoupon)
        .filter(Boolean)
        .filter((coupon) => (!coupon.expiresAt || coupon.expiresAt > now) && coupon.remainingUses > 0),
    )
      .forEach((coupon) => {
        const key = dealCouponGroupKey(coupon);
        const group = groups.get(key);
        if (!group) {
          groups.set(key, {
            ...coupon,
            groupKey: key,
            ids: [coupon.id],
            names: [coupon.name],
            instances: 1,
            remainingUses: coupon.remainingUses,
            earliestExpiry: coupon.expiresAt,
            originals: [{
              id: coupon.id,
              name: coupon.name,
              info: coupon.info,
              conditionInfo: coupon.conditionInfo,
              expiresAt: coupon.expiresAt,
            }],
          });
          return;
        }
        group.ids.push(coupon.id);
        group.names.push(coupon.name);
        group.instances += 1;
        group.remainingUses += coupon.remainingUses;
        group.originals.push({
          id: coupon.id,
          name: coupon.name,
          info: coupon.info,
          conditionInfo: coupon.conditionInfo,
          expiresAt: coupon.expiresAt,
        });
        if (!group.earliestExpiry ||
          (coupon.expiresAt && coupon.expiresAt < group.earliestExpiry)) {
          group.earliestExpiry = coupon.expiresAt;
        }
      });
    return [...groups.values()];
  }

  function dealProductIds(product) {
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    // 优惠券范围不能顺着“原作”关系扩展到其他语言；仅接受本SKU及同语言父商品。
    return new Set([product?.id, info?.parent_workno, product?.raw?.parent_workno]
      .filter(Boolean)
      .map((value) => String(value).toUpperCase()));
  }

  function couponMatchesDealProduct(coupon, product) {
    if (!coupon || !product?.id) return false;
    if (coupon.ruleIssues?.length || coupon.remainingUses === 0) return false;
    if (coupon.scopeVariants?.length) {
      return coupon.scopeVariants.some((variant) => couponMatchesDealProduct(variant, product));
    }
    const price = dealNumber(product.price);
    if (coupon.maxPrice > 0 && price > coupon.maxPrice) return false;
    const type = coupon.conditionType;
    const scopes = [
      ["id_all", coupon.productIds || [], dealProductIds(product)],
      ["common", coupon.makerIds || [], new Set([String(product.makerId || "")])],
      ["site_ids", coupon.siteIds || [], new Set([dealNormalizedSite(product.siteId || product.site || "")])],
      ["custom_genre", coupon.customGenres || [], new Set(dealTokens(product.customGenres))],
      ["worktype", coupon.workTypes || [], new Set([String(product.workType || "").toLowerCase()])],
    ];
    if (!["all", "all_product", "product_all", "payment", ...scopes.map(([name]) => name)].includes(type)) return false;
    // 同一官方条件对象的多个范围共同约束；投放渠道不作为适用限制。
    return scopes.every(([name, values, actual]) =>
      name !== type && !values.length || values.some((value) => actual.has(value)));
  }

  function couponEquivalentRate(coupon, product) {
    if (coupon.discountType === "percent") {
      const basis = Math.max(1, dealNumber(product?.price));
      const rawDiscount = basis * Math.min(100, coupon.discount) / 100;
      const discount = coupon.maxDiscount > 0
        ? Math.min(rawDiscount, coupon.maxDiscount)
        : rawDiscount;
      return Math.min(100, discount / basis * 100);
    }
    const basis = Math.max(1, dealNumber(coupon.minSpend), dealNumber(product?.price));
    return Math.min(100, (coupon.discount / basis) * 100);
  }

  function buildDealCouponOptions(
    coupons,
    product,
    cartProducts = [],
    cartSubtotalOverride = null,
  ) {
    const cart = Array.isArray(cartProducts) ? cartProducts : [];
    const fallbackSubtotal = cart.reduce((sum, item) =>
      sum + Math.max(0, dealNumber(item?.price)), 0);
    const cartSubtotal = Number.isFinite(cartSubtotalOverride)
      ? Math.max(0, cartSubtotalOverride)
      : fallbackSubtotal;
    return (Array.isArray(coupons) ? coupons : [])
      .filter((coupon) => couponMatchesDealProduct(coupon, product))
      .map((coupon) => {
        const eligibleCartCount = cart.filter((item) =>
          couponMatchesDealProduct(coupon, item),
        ).length;
        const countShortfall = Math.max(0, coupon.minCount - eligibleCartCount);
        const spendShortfall = Math.max(0, coupon.minSpend - cartSubtotal);
        const incompatibleCount = cart.length - eligibleCartCount;
        return {
          ...coupon,
          equivalentRate: couponEquivalentRate(coupon, product),
          eligibleCartCount,
          cartSubtotal,
          countShortfall,
          spendShortfall,
          incompatibleCount,
          ready: cart.length > 0 && incompatibleCount === 0 &&
            countShortfall === 0 && spendShortfall === 0,
        };
      })
      .sort((a, b) => b.equivalentRate - a.equivalentRate ||
        (a.earliestExpiry || Infinity) - (b.earliestExpiry || Infinity));
  }

  // 多件活动的「单件等效价」：比例型按原价打折，定额型按整组均摊（999/3=333）。
  // 券在平台价之上叠加，因此这里只负责叠加优惠券前的平台层价格。
  function bulkRuleUnitPrice(rule, product) {
    if (!rule || !product?.bulkbuyKey) return null;
    const bundle = bulkRuleBundle(rule);
    if (bundle) return bundle.total / bundle.size;
    const officialPrice = Math.max(0, dealNumber(
      product?.officialPrice,
      dealNumber(product?.price, 0),
    ));
    const rate = Math.max(0, Math.min(100, dealNumber(rule?.discountRate, 0)));
    if (!(rate > 0) || !(officialPrice > 0)) return null;
    return officialPrice * (1 - rate / 100);
  }

  // 购物车层：定额型只对整组生效，余数按平台现价；比例型逐件取较小值。
  function bulkRuleGroupTotal(items, rule) {
    const list = Array.isArray(items) ? items : [];
    const prices = list.map((item) => Math.max(0, dealNumber(item?.price)));
    const subtotal = prices.reduce((sum, price) => sum + price, 0);
    const bundle = bulkRuleBundle(rule);
    if (bundle) {
      if (list.length < bundle.size) return subtotal;
      const bundles = Math.floor(list.length / bundle.size);
      const bundled = bundles * bundle.size;
      // 组合价覆盖较贵的一组，余数按原价，得到该组可达的最低合计。
      const ordered = [...prices].sort((a, b) => b - a);
      const bundledSum = ordered.slice(0, bundled)
        .reduce((sum, price) => sum + price, 0);
      const remainderSum = ordered.slice(bundled)
        .reduce((sum, price) => sum + price, 0);
      return Math.min(bundledSum, bundles * bundle.total) + remainderSum;
    }
    const minCount = Math.max(1, dealNumber(rule?.minCount, 3));
    const rate = Math.max(0, Math.min(100, dealNumber(rule?.discountRate, 0)));
    if (list.length < minCount || !(rate > 0)) return subtotal;
    return list.reduce((sum, item) => {
      const current = Math.max(0, dealNumber(item?.price));
      const official = Math.max(current, dealNumber(item?.officialPrice, current));
      return sum + Math.min(current, Math.round(official * (1 - rate / 100)));
    }, 0);
  }

  function calculateBestReach(product, couponOptions, bulkRule) {
    if (product?.priceKnown === false || !Number.isFinite(dealNumber(product?.price, NaN))) {
      return { priceKnown: false, price: Infinity, singlePrice: Infinity, currentPrice: NaN,
        saleRate: 0, bulkRate: 0, platformRate: 0, couponRate: 0, totalRate: 0,
        bestCoupon: null, singleCoupon: null, conditional: false, priceKind: "unknown", requiresSpend: 0 };
    }
    const officialPrice = Math.max(0, dealNumber(product?.officialPrice));
    const currentPrice = Math.max(0, dealNumber(product?.price));
    const saleRate = officialPrice > 0 && currentPrice < officialPrice
      ? (1 - currentPrice / officialPrice) * 100
      : 0;
    const bulkUnit = bulkRuleUnitPrice(bulkRule, product);
    const bulkRate = Number.isFinite(bulkUnit) && officialPrice > 0 && bulkUnit < officialPrice
      ? (1 - bulkUnit / officialPrice) * 100
      : 0;
    const options = (Array.isArray(couponOptions) ? couponOptions : [])
      .filter((coupon) => !coupon.ruleIssues?.length && coupon.remainingUses !== 0);
    const paths = [{ price: currentPrice, platformPrice: currentPrice,
      coupon: null, conditional: false, bulk: false }];
    if (Number.isFinite(bulkUnit) && bulkUnit < currentPrice) {
      paths.push({ price: Math.round(bulkUnit), platformPrice: Math.round(bulkUnit),
        coupon: null, conditional: true, bulk: true });
    }
    let requiresSpend = 0;
    for (const coupon of options) {
      for (const platform of [{ price: currentPrice, bulk: false },
        ...(Number.isFinite(bulkUnit) && coupon.bulkStackable === true
          ? [{ price: Math.round(bulkUnit), bulk: true }] : [])]) {
        const missingSpend = Math.max(0, dealNumber(coupon.minSpend) - platform.price);
        if (coupon.discountType === "fixed" && missingSpend > 0) {
          requiresSpend = requiresSpend > 0 ? Math.min(requiresSpend, missingSpend) : missingSpend;
          continue; // 满减是整单减额，没有唯一且可达的单件“33%”价格。
        }
        const discount = dealCouponDiscountAtPrice(coupon, platform.price);
        paths.push({ price: Math.max(0, platform.price - discount),
          platformPrice: platform.price, coupon,
          conditional: platform.bulk || dealNumber(coupon.minCount, 1) > 1 || missingSpend > 0,
          bulk: platform.bulk, missingSpend });
      }
    }
    paths.sort((a, b) => a.price - b.price || Number(a.conditional) - Number(b.conditional) ||
      (a.coupon?.earliestExpiry || Infinity) - (b.coupon?.earliestExpiry || Infinity));
    const best = paths[0];
    const single = paths.filter((path) => !path.conditional)[0];
    const platformRate = officialPrice > 0 ? (1 - best.platformPrice / officialPrice) * 100 : 0;
    const couponRate = best.platformPrice > 0 ? (1 - best.price / best.platformPrice) * 100 : 0;
    const totalRate = officialPrice > 0 ? (1 - best.price / officialPrice) * 100 : 0;
    return {
      saleRate,
      bulkRate: best.bulk ? bulkRate : 0,
      availableBulkRate: bulkRate,
      platformRate,
      couponRate,
      totalRate: Math.max(0, Math.min(100, totalRate)),
      bestCoupon: best.coupon,
      price: best.price,
      currentPrice,
      singlePrice: single.price,
      singleCoupon: single.coupon,
      conditional: best.conditional,
      priceKind: best.conditional ? "conditional" : "single",
      requiresSpend: best.missingSpend || requiresSpend,
      fixedOrderApproximation: false,
    };
  }

  function dealCouponDiscountAtPrice(coupon, price) {
    let discount = coupon.discountType === "fixed"
      ? Math.min(price, Math.max(0, dealNumber(coupon.discount)))
      : Math.floor(price * Math.min(100, Math.max(0, dealNumber(coupon.discount))) / 100);
    if (coupon.maxDiscount > 0) discount = Math.min(discount, coupon.maxDiscount);
    return Math.max(0, Math.min(price, discount));
  }

  function calculateHypotheticalPrice(product, bestReach) {
    if (product?.priceKnown === false || bestReach?.priceKnown === false) return Infinity;
    if (Number.isFinite(bestReach?.price)) return bestReach.price;
    const officialPrice = Math.max(0, dealNumber(product?.officialPrice));
    const rate = Math.max(0, Math.min(100, dealNumber(bestReach?.totalRate)));
    return officialPrice > 0
      ? Math.round(officialPrice * (1 - rate / 100))
      : Number.POSITIVE_INFINITY;
  }

  function isSingleBuyOptimal(product, couponOptions, bulkRule, bestReach) {
    if (product?.priceKnown === false || bestReach?.priceKnown === false) return false;
    if (Number.isFinite(bestReach?.singlePrice) && Number.isFinite(bestReach?.price)) {
      return !bestReach.conditional && bestReach.singlePrice <= bestReach.price;
    }
    const officialPrice = Math.max(0, dealNumber(product?.officialPrice));
    const currentPrice = Math.max(0, dealNumber(product?.price));
    if (!(officialPrice > 0) || !(currentPrice >= 0)) return false;
    const targetPrice = calculateHypotheticalPrice(product, bestReach);
    if (!Number.isFinite(targetPrice)) return false;
    const saleRate = officialPrice > 0 && currentPrice < officialPrice
      ? (1 - currentPrice / officialPrice) * 100
      : 0;
    const singleCoupons = (Array.isArray(couponOptions) ? couponOptions : [])
      .filter((coupon) => coupon.minCount <= 1 && coupon.minSpend <= currentPrice);
    const rates = [0, ...singleCoupons.map((coupon) => coupon.equivalentRate)];
    const singleBestPrice = Math.min(...rates.map((couponRate) => Math.round(
      officialPrice * (1 - saleRate / 100) * (1 - couponRate / 100),
    )));
    const bulkNeedsOthers = dealNumber(bulkRule?.minCount, 1) > 1 &&
      dealNumber(bestReach?.bulkRate) > saleRate;
    return !bulkNeedsOthers && singleBestPrice <= targetPrice;
  }

  function extractVoiceActorNames(raw) {
    const names = [];
    const add = (value) => {
      const text = dealPlainText(value);
      if (!text || /^\d+$/.test(text) || names.includes(text)) return;
      names.push(text);
    };
    const collect = (value) => {
      if (value === null || value === undefined) return;
      if (typeof value === "string" || typeof value === "number") {
        String(value).split(/[\n,，、／/]+/).forEach(add);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(collect);
        return;
      }
      if (typeof value === "object") {
        const direct = value.name ?? value.actor_name ?? value.creater_name ??
          value.creator_name ?? value.label ?? value.value;
        if (direct !== undefined) {
          collect(direct);
          return;
        }
        Object.values(value).forEach(collect);
      }
    };
    if (typeof raw === "string" || typeof raw === "number" || Array.isArray(raw)) {
      collect(raw);
      return names;
    }
    const sources = [
      raw?.voice_actor,
      raw?.voice_actors,
      raw?.voiceActor,
      raw?.voiceActors,
      raw?.cv,
      raw?.casts?.voice_actor,
      raw?.creater?.voice_actor,
      raw?.creaters?.voice_actor,
      raw?.creators?.voice_actor,
    ];
    sources.forEach(collect);
    for (const collection of [raw?.creater, raw?.creaters, raw?.creators, raw?.casts]) {
      if (Array.isArray(collection)) {
        collection
          .filter((entry) => /voice|actor|cv|声優|声优|配音/i.test(dealPlainText(
            entry?.role ?? entry?.type ?? entry?.category ?? entry?.label ??
              entry?.creater_type ?? entry?.creator_type,
          )))
          .forEach(collect);
        continue;
      }
      if (!collection || typeof collection !== "object") continue;
      for (const [key, value] of Object.entries(collection)) {
        if (/voice|actor|cv|声優|声优|配音/i.test(key)) collect(value);
      }
    }
    return names;
  }

  function mergeBrowseVoiceActorNames(workType, metadataNames, cardAuthors) {
    const sources = [metadataNames];
    if (String(workType || "").toUpperCase() === "SOU") {
      sources.push(cardAuthors);
    }
    return extractVoiceActorNames(sources);
  }

  function compareDealSortEntries(a, b, mode, lowestFirst = false) {
    if (lowestFirst) {
      const rank = (entry) => entry.historyRank ?? (entry.isNewLowest ? 0 : 1);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
    }
    if (mode === "native") return a.order - b.order;
    if (mode === "platform-expiry") {
      if (a.platformDiscountExpiry !== b.platformDiscountExpiry) {
        return a.platformDiscountExpiry - b.platformDiscountExpiry;
      }
      return a.order - b.order;
    }
    if (mode === "discount" && a.platformDiscountRate !== b.platformDiscountRate) {
      return b.platformDiscountRate - a.platformDiscountRate;
    }
    if (mode === "price" && a.currentPrice !== b.currentPrice) {
      return a.currentPrice - b.currentPrice;
    }
    return a.order - b.order;
  }

  function activeCartFingerprint(products) {
    return JSON.stringify(
      (Array.isArray(products) ? products : [])
        .map((item) => [
          String(item?.id || "").toUpperCase(),
          Math.max(0, dealNumber(item?.price)),
          String(item?.bulkbuyKey || ""),
        ])
        .sort((a, b) => a[0].localeCompare(b[0])),
    );
  }

  function cartSnapshotFingerprint(snapshot) {
    return JSON.stringify([
      activeCartFingerprint(snapshot?.active || snapshot?.products || []),
      activeCartFingerprint(snapshot?.later || []),
    ]);
  }
  // </deal-insight-core>

  function emptyDealCache() {
    return {
      coupons: { loaded: false, raw: [], fetchedAt: 0, accountKey: "" },
      metadata: {},
      bulkRules: {},
    };
  }

  // 记忆化解析结果：raw 字符串相同直接复用同一对象，raw 变了才重新 JSON.parse。
  // 复用同一对象还能让并发的 bulkRules/metadata 写入互相可见，避免同页丢失更新。
  let dealCacheMemo = { raw: null, value: null };

  function loadDealCache() {
    try {
      const raw = localStorage.getItem(DEAL_CACHE_STORAGE_KEY) || "null";
      if (dealCacheMemo.value && dealCacheMemo.raw === raw) {
        return dealCacheMemo.value;
      }
      const parsed = JSON.parse(raw);
      const value = !parsed || typeof parsed !== "object"
        ? emptyDealCache()
        : {
            ...emptyDealCache(),
            ...parsed,
            coupons: { ...emptyDealCache().coupons, ...(parsed.coupons || {}) },
            metadata: parsed.metadata && typeof parsed.metadata === "object"
              ? parsed.metadata
              : {},
            bulkRules: parsed.bulkRules && typeof parsed.bulkRules === "object"
              ? parsed.bulkRules
              : {},
          };
      dealCacheMemo = { raw, value };
      return value;
    } catch {
      return emptyDealCache();
    }
  }

  function pruneStaleDealCacheMetadata(cache, { now = Date.now(), maxEntries = MAX_PRODUCT_METADATA_ENTRIES } = {}) {
    const metadata = cache.metadata || {};
    const entries = Object.entries(metadata);
    if (!entries.length) return { cache, removed: 0 };
    const alive = entries.filter(
      ([, record]) => dealNumber(record?.fetchedAt, 0) > now - PRODUCT_METADATA_TTL_MS,
    );
    let kept = alive;
    if (kept.length > maxEntries) {
      kept = kept
        .sort((left, right) => dealNumber(left[1]?.fetchedAt, 0) - dealNumber(right[1]?.fetchedAt, 0))
        .slice(kept.length - maxEntries);
    }
    const removed = entries.length - kept.length;
    if (removed) cache.metadata = Object.fromEntries(kept);
    return { cache, removed };
  }

  function saveDealCache(cache) {
    pruneStaleDealCacheMetadata(cache, { now: Date.now() });
    const serialized = JSON.stringify(cache);
    try {
      localStorage.setItem(DEAL_CACHE_STORAGE_KEY, serialized);
      dealCacheMemo = { raw: serialized, value: cache };
    } catch (error) {
      console.warn(`[${APP_NAME}] deal cache write failed:`, error);
    }
    if (typeof document !== "undefined" && document.querySelector?.(".dltracker-deal-planner")) {
      refreshSelectedPlanner();
    }
  }

  function quickHash(value) {
    let hash = 2166136261;
    for (const char of String(value || "")) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function currentAccountKey() {
    const explicit = document.querySelector(
      "[data-customer-id], [data-user-id], input[name='customer_id']",
    );
    const value = explicit?.getAttribute("data-customer-id") ||
      explicit?.getAttribute("data-user-id") || explicit?.value || "";
    return value ? `account-${quickHash(value)}` : "account-unresolved";
  }

  function stopDealRequests(reason) {
    dealSessionStopped = true;
    dealSessionStopReason = String(reason || "检测到风控信号");
    console.warn(`[${APP_NAME}] DLsite deal requests stopped for this page: ${reason}`);
  }

  function requestSessionStopped(session = "deal") {
    return session === "account" ? accountIndexSessionStopped : dealSessionStopped;
  }

  // 账号会话的在途请求登记：被别的页面接管时要能立刻断开，而不是等到下一个续约点。
  function trackAccountRequest(controller, epoch = accountSessionEpoch) {
    if (!controller) return null;
    const record = { controller, epoch };
    accountRequestControllers.add(record);
    return record;
  }

  function untrackAccountRequest(record) {
    if (record) accountRequestControllers.delete(record);
  }

  // epoch 传 null 表示不管哪一轮全部中止。
  function abortAccountRequests(epoch = accountSessionEpoch) {
    let aborted = 0;
    for (const record of [...accountRequestControllers]) {
      if (epoch !== null && record.epoch !== epoch) continue;
      accountRequestControllers.delete(record);
      try {
        record.controller.abort();
        aborted += 1;
      } catch { /* noop */ }
    }
    return aborted;
  }

  function stopRequestSession(session, reason, { epoch = accountSessionEpoch } = {}) {
    if (session !== "account") {
      stopDealRequests(reason);
      return;
    }
    // 已被接管或已被新一轮取代的旧请求，迟到的失败不得改写当前会话状态。
    if (epoch !== accountSessionEpoch) return;
    accountIndexSessionStopped = true;
    accountIndexSessionStopReason = String(reason || "检测到风控信号");
    abortAccountRequests(epoch);
    console.warn(`[${APP_NAME}] account index requests stopped: ${reason}`);
  }

  function beginAccountSession() {
    abortAccountRequests(null);
    accountSessionEpoch += 1;
    accountIndexSessionStopped = false;
    accountIndexSessionStopReason = "";
  }

  function showDealToast(message, isError = false, durationMs = 5000) {
    document.querySelector(".dltracker-deal-toast")?.remove();
    if (dealToastTimer) clearTimeout(dealToastTimer);
    const toast = document.createElement("div");
    toast.className = `dltracker-deal-toast${isError ? " is-error" : ""}`;
    toast.textContent = String(message || "");
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("is-visible"));
    dealToastTimer = setTimeout(() => {
      toast.classList.remove("is-visible");
      setTimeout(() => toast.remove(), 180);
      dealToastTimer = null;
    }, durationMs);
  }

  async function fetchSameOriginText(
    url,
    label,
    { anonymous = false, requestSession = "deal", timeoutMs = SAME_ORIGIN_TIMEOUT_MS } = {},
  ) {
    if (requestSessionStopped(requestSession)) {
      throw new Error(`${label}请求已因风控信号停止`);
    }
    const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : SAME_ORIGIN_TIMEOUT_MS;
    const controller = typeof AbortController === "function"
      ? new AbortController()
      : null;
    const sessionEpoch = requestSession === "account" ? accountSessionEpoch : null;
    const tracked = requestSession === "account"
      ? trackAccountRequest(controller, sessionEpoch)
      : null;
    let abortTimer = null;
    // 单一截止点同时覆盖连接与响应体读取：挂死的请求最多等待 timeout 后放弃。
    const deadline = new Promise((_, reject) => {
      abortTimer = setTimeout(() => {
        try { controller?.abort(); } catch { /* noop */ }
        reject(new Error(`请求超时（${Math.round(timeout / 1000)}秒）`));
      }, timeout);
    });
    let response;
    let text;
    try {
      const request = fetch(url, {
        credentials: anonymous ? "omit" : "include",
        ...(anonymous ? { referrerPolicy: "no-referrer" } : {}),
        headers: { Accept: "application/json, text/html;q=0.9" },
        ...(controller ? { signal: controller.signal } : {}),
      });
      request.catch(() => {});
      response = await Promise.race([request, deadline]);
      const body = response.text();
      body.catch(() => {});
      text = await Promise.race([body, deadline]);
    } catch (error) {
      const reason = `${label}请求失败：${error instanceof Error ? error.message : String(error)}`;
      if (requestSession === "account") {
        stopRequestSession("account", reason, { epoch: sessionEpoch });
      }
      throw new Error(reason);
    } finally {
      clearTimeout(abortTimer);
      untrackAccountRequest(tracked);
    }
    if (response.status === 403 || response.status === 429) {
      stopRequestSession(requestSession, `${label} HTTP ${response.status}`, {
        epoch: sessionEpoch,
      });
      throw new Error(`${label}返回 HTTP ${response.status}`);
    }
    if (!response.ok) throw new Error(`${label}返回 HTTP ${response.status}`);
    if (/captcha|reCAPTCHA|認証|验证|アクセスが集中/i.test(text) &&
      /^\s*</.test(text)) {
      stopRequestSession(requestSession, `${label}返回验证页`, { epoch: sessionEpoch });
      throw new Error(`${label}返回了验证页`);
    }
    return text;
  }

  function rawCouponEarliestExpiry(rawCoupons) {
    const values = (Array.isArray(rawCoupons) ? rawCoupons : [])
      .map((raw) => dealDateMillis(raw?.limit_date ?? raw?.end_date))
      .filter((value) => typeof value === "number" && value > Date.now());
    return values.length ? Math.min(...values) : null;
  }

  function syncPlannerCouponsFromRaw(rawCoupons) {
    const imported = (Array.isArray(rawCoupons) ? rawCoupons : [])
      .map(normalizeDlsiteCoupon)
      .filter(Boolean)
      .filter((coupon) => !coupon.expiresAt || Date.parse(coupon.expiresAt) > Date.now());
    const state = getPlannerState();
    state.coupons = [
      ...state.coupons.filter((coupon) => coupon?.source !== "dlsite"),
      ...imported,
    ];
    state.lastCouponImport = {
      at: nowIso(),
      count: imported.length,
      repeatableCount: imported.filter((coupon) => coupon.repeatable).length,
    };
    savePlannerState(state);
    return imported;
  }

  async function ensureDealCoupons(force = false) {
    const cache = loadDealCache();
    const accountKey = currentAccountKey();
    const accountChanged = cache.coupons.accountKey &&
      accountKey !== "account-unresolved" &&
      cache.coupons.accountKey !== "account-unresolved" &&
      cache.coupons.accountKey !== accountKey;
    const expired = cache.coupons.earliestExpiry &&
      cache.coupons.earliestExpiry <= Date.now();
    if (!force && cache.coupons.loaded && !expired && !accountChanged) {
      return Array.isArray(cache.coupons.raw) ? cache.coupons.raw : [];
    }
    if (dealCouponFetchInFlight) return dealCouponFetchInFlight;
    dealCouponFetchInFlight = (async () => {
      const url = new URL(DLSITE_COUPON_API_PATH, location.origin);
      const text = await fetchSameOriginText(url, "优惠券接口");
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        if (/^\s*</.test(text)) stopDealRequests("优惠券接口返回网页");
        throw new Error("优惠券接口没有返回 JSON");
      }
      const raw = couponArrayFromPayload(payload);
      cache.coupons = {
        loaded: true,
        raw,
        fetchedAt: Date.now(),
        accountKey,
        earliestExpiry: rawCouponEarliestExpiry(raw),
      };
      saveDealCache(cache);
      showDealToast(
        `已读取 ${raw.length} 张优惠券，合并为 ${groupDealCoupons(raw).length} 种`,
        false,
        5000,
      );
      return raw;
    })();
    try {
      return await dealCouponFetchInFlight;
    } finally {
      dealCouponFetchInFlight = null;
    }
  }

  function invalidateCouponCacheAfterPurchase() {
    if (!/(?:order|purchase|payment).*(?:complete|finish|thanks)|thanks.*(?:order|purchase)/i.test(location.pathname)) {
      return;
    }
    const cache = loadDealCache();
    cache.coupons = { ...cache.coupons, loaded: false };
    saveDealCache(cache);
  }

  function normalizedMetadataProduct(id, raw) {
    const nestedYen = raw?.currency_price?.JPY;
    const nestedCny = raw?.currency_price?.CNY ?? raw?.currency_price?.RMB;
    const translationInfo = typeof raw?.translation_info === "string"
      ? parseTranslationInfo(raw.translation_info)
      : raw?.translation_info;
    const rawPrice = raw?.price ?? nestedYen?.price ?? nestedYen;
    const priceKnown = rawPrice !== null && rawPrice !== undefined &&
      !(typeof rawPrice === "string" && rawPrice.trim() === "") &&
      Number.isFinite(dealNumber(rawPrice, NaN)) && dealNumber(rawPrice, NaN) >= 0;
    const price = priceKnown ? dealNumber(rawPrice) : 0;
    const officialPrice = dealNumber(
      raw?.official_price ?? raw?.regular_price ?? nestedYen?.official_price,
      price,
    );
    return {
      id: String(id || raw?.product_id || raw?.workno || "").toUpperCase(),
      title: dealPlainText(raw?.product_name ?? raw?.work_name ?? raw?.title) ||
        String(id || raw?.product_id || raw?.workno || "").toUpperCase(),
      price,
      priceKnown,
      officialPrice,
      cnyPrice: dealNumber(nestedCny?.price ?? nestedCny, 0),
      voiceActors: extractVoiceActorNames(raw),
      makerId: String(raw?.maker_id || ""),
      makerName: dealPlainText(raw?.maker_name),
      siteId: String(raw?.site_id || location.pathname.split("/")[1] || ""),
      workType: String(raw?.work_type || ""),
      customGenres: dealTokens(raw?.custom_genres),
      bulkbuyKey: String(raw?.bulkbuy_key || ""),
      alternateIds: dealTokens([
        translationInfo?.parent_workno,
        translationInfo?.original_workno,
        raw?.parent_workno,
      ]).map((value) => String(value).toUpperCase()),
      translationInfo: translationInfo && typeof translationInfo === "object"
        ? translationInfo
        : {},
      onSale: Boolean(dealNumber(raw?.on_sale, raw?.is_sale ? 1 : 0)),
      platformDiscountExpiresAt: platformDiscountExpiryMillis(raw),
      raw,
    };
  }

  async function ensureProductMetadata(ids, { requestSession = "deal", maxAgeMs = PRODUCT_METADATA_TTL_MS } = {}) {
    const cache = loadDealCache();
    const unique = [...new Set((Array.isArray(ids) ? ids : [])
      .map((id) => String(id).toUpperCase())
      .filter((id) => /^[RBV]J\d{6,}$/i.test(id)))];
    const result = new Map();
    const missing = [];
    for (const id of unique) {
      const entry = cache.metadata[id];
      if (entry && Date.now() - dealNumber(entry.fetchedAt) < Math.max(0, maxAgeMs)) {
        result.set(id, normalizedMetadataProduct(id, entry.raw));
      } else {
        missing.push(id);
      }
    }
    if (!missing.length || requestSessionStopped(requestSession)) return result;
    // 无限滚动会在同一 URL 下追加作品；每次只读未缓存的下一批。
    const batch = missing.slice(0, MAX_PRODUCT_METADATA_BATCH);

    const url = new URL(DLSITE_PRODUCT_INFO_PATH, location.origin);
    url.searchParams.set("product_id", batch.join(","));
    try {
      const text = await fetchSameOriginText(url, "作品信息接口", {
        anonymous: true,
        requestSession,
      });
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        if (/^\s*</.test(text)) {
          stopRequestSession(requestSession, "作品信息接口返回网页");
        } else if (requestSession === "account") {
          stopRequestSession("account", "作品信息接口没有返回JSON");
        }
        throw new Error("作品信息接口没有返回 JSON");
      }
      const records = productRecordsFromPayload(payload);
      for (const id of batch) {
        const raw = records.get(id);
        if (!raw) continue;
        cache.metadata[id] = { fetchedAt: Date.now(), raw };
        result.set(id, normalizedMetadataProduct(id, raw));
      }
      saveDealCache(cache);
    } catch (error) {
      console.warn(`[${APP_NAME}] product metadata batch failed:`, error);
    }
    return result;
  }

  async function ensureProductMetadataBatches(ids, options = {}) {
    const unique = [...new Set((Array.isArray(ids) ? ids : [])
      .map((id) => String(id).toUpperCase())
      .filter((id) => /^[RBV]J\d{6,}$/i.test(id)))];
    const result = new Map();
    for (let start = 0; start < unique.length; start += MAX_PRODUCT_METADATA_BATCH) {
      const batch = await ensureProductMetadata(
        unique.slice(start, start + MAX_PRODUCT_METADATA_BATCH),
        options,
      );
      for (const [id, product] of batch.entries()) result.set(id, product);
      if (requestSessionStopped(options.requestSession) ||
        options.shouldStop?.()) break;
    }
    return result;
  }

  // <language-account-core>
  function currentDlsiteSection() {
    return (location.pathname.split("/").filter(Boolean)[0] || "maniax")
      .replace(/-touch$/i, "");
  }

  function readCookieValue(name) {
    const escaped = String(name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matched = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
    return matched ? decodeURIComponent(matched[1]) : "";
  }

  function dlsiteBoughtToken() {
    const direct = document.cookie.match(/(?:^|;\s*)uhash(?:jp|en)?=([^;]+)/i);
    return direct ? decodeURIComponent(direct[1]) : "";
  }

  function isDlsiteMemberLoggedIn() {
    const value = Number(readCookieValue("loginchecked") || 0);
    return Boolean(value & 1);
  }

  const LANGUAGE_LABELS = {
    JPN: "日语",
    ENG: "英语",
    CHI_HANS: "简体中文",
    CHI_HANT: "繁体中文",
    CHI: "中文",
    KO_KR: "韩语",
    KOR: "韩语",
    SPA: "西班牙语",
    GER: "德语",
    FRE: "法语",
    IND: "印尼语",
    ITA: "意大利语",
    POR: "葡萄牙语",
    SWE: "瑞典语",
    THA: "泰语",
    VIE: "越南语",
  };

  function normalizedLanguageCode(value, product = null) {
    const explicit = String(value || "").trim().toUpperCase();
    if (explicit) return explicit;
    const options = String(product?.raw?.options || product?.raw?.option || "")
      .toUpperCase().split(/[# ,]+/);
    return ["JPN", "CHI_HANS", "CHI_HANT", "KO_KR", "ENG"]
      .find((code) => options.includes(code)) || "JPN";
  }

  function languageDisplayName(code, fallback = "") {
    return LANGUAGE_LABELS[normalizedLanguageCode(code)] ||
      dealPlainText(fallback) || normalizedLanguageCode(code) || "未知语言";
  }

  function productLanguageIdentity(product, fallbackId = "") {
    const id = String(product?.id || fallbackId || "").toUpperCase();
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    const isChild = Boolean(info?.is_child);
    const isParent = Boolean(info?.is_parent);
    const isOriginal = Boolean(info?.is_original);
    const parentId = String(
      isChild ? info?.parent_workno : isParent ? id : id,
    ).toUpperCase() || id;
    const familyId = String(
      info?.original_workno || (isOriginal ? id : parentId),
    ).toUpperCase() || parentId || id;
    const lang = normalizedLanguageCode(info?.lang, product);
    return { id, parentId, familyId, lang };
  }

  function normalizedWorkTitleKey(value) {
    return dealPlainText(value).normalize("NFKC")
      .replace(/[\s\u3000]+/g, "")
      .replace(/[~〜～]/g, "~")
      .toLowerCase();
  }

  function productOptionLanguageCodes(product) {
    const options = String(product?.raw?.options || product?.raw?.option || "")
      .toUpperCase().split(/[# ,]+/).filter(Boolean);
    return [...new Set(options.filter((value) =>
      Object.prototype.hasOwnProperty.call(LANGUAGE_LABELS, value)))];
  }

  function historicalPurchasedSkuLanguage(product) {
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    const explicit = String(info?.lang || "").trim().toUpperCase();
    if (explicit) return explicit;
    const languages = productOptionLanguageCodes(product);
    // DLsite的历史中文购买SKU可能只留下通用CHI标记，同时罗列
    // 作品支持的全部语言。优先保留“中文”，不猜简体或繁体。
    if (languages.includes("CHI")) return "CHI";
    const translated = languages.filter((value) => value !== "JPN");
    return translated.length === 1 ? translated[0] : "";
  }

  function productLooksLikeHistoricalPurchasedSku(product) {
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    const raw = product?.raw || {};
    const title = normalizedWorkTitleKey(product?.title);
    return Boolean(
      info?.is_original &&
      !info?.original_workno &&
      !info?.parent_workno &&
      !product?.onSale &&
      dealNumber(product?.price) <= 0 &&
      dealNumber(product?.officialPrice) <= 0 &&
      !raw?.regist_date &&
      product?.makerId &&
      title && title !== normalizedWorkTitleKey(product?.id) &&
      historicalPurchasedSkuLanguage(product)
    );
  }

  function matchingMakerWorkIds(doc, product) {
    const targetTitle = normalizedWorkTitleKey(product?.title);
    const excluded = String(product?.id || "").toUpperCase();
    if (!targetTitle) return [];
    const result = [];
    for (const node of doc?.querySelectorAll?.("[data-list_item_product_id]") || []) {
      const id = String(node.getAttribute("data-list_item_product_id") || "").toUpperCase();
      if (!isValidProductCode(id) || id === excluded) continue;
      const titleNode = node.querySelector?.(
        ".work_name a[title], .work_name a, a[href*='/work/'][title]",
      );
      const title = titleNode?.getAttribute?.("title") || titleNode?.textContent || "";
      if (normalizedWorkTitleKey(title) === targetTitle) result.push(id);
    }
    return [...new Set(result)];
  }

  function productNeedsLanguageFamilyLookup(product) {
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    if (!info?.is_original || info?.original_workno || info?.parent_workno) return false;
    return normalizedLanguageCode(info?.lang, product) !== "JPN";
  }

  function cartSkuFromSignals(signals = {}) {
    const valid = (value) => {
      const normalized = String(value || "").toUpperCase();
      return isValidProductCode(normalized) ? normalized : "";
    };
    const parseHref = (href) => {
      if (!href) return { translation: "", product: "" };
      try {
        const url = new URL(String(href), "https://www.dlsite.com");
        const translation = valid(url.searchParams.get("translation"));
        const fromQuery = valid(
          url.searchParams.get("product_id") || url.searchParams.get("workno"),
        );
        const matched = url.pathname.match(/product_id\/([RBV]J\d{6,})/i);
        return {
          translation,
          product: fromQuery || valid(matched?.[1]),
        };
      } catch {
        return { translation: "", product: "" };
      }
    };
    const actionHref = parseHref(signals.actionHref);
    const detailHref = parseHref(signals.detailHref);
    return valid(signals.actionProductId) ||
      valid(signals.actionWorkno) ||
      actionHref.translation ||
      actionHref.product ||
      detailHref.translation ||
      valid(signals.dataProductId) ||
      valid(signals.dataWorkno) ||
      detailHref.product ||
      "";
  }

  function emptyAccountIndex() {
    return {
      loaded: false,
      active: [],
      later: [],
      // 已购接口返回的全部编号（含跨分区、已下架、旧编号），只用于核对与跨分区提示。
      bought: [],
      // 「已购买作品页」实际列出的编号：界面上显示的数量以它为准，
      // 用户要求「读取账号信息只针对已购买页面里有的作品」，所以统计口径跟着页面走。
      pageIds: [],
      pageSection: "",
      pageAt: 0,
      pageTotalText: "",
      pageNote: "",
      pageComplete: false,
      // 页面只列出全量的一部分（月份筛选、翻页没读全、结构没认出来）时为 true：
      // 统计与读取队列都退回接口全量，绝不因为页面小而把「已购买」缩小。
      pagePartial: false,
      entries: {},
      indexed: 0,
      total: 0,
      complete: false,
      failedIds: [],
      updatedAt: 0,
      lastManualAt: 0,
      accountFingerprint: "",
      pausedReason: "",
      indexing: false,
      stage: "",
      phase: "",
      requestVersion: 0,
    };
  }

  let accountIndexMemo = { raw: null, value: null };

  function loadAccountIndex() {
    try {
      const raw = localStorage.getItem(ACCOUNT_INDEX_STORAGE_KEY) || "null";
      if (accountIndexMemo.value && accountIndexMemo.raw === raw) {
        return accountIndexMemo.value;
      }
      const parsed = JSON.parse(raw);
      const value = !parsed || typeof parsed !== "object"
        ? emptyAccountIndex()
        : {
            ...emptyAccountIndex(),
            ...parsed,
            active: Array.isArray(parsed.active) ? parsed.active : [],
            later: Array.isArray(parsed.later) ? parsed.later : [],
            bought: Array.isArray(parsed.bought) ? parsed.bought : [],
            entries: parsed.entries && typeof parsed.entries === "object"
              ? parsed.entries
              : {},
            failedIds: Array.isArray(parsed.failedIds) ? parsed.failedIds : [],
          };
      accountIndexMemo = { raw, value };
      return value;
    } catch {
      return emptyAccountIndex();
    }
  }

  function storageQuotaExceeded(error) {
    return error?.name === "QuotaExceededError" ||
      error?.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      Number(error?.code) === 22 || Number(error?.code) === 1014 ||
      /quota/i.test(String(error?.message || ""));
  }

  function retryAccountIndexWriteAfterMetadataPrune(serializedIndex) {
    const cache = loadDealCache();
    // Expired metadata can be refetched, so drop it first to reclaim space
    // without sacrificing still-valid cached works.
    pruneStaleDealCacheMetadata(cache, { now: Date.now() });
    const metadata = Object.entries(cache.metadata || {})
      .sort((left, right) =>
        dealNumber(left[1]?.fetchedAt, 0) - dealNumber(right[1]?.fetchedAt, 0));
    let removed = 0;
    while (metadata.length) {
      removed += metadata.splice(0, Math.min(20, metadata.length)).length;
      cache.metadata = Object.fromEntries(metadata);
      const serializedCache = JSON.stringify(cache);
      try {
        localStorage.setItem(DEAL_CACHE_STORAGE_KEY, serializedCache);
      } catch (error) {
        // The cache itself is too large to persist even after pruning; keep
        // removing oldest records instead of letting the error bubble up as a
        // misleading "account index" failure.
        if (!storageQuotaExceeded(error)) throw error;
        continue;
      }
      dealCacheMemo = { raw: serializedCache, value: cache };
      try {
        localStorage.setItem(ACCOUNT_INDEX_STORAGE_KEY, serializedIndex);
        console.warn(
          `[${APP_NAME}] pruned ${removed} cached product metadata records to save account index`,
        );
        return true;
      } catch (error) {
        if (!storageQuotaExceeded(error)) throw error;
        // Cache persisted but the account index still did not fit; keep pruning.
      }
    }
    return false;
  }

  function saveAccountIndex(index, { throwOnFailure = false } = {}) {
    const serialized = JSON.stringify(index);
    try {
      localStorage.setItem(ACCOUNT_INDEX_STORAGE_KEY, serialized);
      accountIndexMemo = { raw: serialized, value: index };
    } catch (error) {
      let writeError = error;
      if (storageQuotaExceeded(error)) {
        try {
          if (retryAccountIndexWriteAfterMetadataPrune(serialized)) {
            accountIndexMemo = { raw: serialized, value: index };
            return index;
          }
        } catch (recoveryError) {
          writeError = recoveryError;
        }
      }
      const detail = writeError instanceof Error
        ? writeError.message
        : String(writeError || "未知错误");
      accountIndexRuntimeError = `本地存储空间不足，无法保存账号索引（${detail}）。请清理 dltracker-* 本地数据后重试`;
      console.warn(`[${APP_NAME}] account index write failed:`, writeError);
      if (throwOnFailure) throw new Error(accountIndexRuntimeError);
    }
    return index;
  }

  function loadAccountIndexLock() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(ACCOUNT_INDEX_LOCK_STORAGE_KEY) || "null",
      );
      if (!parsed || typeof parsed !== "object") return null;
      const owner = String(parsed.owner || "");
      const expiresAt = dealNumber(parsed.expiresAt, 0);
      if (!owner || !expiresAt) return null;
      // 老版本记录没有 takenAt/token：takenAt 记 0，等于「比任何新声明都旧」，
      // 因此新版页面接管时总能压过它，不需要迁移存储键。
      return {
        owner,
        expiresAt,
        takenAt: dealNumber(parsed.takenAt, 0),
        token: String(parsed.token || owner),
      };
    } catch {
      return null;
    }
  }

  function accountIndexLockIsActive(lock = loadAccountIndexLock()) {
    return Boolean(lock?.owner && dealNumber(lock.expiresAt, 0) > Date.now());
  }

  function accountIndexForeignReadActive(lock = loadAccountIndexLock()) {
    return accountIndexLockIsActive(lock) && lock.owner !== accountIndexTabId;
  }

  // 接管是单方面的：上一个页面是死是活都不影响本页拿锁。反过来，如果它已经
  // 崩溃/被系统强杀，就永远不会释放锁也不再发 storage 事件，界面上那句
  // 「另一页面正在读取」会一直挂着。所以在租约自然过期的那一刻补一次重绘。
  function watchAccountLockExpiry() {
    if (accountLockExpiryWatchTimer) {
      clearTimeout(accountLockExpiryWatchTimer);
      accountLockExpiryWatchTimer = null;
    }
    const lock = loadAccountIndexLock();
    if (!accountIndexForeignReadActive(lock)) return;
    const delay = Math.max(250, dealNumber(lock.expiresAt, 0) - Date.now() + 150);
    accountLockExpiryWatchTimer = setTimeout(() => {
      accountLockExpiryWatchTimer = null;
      // 对方还活着、只是又续了一次约：接着等它下一次过期，不重绘。
      if (accountIndexForeignReadActive()) {
        watchAccountLockExpiry();
        return;
      }
      // 锁没了：崩溃页留下的「读取中」是假象，改回可读取状态。
      refreshAccountInformationPanels();
    }, delay);
  }

  // takenAt 大者新；同毫秒比 token。两端算法一致，结论唯一。
  function accountLockRecordIsNewer(lock, claim) {
    if (!lock || !claim) return false;
    if (lock.owner === accountIndexTabId && lock.token === claim.token) return false;
    if (lock.takenAt !== claim.takenAt) return lock.takenAt > claim.takenAt;
    return String(lock.token) > String(claim.token);
  }

  // 「我还握着锁」= 存储里没有比我这一轮更新的记录。
  // 别的页面迟到的更旧写入不算被抢，我仍应继续写索引并在下次续约时盖回来。
  function accountIndexLockHeldBy(claim = accountLockClaim) {
    return Boolean(claim) && !accountLockRecordIsNewer(loadAccountIndexLock(), claim);
  }

  function beginAccountLockClaim() {
    const takenAt = Date.now();
    return {
      token: `${accountIndexTabId}-${takenAt.toString(36)}-${
        Math.random().toString(36).slice(2, 8)}`,
      takenAt,
    };
  }

  function writeAccountIndexLock(claim) {
    try {
      localStorage.setItem(ACCOUNT_INDEX_LOCK_STORAGE_KEY, JSON.stringify({
        owner: accountIndexTabId,
        token: claim.token,
        takenAt: claim.takenAt,
        expiresAt: Date.now() + ACCOUNT_INDEX_LOCK_TTL_MS,
      }));
    } catch {
      return false;
    }
    return true;
  }

  // 写后回读：读回是自己的 token 才算成功；读回更新的记录立刻认输；
  // 读回更旧记录（对方迟到的写入）再写一次把它盖回来，最多两次。
  function commitAccountIndexLock(claim) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!writeAccountIndexLock(claim)) return false;
      const after = loadAccountIndexLock();
      if (after?.owner === accountIndexTabId && after.token === claim.token) return true;
      if (accountLockRecordIsNewer(after, claim)) return false;
    }
    return accountIndexLockHeldBy(claim);
  }

  function acquireAccountIndexLock({ takeover = false } = {}) {
    const claim = beginAccountLockClaim();
    const current = loadAccountIndexLock();
    if (accountIndexForeignReadActive(current)) {
      if (!takeover) return null;
      // 接管也要守「新的赢」：别页声明比本次点击还新时让给它。
      if (accountLockRecordIsNewer(current, claim)) return null;
    }
    return commitAccountIndexLock(claim) ? claim : null;
  }

  function renewAccountIndexLock(claim = accountLockClaim) {
    // 本页已经开了新一轮，旧的一轮立刻失效。
    if (!claim || accountLockClaim !== claim) return false;
    // 别的页面有更新的声明 → 认输，绝不把 takenAt 往前顶。
    if (accountLockRecordIsNewer(loadAccountIndexLock(), claim)) return false;
    return commitAccountIndexLock(claim);
  }

  function releaseAccountIndexLock(claim = accountLockClaim) {
    try {
      const current = loadAccountIndexLock();
      if (!current || current.owner !== accountIndexTabId) return;
      if (claim && current.token !== claim.token &&
        accountLockRecordIsNewer(current, claim)) return;
      localStorage.removeItem(ACCOUNT_INDEX_LOCK_STORAGE_KEY);
    } catch { /* noop */ }
  }

  function clearAccountIndex() {
    try { localStorage.removeItem(ACCOUNT_INDEX_STORAGE_KEY); } catch { /* noop */ }
    accountIndexRuntimeFingerprint = "";
    return emptyAccountIndex();
  }

  function accountEntryFromProduct(id, product, family = null, resolved = null) {
    const identity = productLanguageIdentity(product, id);
    const edition = (family?.editions || []).find((item) =>
      [identity.id, identity.parentId].includes(String(item?.parentId || "").toUpperCase()));
    const lang = normalizedLanguageCode(
      resolved?.lang || edition?.lang || identity.lang,
      product,
    );
    return {
      id: String(id || "").toUpperCase(),
      skuId: String(id || "").toUpperCase(),
      parentId: String(resolved?.parentId || identity.parentId).toUpperCase(),
      familyId: String(
        resolved?.familyId || family?.familyId || identity.familyId,
      ).toUpperCase(),
      lang,
      language: languageDisplayName(
        lang,
        resolved?.language || edition?.language,
      ),
      // 已购数量按作品统计要用；存在账号索引里，避免商品元数据缓存过期后算回按编号。
      workKey: boughtWorkTitleKey(product?.title, product?.siteId),
      identitySource: resolved ? "historical-purchase" : "metadata",
    };
  }

  function accountEntriesForFamily(
    familyId,
    index = loadAccountIndex(),
    languageCache = null,
  ) {
    const target = String(familyId || "").toUpperCase();
    const cache = languageCache || loadLanguageFamilyCache();
    return Object.values(index.entries || {}).filter((entry) => {
      const resolved = cache.parents[String(entry?.id || "").toUpperCase()] ||
        cache.parents[String(entry?.parentId || "").toUpperCase()] ||
        entry?.familyId;
      return String(resolved || "").toUpperCase() === target;
    });
  }

  async function fetchSameOriginJson(url, label, options = {}) {
    if (accountIndexSessionStopped) {
      throw new Error("账号索引请求已因风控信号停止");
    }
    const { timeoutMs = SAME_ORIGIN_TIMEOUT_MS, ...init } = options;
    const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : SAME_ORIGIN_TIMEOUT_MS;
    const controller = typeof AbortController === "function"
      ? new AbortController()
      : null;
    const sessionEpoch = accountSessionEpoch;
    const tracked = trackAccountRequest(controller, sessionEpoch);
    let abortTimer = null;
    const deadline = new Promise((_, reject) => {
      abortTimer = setTimeout(() => {
        try { controller?.abort(); } catch { /* noop */ }
        reject(new Error(`请求超时（${Math.round(timeout / 1000)}秒）`));
      }, timeout);
    });
    let response;
    let text;
    try {
      const request = fetch(url, {
        credentials: "include",
        headers: {
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
          ...(init.headers || {}),
        },
        ...(controller ? { signal: controller.signal } : {}),
        ...init,
      });
      request.catch(() => {});
      response = await Promise.race([request, deadline]);
      const body = response.text();
      body.catch(() => {});
      text = await Promise.race([body, deadline]);
    } catch (error) {
      const reason = `${label}请求失败：${error instanceof Error ? error.message : String(error)}`;
      stopRequestSession("account", reason, { epoch: sessionEpoch });
      throw new Error(reason);
    } finally {
      clearTimeout(abortTimer);
      untrackAccountRequest(tracked);
    }
    if (response.status === 403 || response.status === 429) {
      stopRequestSession("account", `${label} HTTP ${response.status}`, {
        epoch: sessionEpoch,
      });
      throw new Error(`${label}返回 HTTP ${response.status}`);
    }
    if (!response.ok) throw new Error(`${label}返回 HTTP ${response.status}`);
    if (/captcha|reCAPTCHA|認証|验证|アクセスが集中/i.test(text) && /^\s*</.test(text)) {
      stopRequestSession("account", `${label}返回验证页`, { epoch: sessionEpoch });
      throw new Error(`${label}返回了验证页`);
    }
    try {
      return JSON.parse(text);
    } catch {
      if (/^\s*</.test(text)) {
        stopRequestSession("account", `${label}返回网页`, { epoch: sessionEpoch });
      }
      throw new Error(`${label}没有返回 JSON`);
    }
  }

  function cartIdsFromMemberStatus(status) {
    const active = [];
    const later = [];
    for (const item of Array.isArray(status?.cart) ? status.cart : []) {
      const id = String(item?.product_id || item?.workno || "").toUpperCase();
      if (!isValidProductCode(id)) continue;
      if (!item?.status || Number(item.status) === 1) active.push(id);
      else later.push(id);
    }
    return { active: [...new Set(active)], later: [...new Set(later)] };
  }

  function boughtIdsFromPayload(payload) {
    const nested = payload?.bought;
    const items = Array.isArray(nested?.boughts)
      ? nested.boughts
      : Array.isArray(payload?.boughts)
        ? payload.boughts
        : Array.isArray(nested)
          ? nested
          : Array.isArray(payload)
            ? payload
            : [];
    return [...new Set(items.map((item) => String(
      item && typeof item === "object"
        ? item.product_id || item.workno || item.id || ""
        : item || "",
    ).toUpperCase()).filter(isValidProductCode))];
  }

  async function refreshAccountIndex({ manual = false } = {}) {
    // 只有「本轮仍握着锁」才复用现有 promise：被接管后旧的一轮必须让位，
    // 否则本页点了「接管读取」只会拿到那个已经作废的 promise。
    if (accountIndexRefreshInFlight && accountIndexLockHeldBy(accountLockClaim)) {
      return accountIndexRefreshInFlight;
    }
    const previous = loadAccountIndex();
    const foreignReading = accountIndexForeignReadActive();
    // 另一个页面刚写过 lastManualAt，冷却会先挡住接管；有外来锁时手动读取跳过冷却。
    // 同页连点仍受 60 秒冷却约束。
    if (manual && !foreignReading &&
      Date.now() - dealNumber(previous.lastManualAt) < ACCOUNT_REFRESH_COOLDOWN_MS) {
      const seconds = Math.max(1, Math.ceil(
        (ACCOUNT_REFRESH_COOLDOWN_MS - (Date.now() - dealNumber(previous.lastManualAt))) / 1000,
      ));
      throw new Error(`请等待 ${seconds} 秒后再读取`);
    }
    const claim = acquireAccountIndexLock({ takeover: manual && foreignReading });
    if (!claim) {
      // 只剩「另一个页面刚发出了更新的声明」这一种真实冲突。
      if (manual) throw new Error("另一个 DLsite 页面正在读取账号索引");
      refreshAccountInformationPanels();
      return loadAccountIndex();
    }
    accountLockClaim = claim;
    // 只重置账号索引自己的会话，不改变优惠券或当页分析的熔断状态。
    beginAccountSession();
    accountIndexRuntimeError = "";
    const manualStartedAt = manual ? Date.now() : dealNumber(previous.lastManualAt);
    const persistAccountIndex = (index) => {
      // 被别的页面接管后绝不覆盖新页面写入的索引。
      if (!accountIndexLockHeldBy(claim)) {
        const error = new Error(ACCOUNT_READ_PREEMPTED_TEXT);
        error.code = "account-preempted";
        throw error;
      }
      return saveAccountIndex(index, { throwOnFailure: true });
    };
    const flow = (async () => {
      persistAccountIndex({
        ...previous,
        lastManualAt: manualStartedAt,
        pausedReason: "",
        indexing: true,
        stage: "读取账号购物车信息",
        phase: "cart",
        requestVersion: ACCOUNT_INDEX_REQUEST_VERSION,
        updatedAt: Date.now(),
      });
      if (!isDlsiteMemberLoggedIn()) return clearAccountIndex();
      const section = currentDlsiteSection();
      if (!renewAccountIndexLock(claim)) return loadAccountIndex();
      const status = await fetchSameOriginJson(
        `/${section}${DLSITE_MEMBER_STATUS_PATH}`,
        "账号购物车信息",
      );
      if (!renewAccountIndexLock(claim)) return loadAccountIndex();
      const token = dlsiteBoughtToken();
      const rawFingerprint = String(
        token || status?.customer_id || status?.login_id || "",
      );
      const fingerprint = rawFingerprint ? `account-${quickHash(rawFingerprint)}` : "";
      if (accountIndexRuntimeFingerprint && fingerprint &&
        accountIndexRuntimeFingerprint !== fingerprint) {
        clearAccountIndex();
      }
      if (previous.accountFingerprint && fingerprint &&
        previous.accountFingerprint !== fingerprint) {
        clearAccountIndex();
      }
      accountIndexRuntimeFingerprint = fingerprint;
      persistAccountIndex({
        ...loadAccountIndex(),
        indexing: true,
        stage: "读取已购清单",
        phase: "bought",
        updatedAt: Date.now(),
      });
      refreshAccountInformationPanels();
      const boughtUrl = new URL(`/${section}${DLSITE_BOUGHT_PRODUCTS_PATH}`, location.origin);
      if (token) boughtUrl.searchParams.set("_", token);
      const boughtPayload = await fetchSameOriginJson(boughtUrl, "已购清单");
      if (!renewAccountIndexLock(claim)) return loadAccountIndex();
      const cartIds = cartIdsFromMemberStatus(status);
      const bought = boughtIdsFromPayload(boughtPayload);
      // 用户要求「读取账号信息只针对已购买页面里有的作品」：同源读一次已购买作品页
      // （含翻页），拿页面实际列出的编号。接口里多出来的那些（跨分区、已下架、
      // 被 302 到主编号的旧编号、赠品）不再进入读取队列，也不再计入「已购买」数量，
      // 只在「已购清单核对」里留档。页面读不到时退回接口全量，绝不把已购清成 0。
      let pageSnapshot = { ids: [], totalText: "", complete: false, pages: 0 };
      let pageNote = "";
      if (!accountIndexSessionStopped) {
        persistAccountIndex({
          ...loadAccountIndex(),
          indexing: true,
          stage: "读取已购买作品页",
          phase: "bought",
          updatedAt: Date.now(),
        });
        refreshAccountInformationPanels();
        // 只有在「裸的已购买作品页」上才复用眼前这份 DOM：DLsite 的月份筛选
        // 走路径段（/mypage/userbuy/=/year/2026/month/10/），不在 location.search 里，
        // 之前只判断查询串，结果把「只看 10 月」的 3 条当成了全量。
        const onPurchasedPage = purchasedPageIsUnfiltered(location.href);
        try {
          pageSnapshot = await fetchBoughtPageSnapshot({
            seedDoc: onPurchasedPage ? document : null,
            startUrl: onPurchasedPage ? location.href : purchasedPageBaseUrl(),
            requestSession: "account",
            onExpandProgress: (clicks, rows) => {
              setAccountReadRuntime({
                detail: `展开购买历史（第 ${clicks} 次，${rows} 条）`,
              });
            },
          });
        } catch (error) {
          pageNote = `已购买作品页读取失败：${
            error instanceof Error ? error.message : String(error)}`;
        }
        if (!renewAccountIndexLock(claim)) return loadAccountIndex();
      }
      let pageIds = [...new Set(pageSnapshot.ids || [])];
      // 兜底口径：页面列出的条数明显少于接口（不足六成且至少差 5 条）时，
      // 这一页只是全量的一部分（月份筛选、翻页没读全、结构变了没认出来）。
      // 这种情况下绝不能拿页面当全量，否则「已购买」会被裁成 3 部。
      const pagePartial = pageIds.length > 0 && bought.length >= 8 &&
        pageIds.length < bought.length * 0.6 &&
        bought.length - pageIds.length >= 5;
      if (!pageIds.length && !pageNote) {
        pageNote = "已购买作品页没有解析到作品编号";
      } else if (pagePartial) {
        pageNote = `已购页只列出 ${pageIds.length} 条` +
          `（接口 ${bought.length} 条），已按接口全量统计`;
      } else if (pageIds.length && pageSnapshot.periodFiltered && bought.length > pageIds.length) {
        // 页面还停在某个月（没找到「全期間」入口）：这份列表只有当月几条，
        // 当全量用会把「已购买」裁成 3 部。退回接口全量并写明原因。
        pageNote = `已购页停在${pageSnapshot.periodLabel || "月份筛选"}` +
          `（${pageIds.length} 条），已改用接口全量 ${bought.length} 条`;
        pageIds = [];
      } else if (pageIds.length && pageSnapshot.expandBlocked) {
        pageNote = "已购页需要展开才能读全，请到已购买作品页上再读一次";
      } else if (pageIds.length && pageSnapshot.complete === false) {
        pageNote = `只读到 ${pageSnapshot.pages} 页，页面未读全`;
      } else if (pageIds.length && pageSnapshot.followedAllPeriod) {
        pageNote = "已切到「全期間」读取";
      }
      const pageSet = new Set(pageIds);
      // 以页面为准：页面上列出的编号都要读（含极少数还没进接口的新购）。
      // 页面明显只是全量的一部分时按接口全量读，页面编号仍并进来。
      const inPage = pageSet.size && !pagePartial
        ? pageIds
        : [...new Set([...bought, ...pageIds])];
      const pageFields = {
        pageIds: pageSet.size ? pageIds : [],
        pagePartial: pagePartial || pageSet.size === 0,
        pageSection: pageSet.size ? section : "",
        pageAt: pageSet.size ? Date.now() : 0,
        pageTotalText: pageSnapshot.totalText || "",
        pageNote,
        pageComplete: pageSet.size > 0 && !pagePartial && pageSnapshot.complete !== false,
      };
      const ids = [...new Set([...cartIds.active, ...cartIds.later, ...inPage])];
      // 差分更新：仍在清单中的作品保留已有语言条目，只补读新出现的编号；
      // 上次失败的编号重新进入待读队列，从清单消失的作品随 entries 一起移除。
      const retained = loadAccountIndex();
      const retryIds = new Set(
        (Array.isArray(retained.failedIds) ? retained.failedIds : [])
          .map((id) => String(id).toUpperCase()),
      );
      const listed = new Set(ids);
      const entries = {};
      // 老版本索引没有 workKey：用还在缓存里的标题补一次，
      // 否则缓存过期后「已购买」会算回按编号。
      const cachedMetadata = loadDealCache().metadata || {};
      for (const [key, entry] of Object.entries(retained.entries || {})) {
        const id = String(entry?.id || key || "").toUpperCase();
        if (!listed.has(id) || retryIds.has(id)) continue;
        if (entry?.workKey) {
          entries[id] = entry;
          continue;
        }
        let workKey = "";
        const raw = cachedMetadata[id]?.raw;
        if (raw) {
          try {
            const product = normalizedMetadataProduct(id, raw);
            workKey = boughtWorkTitleKey(product?.title, product?.siteId);
          } catch {
            workKey = "";
          }
        }
        entries[id] = workKey ? { ...entry, workKey } : entry;
      }
      const pendingIds = ids.filter((id) => !entries[id]);
      const keptCount = Object.keys(entries).length;
      const failedIds = [];
      persistAccountIndex({
        ...emptyAccountIndex(),
        loaded: true,
        active: cartIds.active,
        later: cartIds.later,
        bought: [...new Set(bought)],
        ...pageFields,
        entries,
        indexed: keptCount,
        total: ids.length,
        complete: pendingIds.length === 0,
        failedIds,
        updatedAt: Date.now(),
        lastManualAt: manualStartedAt,
        accountFingerprint: fingerprint,
        pausedReason: "",
        indexing: pendingIds.length > 0,
        stage: pendingIds.length
          ? `准备读取作品信息 ${keptCount}/${ids.length}`
          : "",
        phase: pendingIds.length ? "metadata" : "",
        requestVersion: ACCOUNT_INDEX_REQUEST_VERSION,
      });
      refreshAccountInformationPanels();
      for (let start = 0; start < pendingIds.length; start += ACCOUNT_METADATA_BATCH_SIZE) {
        const batchIds = pendingIds.slice(start, start + ACCOUNT_METADATA_BATCH_SIZE);
        if (!renewAccountIndexLock(claim)) return loadAccountIndex();
        persistAccountIndex({
          ...loadAccountIndex(),
          indexing: true,
          stage: `读取作品信息 ${keptCount + start + 1}-${keptCount + start + batchIds.length}/${ids.length}`,
          phase: "metadata",
          updatedAt: Date.now(),
        });
        refreshAccountInformationPanels();
        const metadata = await ensureProductMetadata(batchIds, {
          requestSession: "account",
        });
        if (!renewAccountIndexLock(claim)) return loadAccountIndex();
        for (const id of batchIds) {
          const product = metadata.get(id);
          if (product) {
            let family = null;
            let resolved = null;
            if (productLooksLikeHistoricalPurchasedSku(product)) {
              persistAccountIndex({
                ...loadAccountIndex(),
                indexing: true,
                stage: `归并历史已购SKU ${id}`,
                updatedAt: Date.now(),
              });
              refreshAccountInformationPanels();
              try {
                resolved = await resolveHistoricalPurchasedSku(id, product);
                family = resolved?.family || null;
              } catch (error) {
                console.warn(`[${APP_NAME}] historical purchased SKU failed for ${id}:`, error);
              }
              if (!resolved) {
                const lang = historicalPurchasedSkuLanguage(product) || "CHI";
                resolved = {
                  familyId: id,
                  parentId: id,
                  lang,
                  language: languageDisplayName(lang),
                  unresolved: true,
                };
                if (!accountIndexSessionStopped) failedIds.push(id);
              }
              if (!renewAccountIndexLock(claim)) return loadAccountIndex();
            } else if (productNeedsLanguageFamilyLookup(product)) {
              persistAccountIndex({
                ...loadAccountIndex(),
                indexing: true,
                stage: `解析语言关系 ${id}`,
                updatedAt: Date.now(),
              });
              refreshAccountInformationPanels();
              try {
                family = await ensureLanguageFamily(id, {
                  requestSession: "account",
                  knownProduct: product,
                });
              } catch (error) {
                console.warn(`[${APP_NAME}] account language family failed for ${id}:`, error);
                failedIds.push(id);
              }
              if (!renewAccountIndexLock(claim)) return loadAccountIndex();
            }
            entries[id] = accountEntryFromProduct(id, product, family, resolved);
            if (accountIndexSessionStopped) break;
          } else if (!accountIndexSessionStopped) {
            persistAccountIndex({
              ...loadAccountIndex(),
              indexing: true,
              stage: `补读作品详情 ${id}`,
              updatedAt: Date.now(),
            });
            refreshAccountInformationPanels();
            try {
              const fallbackProduct = { id };
              const family = await ensureLanguageFamily(id, {
                requestSession: "account",
                knownProduct: fallbackProduct,
              });
              entries[id] = accountEntryFromProduct(id, fallbackProduct, family);
              const related = family.familyId !== id ||
                family.editions.some((edition) => edition.parentId !== id);
              if (!related) failedIds.push(id);
            } catch (error) {
              console.warn(`[${APP_NAME}] account product detail failed for ${id}:`, error);
              entries[id] = accountEntryFromProduct(id, { id });
              failedIds.push(id);
            }
            if (!renewAccountIndexLock(claim)) return loadAccountIndex();
          }
        }
        persistAccountIndex({
          ...emptyAccountIndex(),
          loaded: true,
          active: cartIds.active,
          later: cartIds.later,
          bought: [...new Set(bought)],
          ...pageFields,
          entries,
          indexed: Object.keys(entries).length - failedIds.length,
          total: ids.length,
          complete: false,
          failedIds,
          updatedAt: Date.now(),
          lastManualAt: manualStartedAt,
          accountFingerprint: fingerprint,
          pausedReason: "",
          indexing: true,
          stage: start + ACCOUNT_METADATA_BATCH_SIZE < pendingIds.length
            ? `等待下一批 ${Object.keys(entries).length}/${ids.length}`
            : "整理索引",
          phase: "metadata",
          requestVersion: ACCOUNT_INDEX_REQUEST_VERSION,
        });
        refreshAccountInformationPanels();
        if (accountIndexSessionStopped) {
          const remaining = ids.filter((id) => !entries[id]).length;
          accountIndexRuntimeError = `语言索引已暂停：${accountIndexSessionStopReason || "账号索引请求已停止"}${
            remaining ? `；剩余${remaining}项` : ""
          }`;
          break;
        }
        if (start + ACCOUNT_METADATA_BATCH_SIZE < pendingIds.length) {
          await sleep(ACCOUNT_METADATA_BATCH_PAUSE_MS);
          if (!renewAccountIndexLock(claim)) return loadAccountIndex();
        }
      }
      const next = {
        ...emptyAccountIndex(),
        loaded: true,
        active: cartIds.active,
        later: cartIds.later,
        bought: [...new Set(bought)],
        ...pageFields,
        entries,
        indexed: Object.keys(entries).length - failedIds.length,
        total: ids.length,
        complete: Object.keys(entries).length === ids.length && failedIds.length === 0,
        failedIds,
        updatedAt: Date.now(),
        lastManualAt: manualStartedAt,
        accountFingerprint: fingerprint,
        pausedReason: accountIndexSessionStopped ? accountIndexSessionStopReason : "",
        indexing: false,
        stage: "",
        phase: "",
        requestVersion: ACCOUNT_INDEX_REQUEST_VERSION,
      };
      if (ids.length && next.indexed === 0 && !accountIndexRuntimeError) {
        accountIndexRuntimeError = "语言索引未取得任何作品信息，请稍后重新读取";
      }
      persistAccountIndex(next);
      return next;
    })().catch((error) => {
      // 已被别的页面接管 / 已被本页新一轮取代：静默退出，不写暂停态也不报红。
      if (accountIndexRefreshInFlight !== flow) return loadAccountIndex();
      if (error?.code === "account-preempted") throw error;
      accountIndexRuntimeError = error instanceof Error ? error.message : String(error);
      if (accountIndexLockHeldBy(claim)) {
        const current = loadAccountIndex();
        saveAccountIndex({
          ...current,
          pausedReason: accountIndexSessionStopReason || accountIndexRuntimeError,
          indexing: false,
          stage: "",
          phase: "",
          requestVersion: ACCOUNT_INDEX_REQUEST_VERSION,
          updatedAt: Date.now(),
        });
      }
      throw error;
    }).finally(() => {
      releaseAccountIndexLock(claim);
      if (accountIndexRefreshInFlight === flow) accountIndexRefreshInFlight = null;
      refreshAccountInformationPanels();
    });
    accountIndexRefreshInFlight = flow;
    refreshAccountInformationPanels();
    return flow;
  }

  async function ensureInitialAccountIndex() {
    if (!isDlsiteMemberLoggedIn()) {
      if (loadAccountIndex().loaded) clearAccountIndex();
      return loadAccountIndex();
    }
    const index = loadAccountIndex();
    const token = dlsiteBoughtToken();
    const visibleFingerprint = token
      ? `account-${quickHash(token)}`
      : currentAccountKey();
    if (index.loaded && index.accountFingerprint &&
      visibleFingerprint !== "account-unresolved" &&
      index.accountFingerprint !== visibleFingerprint) {
      return clearAccountIndex();
    }
    // 账号信息只在用户点击「读取账号信息」时读取。页面加载、购买完成、
    // 跨标签页租约释放或旧版本断点都不再自动发起账号请求，这里只返回本地状态。
    return index;
  }

  function scheduleInitialAccountIndex() {
    if (accountIndexBackgroundScheduled) return;
    accountIndexBackgroundScheduled = true;
    setTimeout(() => {
      accountIndexBackgroundScheduled = false;
      void ensureInitialAccountIndex()
        .then(async () => {
          await refreshAllAccountReminders();
          await refreshOpenLanguageDialog();
        })
        .catch((error) => {
          console.warn(`[${APP_NAME}] initial account index failed:`, error);
        });
    }, 0);
  }

  function updateAccountIndexCart(activeIds, laterIds) {
    const index = loadAccountIndex();
    if (!index.loaded) return index;
    // 别的页面正在读时不要用本页 DOM 覆盖购物车分区：那一轮结束会写回权威值。
    if (index.indexing && accountIndexForeignReadActive()) return index;
    const active = [...new Set((activeIds || []).map((id) => String(id).toUpperCase()))];
    const later = [...new Set((laterIds || []).map((id) => String(id).toUpperCase()))];
    const next = saveAccountIndex({ ...index, active, later, updatedAt: Date.now() });
    refreshAccountInformationPanels();
    refreshOpenLanguageDialog();
    return next;
  }

  function setAccountReadRuntime(patch) {
    Object.assign(accountReadRuntime, patch);
    refreshAccountInformationPanels();
  }

  function requestAccountReadStop() {
    accountReadStopRequested = true;
    stopRequestSession("account", "已手动停止");
  }

  // 被别的页面接管：立刻停账号会话 + 中止在飞请求，然后静默收尾（不报红）。
  function preemptAccountRead(message = ACCOUNT_READ_PREEMPTED_TEXT) {
    if (!accountIndexRefreshInFlight && !accountReadFlowInFlight) return;
    const staleEpoch = accountSessionEpoch;
    accountReadStopRequested = true;
    accountIndexSessionStopped = true;
    accountIndexSessionStopReason = message;
    // 硬中断，不等下一个续约点。
    abortAccountRequests(null);
    // 旧一轮的迟到失败全部作废，不能污染新一轮。
    accountSessionEpoch = staleEpoch + 1;
    // 断开句柄：本页可以立刻再点「接管读取」抢回来。
    accountIndexRefreshInFlight = null;
    accountReadFlowInFlight = null;
    setAccountReadRuntime({
      running: false,
      phase: "",
      detail: "",
      recalcFraction: 0,
      error: "",
      summary: message,
    });
    showDealToast(message, false, 6000);
    refreshAccountInformationPanels();
  }

  function createAccountReadStopButton() {
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "dltracker-account-stop";
    stop.textContent = "停止";
    stop.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      stop.disabled = true;
      stop.textContent = "正在停止…";
      requestAccountReadStop();
    });
    return stop;
  }

  function accountReadProgressFraction(index) {
    const phase = String(index?.phase || "") || accountReadRuntime.phase;
    const total = Math.max(0, dealNumber(index?.total, 0));
    const indexed = Math.min(total, Math.max(0, dealNumber(index?.indexed, 0)));
    switch (phase) {
      case "coupons":
        return 0.06;
      case "cart":
        return 0.18;
      case "bought":
        return 0.32;
      case "metadata":
        return total ? Math.min(0.95, 0.35 + 0.6 * (indexed / total)) : 0.6;
      case "recalc":
        return 0.95 + 0.04 * Math.max(0, Math.min(1,
          dealNumber(accountReadRuntime.recalcFraction, 0)));
      default:
        if (index?.indexing || accountReadRuntime.running) {
          return total ? Math.min(0.95, indexed / total || 0.1) : 0.3;
        }
        return index?.loaded ? 1 : 0;
    }
  }

  function accountReadStageText(index) {
    if (accountReadRuntime.phase === "coupons") {
      return accountReadRuntime.detail || "读取优惠券";
    }
    if (accountReadRuntime.phase === "recalc") {
      return accountReadRuntime.detail || "重算优惠金额";
    }
    return dealPlainText(index?.stage) || accountReadRuntime.detail ||
      (index?.indexing ? "另一个页面正在读取账号信息…" : "正在读取账号信息…");
  }

  function createAccountReadProgressBlock(index) {
    const wrap = document.createElement("div");
    wrap.className = "dltracker-account-progress-block";
    const bar = document.createElement("div");
    bar.className = "dltracker-account-progress";
    const fill = document.createElement("i");
    fill.style.width = `${Math.round(accountReadProgressFraction(index) * 100)}%`;
    bar.appendChild(fill);
    const row = document.createElement("div");
    row.className = "dltracker-account-progress-row";
    const stage = document.createElement("span");
    stage.className = "dltracker-account-progress-stage";
    stage.textContent = accountReadStageText(index);
    row.appendChild(stage);
    if (accountReadFlowInFlight || accountIndexRefreshInFlight) {
      row.appendChild(createAccountReadStopButton());
    }
    wrap.append(bar, row);
    return wrap;
  }

  function accountCouponSummaryText() {
    const coupons = loadDealCache().coupons || {};
    if (!coupons.loaded) return "未读取";
    const count = Array.isArray(coupons.raw) ? coupons.raw.length : 0;
    const earliest = dealNumber(coupons.earliestExpiry, 0);
    return `${count} 张${earliest ? `，最早到期 ${accountIndexTimeText(earliest)}` : ""}`;
  }

  function accountReadResultText(index, couponCount) {
    const parts = [];
    if (Number.isFinite(couponCount)) parts.push(`已读取 ${couponCount} 张优惠券`);
    parts.push(`购物车 ${index.active.length} 部`);
    if (index.later.length) {
      parts[parts.length - 1] += `（含稍后再买 ${index.later.length} 部）`;
    }
    parts.push(`已购买 ${boughtCountLabel(
      pageScopedBoughtBreakdown(index, loadLanguageFamilyCache(), loadDealCache()))}`);
    const remaining = Math.max(0, dealNumber(index.total) - dealNumber(index.indexed));
    if (!index.complete && remaining) {
      parts.push(`语言索引 ${index.indexed}/${index.total}，可稍后继续`);
    }
    return parts.join("，");
  }

  function enrichCartSnapshotItem(item, cartMetadata) {
    const metadata = cartMetadata.get(String(item.id).toUpperCase()) || {};
    const metadataCurrencyPair = metadata.cnyPrice > 0 && metadata.price > 0;
    const itemPriceKnown = item.priceKnown !== false && Number.isFinite(item.price) && item.price >= 0;
    const metadataPriceKnown = metadata.priceKnown !== false && Number.isFinite(metadata.price) && metadata.price >= 0;
    return {
      ...metadata,
      ...item,
      id: String(item.id).toUpperCase(),
      price: itemPriceKnown ? item.price : metadataPriceKnown ? metadata.price : 0,
      priceKnown: itemPriceKnown || metadataPriceKnown,
      // 购物车 DOM 缺少原价时会以当前价占位；结构化接口的
      // official_price 才能区分“231/330”这类平台 30OFF。
      officialPrice: metadata.officialPrice || item.officialPrice || item.price || 0,
      title: item.title || metadata.title || item.id,
      // 接口的 currency_price.CNY 与精确 JPY 现价同源，优先级高于
      // 购物车 DOM 中可能同时包含划线原价的“¥”文本。
      cnyPrice: metadataCurrencyPair ? metadata.cnyPrice : item.cnyPrice || 0,
      // 换算价必须与同一次响应中的日元价成对，不能除以已变化的 DOM 现价。
      currencyJpyPrice: metadataCurrencyPair
        ? metadata.price
        : item.currencyJpyPrice || item.price || 0,
    };
  }

  // 用刚读取的优惠券、购物车/已购清单与本地缓存重建优惠上下文，
  // 全程复用作品元数据与活动页缓存，不为重算发起额外请求。
  async function rebuildDealContextFromAccountData() {
    const cache = loadDealCache();
    const coupons = groupDealCoupons(
      Array.isArray(cache.coupons?.raw) ? cache.coupons.raw : [],
    );
    const index = loadAccountIndex();
    const stored = isCartPage(location.href)
      ? saveCartSnapshot(cartSnapshotFromRoot(document))
      : loadCartSnapshot();
    const indexIds = index.loaded
      ? {
          active: index.active.map((id) => String(id).toUpperCase()),
          later: index.later.map((id) => String(id).toUpperCase()),
        }
      : null;
    const storedById = new Map();
    for (const item of [...(stored.active || []), ...(stored.later || [])]) {
      const key = String(item?.id || "").toUpperCase();
      if (key) storedById.set(key, item);
    }
    const metadataIds = [...new Set([
      ...(indexIds ? [...indexIds.active, ...indexIds.later] : []),
      ...storedById.keys(),
    ])];
    const cartMetadata = metadataIds.length
      ? await ensureProductMetadataBatches(metadataIds, {
          shouldStop: () => accountReadStopRequested,
        })
      : new Map();
    const resolveItems = (ids, fallbackItems) => {
      const source = ids ||
        fallbackItems.map((item) => String(item.id).toUpperCase());
      return source
        .map((id) => storedById.get(id) || { id })
        .map((item) => enrichCartSnapshotItem(item, cartMetadata));
    };
    const cartSnapshot = {
      ...stored,
      loaded: Boolean(stored.loaded || indexIds),
      active: resolveItems(indexIds?.active, stored.active || []),
      later: resolveItems(indexIds?.later, stored.later || []),
      updatedAt: Date.now(),
    };
    cartSnapshot.products = cartSnapshot.active;
    // 活动规则一次并发查好：除购物车外，还要覆盖页面上已有 insight 的作品，
    // 否则重算循环会对缓存未命中的 key 再串行补读。
    const ruleProducts = [...cartSnapshot.active];
    const seenRuleKeys = new Set(
      ruleProducts.map((item) => String(item?.bulkbuyKey || "")),
    );
    for (const insight of dealInsightById.values()) {
      const key = String(insight?.product?.bulkbuyKey || "");
      if (key && !seenRuleKeys.has(key)) {
        seenRuleKeys.add(key);
        ruleProducts.push(insight.product);
      }
    }
    const bulkRuleAttempts = new Set();
    const bulkRules = await bulkRuleMapForProducts(ruleProducts, {
      attemptedKeys: bulkRuleAttempts,
      shouldStop: () => accountReadStopRequested,
      onProgress: (done, total) => setAccountReadRuntime({
        detail: `读取活动规则 ${done}/${total}`,
        recalcFraction: total ? 0.4 * (done / total) : 0,
      }),
    });
    latestDealContext = {
      coupons,
      cartSnapshot,
      bulkRules,
      bulkRuleAttempts,
      partial: !cartSnapshot.loaded,
      partialReasons: cartSnapshot.loaded ? [] : ["cart"],
    };
    return latestDealContext;
  }

  // 作废按旧券/旧购物车算出的 insight，用新上下文重建当前页全部条目。
  // 循环内只算不渲染（deferRender），统一由 rerenderAccountDealLayouts 收尾。
  async function recalculateVisibleDealInsights() {
    const coupons = latestDealContext.coupons || [];
    const snapshot = latestDealContext.cartSnapshot || {};
    const cartProducts = snapshot.loaded ? (snapshot.active || []) : [];
    const bulkRules = latestDealContext.bulkRules instanceof Map
      ? latestDealContext.bulkRules
      : new Map();
    const attemptedKeys = latestDealContext.bulkRuleAttempts instanceof Set
      ? latestDealContext.bulkRuleAttempts
      : null;
    const entries = [...dealInsightById.entries()];
    const total = entries.length;
    let done = 0;
    for (const [id, previous] of entries) {
      if (accountReadStopRequested) break;
      done += 1;
      const product = previous?.product;
      if (!product?.id) continue;
      const usableCoupons = previous.partial
        ? coupons.filter((coupon) =>
            ["payment", "id_all"].includes(coupon.conditionType) &&
            (!coupon.maxPrice || product.price > 0))
        : coupons;
      const buildOptions = { deferRender: true };
      const key = String(product.bulkbuyKey || "");
      // 已尝试过的 key 显式传入结果（含 null），避免每条 insight 再进 ensureBulkRule。
      if (key && attemptedKeys?.has(key)) {
        buildOptions.bulkRule = bulkRules.get(key) || null;
      }
      try {
        await buildInsight(
          product,
          usableCoupons,
          cartProducts,
          Array.isArray(previous.partialReasons) ? previous.partialReasons : [],
          buildOptions,
        );
      } catch (error) {
        console.warn(`[${APP_NAME}] insight recalc failed for ${id}:`, error);
      }
      if (done % 15 === 0 || done === total) {
        setAccountReadRuntime({
          detail: `重建优惠分析 ${done}/${total}`,
          recalcFraction: 0.4 + 0.4 * (done / Math.max(1, total)),
        });
        await sleep(0);
      }
    }
  }

  function rerenderAccountDealLayouts() {
    if (isCartPage(location.href)) {
      for (const item of getCartItems()) {
        const host = item.querySelector?.(".dltracker-cart-host");
        const id = extractRjCodeFromCartItem(item);
        const insight = id
          ? dealInsightById.get(String(id).toUpperCase())
          : null;
        if (host && insight) {
          renderCartDealLayout(
            host,
            browseRecordById.get(String(id).toUpperCase()) || { rjCode: id },
            insight,
          );
        }
      }
    }
    for (const { node, id, cartItem } of collectBrowseCards()) {
      if (cartItem) continue;
      const host = node.querySelector?.(".dltracker-browse-analysis-host");
      const insight = dealInsightById.get(String(id).toUpperCase());
      if (host && insight) {
        renderBrowseCardAnalysis(
          host,
          browseRecordById.get(String(id).toUpperCase()) || { rjCode: id },
          insight,
        );
      }
    }
    if (isProductPage(location.href)) {
      const matched = location.pathname.match(/product_id\/([RBV]J\d{6,})/i);
      const id = matched ? matched[1].toUpperCase() : "";
      const insight = id ? dealInsightById.get(id) : null;
      const host = findProductRenderHost();
      if (host && insight) renderDetailInsight(host, insight);
    }
  }

  async function recalculateAccountDealInsights() {
    const recalcStep = (detail, recalcFraction) =>
      setAccountReadRuntime({ detail, recalcFraction });
    recalcStep("重建优惠上下文", 0);
    await rebuildDealContextFromAccountData();
    if (!accountReadStopRequested) await recalculateVisibleDealInsights();
    // 无论是否被停止，已完成的计算都统一渲染一遍，让用户看到已算出的结果。
    recalcStep("渲染优惠布局", 0.8);
    rerenderAccountDealLayouts();
    if (accountReadStopRequested) return;
    if (isCartPage(location.href)) await sortBuyLaterItems();
    else await applyBrowseSortAndFilter();
    refreshOpenReachDialog();
    await refreshOpenLanguageDialog();
    if (accountReadStopRequested) return;
    recalcStep("刷新账号提醒", 0.9);
    await refreshAllAccountReminders();
    const filterCards = browseOfferFilterCardsForPage();
    if (filterCards.length ||
      document.querySelector(".dltracker-browse-controls")) {
      syncBrowseOfferFilterButtons(filterCards);
    }
    if (document.querySelector(".dltracker-offer-filter-overlay")) {
      openBrowseOfferFilterDialog();
    }
    recalcStep("", 1);
  }

  async function runAccountReadFlow({ manual = true } = {}) {
    if (accountReadFlowInFlight) return accountReadFlowInFlight;
    accountReadFabDismissed = false;
    accountReadStopRequested = false;
    setAccountReadRuntime({
      running: true,
      phase: "coupons",
      detail: "读取优惠券",
      summary: "",
      error: "",
    });
    const flow = (async () => {
      let index = loadAccountIndex();
      let couponCount = null;
      let failure = null;
      // 优惠券沿用 ensureDealCoupons 的缓存策略：缓存有效时不再请求接口。
      try {
        const raw = await ensureDealCoupons(false);
        couponCount = Array.isArray(raw) ? raw.length : null;
        setAccountReadRuntime({
          detail: Number.isFinite(couponCount)
            ? `优惠券 ${couponCount} 张`
            : "读取优惠券",
        });
      } catch (error) {
        console.warn(`[${APP_NAME}] account read coupon stage failed:`, error);
        setAccountReadRuntime({ detail: "优惠券读取失败，沿用本地缓存" });
      }
      if (!accountReadStopRequested) {
        setAccountReadRuntime({ phase: "account", detail: "" });
        try {
          index = await refreshAccountIndex({ manual });
        } catch (error) {
          failure = error;
        }
      }
      // 已被别的页面接管：不重算、不覆盖接管提示，直接静默收尾。
      if (accountReadFlowInFlight !== flow) return loadAccountIndex();
      // 无论读取完成还是被中断，已取到的优惠券与清单都立即生效并参与重算。
      setAccountReadRuntime({
        phase: "recalc",
        detail: "重算优惠金额",
        recalcFraction: 0,
      });
      try {
        await recalculateAccountDealInsights();
      } catch (error) {
        console.warn(`[${APP_NAME}] post-read recalc failed:`, error);
      }
      // 重算期间也可能被接管：不要再把接管提示覆盖成「读取完成」。
      if (accountReadFlowInFlight !== flow) return loadAccountIndex();
      if (failure) {
        if (failure?.code === "account-preempted") {
          setAccountReadRuntime({
            running: false,
            phase: "",
            detail: "",
            recalcFraction: 0,
            error: "",
            summary: ACCOUNT_READ_PREEMPTED_TEXT,
          });
          return loadAccountIndex();
        }
        setAccountReadRuntime({
          running: false,
          phase: "",
          detail: "",
          recalcFraction: 0,
          error: failure instanceof Error ? failure.message : String(failure),
        });
        throw failure;
      }
      const paused = dealPlainText(index.pausedReason) ||
        (accountReadStopRequested ? "已手动停止" : "");
      const summary = `${paused ? "已停止：" : ""}${accountReadResultText(index, couponCount)}`;
      setAccountReadRuntime({
        running: false,
        phase: "",
        detail: "",
        recalcFraction: 0,
        summary,
      });
      showDealToast(summary, false, 7000);
      return index;
    })().finally(() => {
      if (accountReadFlowInFlight === flow) {
        accountReadFlowInFlight = null;
        accountReadStopRequested = false;
      }
      refreshAccountInformationPanels();
    });
    accountReadFlowInFlight = flow;
    return flow;
  }

  function ensureAccountReadFab() {
    if (!isCartPage(location.href)) {
      document.querySelector(".dltracker-account-fab")?.remove();
      return;
    }
    if (document.querySelector(".dltracker-account-fab")) return;
    const fab = document.createElement("div");
    fab.className = "dltracker-account-fab";
    (document.body || document.documentElement).appendChild(fab);
    renderAccountReadFab(fab);
  }

  function renderAccountReadFab(fab) {
    if (!fab) return;
    const index = loadAccountIndex();
    const loggedIn = isDlsiteMemberLoggedIn();
    const localReading = Boolean(
      accountReadFlowInFlight || accountIndexRefreshInFlight,
    );
    const foreignReading = !localReading && accountIndexForeignReadActive();
    const reading = localReading || foreignReading;
    const cooldown = !reading &&
      Date.now() - dealNumber(index.lastManualAt) < ACCOUNT_REFRESH_COOLDOWN_MS;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dltracker-account-fab-button";
    button.textContent = "读取账号信息";
    if (!loggedIn) {
      button.disabled = true;
      button.title = "未登录 DLsite，无法读取账号信息";
    } else if (localReading) {
      const progress = index.total ? ` ${index.indexed}/${index.total}` : "";
      button.textContent = `读取中${progress}…`;
      button.disabled = true;
    } else if (foreignReading) {
      // 一键接管：另一个页面正在读时保持可点，点一下由本页抢占。
      button.textContent = "接管读取";
      button.title = "另一页面正在读取账号信息，点击后由本页接管";
    } else if (cooldown) {
      const remaining = Math.max(1, Math.ceil(
        (ACCOUNT_REFRESH_COOLDOWN_MS - dealNumber(index.lastManualAt)) / 1000,
      ));
      button.textContent = `读取账号信息（${remaining}秒）`;
      button.disabled = true;
      button.title = "请勿频繁读取";
      setTimeout(() => {
        if (fab.isConnected) renderAccountReadFab(fab);
      }, Math.max(100, remaining * 1000 + 50));
    } else {
      button.title = "读取优惠券、购物车和已购清单，并重算当前页优惠金额";
    }
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      button.disabled = true;
      try {
        await runAccountReadFlow({ manual: true });
      } catch (error) {
        showDealToast(
          error instanceof Error ? error.message : String(error),
          true,
          6000,
        );
      } finally {
        if (fab.isConnected) renderAccountReadFab(fab);
      }
    });
    const children = [];
    const hasResult = Boolean(
      accountReadRuntime.summary || accountReadRuntime.error,
    );
    if ((reading || hasResult) && !accountReadFabDismissed) {
      const panel = document.createElement("div");
      panel.className = "dltracker-account-fab-panel";
      if (reading) {
        panel.appendChild(createAccountReadProgressBlock(index));
      } else {
        const result = document.createElement("div");
        result.className = `dltracker-account-fab-result${
          accountReadRuntime.error ? " is-error" : ""
        }`;
        result.textContent = accountReadRuntime.summary ||
          `读取失败：${accountReadRuntime.error}`;
        panel.appendChild(result);
        const close = document.createElement("button");
        close.type = "button";
        close.className = "dltracker-account-fab-close";
        close.textContent = "×";
        close.setAttribute("aria-label", "关闭读取结果");
        close.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          accountReadFabDismissed = true;
          if (fab.isConnected) renderAccountReadFab(fab);
        });
        panel.appendChild(close);
      }
      children.push(panel);
    }
    children.push(button);
    fab.replaceChildren(...children);
  }

  function refreshAccountReadFabs() {
    document.querySelectorAll(".dltracker-account-fab")
      .forEach(renderAccountReadFab);
  }

  function emptyLanguageFamilyCache() {
    return { families: {}, parents: {} };
  }

  function loadLanguageFamilyCache() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(LANGUAGE_FAMILY_CACHE_STORAGE_KEY) || "null",
      );
      if (!parsed || typeof parsed !== "object") return emptyLanguageFamilyCache();
      return {
        families: parsed.families && typeof parsed.families === "object"
          ? parsed.families
          : {},
        parents: parsed.parents && typeof parsed.parents === "object"
          ? parsed.parents
          : {},
      };
    } catch {
      return emptyLanguageFamilyCache();
    }
  }

  function saveLanguageFamilyCache(cache) {
    try {
      localStorage.setItem(LANGUAGE_FAMILY_CACHE_STORAGE_KEY, JSON.stringify(cache));
    } catch (error) {
      console.warn(`[${APP_NAME}] language cache write failed:`, error);
    }
  }

  function languageCodeFromEditionLabel(value) {
    const label = dealPlainText(value).replace(/\s+/g, "").toLowerCase();
    const aliases = {
      "日本語": "JPN", "日语": "JPN", "日本语": "JPN", "japanese": "JPN",
      "簡体中文": "CHI_HANS", "简体中文": "CHI_HANS", "简中": "CHI_HANS",
      "繁体中文": "CHI_HANT", "繁體中文": "CHI_HANT", "繁中": "CHI_HANT",
      "english": "ENG", "英語": "ENG", "英语": "ENG",
      "韓国語": "KO_KR", "한국어": "KO_KR", "韩语": "KO_KR", "korean": "KO_KR",
    };
    return aliases[label] || Object.keys(LANGUAGE_LABELS)
      .find((code) => LANGUAGE_LABELS[code].toLowerCase() === label) || "";
  }

  function languageEditionsFromDocument(doc) {
    const selector = doc?.querySelector?.(
      '[data-vue-component="language-edition-selector"][data-language-editions]',
    );
    let raw = [];
    try { raw = JSON.parse(selector?.getAttribute("data-language-editions") || "[]"); } catch { /* noop */ }
    const editions = (Array.isArray(raw) ? raw : []).map((edition, order) => ({
      parentId: String(edition?.workno || "").toUpperCase(),
      lang: String(edition?.lang || languageCodeFromEditionLabel(edition?.display_label)).toUpperCase(),
      language: edition?.lang
        ? languageDisplayName(edition.lang, edition?.display_label)
        : dealPlainText(edition?.display_label) || "未知语言",
      displayLabel: dealPlainText(edition?.display_label),
      displayOrder: dealNumber(edition?.display_order, order),
      price: dealNumber(edition?.price, NaN),
      officialPrice: dealNumber(edition?.official_price, NaN),
    })).filter((edition) => isValidProductCode(edition.parentId));
    // 新详情页直接输出语言链接；只读作品语言区域，不能把站点界面语言当作品版本。
    for (const node of doc?.querySelectorAll?.("a.c-workEdition__item--language[href]") || []) {
      let url;
      try { url = new URL(node.getAttribute("href"), "https://www.dlsite.com"); } catch { continue; }
      if (url.hostname !== "www.dlsite.com") continue;
      const parentId = String(url.pathname.match(/\/product_id\/([RBV]J\d{6,})\.html/i)?.[1] || "").toUpperCase();
      if (!isValidProductCode(parentId) || editions.some((edition) => edition.parentId === parentId)) continue;
      const label = dealPlainText(node.querySelector?.(".c-workEdition__itemLabel")?.textContent);
      const lang = languageCodeFromEditionLabel(label);
      editions.push({
        parentId,
        lang,
        language: lang ? languageDisplayName(lang, label) : label || "未知语言",
        displayLabel: label,
        displayOrder: editions.length,
        price: NaN,
        officialPrice: NaN,
      });
    }
    return editions;
  }

  function languageFamilyIdFromEditions(identity, editions) {
    return String(
      (editions || []).find((entry) => entry?.lang === "JPN")
        ?.parentId || identity?.familyId || identity?.parentId || identity?.id || "",
    ).toUpperCase();
  }

  async function ensureLanguageFamily(
    productId,
    { requestSession = "deal", knownProduct = null, forceRefresh = false } = {},
  ) {
    const id = String(productId || "").toUpperCase();
    const metadata = knownProduct
      ? new Map([[id, knownProduct]])
      : await ensureProductMetadataBatches([id], { requestSession });
    const product = metadata.get(id) || { id };
    const identity = productLanguageIdentity(product, id);
    const cache = loadLanguageFamilyCache();
    const cachedFamilyId = cache.parents[identity.parentId] || identity.familyId;
    const cached = cache.families[cachedFamilyId];
    if (!forceRefresh && cached?.status === "complete" &&
      Date.now() - dealNumber(cached.fetchedAt) < LANGUAGE_FAMILY_TTL_MS) {
      const resolvedFamilyId = languageFamilyIdFromEditions(identity, cached.editions);
      if (resolvedFamilyId === cachedFamilyId) return cached;
      const migrated = { ...cached, familyId: resolvedFamilyId };
      cache.families[resolvedFamilyId] = migrated;
      delete cache.families[cachedFamilyId];
      (cached.editions || []).forEach((edition) => {
        cache.parents[edition.parentId] = resolvedFamilyId;
      });
      cache.parents[id] = resolvedFamilyId;
      cache.parents[identity.parentId] = resolvedFamilyId;
      saveLanguageFamilyCache(cache);
      return migrated;
    }
    let editions = [];
    const currentId = extractRjCodeFromUrl(location.href);
    if (!forceRefresh && isProductPage(location.href) && [id, identity.parentId].includes(currentId)) {
      editions = languageEditionsFromDocument(document, identity.parentId);
    }
    if (!editions.length) {
      const section = /^[a-z][a-z0-9-]*$/i.test(product.siteId || "")
        ? product.siteId.replace(/-touch$/i, "") : currentDlsiteSection();
      const url = new URL(
        `/${section}/work/=/product_id/${identity.parentId}.html`,
        location.origin,
      );
      const html = await fetchSameOriginText(url, "语言版本详情", {
        anonymous: true,
        requestSession,
      });
      if (!/^\s*</.test(html)) throw new Error("语言版本详情没有返回网页");
      const doc = new DOMParser().parseFromString(html, "text/html");
      editions = languageEditionsFromDocument(doc, identity.parentId);
    }
    if (!editions.length) {
      throw new Error("未能识别作品的语言版本，请稍后重新读取；这不代表没有其他语言");
    }
    const editionMetadata = await ensureProductMetadataBatches(
      editions.map((edition) => edition.parentId), { requestSession },
    );
    let incomplete = false;
    const expectedFamilyId = languageFamilyIdFromEditions(identity, editions);
    editions = editions.map((edition) => {
      const entry = editionMetadata.get(edition.parentId);
      if (!entry) {
        incomplete = true;
        return { ...edition, metadataVerified: false };
      }
      const info = entry.translationInfo || {};
      const originalId = String(info.original_workno || "").toUpperCase();
      if (originalId && originalId !== expectedFamilyId) {
        throw new Error("语言版本与作品接口的原作编号不一致，请重新读取");
      }
      const lang = String(info.lang || edition.lang || "").toUpperCase();
      return {
        ...edition,
        lang,
        language: lang ? languageDisplayName(lang, edition.displayLabel) : edition.language,
        metadataVerified: true,
      };
    });
    const familyId = languageFamilyIdFromEditions(identity, editions);
    const family = {
      familyId, fetchedAt: Date.now(), editions,
      status: incomplete ? "partial" : "complete",
      warning: incomplete ? "部分版本的作品信息未取得，可重新读取" : "",
    };
    // 请求期间另一个页面可能已补全其他家族，保存前合并最新缓存。
    const latestCache = loadLanguageFamilyCache();
    latestCache.families[familyId] = family;
    latestCache.parents[id] = familyId;
    latestCache.parents[identity.parentId] = familyId;
    editions.forEach((edition) => { latestCache.parents[edition.parentId] = familyId; });
    saveLanguageFamilyCache(latestCache);
    return family;
  }

  async function resolveHistoricalPurchasedSku(id, product) {
    if (!productLooksLikeHistoricalPurchasedSku(product)) return null;
    const site = /^[a-z][a-z0-9-]*$/i.test(product?.siteId || "")
      ? product.siteId
      : currentDlsiteSection();
    const makerId = String(product?.makerId || "");
    const url = new URL(
      `/${site}/circle/profile/=/maker_id/${encodeURIComponent(makerId)}.html`,
      location.origin,
    );
    const html = await fetchSameOriginText(url, "历史已购作品归并", {
      anonymous: true,
      requestSession: "account",
    });
    if (!/^\s*</.test(html)) throw new Error("同社团作品列表没有返回网页");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const candidateIds = matchingMakerWorkIds(doc, product);
    if (!candidateIds.length) return null;
    const metadata = await ensureProductMetadataBatches(candidateIds, {
      requestSession: "account",
    });
    const titleKey = normalizedWorkTitleKey(product.title);
    const candidates = candidateIds.map((candidateId) => metadata.get(candidateId))
      .filter((candidate) =>
        candidate &&
        normalizedWorkTitleKey(candidate.title) === titleKey &&
        String(candidate.makerId || "") === makerId &&
        (candidate.onSale || dealNumber(candidate.officialPrice) > 0));
    if (candidates.length !== 1) return null;
    const sourceProduct = candidates[0];
    const family = await ensureLanguageFamily(sourceProduct.id, {
      requestSession: "account",
      knownProduct: sourceProduct,
    });
    const lang = historicalPurchasedSkuLanguage(product);
    const exactEdition = family.editions.find((edition) =>
      normalizedLanguageCode(edition.lang) === lang);
    const cache = loadLanguageFamilyCache();
    cache.parents[String(id || "").toUpperCase()] = family.familyId;
    saveLanguageFamilyCache(cache);
    return {
      family,
      familyId: family.familyId,
      parentId: exactEdition?.parentId || family.familyId,
      lang,
      language: languageDisplayName(lang),
      sourceId: sourceProduct.id,
    };
  }
  // </language-account-core>

  function loadCartSnapshot() {
    const empty = { loaded: false, active: [], later: [], products: [], updatedAt: 0 };
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_SNAPSHOT_STORAGE_KEY) || "null");
      if (!parsed || !parsed.loaded) return empty;
      const active = Array.isArray(parsed.active)
        ? parsed.active
        : Array.isArray(parsed.products) ? parsed.products : [];
      const later = Array.isArray(parsed.later) ? parsed.later : [];
      return { ...parsed, active, later, products: active };
    } catch {
      return empty;
    }
  }

  function saveCartSnapshot(value) {
    const active = Array.isArray(value)
      ? value
      : Array.isArray(value?.active) ? value.active : [];
    const later = Array.isArray(value?.later) ? value.later : [];
    const snapshot = {
      loaded: true,
      active,
      later,
      products: active,
      updatedAt: Date.now(),
    };
    try {
      localStorage.setItem(CART_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    } catch (error) {
      console.warn(`[${APP_NAME}] cart snapshot write failed:`, error);
    }
    return snapshot;
  }

  function nativePriceText(node, { priceKind = "all" } = {}) {
    if (!node) return "";
    const clean = node.cloneNode(true);
    const sourceNodes = priceKind === "all" ? [] : [node, ...(node.querySelectorAll?.("*") || [])];
    const copiedNodes = priceKind === "all" ? [] : [clean, ...(clean.querySelectorAll?.("*") || [])];
    const injectedSelector = [
      `.${UI_CLASSNAME}`,
      `.${DEAL_INSIGHT_CLASSNAME}`,
      ".dltracker-jpy-price",
      "[class^='dltracker-']",
      "[class*=' dltracker-']",
      "[class^='dlcr-']",
      "[class*=' dlcr-']",
    ].join(",");
    // 标签紧邻原生价格时，重复读取仍只接受站点自己的价格文本。
    if (clean.matches?.(injectedSelector)) return "";
    for (const injected of clean.querySelectorAll(injectedSelector)) injected.remove();
    if (priceKind !== "all") {
      const originalPrices = sourceNodes.flatMap((source, index) => {
        const copy = copiedNodes[index];
        if (!copy || (copy !== clean && clean.contains?.(copy) === false)) return [];
        const classes = String(source.className || "");
        const semanticOriginal = /^(?:DEL|S|STRIKE)$/i.test(source.tagName || "") ||
          /(?:^|\s)(?:strike|strikethrough|(?:\w+[_-])?(?:original|regular|old|before)[_-]price|(?:\w+[_-])?price[_-](?:original|regular|old|before))(?:\s|$)/i.test(classes);
        const inlineStrike = /text-decoration(?:-line)?\s*:[^;]*line-through/i.test(source.getAttribute?.("style") || "");
        let styledStrike = false;
        if (!semanticOriginal && !inlineStrike && source.isConnected && typeof getComputedStyle === "function") {
          styledStrike = /line-through/.test(getComputedStyle(source).textDecorationLine || "");
        }
        return semanticOriginal || inlineStrike || styledStrike ? [copy] : [];
      });
      if (priceKind === "regular") return originalPrices.map((price) => price.textContent || "").join(" ");
      if (originalPrices.includes(clean)) return "";
      for (const original of originalPrices) original.remove();
      // 结构明确的折后价优先，其余文本仅在剔除原价后作为兼容回退。
      const currentSelector = ".work_price.discount, .work_price.current, .sale_price, .discount_price, .current_price, .price--current, .price--discount, .app-price";
      const currentNodes = clean.matches?.(currentSelector) ? [clean] : [...clean.querySelectorAll(currentSelector)];
      const current = currentNodes.find((price) => /\d\s*(?:円|JPY)/i.test(price.textContent || ""));
      if (current) return current.textContent || "";
    }
    return clean.textContent || "";
  }

  function cartCurrentPriceFromNode(node) {
    const firstHost = firstElementBySelectors([
      ".n_work_price_wrap",
      ".work_price_wrap",
      ".work_price",
      "[class*='price']",
    ], node);
    const priceHosts = new Set([firstHost, ...(node.querySelectorAll?.(".n_work_price_wrap, .work_price_wrap, .work_price") || [])]);
    for (const priceHost of priceHosts) {
      const textPrice = lastYenPriceFromText(nativePriceText(priceHost, { priceKind: "current" }));
      if (Number.isFinite(textPrice) && textPrice >= 0) return textPrice;
    }
    for (const name of [
      "data-sale-price",
      "data-price",
      "data-bulkbuy_price",
      "data-bulk-price",
    ]) {
      const raw = node.getAttribute(name) ||
        node.querySelector(`[${name}]`)?.getAttribute(name);
      if (raw === null || raw === undefined || String(raw).trim() === "") continue;
      const parsed = dealNumber(raw, NaN);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return null;
  }

  function cartRegularPriceFromNode(node) {
    const firstHost = firstElementBySelectors([".n_work_price_wrap", ".work_price_wrap", ".work_price", "[class*='price']"], node);
    const priceHosts = new Set([firstHost, ...(node.querySelectorAll?.(".n_work_price_wrap, .work_price_wrap, .work_price") || [])]);
    for (const host of priceHosts) {
      const regular = lastYenPriceFromText(nativePriceText(host, { priceKind: "regular" }));
      if (Number.isFinite(regular) && regular >= 0) return regular;
    }
    // 原生价格可单独重绘，旧 data 属性只作后备，不覆盖新显示的划线原价。
    for (const name of ["data-official_price", "data-official-price", "data-bulkbuy_origin_price", "data-origin-price", "data-original-price", "data-regular-price"]) {
      const raw = node.getAttribute(name) || node.querySelector(`[${name}]`)?.getAttribute(name);
      if (raw === null || raw === undefined || String(raw).trim() === "") continue;
      const parsed = dealNumber(raw, NaN);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    // 单一现价不足以断定没有折扣；交给官方元数据补足原价。
    return null;
  }

  function isHiddenOrRemovedCartItem(item) {
    const owner = item?.closest?.("li.cart_list_item, li.n_work_list_item") || item;
    if (!owner) return true;
    if (owner.classList?.contains("_removed")) return true;
    if (String(owner.getAttribute?.("aria-hidden") || "").toLowerCase() === "true") {
      return true;
    }
    if (/display\s*:\s*none/i.test(owner.getAttribute?.("style") || "")) return true;
    // 助手筛选只改变显示，不表示商品已移出购物车；原站隐藏副本仍须排除。
    const trackerFiltered = owner.classList?.contains("dltracker-browse-filtered-out") ||
      owner.classList?.contains("dltracker-buy-later-filtered-out");
    return Boolean(owner.hidden && !trackerFiltered);
  }

  function cartProductsFromRoot(root, area = "active") {
    const nodes = root.querySelectorAll([
      "li.cart_list_item._cart_items",
      "li.cart_list_item[id^='buy_now_']",
      "li.cart_list_item[id^='buy_later_']",
      "li.n_work_list_item._cart_item",
      "li.n_work_list_item[id^='buy_now_']",
      "li.n_work_list_item[id^='buy_later_']",
      "li[data-workno]",
    ].join(","));
    const products = [];
    const seen = new Set();
    for (const node of nodes) {
      if (isHiddenOrRemovedCartItem(node)) continue;
      if (cartProductArea(node) !== area) continue;
      const id = extractRjCodeFromCartItem(node);
      if (!id) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const priceText = nativePriceText(node.querySelector(".work_price, .n_work_price_wrap, [class*='price']"), { priceKind: "current" });
      const cnyPrice = lastCnyPriceFromText(priceText);
      const price = cartCurrentPriceFromNode(node);
      products.push({
        id,
        title: dealPlainText(
          node.querySelector(".work_name a, .n_work_name a, a[href*='product_id/']")?.textContent,
        ) || id,
        price: Number.isFinite(price) ? price : 0,
        priceKnown: Number.isFinite(price),
        officialPrice: cartRegularPriceFromNode(node) ?? price,
        cnyPrice: Number.isFinite(cnyPrice) ? cnyPrice : 0,
        bulkbuyKey: node.getAttribute("data-bulkbuy_key") || "",
      });
    }
    return products;
  }

  function cartSnapshotFromRoot(root) {
    return {
      active: cartProductsFromRoot(root, "active"),
      later: cartProductsFromRoot(root, "later"),
    };
  }

  function cartDiagnosticElementSummary(node) {
    if (!node) return null;
    const attributes = {};
    for (const name of [
      "data-workno",
      "data-product-id",
      "data-cart-area",
      "data-area",
      "data-bulkbuy_key",
      "data-bulkbuy-key",
      "data-price",
      "data-sale-price",
    ]) {
      const value = node.getAttribute?.(name);
      if (value !== null && value !== undefined && value !== "") {
        attributes[name] = String(value).slice(0, 160);
      }
    }
    const rawId = String(node.id || "");
    return {
      tag: String(node.tagName || "").toLowerCase(),
      id: rawId && /cart|buy|later|now|hold|main|work|product|[RBV]J\d{6,}/i.test(rawId)
        ? rawId.slice(0, 160)
        : rawId ? "[omitted]" : "",
      classes: typeof node.className === "string"
        ? node.className.split(/\s+/).filter(Boolean).slice(0, 24)
        : [],
      attributes,
    };
  }

  function cartDiagnosticProduct(product) {
    return {
      id: String(product?.id || "").toUpperCase(),
      price: Math.max(0, dealNumber(product?.price)),
      officialPrice: Math.max(0, dealNumber(product?.officialPrice)),
      bulkbuyKey: String(product?.bulkbuyKey || "").slice(0, 160),
    };
  }

  function cartDiagnosticCandidateItems() {
    const owners = [];
    const seen = new Set();
    for (const item of getCartItems()) {
      const owner = getCartOwnerItem(item);
      if (!owner || seen.has(owner)) continue;
      seen.add(owner);
      owners.push(owner);
    }
    return owners.map((owner, index) => {
      const ancestors = [];
      let cursor = owner;
      for (let depth = 0; cursor && depth < 12; depth += 1) {
        ancestors.push(cartDiagnosticElementSummary(cursor));
        if (cursor === document.body) break;
        cursor = cursor.parentElement;
      }
      const nativePriceText = [...owner.querySelectorAll([
        ".work_price",
        ".n_work_price_wrap",
        "[class*='price']",
      ].join(","))]
        .filter((node) => !node.closest("[class^='dltracker-'], [class*=' dltracker-']"))
        .flatMap((node) => [...String(node.textContent || "")
          .replace(/,/g, "")
          .matchAll(/(\d{1,8})\s*(?:円|JPY)/gi)]
          .map((match) => Number(match[1])))
        .filter((value) => Number.isFinite(value));
      const id = extractRjCodeFromCartItem(owner) || "";
      return {
        index,
        productId: id,
        computedArea: cartProductArea(owner),
        computedPrice: cartCurrentPriceFromNode(owner),
        nativeYenValues: nativePriceText,
        hiddenOrRemoved: isHiddenOrRemovedCartItem(owner),
        areaSignals: {
          closestBuyNow: cartDiagnosticElementSummary(
            owner.closest?.(BUY_NOW_AREA_SELECTOR),
          ),
          closestBuyLater: cartDiagnosticElementSummary(
            owner.closest?.(BUY_LATER_AREA_SELECTOR),
          ),
          hasBuyNowActionTarget: Boolean(owner.querySelector?.(".__buy_now_target")),
          hasBuyLaterActionTarget: Boolean(owner.querySelector?.(".__buy_later_target")),
        },
        displayedDealText: dealPlainText(
          owner.querySelector?.(`.${DEAL_INSIGHT_CLASSNAME}`)?.textContent,
        ).slice(0, 800),
        ancestors,
      };
    });
  }

  function buildCartDiagnostic() {
    const domSnapshot = cartSnapshotFromRoot(document);
    const storedSnapshot = loadCartSnapshot();
    const contextSnapshot = latestDealContext.cartSnapshot || {};
    const active = contextSnapshot.active || contextSnapshot.products || [];
    const products = [
      ...(contextSnapshot.active || contextSnapshot.products || []),
      ...(contextSnapshot.later || []),
    ];
    const calculations = products.map((product) => ({
      product: cartDiagnosticProduct(product),
      couponOptions: buildDealCouponOptions(
        latestDealContext.coupons,
        product,
        active,
      ).map((option) => ({
        discountType: option.discountType,
        discount: dealNumber(option.discount),
        minCount: dealNumber(option.minCount),
        minSpend: dealNumber(option.minSpend),
        eligibleCartCount: dealNumber(option.eligibleCartCount),
        cartSubtotal: dealNumber(option.cartSubtotal),
        countShortfall: dealNumber(option.countShortfall),
        spendShortfall: dealNumber(option.spendShortfall),
        ready: Boolean(option.ready),
      })),
    }));
    const summarizeSnapshot = (snapshot) => ({
      loaded: Boolean(snapshot?.loaded),
      updatedAt: dealNumber(snapshot?.updatedAt),
      active: (snapshot?.active || snapshot?.products || []).map(cartDiagnosticProduct),
      later: (snapshot?.later || []).map(cartDiagnosticProduct),
    });
    return {
      format: "dltracker-cart-diagnostic-v1",
      scriptVersion: APP_VERSION,
      capturedAt: new Date().toISOString(),
      pagePath: location.pathname,
      safety: {
        titlesIncluded: false,
        accountIdentifiersIncluded: false,
        cookiesIncluded: false,
        requestHeadersIncluded: false,
        fullHtmlIncluded: false,
      },
      candidates: cartDiagnosticCandidateItems(),
      domSnapshot: summarizeSnapshot({ loaded: true, ...domSnapshot }),
      storedSnapshot: summarizeSnapshot(storedSnapshot),
      contextSnapshot: summarizeSnapshot(contextSnapshot),
      calculations,
    };
  }

  async function copyCartDiagnosticText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to the textarea method used by older mobile browsers.
      }
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.readOnly = true;
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } finally {
      textarea.remove();
    }
    return copied;
  }

  function createCartDiagnosticPayload() {
    const diagnostic = buildCartDiagnostic();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return {
      text: JSON.stringify(diagnostic, null, 2),
      filename: `dltracker-cart-diagnostic-${timestamp}.json`,
    };
  }

  function downloadCartDiagnosticPayload(payload) {
    downloadText(
      payload.filename,
      payload.text,
      "application/json;charset=utf-8",
    );
  }

  async function shareCartDiagnosticPayload(payload) {
    if (typeof navigator.share !== "function" || typeof File !== "function") {
      return false;
    }
    const file = new File(
      [payload.text],
      payload.filename,
      { type: "application/json" },
    );
    const shareData = {
      title: "DLsite 购物车诊断 JSON",
      text: "脱敏的 DLsite 购物车区域、价格和计算数据",
      files: [file],
    };
    if (typeof navigator.canShare === "function" &&
      !navigator.canShare(shareData)) {
      return false;
    }
    await navigator.share(shareData);
    return true;
  }

  function injectCartDiagnosticPanel() {
    if (!isCartPage(location.href) ||
      document.querySelector(".dltracker-cart-diagnostic")) return;
    const panel = document.createElement("section");
    panel.className = "dltracker-cart-diagnostic";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.textContent = "复制 JSON";
    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.textContent = "下载 JSON 文件";
    const shareButton = document.createElement("button");
    shareButton.type = "button";
    shareButton.textContent = "微信分享";
    const status = document.createElement("span");
    status.textContent = "仅包含脱敏的区域、价格和计算信息";
    const buttons = [copyButton, downloadButton, shareButton];
    const setBusy = (busy) => {
      buttons.forEach((button) => {
        button.disabled = busy;
      });
    };
    copyButton.addEventListener("click", async () => {
      setBusy(true);
      status.textContent = "正在生成…";
      try {
        const payload = createCartDiagnosticPayload();
        const copied = await copyCartDiagnosticText(payload.text);
        if (copied) {
          status.textContent = "已复制，请直接粘贴发给我";
        } else {
          downloadCartDiagnosticPayload(payload);
          status.textContent = "无法复制，已改为下载 JSON 文件";
        }
      } catch (error) {
        status.textContent = `生成失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        setBusy(false);
      }
    });
    downloadButton.addEventListener("click", () => {
      try {
        downloadCartDiagnosticPayload(createCartDiagnosticPayload());
        status.textContent = "JSON 文件已生成并下载";
      } catch (error) {
        status.textContent = `下载失败：${error instanceof Error ? error.message : String(error)}`;
      }
    });
    shareButton.addEventListener("click", async () => {
      setBusy(true);
      status.textContent = "正在生成分享文件…";
      let payload = null;
      try {
        payload = createCartDiagnosticPayload();
        if (await shareCartDiagnosticPayload(payload)) {
          status.textContent = "已打开系统分享面板，请选择微信";
        } else {
          downloadCartDiagnosticPayload(payload);
          status.textContent = "浏览器不支持文件分享，已下载 JSON，请在微信中选择该文件";
        }
      } catch (error) {
        if (error?.name === "AbortError") {
          status.textContent = "已取消分享";
        } else {
          if (payload) downloadCartDiagnosticPayload(payload);
          status.textContent = payload
            ? "分享失败，已下载 JSON，请在微信中选择该文件"
            : `生成失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        setBusy(false);
      }
    });
    panel.append(copyButton, downloadButton, shareButton, status);
    (document.body || document.documentElement).appendChild(panel);
  }

  async function ensureCartSnapshot() {
    if (isCartPage(location.href)) {
      return saveCartSnapshot(cartSnapshotFromRoot(document));
    }
    const existing = loadCartSnapshot();
    if (existing.loaded) return existing;
    const section = location.pathname.split("/").filter(Boolean)[0] || "maniax";
    const url = new URL(`/${section}/cart`, location.origin);
    try {
      const html = await fetchSameOriginText(url, "购物车");
      if (!/^\s*</.test(html)) throw new Error("购物车没有返回网页");
      const doc = new DOMParser().parseFromString(html, "text/html");
      return saveCartSnapshot(cartSnapshotFromRoot(doc));
    } catch (error) {
      console.warn(`[${APP_NAME}] cart snapshot failed:`, error);
      return existing;
    }
  }

  function invalidateCartSnapshot() {
    try {
      localStorage.removeItem(CART_SNAPSHOT_STORAGE_KEY);
    } catch {
      // noop
    }
  }

  function readHeaderCartCount() {
    const candidates = document.querySelectorAll([
      "#cart_count",
      ".header_cart_count",
      "[class*='cart_count']",
      "[data-cart-count]",
    ].join(","));
    for (const node of candidates) {
      const value = node.getAttribute("data-cart-count") || node.textContent || "";
      const matched = String(value).match(/\d+/);
      if (matched) return Number(matched[0]);
    }
    return null;
  }

  async function refreshCartSnapshotAfterAdd() {
    if (cartRefreshInFlight) return cartRefreshInFlight;
    invalidateCartSnapshot();
    cartRefreshInFlight = ensureCartSnapshot().finally(() => {
      cartRefreshInFlight = null;
    });
    return cartRefreshInFlight;
  }

  function maybeConfirmPendingCartAdd() {
    if (!pendingCartAdd) return;
    if (Date.now() > pendingCartAdd.expiresAt) {
      pendingCartAdd = null;
      return;
    }
    const nextCount = readHeaderCartCount();
    const countIncreased = typeof pendingCartAdd.beforeCount === "number" &&
      typeof nextCount === "number" && nextCount > pendingCartAdd.beforeCount;
    const successNode = document.querySelector([
      ".add_cart_complete",
      ".cart_add_complete",
      "[class*='add_cart'][class*='complete']",
      "[class*='cart'][class*='success']",
    ].join(","));
    if (!countIncreased && !successNode) return;
    pendingCartAdd = null;
    void refreshCartSnapshotAfterAdd();
  }

  function installDealEventListeners() {
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element
        ? event.target.closest("button, a, input[type='button'], input[type='submit']")
        : null;
      if (!target) return;
      if (target.matches(".dltracker-offer-filter-button")) {
        event.preventDefault();
        event.stopPropagation();
        openBrowseOfferFilterDialog();
        return;
      }
      if (target.matches(".dltracker-account-info-button")) {
        event.preventDefault();
        event.stopPropagation();
        openAccountInformationDialog();
        return;
      }
      if (target.matches(".dltracker-hide-purchased-button, .dltracker-hide-carted-button")) {
        event.preventDefault();
        event.stopPropagation();
        toggleBrowseAccountVisibility(
          target.matches(".dltracker-hide-carted-button") ? "carted" : "purchased",
        );
        return;
      }
      const signature = [
        target.id,
        target.className,
        target.getAttribute("href"),
        target.getAttribute("data-action"),
        target.textContent,
        target.getAttribute("value"),
      ].filter(Boolean).join(" ");
      if (!/(?:add.{0,8}cart|cart.{0,8}add|カートに入|加入购物车|加入購物車)/i.test(signature)) {
        return;
      }
      pendingCartAdd = {
        beforeCount: readHeaderCartCount(),
        expiresAt: Date.now() + 12_000,
      };
    }, true);
    document.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) ||
        target.matches(".dltracker-browse-sort, .dltracker-browse-filter") ||
        !target.matches([
          "select[name*='sort']",
          ".sort_box select",
          ".search_result_sort select",
          "[class*='sort'] select",
        ].join(","))) return;
      browseNativeSortPending = true;
      setTimeout(() => {
        if (!browseNativeSortPending) return;
        browseNativeSortPending = false;
        resetBrowseOriginalOrder();
        void bootstrap();
      }, 1000);
    }, true);
  }

  // 站点段优先取当前页面的真实站点（maniax/girls/bl/soft…），非站点页
  // （mypage、cart、campaign 等）回退到作品自己的 site_id。
  const CAMPAIGN_SITE_SECTIONS = new Set([
    "maniax", "girls", "bl", "soft", "comipo", "pro", "dlaf", "ai", "book",
  ]);

  function dealCampaignPath(product, key) {
    const currentSection = String(
      location.pathname.split("/").filter(Boolean)[0] || "",
    ).replace(/-touch$/i, "");
    const productSection = String(product?.siteId || "")
      .replace(/-touch$/i, "");
    const section = CAMPAIGN_SITE_SECTIONS.has(currentSection)
      ? currentSection
      : CAMPAIGN_SITE_SECTIONS.has(productSection)
        ? productSection
        : "maniax";
    return `/${section}/campaign/bulkbuy/=/key/${encodeURIComponent(key)}/`;
  }

  // <campaign-time-core>
  function campaignEndFromEmbedded(embedded) {
    if (!embedded || typeof embedded !== "object") return null;
    const candidates = [];
    const visit = (value, path = "") => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        const nextPath = `${path}.${key}`;
        if (/(?:end|finish|limit).*(?:date|time|at)|period_end|end_date/i.test(nextPath)) {
          candidates.push(child);
        }
        if (child && typeof child === "object") visit(child, nextPath);
      }
    };
    visit(embedded);
    for (const value of candidates) {
      if (typeof value === "string" &&
        /^\s*20\d{2}[-\/]\d{1,2}[-\/]\d{1,2}\s*$/.test(value)) continue;
      const parsed = dealDateMillis(value);
      if (typeof parsed === "number" && parsed > 0) return parsed;
    }
    return null;
  }

  // 活动页头部常见写法：「10/29 (木) 13:59まで」，日期在时间之前，
  // 与「終了 10/29 13:59」的语序相反，需要单独识别。
  function campaignEndFromTrailingDate(html) {
    const scoped = String(html || "").match(
      /class="[^"]*cp_date[^"]*"[^>]*>([\s\S]{0,160}?)</i,
    );
    // 只认活动页头部的截止时间，避免抓到页脚其他活动的日期。
    const texts = scoped ? [dealPlainText(scoped[1])] : [];
    const pattern = /(\d{1,2})[\/月](\d{1,2})(?:日)?\s*(?:\([^)]{1,12}\))?\s*(\d{1,2}):(\d{2})\s*(?:まで|迄)/;
    for (const text of texts) {
      const matched = text.match(pattern);
      if (!matched) continue;
      const now = new Date();
      let result = new Date(Date.UTC(
        now.getFullYear(),
        Number(matched[1]) - 1,
        Number(matched[2]),
        Number(matched[3]) - 9,
        Number(matched[4]),
        0,
      ));
      if (result.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
        result = new Date(Date.UTC(
          now.getFullYear() + 1,
          Number(matched[1]) - 1,
          Number(matched[2]),
          Number(matched[3]) - 9,
          Number(matched[4]),
          0,
        ));
      }
      return result.getTime();
    }
    return null;
  }

  function campaignEndFromHtml(html, embedded = null) {
    const structured = campaignEndFromEmbedded(embedded);
    if (structured) return structured;
    const trailing = campaignEndFromTrailingDate(html);
    if (trailing) return trailing;
    const labelled = String(html || "").match(
      /(?:end_date|endDate|period_end|終了|截止|结束|까지|まで)[\s\S]{0,160}?(20\d{2})[\/-年](\d{1,2})[\/-月](\d{1,2})(?:日)?(?:[^\d]{0,12}(\d{1,2}):(\d{2}))?/i,
    );
    if (labelled?.[4] && labelled?.[5]) {
      return Date.UTC(
        Number(labelled[1]),
        Number(labelled[2]) - 1,
        Number(labelled[3]),
        Number(labelled[4]) - 9,
        Number(labelled[5]),
        0,
      );
    }
    const short = dealPlainText(html).match(
      /(?:終了|截止|结束|까지|まで)[^\n]{0,80}?(\d{1,2})[\/-月](\d{1,2})(?:日)?(?:[^\d]{0,12}(\d{1,2}):(\d{2}))?/i,
    );
    if (!short?.[3] || !short?.[4]) return null;
    const now = new Date();
    let result = new Date(Date.UTC(
      now.getFullYear(),
      Number(short[1]) - 1,
      Number(short[2]),
      Number(short[3]) - 9,
      Number(short[4]),
      0,
    ));
    if (result.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
      result = new Date(Date.UTC(
        now.getFullYear() + 1,
        Number(short[1]) - 1,
        Number(short[2]),
        Number(short[3]) - 9,
        Number(short[4]),
        0,
      ));
    }
    return result.getTime();
  }
  // 定额型活动的「N件X円」只写在活动页标题/主文案里，配置对象没有金额字段。
  function bulkRuleBundleHint(html) {
    const page = String(html || "");
    const sources = [];
    const title = page.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (title) sources.push(dealPlainText(title[1]));
    const maincopy = page.match(/class="[^"]*maincopy[^"]*"[^>]*>([\s\S]{0,120}?)</i);
    if (maincopy) sources.push(dealPlainText(maincopy[1]));
    const description = page.match(
      /<meta[^>]+name="description"[^>]+content="([^"]{0,300})"/i,
    );
    if (description) sources.push(dealPlainText(description[1]));
    const pattern = /(\d{1,2})\s*(?:本|作品|件)[^\d]{0,8}?(\d{1,3}(?:,\d{3})+|\d{2,6})\s*(?:円|pt|ポイント|点)/i;
    for (const text of sources) {
      const matched = text.match(pattern);
      if (!matched) continue;
      const count = Math.round(dealNumber(matched[1], 0));
      const total = dealNumber(String(matched[2]).replace(/,/g, ""), 0);
      if (count > 1 && total > 0) return { count, total };
    }
    return null;
  }

  function campaignPageIsClosed(html) {
    return /キャンペーン(?:は)?終了|このキャンペーンは終了|終了しました|期間終了|販売終了|campaign (?:is )?closed|campaign ended/i.test(
      String(html || ""),
    );
  }

  // 活动页 HTML → 规则。比例型看 discount_rate，定额型看「3本999円」文案。
  function bulkRuleFromHtml(html, key) {
    const page = String(html || "");
    const objectMatch = page.match(
      /window\[[^\]]*?_product[^\]]*\]\s*=\s*(\{[\s\S]*?\})\s*;/i,
    );
    let embedded = null;
    if (objectMatch) {
      try { embedded = JSON.parse(objectMatch[1]); } catch { /* noop */ }
    }
    const embeddedKey = String(embedded?.bulkbuy_key || "");
    if (embeddedKey && key && embeddedKey !== key) return null;
    // 只有真正的活动页才解析文案，避免错误跳转到首页时抓到首页横幅。
    const canonical = page.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
    if (!embedded && !(canonical && /campaign\//i.test(canonical[1]))) {
      return null;
    }
    const titleMatch = dealPlainText(page).match(/(\d+)\s*(?:作品|本|件).*?(\d+)\s*%/i);
    const discountRate = dealNumber(
      embedded?.discount_rate,
      titleMatch ? dealNumber(titleMatch[2]) : 0,
    );
    let minCount = Math.max(1, Math.round(dealNumber(
      embedded?.per_item,
      titleMatch ? dealNumber(titleMatch[1]) : 3,
    )));
    const bundleHint = discountRate > 0 ? null : bulkRuleBundleHint(page);
    if (bundleHint && !embedded?.per_item) minCount = bundleHint.count;
    const kind = discountRate > 0 ? "rate" : bundleHint ? "fix" : "";
    if (!kind) return null;
    if (kind === "fix" && minCount < 2) return null;
    return {
      key,
      kind,
      discountRate: kind === "rate" ? discountRate : 0,
      fixedTotal: kind === "fix" ? bundleHint.total : 0,
      minCount,
      expiresAt: campaignEndFromHtml(page, embedded),
    };
  }

  function bulkRuleKind(rule) {
    if (!rule || rule.unavailable) return "";
    if (rule.kind === "rate" || rule.kind === "fix") {
      return rule.kind === "fix" && !bulkRuleBundle(rule) ? "" : rule.kind;
    }
    if (dealNumber(rule.discountRate, 0) > 0) return "rate";
    return dealNumber(rule.fixedTotal, 0) > 0 ? "fix" : "";
  }

  function bulkRuleBundle(rule) {
    if (!rule || rule.unavailable) return null;
    const total = Math.max(0, dealNumber(rule.fixedTotal, 0));
    if (!(total > 0)) return null;
    if (rule.kind && rule.kind !== "fix") return null;
    const size = Math.max(0, Math.round(dealNumber(rule.minCount, 0)));
    if (size < 2) return null;
    return { size, total };
  }

  function bulkRuleIsActive(rule, now = Date.now()) {
    if (!rule || rule.unavailable) return false;
    const expiresAt = Number(rule.expiresAt);
    // 无法解析到结束时间的页面，不能当作“永久有效”。宁可漏报正在进行的活动，
    // 也不要把已结束的活动误判为进行中（旧活动页残留折扣文案时尤其危险）。
    if (!Number.isFinite(expiresAt)) return false;
    return expiresAt > now;
  }

  function bulkRuleRefreshAfter(rule) {
    const fetchedAt = Number(rule?.fetchedAt);
    if (Number.isFinite(fetchedAt) && fetchedAt > 0) {
      const ttl = Number(rule?.ttlMs);
      return fetchedAt + (Number.isFinite(ttl) && ttl > 0
        ? ttl
        : BULK_RULE_REFRESH_INTERVAL_MS);
    }
    return Number(rule?.cacheUntil);
  }

  function cachedBulkRuleDecision(rule, now = Date.now()) {
    if (!rule || bulkRuleRefreshAfter(rule) <= now) return undefined;
    if (rule.unavailable) return null;
    return bulkRuleIsActive(rule, now) ? rule : null;
  }
  // </campaign-time-core>

  async function ensureBulkRule(product) {
    const key = String(product?.bulkbuyKey || "");
    if (!key) return null;
    const cache = loadDealCache();
    const cached = cache.bulkRules[key];
    const cachedDecision = cachedBulkRuleDecision(cached);
    if (cachedDecision !== undefined) return cachedDecision;
    let html = null;
    try {
      html = await fetchSameOriginText(
        new URL(dealCampaignPath(product, key), location.origin),
        "多件活动页",
      );
      const fetchedAt = Date.now();
      const closed = campaignPageIsClosed(html);
      const parsed = bulkRuleFromHtml(html, key);
      // 结束页即使还能解析出折扣文案（历史页面残留），也必须判为不可用。
      // closed 检查之前只在 !parsed 分支里跑，导致“已结束但页面仍渲染折扣”的活动
      // 被误判为进行中——这正是“活动早结束却一直显示”的根因。
      if (!parsed || closed) {
        // 结束页与结构未知页都写负缓存：结束页 24 小时，结构未知页短期退避，
        // 避免同一活动页在每次重算时被反复请求。
        const ttlMs = closed
          ? BULK_RULE_REFRESH_INTERVAL_MS
          : BULK_RULE_RETRY_INTERVAL_MS;
        cache.bulkRules[key] = {
          key,
          unavailable: true,
          inactiveReason: closed ? "ended" : "unrecognized",
          fetchedAt,
          ttlMs,
          cacheUntil: fetchedAt + ttlMs,
        };
        saveDealCache(cache);
        return null;
      }
      const rule = {
        ...parsed,
        fetchedAt,
        ttlMs: BULK_RULE_REFRESH_INTERVAL_MS,
        // 活动有效性由 expiresAt 判断；无论何时结束，同一活动页 24 小时内不再请求。
        cacheUntil: fetchedAt + BULK_RULE_REFRESH_INTERVAL_MS,
      };
      cache.bulkRules[key] = rule;
      saveDealCache(cache);
      return bulkRuleIsActive(rule) ? rule : null;
    } catch (error) {
      console.warn(`[${APP_NAME}] bulkbuy rule failed:`, error);
      const fetchedAt = Date.now();
      cache.bulkRules[key] = { key, unavailable: true, inactiveReason: "request-failed",
        fetchedAt, ttlMs: BULK_RULE_RETRY_INTERVAL_MS,
        cacheUntil: fetchedAt + BULK_RULE_RETRY_INTERVAL_MS };
      saveDealCache(cache);
      return null;
    }
  }

  function productIdFromNode(node) {
    const values = [
      node?.getAttribute?.("data-workno"),
      node?.getAttribute?.("data-list_item_product_id"),
      node?.getAttribute?.("data-product_id"),
      node?.getAttribute?.("data-product-id"),
      node?.id,
      node?.querySelector?.('a[href*="product_id/"]')?.getAttribute("href"),
    ];
    const matched = values.filter(Boolean).join(" ").match(PRODUCT_CODE_REGEX);
    return matched ? matched[1].toUpperCase() : null;
  }

  function markDealProcessed(node, id) {
    if (!node || !id) return;
    node.setAttribute(DEAL_PROCESSED_ATTRIBUTE, String(id).toUpperCase());
  }

  function needsDealProcessing(node, id = productIdFromNode(node)) {
    if (!node || !id) return false;
    return node.getAttribute(DEAL_PROCESSED_ATTRIBUTE) !== String(id).toUpperCase();
  }

  function isCartRecommendationCard(node) {
    return Boolean(node?.closest?.(".__cart_recommend, .recommend_list"));
  }

  function isCartPageWorkItem(node) {
    if (!node || !isCartPage(location.href)) return false;
    if (node.closest?.(".__cart_recommend")) return false;
    if (isRenderableCartItem(node)) return true;
    if (node.closest?.(".__buy_now_target, .__buy_later_target")) return true;
    if (node.closest?.("li.cart_list_item, li.n_work_list_item")) return true;
    if (node.closest?.(BUY_NOW_AREA_SELECTOR)) return true;
    if (node.closest?.(BUY_LATER_AREA_SELECTOR)) return true;
    return false;
  }

  function findBrowsePrimaryList() {
    const selectors = [
      "#search_result_img_box",
      "#search_result_list",
      "form#works .n_work_list_container",
      ".n_work_list_container",
      "#wishlist_work",
      '[id*="wishlist_work"]',
      '[id*="wishlist"]',
      ".wishlist_work",
    ];
    const candidates = selectors.flatMap((selector) =>
      [...document.querySelectorAll(selector)]);
    let best = null;
    let bestCount = 0;
    for (const candidate of candidates) {
      if (candidate.matches(".search_skeleton_box") ||
        candidate.querySelector(".search_skeleton_box") &&
          !candidate.querySelector('a[href*="product_id/"]')) continue;
      const count = candidate.querySelectorAll([
        "[data-workno]",
        "[data-list_item_product_id]",
        '[data-vue-component="product-item"][data-product_id]',
        'a[href*="product_id/"]',
      ].join(",")).length;
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
    return best;
  }

  function collectBrowseCards() {
    if (isPurchasedWorksPage(location.href) ||
      /\/mypage\/(?:order|purchase|library|download)/i.test(location.pathname)) return [];
    // 手机版作品页会在主列表前插入一组热门排行。有明确的
    // “作品一览”容器时只采集该容器，避免把控件挂到排行区。
    const primaryList = isCartPage(location.href) || isProductPage(location.href)
      ? null
      : findBrowsePrimaryList();
    const scope = primaryList || document;
    const selectors = [
      "li.search_result_img_box_inner[data-workno]",
      ".search_result_img_box_inner[data-workno]",
      "tr[data-list_item_product_id]",
      "article[data-workno]",
      "li[data-workno]",
      '[data-vue-component="product-item"][data-product_id]',
    ];
    const currentMatch = location.pathname.match(/product_id\/([RBV]J\d{6,})/i);
    const currentId = currentMatch ? currentMatch[1].toUpperCase() : null;
    const cards = [];
    const seen = new Set();
    const addCard = (node) => {
      if (!node || seen.has(node)) return;
      const cartPage = isCartPage(location.href);
      const cartItem = cartPage && isRenderableCartItem(node);
      const cartRecommendation = cartPage && isCartRecommendationCard(node);
      if (cartPage && !cartItem && !cartRecommendation) return;
      const id = productIdFromNode(node);
      if (!id ||
        id === currentId ||
        cards.some((entry) => entry.id === id &&
          (entry.node.contains(node) || node.contains(entry.node))) ||
        node.closest("#work_buy, .c-purchaseBox")) return;
      seen.add(node);
      cards.push({ id, node, cartItem, cartRecommendation });
    };
    for (const node of scope.querySelectorAll(selectors.join(","))) {
      addCard(node);
    }
    for (const link of scope.querySelectorAll('a[href*="product_id/"]')) {
      const node = link.closest([
        "li",
        "article",
        "tr[data-list_item_product_id]",
        "tr[data-product_id]",
        ".search_result_img_box_inner",
        ".product-item",
        ".n_worklist_item",
        ".work",
      ].join(","));
      if (!node || !findBrowsePriceHost(node)) continue;
      addCard(node);
    }
    if (isCartPage(location.href)) {
      // 购物车的“立即购买”和“稍后再买”结构不完全等同普通列表。
      // 直接从购物车条目补采，避免某一区因外层 class 不同而漏掉。
      for (const item of getCartItems()) {
        addCard(item.closest("li.cart_list_item, li.n_work_list_item") || item);
      }
    }
    if (isFavoritePage(location.href)) {
      // 收藏夹卡片并入统一浏览管线：复用 getWishlistCards 的卡片定位，
      // 与搜索/分类/排行页共用 史低/本次可到/趋势、优惠助手筛选、排序与隐藏。
      // 收藏夹卡片不一定带 data-workno，且外层可能是 div，故显式并入而非依赖通用兜底。
      for (const node of getWishlistCards()) {
        const id = productIdFromNode(node);
        if (!id) continue;
        if (cards.some((entry) =>
          entry.node === node ||
          entry.node.contains(node) ||
          node.contains(entry.node))) continue;
        cards.push({ id, node, cartItem: false, cartRecommendation: false });
      }
    }
    return cards;
  }

  function findBrowsePriceHost(card) {
    return firstElementBySelectors([
      "dd.work_price_wrap",
      ".work_price_wrap",
      ".n_work_price_wrap",
      ".work_price",
      '[class*="price"]',
    ], card);
  }

  function findBrowseTagAnchor(card) {
    const selectors = [
      ".work_genre",
      ".n_work_genre",
      ".work_tags",
      ".work_tag",
      ".work_deals",
      ".work_labels",
      ".search_tag",
      "[class*='genre_list']",
      "[class*='tag_list']",
    ];
    const candidates = selectors.flatMap((selector) =>
      [...card.querySelectorAll(selector)]
        .filter((node) => !node.closest(".dltracker-browse-analysis-host")));
    return candidates.at(-1) || null;
  }

  function ensureBrowseAnalysisHost(card) {
    const existed = card.querySelector(":scope > .dltracker-browse-analysis-host") ||
      card.querySelector(".dltracker-browse-analysis-host");
    if (existed) {
      existed.dltrackerPriceOwner = card;
      return existed;
    }
    const anchor = findBrowseTagAnchor(card);
    const parent = anchor?.parentElement || firstElementBySelectors([
      ".work_info",
      ".n_work_info",
      "dl.work_img_main",
      "dl",
    ], card) || card;
    const host = document.createElement(parent.tagName === "DL" ? "dd" : "div");
    host.className = "dltracker-browse-analysis-host";
    host.dltrackerPriceOwner = card;
    if (anchor?.parentElement === parent) {
      anchor.insertAdjacentElement("afterend", host);
    } else {
      parent.appendChild(host);
    }
    return host;
  }

  function ensureBrowsePriceRenderHost(card) {
    let priceHost = findBrowsePriceHost(card);
    if (priceHost?.tagName === "SPAN" && priceHost.parentElement) priceHost = priceHost.parentElement;
    const parent = priceHost || card;
    let host = card.querySelector(".dltracker-browse-price-host");
    if (!host) {
      host = document.createElement("div");
      host.className = "dltracker-browse-price-host";
    }
    if (host.parentElement !== parent) parent.appendChild(host);
    return host;
  }

  function removeLegacyBrowseAnalysis(card, keepHost) {
    for (const ui of card.querySelectorAll(`.${UI_CLASSNAME}`)) {
      if (keepHost.contains(ui) || ui.closest(".dltracker-cart-host, .dltracker-cart-price-host, .dltracker-browse-price-host")) continue;
      const wrapper = ui.parentElement;
      ui.remove();
      if (wrapper?.matches(".dltracker-inline-host, .dltracker-wishlist-host") &&
        !wrapper.childNodes.length) {
        wrapper.remove();
      }
    }
    for (const insight of card.querySelectorAll(`.${DEAL_INSIGHT_CLASSNAME}`)) {
      if (!keepHost.contains(insight)) insight.remove();
    }
  }

  function browseCardWorkType(card) {
    const explicit = card?.querySelector?.("[data-worktype]")
      ?.getAttribute("data-worktype");
    if (explicit) return String(explicit).toUpperCase();
    const category = card?.querySelector?.(".work_category");
    const matched = String(category?.className || "").match(/(?:^|\s)type_([A-Z0-9]+)/i);
    return matched ? matched[1].toUpperCase() : "";
  }

  function browseCardAuthorElements(card) {
    return [...card.querySelectorAll([
      ".maker_name .author",
      ".work_maker .author",
      ".n_work_maker .author",
    ].join(","))];
  }

  function renderBrowseVoiceActors(card, product) {
    if (!card) return;
    if (card.querySelector(".dltracker-voice-actors")) return;
    const workType = browseCardWorkType(card);
    const authorElements = browseCardAuthorElements(card);
    const authorNames = authorElements.flatMap((element) =>
      [...element.querySelectorAll("a")].map((link) => link.textContent)
        .concat(element.querySelector("a") ? [] : [element.textContent]),
    );
    const voiceActors = mergeBrowseVoiceActorNames(
      workType,
      product?.voiceActors || [],
      authorNames,
    );
    if (!voiceActors.length) return;
    const originalText = dealPlainText(card.textContent);
    if (/(?:声優|声优)\s*[:：]|(?:^|[【[(\s])CV\s*[.．:：]/i.test(originalText)) return;

    if (workType === "SOU" && authorElements.length) {
      for (const author of authorElements) {
        if (author.querySelector(".dltracker-voice-label")) continue;
        const label = document.createElement("span");
        label.className = "dltracker-voice-label";
        label.textContent = "声优：";
        author.prepend(label);
      }
      return;
    }

    const line = document.createElement("div");
    line.className = "dltracker-voice-actors";
    line.textContent = `声优：${voiceActors.join("／")}`;
    const maker = firstElementBySelectors([
      ".maker_name",
      ".work_maker",
      ".n_work_maker",
      "[class*='maker']",
    ], card);
    if (maker) maker.insertAdjacentElement("afterend", line);
    else findBrowsePriceHost(card)?.insertAdjacentElement("beforebegin", line);
  }

  function normalizeBrowseSortMode(mode) {
    return [
      BROWSE_SORT_MODE_NATIVE,
      BUY_LATER_SORT_MODE_DISCOUNT,
      BUY_LATER_SORT_MODE_PRICE,
      BUY_LATER_SORT_MODE_PLATFORM_EXPIRY,
    ].includes(mode) ? mode : BUY_LATER_SORT_MODE_DISCOUNT;
  }

  function lowestFirstContext() {
    if (isCartPage(location.href)) return "later";
    return isFavoritePage(location.href) ? "favorite" : "browse";
  }

  function isLowestFirstEnabled() {
    const context = lowestFirstContext();
    if (lowestFirstRuntime.has(context)) return lowestFirstRuntime.get(context);
    try {
      return localStorage.getItem(`${LOWEST_FIRST_STORAGE_KEY}-${context}`) === "1";
    } catch {
      return false;
    }
  }

  function isCouponDetailsEnabled() {
    if (couponDetailsRuntime !== null) return couponDetailsRuntime;
    try {
      return localStorage.getItem(COUPON_DETAILS_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setCouponDetailsEnabled(enabled) {
    couponDetailsRuntime = Boolean(enabled);
    try {
      localStorage.setItem(COUPON_DETAILS_STORAGE_KEY, enabled ? "1" : "0");
    } catch { /* 本页仍保留选择。 */ }
  }

  function createCouponDetailsToggle() {
    const label = document.createElement("label");
    label.className = "dltracker-coupon-details-toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = isCouponDetailsEnabled();
    input.addEventListener("change", () => {
      setCouponDetailsEnabled(input.checked);
      for (const control of document.querySelectorAll(".dltracker-coupon-details-toggle input")) {
        control.checked = input.checked;
      }
      rerenderAccountDealLayouts();
    });
    const text = document.createElement("span");
    text.textContent = "显示可用优惠券";
    label.append(input, text);
    return label;
  }

  function injectCartCouponDetailsToggle() {
    if (!isCartPage(location.href)) return;
    const firstItem = getCartItems().find((item) => isRenderableCartItem(item));
    const section = firstItem?.closest("section") || firstItem?.parentElement;
    if (!section) return;
    let controls = section.querySelector(":scope > .dltracker-cart-display-controls");
    if (!controls) {
      controls = document.createElement("div");
      controls.className = "dltracker-cart-display-controls";
      controls.appendChild(createCouponDetailsToggle());
      const heading = section.querySelector(":scope > .contents_sub_title, :scope > h2");
      if (heading) heading.insertAdjacentElement("afterend", controls);
      else section.insertBefore(controls, section.firstChild);
    }
    const input = controls.querySelector("input");
    if (input) input.checked = isCouponDetailsEnabled();
  }

  function setLowestFirstEnabled(enabled) {
    const context = lowestFirstContext();
    lowestFirstRuntime.set(context, Boolean(enabled));
    try {
      localStorage.setItem(`${LOWEST_FIRST_STORAGE_KEY}-${context}`, enabled ? "1" : "0");
    } catch {
      // 当存储被浏览器禁用时，仍保留本页选择。
    }
  }

  function createLowestFirstToggle(onChange) {
    const label = document.createElement("label");
    label.className = "dltracker-lowest-first-toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = isLowestFirstEnabled();
    input.addEventListener("change", () => {
      setLowestFirstEnabled(input.checked);
      onChange();
    });
    const text = document.createElement("span");
    text.textContent = "优先显示史低作品";
    label.title = "官网现价达到同语言史低的作品优先；无历史或折扣记录的最后，组内使用所选排序";
    label.append(input, text);
    return label;
  }

  function getBrowseSortMode() {
    if (browseSortModeRuntime !== null) return browseSortModeRuntime;
    if (isFavoritePage(location?.href || "")) {
      // 收藏夹是用户精选列表，默认保持 DLsite 原顺序；排序可手动开启。
      try {
        const favoriteStored = localStorage.getItem(BROWSE_SORT_MODE_FAVORITE_STORAGE_KEY);
        if (favoriteStored) return normalizeBrowseSortMode(favoriteStored);
      } catch {
        // noop
      }
      return BROWSE_SORT_MODE_NATIVE;
    }
    try {
      const value = localStorage.getItem(BROWSE_SORT_MODE_STORAGE_KEY);
      return normalizeBrowseSortMode(value);
    } catch {
      return BUY_LATER_SORT_MODE_DISCOUNT;
    }
  }

  function setBrowseSortMode(mode) {
    const normalized = normalizeBrowseSortMode(mode);
    // 分析任务完成后会再次同步控件。先保留本页用户选择，
    // 避免 localStorage 写入受限时被默认值覆盖。
    browseSortModeRuntime = normalized;
    try {
      localStorage.setItem(BROWSE_SORT_MODE_STORAGE_KEY, normalized);
      // 收藏夹的排序选择单独记录，避免影响其他列表页的默认排序。
      if (isFavoritePage(location?.href || "")) {
        localStorage.setItem(BROWSE_SORT_MODE_FAVORITE_STORAGE_KEY, normalized);
      }
    } catch {
      // noop
    }
  }

  function getBrowseOfferFilters() {
    try {
      const storedActivity = localStorage.getItem(BROWSE_ACTIVITY_FILTER_STORAGE_KEY);
      const storedCoupon = localStorage.getItem(BROWSE_COUPON_FILTER_STORAGE_KEY);
      if (storedActivity !== null || storedCoupon !== null) {
        return {
          activity: storedActivity || "",
          coupon: storedCoupon || "",
        };
      }
      const legacy = localStorage.getItem(BROWSE_FILTER_STORAGE_KEY) || "";
      return {
        activity: legacy.startsWith("activity:") ? legacy : "",
        coupon: legacy.startsWith("coupon:") ? legacy : "",
      };
    } catch {
      return { activity: "", coupon: "" };
    }
  }

  function setBrowseOfferFilters(activity, coupon) {
    try {
      localStorage.setItem(BROWSE_ACTIVITY_FILTER_STORAGE_KEY, activity || "");
      localStorage.setItem(BROWSE_COUPON_FILTER_STORAGE_KEY, coupon || "");
      localStorage.removeItem(BROWSE_FILTER_STORAGE_KEY);
    } catch {
      // noop
    }
  }

  // null 表示从未保存过，此时使用 DEFAULT_COUPON_CATEGORY_CHECKS。
  function getCouponCategoryChecks() {
    try {
      const raw = localStorage.getItem(BROWSE_COUPON_CATEGORY_STORAGE_KEY);
      if (raw === null) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? new Set(parsed.map((value) => String(value)))
        : null;
    } catch {
      return null;
    }
  }

  function setCouponCategoryChecks(checked) {
    try {
      localStorage.setItem(
        BROWSE_COUPON_CATEGORY_STORAGE_KEY,
        JSON.stringify([...(checked || [])].map((value) => String(value))),
      );
    } catch {
      // noop
    }
  }

  function getBrowseHidePurchased() {
    try {
      return localStorage.getItem(BROWSE_HIDE_PURCHASED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setBrowseHidePurchased(hidden) {
    try {
      localStorage.setItem(BROWSE_HIDE_PURCHASED_STORAGE_KEY, hidden ? "1" : "0");
    } catch {
      // noop
    }
  }

  function getBrowseHideCarted() {
    try {
      return localStorage.getItem(BROWSE_HIDE_CARTED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setBrowseHideCarted(hidden) {
    try {
      localStorage.setItem(BROWSE_HIDE_CARTED_STORAGE_KEY, hidden ? "1" : "0");
    } catch {
      // noop
    }
  }

  function syncBrowseAccountVisibilityButtons() {
    const purchasedHidden = getBrowseHidePurchased();
    const cartedHidden = getBrowseHideCarted();
    for (const button of document.querySelectorAll(".dltracker-hide-purchased-button")) {
      button.textContent = purchasedHidden ? "显示已购买" : "隐藏已购买";
      button.setAttribute("aria-pressed", purchasedHidden ? "true" : "false");
      button.classList.toggle("is-active", purchasedHidden);
    }
    for (const button of document.querySelectorAll(".dltracker-hide-carted-button")) {
      button.textContent = cartedHidden
        ? "显示购物车/稍后再买"
        : "隐藏购物车/稍后再买";
      button.setAttribute("aria-pressed", cartedHidden ? "true" : "false");
      button.classList.toggle("is-active", cartedHidden);
    }
  }

  function toggleBrowseAccountVisibility(kind) {
    if (kind === "carted") setBrowseHideCarted(!getBrowseHideCarted());
    else setBrowseHidePurchased(!getBrowseHidePurchased());
    syncBrowseAccountVisibilityButtons();
    refreshBrowsePurchasedVisibility();
  }

  function syncBrowseCardVisibility(node) {
    if (!node) return;
    const bundleHidden = node.classList.contains("dltracker-browse-filtered-out");
    const purchasedHidden = getBrowseHidePurchased() &&
      node.classList.contains("dltracker-browse-purchased-card");
    const cartedHidden = getBrowseHideCarted() &&
      node.classList.contains("dltracker-browse-carted-card");
    node.classList.toggle(
      "dltracker-browse-account-hidden",
      purchasedHidden || cartedHidden,
    );
    node.hidden = bundleHidden || purchasedHidden || cartedHidden;
  }

  function refreshBrowsePurchasedVisibility() {
    collectBrowseCards()
      .filter(({ cartItem }) => !cartItem)
      .forEach(({ node }) => syncBrowseCardVisibility(node));
  }

  function browseCardMatchesOfferFilters(insight, filters) {
    const activity = String(filters?.activity || "");
    const coupon = String(filters?.coupon || "");
    const couponOptions = insight?.couponOptions || [];
    const hasActivity = Boolean(insight?.bulkRule && insight?.product?.bulkbuyKey);
    const activityMatches = !activity || (
      hasActivity &&
      activity === `activity:${String(insight?.product?.bulkbuyKey || "")}`
    );
    const couponMatches = !coupon || couponOptions.some((option) =>
      coupon === `coupon:${String(option.groupKey || option.id)}`);
    return activityMatches && couponMatches;
  }

  function stampBrowseOriginalOrder(cards) {
    const counters = new Map();
    for (const { node } of cards) {
      const parent = node.parentElement;
      if (!parent || !node.dataset.dltrackerBrowseOrder) continue;
      const current = dealNumber(node.dataset.dltrackerBrowseOrder, -1);
      counters.set(parent, Math.max(counters.get(parent) || 0, current + 1));
    }
    for (const { node } of cards) {
      const parent = node.parentElement;
      if (!parent) continue;
      const order = counters.get(parent) || 0;
      if (!node.dataset.dltrackerBrowseOrder) {
        node.dataset.dltrackerBrowseOrder = String(order);
        counters.set(parent, order + 1);
      }
    }
  }

  function resetBrowseOriginalOrder() {
    for (const { node } of collectBrowseCards()) {
      delete node.dataset.dltrackerBrowseOrder;
    }
  }

  async function applyBrowseSortAndFilter() {
    if (isCartPage(location.href) || isProductPage(location.href)) return;
    const revision = applyBrowseSortAndFilter.revision = (applyBrowseSortAndFilter.revision || 0) + 1;
    const cards = collectBrowseCards();
    if (!cards.length) return;
    stampBrowseOriginalOrder(cards);
    const mode = getBrowseSortMode();
    const lowestFirst = isLowestFirstEnabled();
    const filters = getBrowseOfferFilters();
    const needPriceRecords = cards.some(({ id }) =>
      /^[RB]J/i.test(id) && !browseRecordById.get(String(id).toUpperCase()));
    const priceRecords = new Map();
    if (needPriceRecords) {
      try {
        for (const record of await listPriceRecords()) {
          if (record?.rjCode) {
            priceRecords.set(String(record.rjCode).toUpperCase(), record);
          }
        }
      } catch (error) {
        console.warn(`[${APP_NAME}] price records bulk read failed:`, error);
      }
    }
    if (accountReadStopRequested || revision !== applyBrowseSortAndFilter.revision) return;
    const grouped = new Map();
    for (const { id, node } of cards) {
      const insight = dealInsightById.get(String(id).toUpperCase());
      const bundleHidden = !browseCardMatchesOfferFilters(insight, filters);
      node.classList.toggle("dltracker-browse-filtered-out", bundleHidden);
      syncBrowseCardVisibility(node);
      const parent = node.parentElement;
      if (!parent) continue;
      const record = browseRecordById.get(String(id).toUpperCase()) ||
        (/^[RB]J/i.test(id)
          ? priceRecords.get(String(id).toUpperCase()) || null
          : null);
      const order = dealNumber(node.dataset.dltrackerBrowseOrder, 0);
      const product = officialSortProduct(node, insight?.product);
      const entry = {
        node,
        order,
        isNewLowest: isRecordNewLowest(record, product.price, product),
        historyRank: historySortRank(record, product.price, product),
        platformDiscountRate: currentPlatformDiscountRate(product),
        currentPrice: product.priceKnown ? product.price : Number.POSITIVE_INFINITY,
        platformDiscountExpiry: platformDiscountExpiryMillis(product),
      };
      if (!grouped.has(parent)) grouped.set(parent, []);
      grouped.get(parent).push(entry);
    }
    for (const [parent, entries] of grouped.entries()) {
      entries.sort((a, b) => compareDealSortEntries(a, b, mode, lowestFirst));
      const sortedNodes = entries.map((entry) => entry.node);
      const memberNodes = new Set(sortedNodes);
      const currentNodes = [...parent.children].filter((node) => memberNodes.has(node));
      if (sortedNodes.some((node, index) => currentNodes[index] !== node)) {
        sortedNodes.forEach((node) => parent.appendChild(node));
      }
    }
  }

  function sortBrowseOfferFilterOptions(options) {
    return [...(options || [])].sort((a, b) =>
      (b.rate || 0) - (a.rate || 0) ||
      (a.order || 0) - (b.order || 0));
  }

  function browseOfferFilterChoices(cards) {
    const active = latestDealContext.cartSnapshot.active || [];
    const activeSubtotal = active.reduce((sum, item) =>
      sum + Math.max(0, dealNumber(item?.price)), 0);
    const seen = new Set();
    const offerOptions = [];
    const cacheRules = loadDealCache().bulkRules || {};
    for (const [key, rule] of Object.entries(cacheRules)) {
      if (!rule || dealNumber(rule.minCount, 1) <= 1 ||
        cachedBulkRuleDecision(rule) !== rule) continue;
      const value = `activity:${key}`;
      if (seen.has(value)) continue;
      seen.add(value);
      const count = active.filter((item) => item.bulkbuyKey === key).length;
      offerOptions.push({
        value,
        label: `平台活动｜${bulkRuleLabel(rule)}｜${count >= rule.minCount ? "已满" : "已有"}${count}/${rule.minCount}`,
        rate: dealNumber(rule.discountRate),
        order: offerOptions.length,
      });
    }
    for (const coupon of latestDealContext.coupons) {
      const value = `coupon:${coupon.groupKey || coupon.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      const count = active.filter((item) => couponMatchesDealProduct(coupon, item)).length;
      const sample = cards
        .map(({ id }) => dealInsightById.get(String(id).toUpperCase())?.product)
        .find((product) => product && couponMatchesDealProduct(coupon, product));
      const rate = couponEquivalentRate(coupon, sample || active[0] || { price: 1 });
      const progress = [];
      if (coupon.minCount > 1) {
        progress.push(`${count >= coupon.minCount ? "已满" : "已有"}${count}/${coupon.minCount}部`);
      }
      if (coupon.minSpend > 0) {
        progress.push(`${activeSubtotal >= coupon.minSpend ? "已满" : "已有"}${Math.round(activeSubtotal).toLocaleString("ja-JP")}/${Math.round(coupon.minSpend).toLocaleString("ja-JP")}円`);
      }
      if (!progress.length) progress.push("无门槛");
      const categories = couponCategoryLabels(coupon);
      if (!categories.length) categories.push("通用");
      offerOptions.push({
        value,
        label: `${compactCouponBenefitLabel({
          ...coupon,
          equivalentRate: rate,
        })}｜${progress.join("＋")}`,
        categories,
        scope: couponScopeLabel(coupon),
        condition: couponConditionLabel(coupon),
        name: String((Array.isArray(coupon.names) ? coupon.names[0] : coupon.name) || ""),
        rate,
        order: offerOptions.length,
      });
    }
    // 同力度同进度的券折叠后可能完全同名，补上适用范围或券名再排序。
    const couponOptions = offerOptions.filter((option) =>
      option.value.startsWith("coupon:"));
    disambiguateCouponOptionLabels(couponOptions).forEach((label, index) => {
      couponOptions[index].label = label;
    });
    const sorted = sortBrowseOfferFilterOptions(offerOptions).map(
      ({ value, label, categories }) => ({ value, label, categories }),
    );
    return {
      activities: sorted.filter((option) => option.value.startsWith("activity:")),
      coupons: sorted.filter((option) => option.value.startsWith("coupon:")),
    };
  }

  function browseControlsInsertionBefore(group, controls) {
    const next = group?.nextSibling || null;
    return next === controls ? controls.nextSibling : next;
  }

  function findBrowseControlsAnchor(cards) {
    const nativeSort = [...document.querySelectorAll([
      "select[name*='sort']",
      ".sort_box select",
      ".search_result_sort select",
      "[class*='sort'] select",
    ].join(","))].find((select) => !select.closest(".dltracker-browse-controls"));
    if (nativeSort?.parentElement) {
      const group = nativeSort.closest(
        ".sort_box, .search_result_sort, [class*='sort'], label",
      ) || nativeSort.parentElement;
      if (group.parentElement) {
        const controls = document.querySelector(".dltracker-browse-controls");
        return {
          parent: group.parentElement,
          before: browseControlsInsertionBefore(group, controls),
        };
      }
    }
    const first = cards[0]?.node;
    const list = first?.parentElement;
    if (list?.parentElement) {
      return { parent: list.parentElement, before: list };
    }
    return list ? { parent: list, before: first } : null;
  }

  function resolveBrowseOfferFilterState(cards, resetMissing = true) {
    const choices = browseOfferFilterChoices(cards);
    const filters = getBrowseOfferFilters();
    const activityValid = !filters.activity || choices.activities.some((option) =>
      option.value === filters.activity);
    const couponValid = !filters.coupon || choices.coupons.some((option) =>
      option.value === filters.coupon);
    if (resetMissing && (!activityValid || !couponValid)) {
      const next = {
        activity: activityValid ? filters.activity : "",
        coupon: couponValid ? filters.coupon : "",
      };
      setBrowseOfferFilters(next.activity, next.coupon);
      showDealToast("已选优惠券或平台活动已失效，已取消对应筛选", false, 5000);
      return { choices, filters: next };
    }
    return { choices, filters };
  }

  function syncBrowseOfferFilterButtons(cards, resetMissing = true) {
    const { choices, filters } = resolveBrowseOfferFilterState(cards, resetMissing);
    const selected = [filters.activity, filters.coupon].filter(Boolean);
    const labels = [...choices.activities, ...choices.coupons]
      .filter((option) => selected.includes(option.value))
      .map((option) => option.label);
    for (const button of document.querySelectorAll(".dltracker-offer-filter-button")) {
      button.textContent = `优惠券和平台活动${selected.length ? `（已选${selected.length}项）` : ""}`;
      button.title = labels.length ? labels.join("\n") : "未选择平台活动或优惠券";
      button.classList.toggle("is-active", selected.length > 0);
    }
  }

  function closeBrowseOfferFilterDialog() {
    const overlay = document.querySelector(".dltracker-offer-filter-overlay");
    if (!overlay) return;
    overlay.remove();
    unlockReachDialogScroll();
  }

  function browseOfferFilterCardsForPage() {
    return isCartPage(location.href)
      ? buyLaterBrowseCards()
      : collectBrowseCards().filter(({ cartItem }) => !cartItem);
  }

  function createBrowseOfferFilterSelect(label, emptyLabel, options, selected) {
    const wrap = document.createElement("label");
    wrap.className = "dltracker-offer-filter-field";
    const title = document.createElement("strong");
    title.textContent = label;
    const select = document.createElement("select");
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = emptyLabel;
    select.appendChild(empty);
    for (const option of options) {
      const node = document.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      select.appendChild(node);
    }
    select.value = options.some((option) => option.value === selected) ? selected : "";
    wrap.append(title, select);
    return { wrap, select };
  }

  function orderedCouponCategories(options) {
    const seen = [];
    for (const option of options || []) {
      for (const category of option?.categories || []) {
        if (!seen.includes(category)) seen.push(category);
      }
    }
    const order = new Map(COUPON_CATEGORY_DISPLAY_ORDER.map(
      (label, index) => [label, index],
    ));
    return seen.sort((a, b) =>
      (order.get(a) ?? order.size + seen.indexOf(a)) -
      (order.get(b) ?? order.size + seen.indexOf(b)));
  }

  // 券下拉框只列勾选类别的券；已生效的筛选值始终保留在列表里，
  // 避免“不选择优惠券”的视觉状态与实际生效的筛选不一致。
  function renderCouponFilterOptions(select, options, checked, selected) {
    const visible = (options || []).filter((option) =>
      option.value === selected ||
      (option.categories || []).some((category) => checked.has(category)));
    const previous = select.value;
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "不选择优惠券";
    select.replaceChildren(empty);
    for (const option of visible) {
      const node = document.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      select.appendChild(node);
    }
    select.value = visible.some((option) => option.value === previous)
      ? previous
      : (visible.some((option) => option.value === selected) ? selected : "");
  }

  function createCouponFilterField(options, selected) {
    const wrap = document.createElement("div");
    wrap.className = "dltracker-offer-filter-field";
    const head = document.createElement("div");
    head.className = "dltracker-offer-filter-head";
    const title = document.createElement("strong");
    title.textContent = "优惠券";
    const chips = document.createElement("div");
    chips.className = "dltracker-coupon-category-checks";
    head.append(title, chips);
    const select = document.createElement("select");
    wrap.append(head, select);

    const saved = getCouponCategoryChecks();
    const checked = new Set(saved === null ? DEFAULT_COUPON_CATEGORY_CHECKS : saved);
    const renderOptions = () =>
      renderCouponFilterOptions(select, options, checked, selected);
    for (const category of orderedCouponCategories(options)) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = category;
      input.checked = checked.has(category);
      input.addEventListener("change", () => {
        if (input.checked) checked.add(category);
        else checked.delete(category);
        setCouponCategoryChecks(checked);
        renderOptions();
      });
      label.append(input, document.createTextNode(category));
      chips.appendChild(label);
    }
    renderOptions();
    return { wrap, select };
  }

  function openBrowseOfferFilterDialog() {
    let cards = [];
    let resolved = { choices: { activities: [], coupons: [] }, filters: {} };
    try {
      cards = browseOfferFilterCardsForPage();
      resolved = resolveBrowseOfferFilterState(cards, false);
    } catch (error) {
      console.error(`[${APP_NAME}] offer filter choices failed:`, error);
      showDealToast("筛选选项读取失败，请刷新页面重试", true);
      return;
    }
    const { choices, filters } = resolved;
    closeReachDialog();
    closeBrowseOfferFilterDialog();
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay dltracker-offer-filter-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeBrowseOfferFilterDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-offer-filter-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeBrowseOfferFilterDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "优惠券和平台活动";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeBrowseOfferFilterDialog);
    header.append(title, close);
    const form = document.createElement("form");
    form.className = "dltracker-reach-dialog-body dltracker-offer-filter-form";
    const activityField = createBrowseOfferFilterSelect(
      "平台活动",
      "不选择平台活动",
      choices.activities,
      filters.activity,
    );
    const couponField = createCouponFilterField(choices.coupons, filters.coupon);
    const hint = document.createElement("p");
    hint.textContent = "勾选类别可缩小券列表，全不勾等于不选券；活动和优惠券同时选择时，只显示两项都适用的作品；两项都不选则显示全部作品。";
    const actions = document.createElement("div");
    actions.className = "dltracker-offer-filter-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", closeBrowseOfferFilterDialog);
    const apply = document.createElement("button");
    apply.type = "submit";
    apply.className = "is-primary";
    apply.textContent = "应用筛选";
    actions.append(cancel, apply);
    form.append(activityField.wrap, couponField.wrap, hint, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      setBrowseOfferFilters(activityField.select.value, couponField.select.value);
      closeBrowseOfferFilterDialog();
      syncBrowseOfferFilterButtons(cards);
      if (isCartPage(location.href)) void sortBuyLaterItems();
      else void applyBrowseSortAndFilter();
    });
    dialog.append(header, form);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
  }

  function injectBrowseControls(resetMissing = true) {
    if (isCartPage(location.href) || isProductPage(location.href)) return;
    const cards = collectBrowseCards();
    if (!cards.length) return;
    const anchor = findBrowseControlsAnchor(cards);
    if (!anchor) return;
    let controls = document.querySelector(".dltracker-browse-controls");
    if (!controls) {
      controls = document.createElement("div");
      controls.className = "dltracker-browse-controls";
      const sortLabel = document.createElement("label");
      sortLabel.textContent = "优惠助手排序 ";
      const sort = document.createElement("select");
      sort.className = "dltracker-browse-sort";
      sort.innerHTML = `
        <option value="${BROWSE_SORT_MODE_NATIVE}">保持 DLsite 当前顺序</option>
        <option value="${BUY_LATER_SORT_MODE_DISCOUNT}">当前平台折扣</option>
        <option value="${BUY_LATER_SORT_MODE_PRICE}">当前价格由低到高</option>
        <option value="${BUY_LATER_SORT_MODE_PLATFORM_EXPIRY}">平台折扣失效时间</option>
      `;
      sort.value = getBrowseSortMode();
      sort.addEventListener("change", () => {
        setBrowseSortMode(sort.value);
        void applyBrowseSortAndFilter();
      });
      sortLabel.appendChild(sort);
      const offerFilterButton = document.createElement("button");
      offerFilterButton.type = "button";
      offerFilterButton.className = "dltracker-offer-filter-button";
      offerFilterButton.textContent = "优惠券和平台活动";
      const accountButton = document.createElement("button");
      accountButton.type = "button";
      accountButton.className = "dltracker-account-info-button";
      accountButton.textContent = "账号信息";
      controls.append(createLowestFirstToggle(() => void applyBrowseSortAndFilter()),
        createCouponDetailsToggle(), sortLabel, offerFilterButton, accountButton);
    }
    if (anchor.before !== controls &&
      (controls.parentElement !== anchor.parent ||
        controls.nextSibling !== anchor.before)) {
      anchor.parent.insertBefore(controls, anchor.before);
    }
    const sort = controls.querySelector(".dltracker-browse-sort");
    if (sort) sort.value = getBrowseSortMode();
    const lowestToggle = controls.querySelector(".dltracker-lowest-first-toggle input");
    if (lowestToggle) lowestToggle.checked = isLowestFirstEnabled();
    const couponToggle = controls.querySelector(".dltracker-coupon-details-toggle input");
    if (couponToggle) couponToggle.checked = isCouponDetailsEnabled();
    let purchasedButton = controls.querySelector(".dltracker-hide-purchased-button");
    if (!purchasedButton) {
      purchasedButton = document.createElement("button");
      purchasedButton.type = "button";
      purchasedButton.className = "dltracker-hide-purchased-button";
      controls.appendChild(purchasedButton);
    }
    let cartedButton = controls.querySelector(".dltracker-hide-carted-button");
    if (!cartedButton) {
      cartedButton = document.createElement("button");
      cartedButton.type = "button";
      cartedButton.className = "dltracker-hide-carted-button";
      controls.appendChild(cartedButton);
    }
    syncBrowseAccountVisibilityButtons();
    syncBrowseOfferFilterButtons(cards, resetMissing);
  }

  function detailProductFromDom(id) {
    const ga = document.querySelector(
      `.ga4_event_item_${id}, [class*="ga4_event_item_"][data-price]`,
    );
    const rawPrice = ga?.getAttribute("data-price");
    const parsedPrice = rawPrice !== null && rawPrice !== undefined && String(rawPrice).trim() !== ""
      ? dealNumber(rawPrice, NaN) : parseCurrentPrice();
    const priceKnown = Number.isFinite(parsedPrice) && parsedPrice >= 0;
    const price = priceKnown ? parsedPrice : 0;
    const officialPrice = dealNumber(
      ga?.getAttribute("data-official_price") || ga?.getAttribute("data-official-price"),
      price,
    );
    const bulkHref = document.querySelector('a[href*="/campaign/bulkbuy/=/key/"]')?.getAttribute("href") || "";
    const bulkMatch = bulkHref.match(/\/key\/([^/?#]+)/i);
    return {
      id,
      price,
      priceKnown,
      officialPrice,
      makerId: ga?.getAttribute("data-maker_id") || ga?.getAttribute("data-maker-id") || "",
      siteId: location.pathname.split("/").filter(Boolean)[0] || "",
      workType: ga?.getAttribute("data-work_type") || ga?.getAttribute("data-work-type") || "",
      customGenres: [],
      bulkbuyKey: bulkMatch ? decodeURIComponent(bulkMatch[1]) : "",
      alternateIds: [],
    };
  }

  function appendJpyPrice(host, product) {
    if (!host || !product?.price) return;
    const priceSelectors = [
      ".work_price.discount",
      ".work_price",
      ".c-purchaseBox__value",
      ".app-price",
      "[data-testid*='price']",
    ];
    const descendants = priceSelectors
      .flatMap((selector) => [...host.querySelectorAll(selector)]);
    const localizedCurrency = /RMB|CNY|CN\s*¥|人民币|USD|US\s*\$|EUR|€|KRW|₩/i;
    const localizedSymbol = /[¥￥]/;
    const isChinesePage = /^zh(?:-|$)/i.test(document.documentElement.lang || "") ||
      /^zh(?:-|$)/i.test(navigator.language || "");
    const target = descendants.find((element) => {
      const text = element.textContent || "";
      return localizedCurrency.test(text) || (isChinesePage && localizedSymbol.test(text));
    }) || descendants[0] || host;
    const visible = target.textContent || "";
    if (host.querySelector(".dltracker-jpy-price")) return;
    const showsLocalizedPrice = localizedCurrency.test(visible) ||
      (isChinesePage && localizedSymbol.test(visible));
    if (!showsLocalizedPrice && /\bJPY\b|円/i.test(visible)) return;
    const label = document.createElement("span");
    label.className = "dltracker-jpy-price";
    label.textContent = `${Math.round(product.price).toLocaleString("ja-JP")}円`;
    target.appendChild(label);
  }

  // <deal-insight-format-core>
  function compactOff(rate, prefix = "") {
    return `${prefix}${Math.round(dealNumber(rate))}OFF`;
  }

  const PARTIAL_REASON_ORDER = ["coupon", "cart", "metadata", "activity"];
  const PARTIAL_REASON_LABELS = {
    coupon: "优惠券",
    cart: "购物车快照",
    metadata: "作品信息",
    activity: "平台活动",
  };
  const PARTIAL_REASON_HINTS = {
    coupon: "优惠券：列表读取失败，可能有券未参与计算",
    cart: "购物车快照：满减和件数门槛无法确认",
    metadata: "作品信息：限定社团/站点/类型的券无法判断",
    activity: "平台活动：存在多件活动但规则未读到",
  };

  function insightPartialReasonKeys(insight, extraReasons = []) {
    const owned = new Set([
      ...(Array.isArray(insight?.partialReasons) ? insight.partialReasons : []),
      ...(Array.isArray(extraReasons) ? extraReasons : []),
    ]);
    return PARTIAL_REASON_ORDER.filter((key) => owned.has(key));
  }

  function partialReasonLabels(insight, extraReasons = []) {
    return insightPartialReasonKeys(insight, extraReasons)
      .map((key) => PARTIAL_REASON_LABELS[key])
      .join("、");
  }

  function partialReasonText(insight, extraReasons = []) {
    const labels = partialReasonLabels(insight, extraReasons);
    return labels ? `部分优惠未确认：${labels}` : "部分优惠未确认";
  }

  function partialReasonTitle(insight, extraReasons = []) {
    return insightPartialReasonKeys(insight, extraReasons)
      .map((key) => PARTIAL_REASON_HINTS[key])
      .join("\n");
  }

  function applyPartialReasonText(element, insight, extraReasons = []) {
    element.textContent = partialReasonText(insight, extraReasons);
    const title = partialReasonTitle(insight, extraReasons);
    if (title) element.title = title;
  }

  function contextPartialExtraReasons(snapshot = latestDealContext.cartSnapshot) {
    return [
      ...(Array.isArray(latestDealContext.partialReasons)
        ? latestDealContext.partialReasons
        : []),
      ...(snapshot?.loaded ? [] : ["cart"]),
    ];
  }

  function compactCouponCondition(option, includeProgress = false) {
    const parts = [];
    if (option.minCount > 1) {
      let text = `${option.minCount}部起用`;
      if (includeProgress) {
        text += option.countShortfall > 0
          ? `（还差${option.countShortfall}部）`
          : "（已满足）";
      }
      parts.push(text);
    }
    if (option.minSpend > 0) {
      let text = `满${Math.round(option.minSpend).toLocaleString("ja-JP")}日元`;
      if (includeProgress) {
        text += option.spendShortfall > 0
          ? `（还差${Math.round(option.spendShortfall).toLocaleString("ja-JP")}日元）`
          : "（已满足）";
      }
      parts.push(text);
    }
    return parts.length ? parts.join("＋") : "无门槛";
  }

  function chinaExpiryText(value, earliest = false) {
    if (!value) return "到期时间未确认";
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(value));
    const pick = (type) => parts.find((part) => part.type === type)?.value || "";
    return `${earliest ? "最早" : ""}${Number(pick("month"))}月${Number(pick("day"))}日 ${pick("hour")}:${pick("minute")}中国时间到期`;
  }

  function compactCouponExpiry(option) {
    const expiries = new Set((option.originals || [])
      .map((original) => original.expiresAt)
      .filter(Boolean));
    return chinaExpiryText(option.earliestExpiry, expiries.size > 1);
  }

  function compactCouponUsage(option) {
    if (option.repeatable) return "无限使用";
    if (option.usageLimit > 0) {
      return `${option.instances}张，已用${option.usageCount}/${option.usageLimit}`;
    }
    return `${option.instances}张，每张1次`;
  }

  function compactCouponListLabel(option) {
    const condition = option.minCount > 1
      ? `${option.minCount}部起用`
      : option.minSpend > 0
        ? `满${Math.round(option.minSpend)}`
        : "";
    return `${compactOff(option.equivalentRate, "券")}${condition ? `·${condition}` : ""}`;
  }

  // 与官网券列表筛选项对应的站点分区；未收录的码原样大写显示，
  // 便于发现 DLsite 新增分区而不至于静默丢失。
  const COUPON_SITE_CATEGORY_LABELS = {
    maniax: "同人",
    home: "全年龄",
    comic: "漫画",
    books: "漫画",
    pro: "游戏",
    app: "手机游戏",
    appx: "手机游戏",
    girls: "女性向",
    girlspro: "女性向",
    girlsdrama: "女性向",
    bl: "女性向",
    blpro: "女性向",
    bldrama: "女性向",
    soft: "软件",
    eng: "英文",
    ai: "AI生成",
  };

  // 多选框与首次默认勾选：只默认同人+女性向，其余类别需要用户手动勾选。
  const COUPON_CATEGORY_DISPLAY_ORDER = [
    "同人", "漫画", "游戏", "手机游戏", "AI生成", "女性向", "通用",
  ];
  const DEFAULT_COUPON_CATEGORY_CHECKS = ["同人", "女性向"];

  function couponCategoryLabels(coupon) {
    const siteIds = Array.isArray(coupon?.siteIds) ? coupon.siteIds : [];
    const distributed = Array.isArray(coupon?.distributeTargets)
      ? coupon.distributeTargets
      : [];
    const labels = [];
    for (const code of siteIds.length ? siteIds : distributed) {
      const key = dealNormalizedSite(code);
      if (!key) continue;
      const label = COUPON_SITE_CATEGORY_LABELS[key] || key.toUpperCase();
      if (!labels.includes(label)) labels.push(label);
    }
    return labels;
  }

  // 比类别更细的适用范围，用来区分同力度、同类别但范围不同的两张券。
  const COUPON_SCOPE_LABELS = {
    girls: "TL",
    girlspro: "TL",
    girlsdrama: "TL",
    bl: "BL",
    blpro: "BL",
    bldrama: "BL",
    maniax: "同人",
    comic: "漫画",
    books: "漫画",
    pro: "游戏",
    app: "手机游戏",
    appx: "手机游戏",
    home: "全年龄",
    soft: "软件",
    eng: "英文",
    ai: "AI",
  };

  function couponScopeLabel(coupon) {
    const siteIds = Array.isArray(coupon?.siteIds) ? coupon.siteIds : [];
    const distributed = Array.isArray(coupon?.distributeTargets)
      ? coupon.distributeTargets
      : [];
    const labels = [];
    for (const code of siteIds.length ? siteIds : distributed) {
      const label = COUPON_SCOPE_LABELS[dealNormalizedSite(code)];
      if (label && !labels.includes(label)) labels.push(label);
    }
    return labels.join("/");
  }

  const COUPON_CONDITION_LABELS = {
    "": "全作品",
    all: "全作品",
    all_product: "全作品",
    product_all: "全作品",
    payment: "全作品",
    id_all: "指定作品",
    common: "指定社团",
    site_ids: "指定站点",
    custom_genre: "指定分类",
    worktype: "指定类型",
  };

  function couponConditionLabel(coupon) {
    const type = String(coupon?.conditionType || "").toLowerCase();
    return COUPON_CONDITION_LABELS[type] || "";
  }

  // 两条券折叠后显示完全一样时，依次用适用范围、适用范围+条件、券名区分，
  // 否则用户会把两张不同的券当成重复项。
  function disambiguateCouponOptionLabels(options) {
    const list = Array.isArray(options) ? options : [];
    const base = list.map((option) => String(option?.label || ""));
    const suffixes = list.map(() => "");
    const levels = [
      (option) => option?.scope,
      (option) => [option?.scope, option?.condition].filter(Boolean).join("·"),
      (option) => option?.name,
    ];
    for (const level of levels) {
      const labels = base.map((text, index) =>
        suffixes[index] ? `${text}｜${suffixes[index]}` : text);
      const counts = new Map();
      for (const label of labels) {
        counts.set(label, (counts.get(label) || 0) + 1);
      }
      if ([...counts.values()].every((count) => count < 2)) return labels;
      list.forEach((option, index) => {
        if ((counts.get(labels[index]) || 0) < 2) return;
        const next = String(level(option) || "").trim().slice(0, 20);
        if (next) suffixes[index] = next;
      });
    }
    return base.map((text, index) =>
      suffixes[index] ? `${text}｜${suffixes[index]}` : text);
  }

  function compactCouponBenefitLabel(option) {
    if (option?.discountType === "fixed") {
      const discount = Math.round(dealNumber(option.discount));
      const benefit = option.minSpend > 0
        ? `满${Math.round(option.minSpend).toLocaleString("ja-JP")}减${discount.toLocaleString("ja-JP")}日元`
        : `减${discount.toLocaleString("ja-JP")}日元`;
      const count = option.minCount > 1 ? `·${option.minCount}部起用` : "";
      return `${benefit}${count}`;
    }
    const benefit = `${Math.round(dealNumber(option.discount, option.equivalentRate))}OFF`;
    const threshold = option.minCount > 1
      ? `·${option.minCount}部起用`
      : option.minSpend > 0
        ? `·满${Math.round(option.minSpend).toLocaleString("ja-JP")}日元`
        : "";
    const cap = option.maxDiscount > 0
      ? `·最高减${Math.round(option.maxDiscount).toLocaleString("ja-JP")}日元`
      : "";
    return `${benefit}${threshold}${cap}`;
  }

  // 活动标签：比例型显示 OFF，定额型显示真实合计价（如 3件999円）。
  function bulkRuleLabel(rule) {
    const bundle = bulkRuleBundle(rule);
    if (bundle) {
      return `${bundle.size}件${Math.round(bundle.total).toLocaleString("ja-JP")}円`;
    }
    return `${Math.max(2, Math.round(dealNumber(rule?.minCount, 3)))}件${compactOff(rule?.discountRate)}`;
  }

  function bestReachColorClass(bestPrice, lowestPrice) {
    return Number.isFinite(bestPrice) &&
      Number.isFinite(lowestPrice) && bestPrice <= lowestPrice
      ? "dltracker-best-reach-gold"
      : "dltracker-best-reach-bluegray";
  }
  // </deal-insight-format-core>

  function currencyRateFromProducts(products) {
    const rates = [];
    for (const product of Array.isArray(products) ? products : []) {
      const yen = dealNumber(product?.currencyJpyPrice ?? product?.price);
      const cny = dealNumber(product?.cnyPrice);
      if (!(yen > 0 && cny > 0)) continue;
      const rate = cny / yen;
      if (rate > 0.025 && rate < 0.15) rates.push(rate);
    }
    if (!rates.length) return null;
    rates.sort((a, b) => a - b);
    const middle = Math.floor(rates.length / 2);
    return rates.length % 2 ? rates[middle] : (rates[middle - 1] + rates[middle]) / 2;
  }

  function dealMoney(value, cnyRate = null) {
    const yen = toYen(value);
    return Number.isFinite(cnyRate) && cnyRate > 0
      ? `${yen} ≈${(Math.round(value) * cnyRate).toFixed(2)}元`
      : yen;
  }

  // 活动页请求按 BULK_RULE_FETCH_CONCURRENCY 并发；attemptedKeys 记录实际
  // 尝试过的 key（含失败），shouldStop/onProgress 供重算流水线停止与汇报。
  async function bulkRuleMapForProducts(products, options = {}) {
    const attemptedKeys = options.attemptedKeys instanceof Set
      ? options.attemptedKeys
      : null;
    const shouldStop = typeof options.shouldStop === "function"
      ? options.shouldStop
      : () => false;
    const onProgress = typeof options.onProgress === "function"
      ? options.onProgress
      : null;
    const rules = new Map();
    rules.inactiveKeys = new Set();
    rules.unknownReasons = new Map();
    const seen = new Set();
    const queue = [];
    for (const product of Array.isArray(products) ? products : []) {
      const key = String(product?.bulkbuyKey || "");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      queue.push({ key, product });
    }
    let finished = 0;
    await mapWithConcurrency(
      queue,
      BULK_RULE_FETCH_CONCURRENCY,
      async ({ key, product }) => {
        if (shouldStop() || requestSessionStopped()) return;
        attemptedKeys?.add(key);
        const insightRule = dealInsightById.get(
          String(product.id || "").toUpperCase())?.bulkRule;
        const rule = bulkRuleIsActive(insightRule) ? insightRule : await ensureBulkRule(product);
        if (rule && bulkRuleIsActive(rule)) {
          rules.set(key, rule);
        } else {
          const cached = loadDealCache().bulkRules[key];
          const fresh = bulkRuleRefreshAfter(cached) > Date.now();
          const expiry = Number(cached?.expiresAt);
          const confirmedEnded = fresh && (cached?.inactiveReason === "ended" ||
            (!cached?.unavailable && Number.isFinite(expiry) && expiry > 0 && expiry <= Date.now()));
          if (confirmedEnded) rules.inactiveKeys.add(key);
          else rules.unknownReasons.set(key, cached?.inactiveReason === "request-failed"
            ? "活动请求未成功" : "活动规则或结束时间尚未确认");
        }
        finished += 1;
        onProgress?.(finished, queue.length);
      },
    );
    return rules;
  }

  function platformSubtotalWithBulkRules(products, rules = new Map()) {
    const cart = Array.isArray(products) ? products : [];
    const groups = new Map();
    let total = 0;
    for (const product of cart) {
      const key = String(product?.bulkbuyKey || "");
      if (!key || !rules.get(key)) {
        total += Math.max(0, dealNumber(product?.price));
        continue;
      }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(product);
    }
    for (const [key, items] of groups) {
      total += bulkRuleGroupTotal(items, rules.get(key));
    }
    return total;
  }

  function plannerItemsFromProducts(products, rules, theoretical = false) {
    return (Array.isArray(products) ? products : []).map((product) => {
      const currentPrice = Math.max(0, dealNumber(product?.price));
      const officialPrice = Math.max(currentPrice, dealNumber(product?.officialPrice, currentPrice));
      const rule = rules.get(String(product?.bulkbuyKey || ""));
      const bundle = bulkRuleBundle(rule);
      const bulkPrice = bundle
        ? Math.round(bundle.total / bundle.size)
        : rule?.discountRate
          ? Math.round(officialPrice * (1 - dealNumber(rule.discountRate) / 100))
          : null;
      return {
        id: String(product?.id || "").toUpperCase(),
        title: String(product?.title || product?.id || "未命名作品"),
        regularPrice: currentPrice,
        setPrice: Number.isFinite(bulkPrice) ? bulkPrice : null,
        setGroup: rule ? String(product?.bulkbuyKey || "") : "",
        setMinCount: theoretical ? 1 : Math.max(2, dealNumber(rule?.minCount, 3)),
        // 定额型按整组计价：理论价用均摊单件价，实际报价由整组函数处理余数。
        bundleSize: bundle && !theoretical ? bundle.size : 0,
        bundleTotal: bundle && !theoretical ? bundle.total : 0,
        setAutomatic: !theoretical,
        setCouponCompatible: false,
      };
    });
  }

  function plannerCouponsFromDeals(coupons, products, theoretical = false) {
    const result = [];
    for (const coupon of Array.isArray(coupons) ? coupons : []) {
      if (coupon.ruleIssues?.length || coupon.remainingUses === 0 || !couponIsCurrent(coupon)) continue;
      const eligibleIds = products
        .filter((product) => couponMatchesDealProduct(coupon, product))
        .map((product) => String(product.id).toUpperCase());
      if (!eligibleIds.length) continue;
      result.push({
        id: coupon.groupKey || coupon.id,
        name: (coupon.names?.length ? coupon.names.join(" / ") : coupon.name) || compactCouponListLabel({
          ...coupon,
          equivalentRate: couponEquivalentRate(coupon, products[0]),
        }),
        sourceCouponIds: coupon.ids || [coupon.id],
        expiresAt: coupon.earliestExpiry || coupon.expiresAt,
        type: coupon.discountType,
        value: coupon.discount,
        minSpend: coupon.minSpend,
        minEligibleCount: coupon.minCount,
        maxDiscount: coupon.maxDiscount || 0,
        scope: "all",
        minSpendScope: "order",
        stackMode: "after",
        allEligible: false,
        requireAllEligible: true,
        bulkStackable: coupon.bulkStackable === true,
        repeatable: coupon.repeatable && !Number.isFinite(coupon.remainingUses),
        maxUses: Number.isFinite(coupon.remainingUses)
          ? coupon.remainingUses : coupon.repeatable ? Number.POSITIVE_INFINITY : coupon.instances || 1,
        eligibleIds,
      });
    }
    return result;
  }

  function pruneDominatedPlannerCoupons(coupons) {
    const list = Array.isArray(coupons) ? coupons : [];
    const eligibilityKey = (coupon) => [
      coupon.type,
      coupon.minSpend,
      coupon.minEligibleCount,
      coupon.scope,
      coupon.minSpendScope,
      coupon.stackMode,
      coupon.requireAllEligible,
      coupon.bulkStackable,
      [...coupon.eligibleIds].sort().join(","),
    ].join("|");
    const capAtLeast = (candidate, other) =>
      other.maxDiscount <= 0 ||
      (candidate.maxDiscount > 0 && other.maxDiscount >= candidate.maxDiscount);
    return list.filter((coupon, index) => !list.some((other, otherIndex) => {
      if (index === otherIndex || !other.repeatable) return false;
      if (eligibilityKey(coupon) !== eligibilityKey(other)) return false;
      if (other.value < coupon.value || !capAtLeast(coupon, other)) return false;
      return other.value > coupon.value || other.maxDiscount !== coupon.maxDiscount ||
        String(other.id) < String(coupon.id);
    }));
  }

  async function calculateCartPlans(products, coupons) {
    const selected = Array.isArray(products) ? products : [];
    const invalid = selected.filter((product) => !product?.id || product.priceKnown === false ||
      !Number.isFinite(dealNumber(product?.price, NaN)) || dealNumber(product.price) < 0);
    if (invalid.length) return { empty: false, blocked: true, exact: false,
      products: selected, currentPlan: null, orderPlans: [], currentBestTotal: null,
      optimality: "unavailable", excludedCouponCount: 0,
      limitations: [`${invalid.length} 部作品的日元价格尚未确认，暂不生成购买清单`] };
    const active = selected;
    if (!active.length) {
      return {
        empty: true,
        platformTotal: 0,
        currentBestTotal: 0,
        theoreticalTotal: 0,
        exact: true,
        splitPlan: null,
        orderPlans: [], limitations: [], optimality: "exact", excludedCouponCount: 0,
      };
    }
    const rules = await bulkRuleMapForProducts(active);
    const unresolvedActivities = new Map();
    for (const product of active) {
      const key = String(product.bulkbuyKey || "");
      if (key && !rules.has(key) && !rules.inactiveKeys?.has(key)) {
        if (!unresolvedActivities.has(key)) unresolvedActivities.set(key, []);
        unresolvedActivities.get(key).push(product.id);
      }
    }
    if (unresolvedActivities.size) return { empty: false, blocked: true, exact: false,
      products: active, rules, currentPlan: null, orderPlans: [], currentBestTotal: null,
      optimality: "unavailable", excludedCouponCount: 0,
      limitations: [...unresolvedActivities].map(([key, ids]) =>
        `${ids.join("、")}：${rules.unknownReasons?.get(key) || "多件活动规则尚未确认"}（${key}），暂不生成购买清单`) };
    const items = plannerItemsFromProducts(active, rules, false);
    const plannerCoupons = pruneDominatedPlannerCoupons(
      plannerCouponsFromDeals(coupons, active, false),
    );
    const excluded = (Array.isArray(coupons) ? coupons : []).filter((coupon) =>
      coupon.ruleIssues?.length || coupon.remainingUses === 0 || !couponIsCurrent(coupon));
    const limitations = excluded.map((coupon) => `${coupon.name || coupon.id}：${
      coupon.ruleIssues?.join("；") || (coupon.remainingUses === 0 ? "使用次数已用完" : "已过期")}，未参与规划`);
    if (rules.size && plannerCoupons.some((coupon) => !coupon.bulkStackable)) {
      limitations.push("多件活动与优惠券的叠加未经确认时，不把两者叠加计价；请以官方券说明与结算页为准");
    }
    const exact = items.length <= DEAL_PLANNER_MAX_ITEMS &&
      plannerCoupons.length <= DEAL_PLANNER_MAX_COUPONS;
    const platformTotal = items.reduce((sum, item) => sum + item.regularPrice, 0);
    const singleQuote = quoteBestSingleOrder(items, plannerCoupons);
    const currentPlan = exact ? optimizeDealPlan(items, plannerCoupons) : null;
    const currentBestTotal = currentPlan?.total ?? singleQuote.total;
    // 不再把取消门槛后的虚构金额称作整车最低。旧字段保留给现有消费者。
    const theoreticalPlan = currentPlan;
    const theoreticalTotal = currentBestTotal;
    if (!exact) limitations.push(`超过精确分单范围（${DEAL_PLANNER_MAX_ITEMS} 部/${DEAL_PLANNER_MAX_COUPONS} 种券），仅比较合法单笔报价，不保证全局最低`);
    const orderPlans = [{ kind: exact ? "best" : "single", label: exact ? "已确认规则内最低总价" : "单笔可行方案",
      total: currentBestTotal, orders: currentPlan?.orders || [singleQuote], exact }];
    if (currentPlan?.orders.length > 1) orderPlans.push({ kind: "single", label: "少操作：合为一单",
      total: singleQuote.total, orders: [singleQuote], exact: true });
    return {
      empty: false,
      products: active,
      rules,
      items,
      plannerCoupons,
      platformTotal,
      singleQuote,
      currentPlan,
      currentBestTotal,
      theoreticalPlan,
      theoreticalTotal,
      exact,
      orderPlans,
      limitations,
      excludedCouponCount: excluded.length,
      optimality: exact ? "exact" : "single-order-only",
      splitPlan: currentPlan && currentPlan.total < singleQuote.total &&
        currentPlan.orders.length > 1 ? currentPlan : null,
    };
  }

  function unmetBundleOffers(products, coupons, rules) {
    const offers = [];
    const active = Array.isArray(products) ? products : [];
    const platformTotal = platformSubtotalWithBulkRules(active, rules);
    for (const [key, rule] of rules.entries()) {
      const eligible = active.filter((product) => product.bulkbuyKey === key);
      const missing = Math.max(0, dealNumber(rule.minCount, 3) - eligible.length);
      if (missing > 0) {
        offers.push({ type: "activity", key, rule, missing, eligible });
      }
    }
    for (const coupon of Array.isArray(coupons) ? coupons : []) {
      const eligible = active.filter((product) => couponMatchesDealProduct(coupon, product));
      const missing = Math.max(0, coupon.minCount - eligible.length);
      if (coupon.minCount > 1 && missing > 0) {
        offers.push({
          type: "coupon",
          key: coupon.groupKey || coupon.id,
          coupon,
          missing,
          missingSpend: Math.max(0, coupon.minSpend - platformTotal),
          targetSpend: coupon.minSpend,
          eligible,
        });
      }
      if (coupon.minSpend > platformTotal && eligible.length >= coupon.minCount) {
        offers.push({
          type: "spend",
          key: coupon.groupKey || coupon.id,
          coupon,
          missingSpend: coupon.minSpend - platformTotal,
          targetSpend: coupon.minSpend,
          eligible,
        });
      }
    }
    return offers;
  }

  function compareRecommendationOrder(a, b) {
    const aOrders = a.map((item) => dealNumber(item.order)).sort((x, y) => x - y);
    const bOrders = b.map((item) => dealNumber(item.order)).sort((x, y) => x - y);
    for (let index = 0; index < Math.min(aOrders.length, bOrders.length); index += 1) {
      if (aOrders[index] !== bOrders[index]) return aOrders[index] - bOrders[index];
    }
    return aOrders.length - bOrders.length;
  }

  function recommendationCombinationFinalTotal(items) {
    return items.reduce((sum, item) =>
      sum + Math.max(0, dealNumber(item.recommendationPrice, item.price)), 0);
  }

  function recommendationCombinationRate(items) {
    const regular = items.reduce((sum, item) => sum + Math.max(
      dealNumber(item.price),
      dealNumber(item.officialPrice, item.price),
    ), 0);
    const final = recommendationCombinationFinalTotal(items);
    return regular > 0 ? (1 - final / regular) * 100 : 0;
  }

  function spendThresholdCombinations(
    items,
    missingSpend,
    limit = 30,
    minimumItems = 0,
  ) {
    const target = Math.max(0, Math.ceil(dealNumber(missingSpend)));
    if (target <= 0 && minimumItems <= 0) return [[]];
    const candidates = (Array.isArray(items) ? items : [])
      .filter((item) => dealNumber(item?.price) > 0);
    if (!candidates.length) return [];

    const minimumCount = Math.max(1, Math.ceil(dealNumber(minimumItems)));
    if (minimumCount > candidates.length) return [];
    // 正价格组合第一次越过门槛时，超额一定小于候选最高价；更大的
    // 小计不可能进入“少超额优先”的前三名，无需保留其 DP 状态。
    const maximumPrice = Math.max(...candidates.map((item) =>
      Math.round(dealNumber(item.price))));
    const minimumCountSubtotal = [...candidates].map((item) => Math.round(dealNumber(item.price)))
      .sort((a, b) => b - a).slice(0, minimumCount).reduce((sum, price) => sum + price, 0);
    const maximumSubtotal = Math.max(target + maximumPrice, minimumCountSubtotal);
    const states = Array.from({ length: candidates.length + 1 }, () => new Map());
    states[0].set(0, []);
    candidates.forEach((item, itemIndex) => {
      const price = Math.round(dealNumber(item.price));
      for (let count = itemIndex + 1; count >= 1; count -= 1) {
        for (const [subtotal, combination] of states[count - 1]) {
          const nextSubtotal = subtotal + price;
          if (nextSubtotal > maximumSubtotal) continue;
          const nextCombination = [...combination, item];
          const existing = states[count].get(nextSubtotal);
          if (!existing ||
            recommendationCombinationFinalTotal(nextCombination) <
              recommendationCombinationFinalTotal(existing) ||
            (recommendationCombinationFinalTotal(nextCombination) ===
              recommendationCombinationFinalTotal(existing) &&
              recommendationCombinationRate(nextCombination) >
                recommendationCombinationRate(existing)) ||
            (recommendationCombinationFinalTotal(nextCombination) ===
              recommendationCombinationFinalTotal(existing) &&
              Math.abs(recommendationCombinationRate(nextCombination) -
                recommendationCombinationRate(existing)) < 0.001 &&
              compareRecommendationOrder(nextCombination, existing) < 0)) {
            states[count].set(nextSubtotal, nextCombination);
          }
        }
      }
    });
    const result = [];
    for (let count = minimumCount; count <= candidates.length; count += 1) {
      result.push(...[...states[count].entries()]
        .filter(([subtotal]) => subtotal >= target)
        .map(([, combination]) => combination));
    }
    return result.sort((a, b) => {
      const aSubtotal = a.reduce((sum, item) => sum + dealNumber(item.price), 0);
      const bSubtotal = b.reduce((sum, item) => sum + dealNumber(item.price), 0);
      return (aSubtotal - target) - (bSubtotal - target) ||
        a.length - b.length ||
        recommendationCombinationFinalTotal(a) -
          recommendationCombinationFinalTotal(b) ||
        recommendationCombinationRate(b) - recommendationCombinationRate(a) ||
        compareRecommendationOrder(a, b);
    }).slice(0, limit);
  }

  function calculationUsesCoupon(calculation, couponKey) {
    const expected = String(couponKey || "");
    const orders = calculation?.currentPlan?.orders?.length
      ? calculation.currentPlan.orders
      : calculation?.singleQuote ? [calculation.singleQuote] : [];
    return orders.some((order) => String(order.couponId || "") === expected);
  }

  function couponIsCurrent(coupon, now = Date.now()) {
    return !dealNumber(coupon?.earliestExpiry || coupon?.expiresAt) ||
      dealNumber(coupon?.earliestExpiry || coupon?.expiresAt) > now;
  }

  function highestRecommendationCoupons(coupons, product) {
    const applicable = (Array.isArray(coupons) ? coupons : [])
      .filter((coupon) => couponIsCurrent(coupon) &&
        couponMatchesDealProduct(coupon, product))
      .map((coupon) => ({
        coupon,
        rate: couponEquivalentRate(coupon, product),
      }));
    const highest = Math.max(0, ...applicable.map((entry) => entry.rate));
    return applicable
      .filter((entry) => Math.abs(entry.rate - highest) < 0.001)
      .map((entry) => entry.coupon);
  }

  function recommendationCouponEligibility(targetCoupon, coupons, product) {
    if (!targetCoupon || !couponIsCurrent(targetCoupon) ||
      !couponMatchesDealProduct(targetCoupon, product)) {
      return { eligible: false, targetRate: 0, tied: [] };
    }
    const targetRate = couponEquivalentRate(targetCoupon, product);
    const applicable = (Array.isArray(coupons) ? coupons : [])
      .filter((coupon) => couponIsCurrent(coupon) &&
        couponMatchesDealProduct(coupon, product));
    return {
      eligible: true,
      targetRate,
      tied: applicable.filter((coupon) =>
        (coupon.groupKey || coupon.id) !==
          (targetCoupon.groupKey || targetCoupon.id) &&
        Math.abs(couponEquivalentRate(coupon, product) - targetRate) < 0.001),
    };
  }

  function targetRecommendationOffers(active, coupons, rules, targetProduct) {
    if (!targetProduct) return [];
    const cart = Array.isArray(active) ? active : [];
    const subtotal = platformSubtotalWithBulkRules(cart, rules);
    const targetRule = rules.get(String(targetProduct.bulkbuyKey || ""));
    const officialPrice = Math.max(
      dealNumber(targetProduct.price),
      dealNumber(targetProduct.officialPrice, targetProduct.price),
    );
    const saleRate = officialPrice > 0
      ? Math.max(0, (1 - dealNumber(targetProduct.price) / officialPrice) * 100)
      : 0;
    const activityCount = targetProduct.bulkbuyKey
      ? cart.filter((product) =>
        product.bulkbuyKey === targetProduct.bulkbuyKey).length
      : 0;
    const targetUnit = bulkRuleUnitPrice(targetRule, targetProduct);
    const activityRate = Number.isFinite(targetUnit) &&
      officialPrice > 0 && targetUnit < officialPrice
      ? (1 - targetUnit / officialPrice) * 100
      : 0;
    const activityMissing = targetRule &&
      activityRate > saleRate + 0.001
      ? Math.max(0, dealNumber(targetRule.minCount, 3) - activityCount)
      : 0;
    const couponOffers = (Array.isArray(coupons) ? coupons : [])
      .filter((coupon) => couponIsCurrent(coupon) && couponMatchesDealProduct(coupon, targetProduct))
      .map((coupon) => {
        const eligible = cart.filter((product) => couponMatchesDealProduct(coupon, product));
        const eligibleCount = eligible.length;
        const missing = Math.max(0, dealNumber(coupon.minCount, 1) - eligibleCount);
        const missingSpend = Math.max(0, dealNumber(coupon.minSpend) -
          platformSubtotalWithBulkRules(eligible, rules));
        if (!missing && !missingSpend) return null;
        return {
          type: missingSpend > 0 ? "spend" : "candidates",
          key: coupon.groupKey || coupon.id,
          coupon,
          missing,
          missingSpend,
          targetSpend: dealNumber(coupon.minSpend),
          needsActivity: activityMissing > 0 && coupon.bulkStackable === true,
          activityKey: activityMissing > 0 && coupon.bulkStackable === true ? targetProduct.bulkbuyKey : "",
          activityRule: activityMissing > 0 && coupon.bulkStackable === true ? targetRule : null,
          activityMissing: coupon.bulkStackable === true ? activityMissing : 0,
        };
      })
      .filter(Boolean);
    if (couponOffers.length) return couponOffers;
    if (activityMissing > 0) {
      return [{
        type: "candidates",
        key: targetProduct.bulkbuyKey,
        coupon: null,
        missing: activityMissing,
        missingSpend: 0,
        targetSpend: 0,
        needsActivity: true,
        activityKey: targetProduct.bulkbuyKey,
        activityRule: targetRule,
        activityMissing,
      }];
    }
    return [];
  }

  function recommendationCandidateMatchesOffer(product, offer, coupons) {
    if (!product?.id || !(dealNumber(product.price) > 0)) return false;
    if (offer.needsActivity && product.bulkbuyKey !== offer.activityKey) return false;
    if (!offer.coupon) return true;
    return recommendationCouponEligibility(
      offer.coupon,
      coupons,
      product,
    ).eligible;
  }

  function recommendationRuleForProduct(product, rules, offer) {
    if (offer?.needsActivity && product.bulkbuyKey === offer.activityKey) {
      return offer.activityRule;
    }
    return rules.get(String(product.bulkbuyKey || "")) ||
      dealInsightById.get(String(product.id || "").toUpperCase())?.bulkRule ||
      null;
  }

  function recommendationCouponRateAtPrice(coupon, product, platformPrice) {
    if (!coupon) return 0;
    if (coupon.discountType === "fixed") {
      if (platformPrice < dealNumber(coupon.minSpend)) return 0;
      return platformPrice > 0 ? dealCouponDiscountAtPrice(coupon, platformPrice) / platformPrice * 100 : 0;
    }
    if (coupon.discountType === "percent") {
      const rawDiscount = platformPrice * Math.min(100, coupon.discount) / 100;
      const discount = coupon.maxDiscount > 0
        ? Math.min(rawDiscount, coupon.maxDiscount)
        : rawDiscount;
      return platformPrice > 0 ? discount / platformPrice * 100 : 0;
    }
    if (!(coupon.minSpend > 0)) {
      return platformPrice > 0
        ? Math.min(100, coupon.discount / platformPrice * 100)
        : 0;
    }
    return couponEquivalentRate(coupon, product);
  }

  function recommendationCandidatePricing(product, offer, coupons, rules) {
    const officialPrice = Math.max(
      dealNumber(product.price),
      dealNumber(product.officialPrice, product.price),
    );
    const saleRate = officialPrice > 0
      ? Math.max(0, (1 - dealNumber(product.price) / officialPrice) * 100)
      : 0;
    const rule = recommendationRuleForProduct(product, rules, offer);
    const activityUnit = bulkRuleUnitPrice(rule, product);
    const activityRate = rule && product.bulkbuyKey && Number.isFinite(activityUnit) &&
      officialPrice > 0 && activityUnit < officialPrice
      ? Math.max(0, (1 - activityUnit / officialPrice) * 100)
      : 0;
    const useActivity = Boolean(rule) &&
      (offer.needsActivity || activityRate > saleRate + 0.001);
    const platformRate = useActivity ? activityRate : saleRate;
    const platformPrice = Math.round(officialPrice * (1 - platformRate / 100));
    const coupon = offer.coupon || highestRecommendationCoupons(coupons, product)[0] || null;
    const couponRate = recommendationCouponRateAtPrice(
      coupon,
      product,
      platformPrice,
    );
    const recommendationPrice = Math.max(
      0,
      Math.round(platformPrice * (1 - couponRate / 100)),
    );
    const totalRate = officialPrice > 0
      ? Math.max(0, (1 - recommendationPrice / officialPrice) * 100)
      : 0;
    const couponState = coupon
      ? recommendationCouponEligibility(coupon, coupons, product)
      : { tied: [] };
    const equalCouponPaths = (couponState.tied || []).filter((item) => {
      const rate = recommendationCouponRateAtPrice(item, product, platformPrice);
      return Math.round(platformPrice * (1 - rate / 100)) === recommendationPrice;
    });
    const alternativeLabels = equalCouponPaths.length
      ? [`同档券：${equalCouponPaths.map((item) => compactCouponListLabel({
          ...item,
          equivalentRate: couponEquivalentRate(item, product),
        })).join("、")}`]
      : [];
    return {
      recommendationPrice,
      totalRate,
      platformRate,
      platformLabel: useActivity
        ? bulkRuleLabel(rule)
        : saleRate > 0 ? `当前${compactOff(saleRate)}` : "无折扣",
      coupon,
      couponLabel: coupon ? compactCouponListLabel({
        ...coupon,
        equivalentRate: couponEquivalentRate(coupon, product),
      }) : "—",
      activityLabel: useActivity
        ? bulkRuleLabel(rule)
        : "—",
      applicableActivityLabel: rule && product.bulkbuyKey && activityRate > 0
        ? bulkRuleLabel(rule)
        : "—",
      alternativeLabels,
    };
  }

  function sortRecommendationCandidates(candidates) {
    return [...candidates].sort((a, b) =>
      dealNumber(b.totalRate) - dealNumber(a.totalRate) ||
      dealNumber(a.recommendationPrice, Infinity) -
        dealNumber(b.recommendationPrice, Infinity) ||
      dealNumber(a.order) - dealNumber(b.order));
  }

  function targetedRecommendationCalculation(products, coupon, rules) {
    const items = plannerItemsFromProducts(products, rules, false);
    const plannerCoupon = coupon
      ? plannerCouponsFromDeals([coupon], products, false)
      : [];
    const quote = quoteBestSingleOrder(items, plannerCoupon);
    return {
      products,
      singleQuote: quote,
      currentPlan: { orders: [quote] },
      currentBestTotal: quote.total,
    };
  }

  function productsWithRecommendationQuote(products, calculation, offer, rules) {
    const finalPrices = recommendationFinalPriceMap(calculation);
    const orders = calculation.currentPlan?.orders || [calculation.singleQuote];
    const lines = new Map(orders.flatMap((order) => (order?.lines || []).map((line) =>
      [String(line.id).toUpperCase(), { ...line, couponName: order.couponName }])));
    return products.map((product) => {
      const id = String(product.id).toUpperCase();
      const line = lines.get(id);
      const officialPrice = Math.max(
        dealNumber(product.price),
        dealNumber(product.officialPrice, product.price),
      );
      const finalPrice = finalPrices.get(id) ?? dealNumber(product.price);
      const saleRate = officialPrice > 0
        ? Math.max(0, (1 - dealNumber(product.price) / officialPrice) * 100)
        : 0;
      const rule = recommendationRuleForProduct(product, rules, offer);
      const activityLabel = line?.dealApplied && rule
        ? bulkRuleLabel(rule)
        : "—";
      const applicableActivityLabel = rule && product.bulkbuyKey &&
        (dealNumber(rule.discountRate) > 0 || bulkRuleBundle(rule))
        ? bulkRuleLabel(rule)
        : "—";
      return {
        ...product,
        recommendationPrice: finalPrice,
        totalRate: officialPrice > 0
          ? Math.max(0, (1 - finalPrice / officialPrice) * 100)
          : 0,
        platformRate: line?.dealApplied && rule
          ? Math.max(0, dealNumber(rule.discountRate))
          : saleRate,
        platformLabel: line?.dealApplied
          ? activityLabel
          : saleRate > 0 ? `当前${compactOff(saleRate)}` : "无折扣",
        activityLabel,
        applicableActivityLabel,
        couponLabel: line?.couponTarget ? line.couponName : "—",
        alternativeLabels: product.alternativeLabels,
      };
    });
  }

  async function buildBundleRecommendations(
    active,
    later,
    coupons,
    rules,
    targetProduct = null,
  ) {
    const recommendationRules = new Map(rules);
    const targetRules = targetProduct
      ? await bulkRuleMapForProducts([targetProduct])
      : new Map();
    for (const [key, rule] of targetRules) recommendationRules.set(key, rule);
    const offers = targetRecommendationOffers(
      active,
      coupons,
      recommendationRules,
      targetProduct,
    );
    const results = [];
    const baseline = await calculateCartPlans(active, coupons);
    if (baseline.blocked) return results;
    for (const offer of offers) {
      const matching = (Array.isArray(later) ? later : [])
        .map((product, order) => ({ product, order }))
        .filter(({ product }, index, entries) =>
          !active.some((item) => item.id === product.id) &&
          entries.findIndex((entry) => entry.product.id === product.id) === index &&
          recommendationCandidateMatchesOffer(product, offer, coupons));
      const withHistory = await Promise.all(matching.map(async ({ product, order }) => {
        const record = await getPriceRecord(String(product.id).toUpperCase());
        return {
          ...product,
          ...recommendationCandidatePricing(
            product,
            offer,
            coupons,
            recommendationRules,
          ),
          order,
          atLowest: isRecordNewLowest(record, product.price),
          lowestPrice: safeNumber(record?.lowestPrice),
          historyRegularPrice: safeNumber(record?.regularPrice),
        };
      }));
      const candidates = sortRecommendationCandidates(withHistory.filter(Boolean));
      if (!candidates.length) continue;
      const combinations = spendThresholdCombinations(
        candidates,
        offer.missingSpend,
        30,
        Math.max(1, offer.missing, offer.activityMissing),
      );
      const alternatives = [];
      for (const added of combinations) {
        const combined = [...active, ...added];
        const combinedRules = new Map(recommendationRules);
        for (const product of added) {
          const rule = recommendationRuleForProduct(product, combinedRules, offer);
          if (rule && product.bulkbuyKey) combinedRules.set(product.bulkbuyKey, rule);
        }
        const calculation = await calculateCartPlans(combined, coupons);
        if (calculation.blocked) continue;
        if (offer.coupon && !calculationUsesCoupon(calculation, offer.key)) continue;
        if (offer.needsActivity && !(calculation.currentPlan?.orders || [calculation.singleQuote])
          .some((order) => order?.lines?.some((line) =>
            line.id === targetProduct?.id && line.dealApplied))) continue;
        const quotedAdded = productsWithRecommendationQuote(
          added,
          calculation,
          offer,
          combinedRules,
        );
        alternatives.push({
          added: quotedAdded,
          calculation,
          total: calculation.currentBestTotal,
          baselineTotal: baseline.currentBestTotal,
          netAdditionalSpend: calculation.currentBestTotal - baseline.currentBestTotal,
          searchLimited: true,
          spendOverage: Math.max(0, combined.reduce((sum, product) =>
            sum + dealNumber(product.price), 0) - offer.targetSpend),
        });
      }
      if (alternatives.length) {
        alternatives.sort((a, b) => a.netAdditionalSpend - b.netAdditionalSpend ||
          (a.calculation.currentPlan?.orders.length || 1) - (b.calculation.currentPlan?.orders.length || 1) ||
          a.added.length - b.added.length);
        results.push({ kind: "spend", offer, alternatives: alternatives.slice(0, 3) });
      }
    }
    return results;
  }

  function recommendationFinalPriceMap(calculation) {
    const result = new Map();
    const orders = calculation?.currentPlan?.orders?.length
      ? calculation.currentPlan.orders
      : calculation?.singleQuote ? [calculation.singleQuote] : [];
    for (const order of orders) {
      const targets = (order.lines || []).filter((line) => line.couponTarget);
      const couponBase = targets.reduce(
        (sum, line) => sum + Math.max(0, dealNumber(line.price)),
        0,
      );
      const discountTotal = Math.max(0, Math.min(Math.floor(dealNumber(order.discount)), couponBase));
      const shares = targets.map((line, index) => {
        const price = Math.max(0, dealNumber(line.price));
        const ideal = couponBase > 0 ? discountTotal * price / couponBase : 0;
        return { line, index, price, discount: Math.floor(ideal), remainder: ideal - Math.floor(ideal) };
      });
      let remaining = discountTotal - shares.reduce((sum, share) => sum + share.discount, 0);
      for (const share of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
        if (remaining <= 0) break;
        if (share.discount >= share.price) continue;
        share.discount += 1;
        remaining -= 1;
      }
      const discounts = new Map(shares.map((share) => [share.line.id, share.discount]));
      for (const line of order.lines || []) {
        const discount = discounts.get(line.id) || 0;
        result.set(
          String(line.id).toUpperCase(),
          Math.max(0, dealNumber(line.price) - discount),
        );
      }
    }
    return result;
  }

  function recommendationPreCouponPriceMap(calculation) {
    const result = new Map();
    const orders = calculation?.currentPlan?.orders?.length
      ? calculation.currentPlan.orders
      : calculation?.singleQuote ? [calculation.singleQuote] : [];
    for (const order of orders) {
      for (const line of order.lines || []) {
        result.set(
          String(line.id).toUpperCase(),
          Math.max(0, dealNumber(line.price)),
        );
      }
    }
    return result;
  }

  function recommendationMoneyLines(value, cnyRate = null) {
    const yen = toYen(value);
    return Number.isFinite(cnyRate) && cnyRate > 0
      ? [`${yen} ≈${(Math.round(value) * cnyRate).toFixed(2)}元`]
      : [yen];
  }

  function appendRecommendationCellLines(cell, lines) {
    (Array.isArray(lines) ? lines : [lines]).forEach((value) => {
      const line = document.createElement("div");
      line.textContent = value;
      cell.appendChild(line);
    });
  }

  function recommendationStrongestDiscountRate(rates) {
    return Math.max(0, ...(Array.isArray(rates) ? rates : []).map((rate) =>
      Math.max(0, dealNumber(rate))));
  }

  function appendRecommendationDiscounts(cell, discounts) {
    const strongest = recommendationStrongestDiscountRate(
      discounts.map((item) => item.rate),
    );
    cell.classList.add("dltracker-reach-recommendation-discounts");
    cell.title = "现在 / 平台 / 史低";
    discounts.forEach((item, index) => {
      if (index > 0) cell.appendChild(document.createTextNode("/"));
      const value = document.createElement("span");
      value.textContent = item.text;
      if (strongest > 0 && Math.abs(dealNumber(item.rate) - strongest) < 0.001) {
        value.className = "is-strongest";
      }
      cell.appendChild(value);
    });
  }

  function buyLaterOwnerForRecommendation(productId) {
    const expected = String(productId || "").toUpperCase();
    if (!expected) return null;
    return getBuyLaterOwnerItems().find((item) =>
      extractRjCodeFromCartItem(item) === expected) || null;
  }

  function recommendationProductHref(productId) {
    const owner = buyLaterOwnerForRecommendation(productId);
    return owner?.querySelector('a[href*="product_id/"]')?.href || "";
  }

  function nativeRestoreCartAction(productId) {
    const owner = buyLaterOwnerForRecommendation(productId);
    if (!owner) return null;
    const nativeClassAction = owner.querySelector(
      "a.link_move_cart, button.link_move_cart",
    );
    if (nativeClassAction) return nativeClassAction;
    return [...owner.querySelectorAll(
      'a, button, input[type="button"], input[type="submit"]',
    )].find((node) => {
      if (node.closest("[class^='dltracker-'], [class*=' dltracker-']")) {
        return false;
      }
      const label = dealPlainText([
        node.textContent,
        node.value,
        node.getAttribute("aria-label"),
        node.getAttribute("title"),
      ].filter(Boolean).join(" "));
      return /放回购物车|カート(?:に|へ)戻す/i.test(label);
    }) || null;
  }

  function restoreRecommendationToCart(productId, control) {
    const id = String(productId || "").toUpperCase();
    if (pendingRecommendationRestoreIds.has(id)) return;
    const action = nativeRestoreCartAction(id);
    if (!action) {
      showDealToast(`${id} 未找到 DLsite 原生放回按钮`, true, 6000);
      return;
    }
    pendingRecommendationRestoreIds.add(id);
    control.disabled = true;
    control.textContent = "处理中";
    action.click();
    showDealToast(`${id} 已交给 DLsite 放回购物车`, false, 4000);
    setTimeout(() => {
      pendingRecommendationRestoreIds.delete(id);
      if (!control.isConnected) return;
      const stillLater = Boolean(buyLaterOwnerForRecommendation(id));
      control.disabled = !stillLater;
      control.textContent = stillLater ? "加购物车" : "已加入";
    }, 2500);
  }

  function recommendationRemarkLines(product) {
    const lines = [...(product.alternativeLabels || [])];
    const activity = product.applicableActivityLabel || product.activityLabel;
    if (activity && activity !== "—") {
      lines.push(`适用活动：${activity}`);
    }
    return lines.length ? lines : ["—"];
  }

  function appendRecommendationActions(row, product) {
    const detailCell = document.createElement("td");
    detailCell.className = "dltracker-reach-recommendation-action-cell";
    const href = recommendationProductHref(product.id);
    if (href) {
      const detail = document.createElement("a");
      detail.className = "dltracker-reach-recommendation-action";
      detail.href = href;
      detail.target = "_blank";
      detail.rel = "noopener noreferrer";
      detail.textContent = "看详情";
      detailCell.appendChild(detail);
    } else {
      detailCell.textContent = "—";
    }

    const cartCell = document.createElement("td");
    cartCell.className = "dltracker-reach-recommendation-action-cell";
    const add = document.createElement("button");
    add.type = "button";
    add.className = "dltracker-reach-recommendation-action";
    add.textContent = "加购物车";
    const pending = pendingRecommendationRestoreIds.has(
      String(product.id || "").toUpperCase(),
    );
    const nativeAction = nativeRestoreCartAction(product.id);
    add.disabled = pending || !nativeAction;
    if (pending) {
      add.textContent = "处理中";
    } else if (!nativeAction) {
      add.title = "未找到 DLsite 原生放回购物车按钮";
    }
    add.addEventListener("click", () =>
      restoreRecommendationToCart(product.id, add));
    cartCell.appendChild(add);
    row.append(detailCell, cartCell);
  }

  function appendRecommendationTable(
    parent,
    recommendation,
    cnyRate,
    options = {},
  ) {
    if (recommendation.calculation && (recommendation.calculation.blocked ||
      !Number.isFinite(recommendation.total))) {
      appendReachRow(parent, "暂不能报价", (recommendation.calculation.limitations || [])
        .join("；") || "作品或优惠规则尚未确认完整");
      return;
    }
    const products = recommendation.candidates || recommendation.added || [];
    const finalPrices = recommendation.calculation
      ? recommendationFinalPriceMap(recommendation.calculation)
      : new Map();
    const wrapper = document.createElement("div");
    wrapper.className = "dltracker-reach-recommendation-table-wrap";
    const table = document.createElement("table");
    table.className = "dltracker-reach-recommendation-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["作品", "日元 / 约人民币", "现在/平台/史低", "备注", "看详情", "加购物车"]
      .forEach((label) => {
        const cell = document.createElement("th");
        cell.textContent = label;
        headRow.appendChild(cell);
      });
    head.appendChild(headRow);
    const body = document.createElement("tbody");
    products.forEach((product, index) => {
      const row = document.createElement("tr");
      if (options.collapseAfter > 0 && index >= options.collapseAfter) {
        row.hidden = true;
        row.className = "dltracker-reach-recommendation-extra";
      }
      const officialPrice = Math.max(
        dealNumber(product.price),
        dealNumber(product.officialPrice, product.price),
      );
      const finalPrice = finalPrices.get(String(product.id).toUpperCase()) ??
        dealNumber(product.recommendationPrice, product.price);
      const historyRegularPrice = safeNumber(product.historyRegularPrice);
      const historicalLow = safeNumber(product.lowestPrice);
      const platformRate = Math.max(0, dealNumber(product.platformRate));
      const currentRate = officialPrice > 0
        ? Math.max(0, (1 - finalPrice / officialPrice) * 100)
        : 0;
      const historyRate = historyRegularPrice > 0 && Number.isFinite(historicalLow)
        ? Math.max(0, (1 - historicalLow / historyRegularPrice) * 100)
        : null;
      const discounts = [
        { rate: currentRate, text: currentRate > 0 ? compactOff(currentRate) : "无折扣" },
        { rate: platformRate, text: platformRate > 0 ? compactOff(platformRate) : "无折扣" },
        { rate: historyRate, text: historyRate === null ? "暂无记录" : historyRate > 0 ? compactOff(historyRate) : "无折扣" },
      ];
      const values = [
        product.id || product.title || `作品${index + 1}`,
        recommendationMoneyLines(finalPrice, cnyRate),
        discounts,
        recommendationRemarkLines(product),
      ];
      values.forEach((value, cellIndex) => {
        const cell = document.createElement(cellIndex === 0 ? "th" : "td");
        if (cellIndex === 2) {
          appendRecommendationDiscounts(cell, value);
        } else {
          appendRecommendationCellLines(cell, value);
        }
        if (cellIndex === 0 && product.title && product.title !== product.id) {
          cell.title = product.title;
        }
        row.appendChild(cell);
      });
      appendRecommendationActions(row, product);
      body.appendChild(row);
    });
    table.append(head, body);
    wrapper.appendChild(table);
    parent.appendChild(wrapper);

    if (options.collapseAfter > 0 && products.length > options.collapseAfter) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "dltracker-reach-recommendation-toggle";
      toggle.textContent = `查看全部 ${products.length} 部`;
      toggle.addEventListener("click", () => {
        const expanded = toggle.dataset.expanded === "true";
        wrapper.querySelectorAll(".dltracker-reach-recommendation-extra")
          .forEach((row) => { row.hidden = expanded; });
        toggle.dataset.expanded = expanded ? "false" : "true";
        toggle.textContent = expanded
          ? `查看全部 ${products.length} 部`
          : "收起到前 10 部";
      });
      parent.appendChild(toggle);
    }

    if (!recommendation.calculation) return;
    const preCouponPrices = recommendationPreCouponPriceMap(
      recommendation.calculation,
    );
    const addedBefore = products.reduce((sum, product) =>
      sum + (preCouponPrices.get(String(product.id).toUpperCase()) ??
        Math.max(0, dealNumber(product.price))), 0);
    const addedAfter = products.reduce((sum, product) =>
      sum + (finalPrices.get(String(product.id).toUpperCase()) ??
        Math.max(0, dealNumber(product.price))), 0);
    const totals = document.createElement("div");
    totals.className = "dltracker-reach-recommendation-summary";
    const combinedBefore = (recommendation.calculation.products || []).reduce(
      (sum, product) => sum + (preCouponPrices.get(
        String(product.id).toUpperCase(),
      ) ?? Math.max(0, dealNumber(product.price))),
      0,
    );
    appendReachRow(
      totals,
      "推荐作品小计",
      `优惠前 ${dealMoney(addedBefore, cnyRate)}｜优惠后 ${dealMoney(addedAfter, cnyRate)}`,
    );
    appendReachRow(
      totals,
      "购物车＋推荐总计",
      `优惠前 ${dealMoney(combinedBefore, cnyRate)}｜优惠后 ${dealMoney(recommendation.total, cnyRate)}`,
    );
    if (Number.isFinite(recommendation.baselineTotal) && Number.isFinite(recommendation.total)) {
      appendReachRow(totals, "不加购总额", dealMoney(recommendation.baselineTotal, cnyRate));
      appendReachRow(totals, "加入推荐后总额", dealMoney(recommendation.total, cnyRate));
      const difference = Number.isFinite(recommendation.netAdditionalSpend)
        ? recommendation.netAdditionalSpend : recommendation.total - recommendation.baselineTotal;
      appendReachRow(totals, "相比不加购", difference > 0
        ? `多付 ${dealMoney(difference, cnyRate)}（多买 ${products.length} 件）`
        : difference < 0 ? `少付 ${dealMoney(-difference, cnyRate)}（多买 ${products.length} 件）`
          : `支出不变（多买 ${products.length} 件）`);
    }
    const orders = recommendation.calculation.currentPlan?.orders ||
      (recommendation.calculation.singleQuote ? [recommendation.calculation.singleQuote] : []);
    const usedCoupons = [...new Set(orders.map((order) => order.couponName).filter(Boolean))];
    appendReachRow(totals, "方案实际用券", usedCoupons.join("；") || "不使用优惠券");
    appendReachRow(totals, "价格口径", `共 ${orders.length} 单；表内券后价是本方案的分摊金额，不能单独购买后仍按此价计算。`);
    const limitations = recommendation.calculation.limitations || [];
    if (recommendation.searchLimited || !recommendation.calculation.exact || limitations.length) {
      appendReachRow(totals, "搜索范围", [
        recommendation.searchLimited ? "仅比较已搜索到的凑单组合，不保证全部组合最低" : "当前为已找到的可行方案",
        ...limitations,
      ].join("；"));
    }
    parent.appendChild(totals);
  }

  function appendOrderDetails(parent, order, index, cnyRate) {
    const details = document.createElement("details");
    details.className = "dltracker-reach-order";
    const summary = document.createElement("summary");
    const offers = [];
    const activityCount = order.lines.filter((line) => line.dealApplied).length;
    if (activityCount) offers.push(`多件活动${activityCount}部`);
    if (order.couponName) offers.push(order.couponName);
    const offer = offers.length ? `｜${offers.join("＋")}` : "";
    summary.textContent = `第${index + 1}单｜${order.lines.length}部${offer}｜${dealMoney(order.total, cnyRate)}`;
    const formula = document.createElement("div");
    formula.className = "dltracker-reach-formula";
    formula.textContent = `${dealMoney(order.subtotal, cnyRate)}${order.discount ? ` - ${dealMoney(order.discount, cnyRate)}` : ""} = ${dealMoney(order.total, cnyRate)}`;
    const list = document.createElement("ul");
    for (const line of order.lines) {
      const item = document.createElement("li");
      item.textContent = `${line.title}｜${dealMoney(line.price, cnyRate)}`;
      list.appendChild(item);
    }
    details.append(summary, formula, list);
    parent.appendChild(details);
  }

  function appendReachRow(parent, label, value, className = "") {
    const row = document.createElement("div");
    row.className = `dltracker-reach-row ${className}`.trim();
    const name = document.createElement("strong");
    name.textContent = label;
    const content = document.createElement("span");
    content.textContent = value;
    row.append(name, content);
    parent.appendChild(row);
  }

  function bestReachFormulaLines(insight, cnyRate = null) {
    const product = insight.product || {};
    const reach = insight.bestReach || {};
    const officialPrice = safeNumber(product.officialPrice);
    const currentPrice = safeNumber(reach.currentPrice) ?? safeNumber(product.price);
    const singlePrice = safeNumber(reach.singlePrice) ?? currentPrice;
    if (!Number.isFinite(currentPrice) || !Number.isFinite(singlePrice)) return ["作品价格尚未读全，暂不能报价"];
    const lines = [];
    if (officialPrice > 0) lines.push(`原价 ${cartLocalizedMoney(officialPrice, cnyRate)}`);
    lines.push(`平台现价 ${cartLocalizedMoney(currentPrice, cnyRate)}`);
    if (reach.singleCoupon) {
      const discount = Math.max(0, currentPrice - singlePrice);
      lines.push(`单买可用券：${compactCouponListLabel(reach.singleCoupon)}，实际减 ${cartLocalizedMoney(discount, cnyRate)}`);
    }
    lines.push(`${insight.partial ? "已确认的单买到手价" : "单买到手价"} ${cartLocalizedMoney(singlePrice, cnyRate)}`);
    if (reach.conditional && Number.isFinite(reach.price)) {
      const conditions = [];
      if (reach.bulkRate > 0 && insight.bulkRule) conditions.push(bulkRuleLabel(insight.bulkRule));
      if (reach.bestCoupon) conditions.push(`${compactCouponListLabel(reach.bestCoupon)}（${compactCouponCondition(reach.bestCoupon)}）`);
      lines.push(`凑单条件价 ${cartLocalizedMoney(reach.price, cnyRate)}｜需满足 ${conditions.join("＋") || "件数或金额门槛"}；额外作品计入整单支出`);
    }
    if (reach.requiresSpend > 0) {
      lines.push(`另有金额门槛：按当前单件还差 ${cartLocalizedMoney(reach.requiresSpend, cnyRate)}；满减按达标整单扣除，不折算成单件折扣`);
    }
    return lines;
  }

  function reachDialogDataSignature(insight, lowestPrice, mode = "price") {
    const snapshot = latestDealContext.cartSnapshot || {};
    const summarizeProducts = (products) => (Array.isArray(products) ? products : [])
      .map((product) => [
        String(product?.id || "").toUpperCase(),
        dealNumber(product?.price),
        dealNumber(product?.officialPrice),
        dealNumber(product?.cnyPrice),
        String(product?.bulkbuyKey || ""),
      ])
      .sort((a, b) => a[0].localeCompare(b[0]));
    const couponSignature = (latestDealContext.coupons || [])
      .map((coupon) => JSON.stringify([
        String(coupon?.groupKey || coupon?.id || ""),
        coupon?.discountType,
        dealNumber(coupon?.discount),
        dealNumber(coupon?.minCount, 1),
        dealNumber(coupon?.minSpend),
        dealNumber(coupon?.maxDiscount),
        dealNumber(coupon?.instances),
        dealNumber(coupon?.usageCount),
        dealNumber(coupon?.earliestExpiry),
      ]))
      .sort();
    return JSON.stringify({
      mode,
      id: String(insight?.product?.id || "").toUpperCase(),
      product: summarizeProducts([insight?.product]),
      lowestPrice: Number.isFinite(lowestPrice) ? lowestPrice : null,
      reach: [
        dealNumber(insight?.bestReach?.saleRate),
        dealNumber(insight?.bestReach?.bulkRate),
        dealNumber(insight?.bestReach?.totalRate),
        safeNumber(insight?.bestReach?.singlePrice),
        safeNumber(insight?.bestReach?.price),
        Boolean(insight?.bestReach?.conditional),
        dealNumber(insight?.bestReach?.requiresSpend),
        String(insight?.bestReach?.singleCoupon?.groupKey || insight?.bestReach?.singleCoupon?.id || ""),
        String(insight?.bestReach?.bestCoupon?.groupKey ||
          insight?.bestReach?.bestCoupon?.id || ""),
      ],
      active: summarizeProducts(snapshot.active || snapshot.products),
      later: summarizeProducts(snapshot.later),
      coupons: couponSignature,
      partial: Boolean(insight?.partial || latestDealContext.partial || !snapshot.loaded),
      partialReasons: partialReasonLabels(insight, contextPartialExtraReasons(snapshot)),
    });
  }

  function appendReachDisclaimer(parent) {
    const disclaimer = document.createElement("details");
    disclaimer.className = "dltracker-reach-disclaimer";
    const summary = document.createElement("summary");
    summary.textContent = "价格与方案仅供参考，以 DLsite 实际结算为准｜查看计算说明";
    const notes = document.createElement("ul");
    [
      "单买到手价只使用当前这件作品能独立满足条件的优惠。",
      "凑单条件价必须满足标明的门槛；是否划算按包含新增作品的整单支出比较。",
      "固定满减按每单实际减额计算，不按门槛金额换算成单件优惠率。",
      "每笔订单最多使用一张优惠券。",
      "平台活动与优惠券只有在已确认允许叠加时才同时计入；规则未确认会明确提示。",
      "人民币金额使用 DLsite 同一作品的 CNY/JPY 价格比例估算。",
    ].forEach((text) => {
      const item = document.createElement("li");
      item.textContent = text;
      notes.appendChild(item);
    });
    disclaimer.append(summary, notes);
    parent.appendChild(disclaimer);
  }

  async function renderReachDialog(insight, lowestPrice, mode = "price") {
    const overlay = document.querySelector(".dltracker-reach-overlay");
    const body = overlay?.querySelector(".dltracker-reach-dialog-body");
    if (!body || !insight) return;
    const signature = reachDialogDataSignature(insight, lowestPrice, mode);
    if (body.dataset.dltrackerReachSignature === signature ||
      body.dataset.dltrackerReachPending === signature) return;
    body.dataset.dltrackerReachPending = signature;
    const renderToken = ++openReachRenderToken;
    const renderRoot = document.createElement("div");
    try {
    const snapshot = latestDealContext.cartSnapshot || {};
    const partialData = Boolean(insight.partial || latestDealContext.partial || !snapshot.loaded);
    const active = snapshot.active || snapshot.products || [];
    const later = snapshot.later || [];
    const allForRate = [insight.product, ...active, ...later];
    const cnyRate = currencyRateFromProducts(allForRate);

    const work = document.createElement("section");
    work.className = "dltracker-reach-section";
    const workTitle = document.createElement("h3");
    workTitle.textContent = insight.product.title || insight.product.id || "当前作品";
    const formula = document.createElement("div");
    formula.className = "dltracker-reach-work-formula";
    for (const line of bestReachFormulaLines(insight, cnyRate)) {
      const step = document.createElement("div");
      step.className = "dltracker-reach-work-step";
      step.textContent = line;
      formula.appendChild(step);
    }
    work.append(workTitle, formula);
    if (partialData) {
      const partialExtras = contextPartialExtraReasons(snapshot);
      const labels = partialReasonLabels(insight, partialExtras);
      const partial = document.createElement("div");
      partial.className = "dltracker-reach-warning";
      partial.textContent = labels
        ? `部分优惠未确认（${labels}），以下仅展示已确认规则下的可行方案。`
        : "部分优惠未确认，以下仅展示已确认规则下的可行方案。";
      const partialTitle = partialReasonTitle(insight, partialExtras);
      if (partialTitle) partial.title = partialTitle;
      work.appendChild(partial);
    }
    const currentPrice = safeNumber(insight.product.price);
    const targetPrice = safeNumber(insight.bestReach?.singlePrice) ?? currentPrice;
    if (Number.isFinite(currentPrice) && Number.isFinite(targetPrice)) appendReachRow(
      work,
      "单买比平台现价节省",
      cartLocalizedMoney(Math.max(0, currentPrice - targetPrice), cnyRate),
    );
    if (Number.isFinite(lowestPrice) && Number.isFinite(targetPrice)) {
      const historyDifference = Math.round(targetPrice - lowestPrice);
      const historyComparison = historyDifference < 0
        ? `比史低便宜 ${cartLocalizedMoney(-historyDifference, cnyRate)}`
        : historyDifference > 0
          ? `比史低贵 ${cartLocalizedMoney(historyDifference, cnyRate)}`
          : "与史低相同";
      appendReachRow(work, "单买到手价与平台史低", historyComparison);
    }
    if (mode === "price") {
      renderRoot.appendChild(work);
      appendReachDisclaimer(renderRoot);
      if (renderToken !== openReachRenderToken || !body.isConnected) return;
      body.replaceChildren(...renderRoot.childNodes);
      body.dataset.dltrackerReachSignature = signature;
      return;
    }

    const status = cartDealStatus(insight);
    const cart = document.createElement("section");
    cart.className = "dltracker-reach-section";
    const cartTitle = document.createElement("h3");
    cartTitle.textContent = cartDealStatusLabel(status);
    cart.appendChild(cartTitle);
    if (status === "single") {
      appendReachRow(cart, "状态", "当前作品无需凑金额或件数");
      const reach = insight.bestReach;
      const platformLabel = reach.saleRate > 0
        ? `当前平台${compactOff(reach.saleRate)}`
        : "当前平台无折扣";
      appendReachRow(cart, "平台优惠", platformLabel);
      appendReachRow(
        cart,
        "优惠券",
        reach.singleCoupon ? compactCouponListLabel(reach.singleCoupon) : "无需优惠券",
      );
      if (Number.isFinite(targetPrice)) {
        appendReachRow(cart, "单买到手价", cartLocalizedMoney(targetPrice, cnyRate), "is-current-best");
      } else {
        appendReachRow(cart, "暂不能报价", "当前作品价格尚未读全");
      }
      renderRoot.appendChild(cart);
      appendReachDisclaimer(renderRoot);
      if (renderToken !== openReachRenderToken || !body.isConnected) return;
      body.replaceChildren(...renderRoot.childNodes);
      body.dataset.dltrackerReachSignature = signature;
      return;
    }
    if (snapshot.updatedAt) {
      const updated = document.createElement("div");
      updated.className = "dltracker-reach-muted";
      updated.textContent = `购物车数据更新于 ${new Date(snapshot.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}（中国时间）${isCartPage(location.href) ? "" : "，离开购物车后可能已变化"}`;
      cart.appendChild(updated);
    }
    const calculation = await calculateCartPlans(active, latestDealContext.coupons);
    if (renderToken !== openReachRenderToken || !body.isConnected) return;
    if (!snapshot.loaded) {
      appendReachRow(cart, "状态", "购物车数据未读取，暂无法计算");
    } else if (calculation.blocked || (!calculation.empty && !Number.isFinite(calculation.currentBestTotal))) {
      appendReachRow(cart, "暂不能报价", (calculation.limitations || []).join("；") || "作品或优惠规则尚未确认完整");
    } else if (calculation.empty) {
      appendReachRow(cart, "状态", "立即购买中没有作品");
    } else {
      appendReachRow(cart, "当前平台价合计", cartLocalizedMoney(calculation.platformTotal, cnyRate));
      const completeCalculation = !partialData && calculation.exact && !(calculation.limitations || []).length;
      appendReachRow(cart, completeCalculation ? "不加购最低总额" : "不加购可行方案总额", cartLocalizedMoney(calculation.currentBestTotal, cnyRate), "is-current-best");
      const shortfalls = unmetBundleOffers(
        active,
        latestDealContext.coupons,
        calculation.rules,
      ).filter((offer) => offer.type === "activity"
        ? Boolean(insight.product.bulkbuyKey) && insight.product.bulkbuyKey === offer.key
        : couponMatchesDealProduct(offer.coupon, insight.product))
        .map((offer) => offer.type === "activity"
          ? `${bulkRuleLabel(offer.rule)}·还差${offer.missing}件`
          : `${compactCouponListLabel(offer.coupon)}·${cartCouponConditionText({
              ...offer.coupon,
              countShortfall: offer.missing || 0,
              spendShortfall: offer.missingSpend || 0,
            })}`);
      if (shortfalls.length) {
        appendReachRow(cart, "还差条件", shortfalls.slice(0, 3).join("｜"));
      } else if (status === "met") {
        const satisfied = [];
        if (insight.bestReach.bulkRate > insight.bestReach.saleRate + 0.001 &&
          insight.bulkRule) {
          satisfied.push(bulkRuleLabel(insight.bulkRule));
        }
        if (insight.bestReach.bestCoupon) {
          satisfied.push(cartCouponConditionText(insight.bestReach.bestCoupon));
        }
        appendReachRow(cart, "已满足门槛", satisfied.join("｜") || "当前方案的条件已满足");
      }
      if (!calculation.exact || (calculation.limitations || []).length) {
        const warning = document.createElement("div");
        warning.className = "dltracker-reach-warning";
        warning.textContent = [
          !calculation.exact ? "仅展示已搜索到的可行方案，不保证全部组合最低" : "",
          ...(calculation.limitations || []),
        ].filter(Boolean).join("；");
        cart.appendChild(warning);
      }
      if (later.length && status === "needs") {
        const recommendations = await buildBundleRecommendations(
          active,
          later,
          latestDealContext.coupons,
          calculation.rules,
          insight.product,
        );
        if (renderToken !== openReachRenderToken || !body.isConnected) return;
        if (recommendations.length) {
          const recommendationTitle = document.createElement("h4");
          recommendationTitle.textContent = "从稍后再买中推荐拼单";
          cart.appendChild(recommendationTitle);
          const renderRecommendation = (recommendation, index, parent) => {
            const details = document.createElement("details");
            details.className = "dltracker-reach-recommendation";
            details.open = index === 0;
            const summary = document.createElement("summary");
            const offer = recommendation.offer;
            const offerLabels = [];
            if (offer.coupon) {
              offerLabels.push(`本组目标优惠券：${compactCouponListLabel({
                ...offer.coupon,
                equivalentRate: couponEquivalentRate(
                  offer.coupon,
                  insight.product,
                ),
              })}`);
            }
            if (offer.needsActivity) {
              offerLabels.push(`本组目标平台活动：${bulkRuleLabel(offer.activityRule)}`);
            }
            const offerSummary = offerLabels.length
              ? `${offerLabels.join("＋")}｜`
              : "";
            summary.textContent = `${offerSummary}${recommendation.kind === "candidates"
              ? `候选 ${(recommendation.candidates || []).length} 部` : "凑单支出比较"}`;
            details.appendChild(summary);
            if (recommendation.kind === "candidates") {
              appendRecommendationTable(details, recommendation, cnyRate, {
                collapseAfter: 10,
              });
            } else {
              const [best, ...alternatives] = recommendation.alternatives || [];
              if (best) appendRecommendationTable(details, best, cnyRate);
              if (alternatives.length) {
                const more = document.createElement("details");
                more.className = "dltracker-reach-alternatives";
                const moreSummary = document.createElement("summary");
                moreSummary.textContent = `查看其他方案（${alternatives.length}）`;
                more.appendChild(moreSummary);
                alternatives.forEach((alternative, alternativeIndex) => {
                  const heading = document.createElement("h5");
                  heading.textContent = `备选方案 ${alternativeIndex + 2}｜加入 ${alternative.added?.length || 0} 件`;
                  more.appendChild(heading);
                  appendRecommendationTable(more, alternative, cnyRate);
                });
                details.appendChild(more);
              }
            }
            parent.appendChild(details);
          };
          recommendations.forEach((recommendation, index) =>
            renderRecommendation(recommendation, index, cart));
        }
      }
    }
    renderRoot.appendChild(cart);
    appendReachDisclaimer(renderRoot);
    if (renderToken !== openReachRenderToken || !body.isConnected) return;
    body.replaceChildren(...renderRoot.childNodes);
    body.dataset.dltrackerReachSignature = signature;
    } finally {
      if (body.dataset.dltrackerReachPending === signature) {
        delete body.dataset.dltrackerReachPending;
      }
    }
  }

  function lockReachDialogScroll() {
    if (reachDialogScrollLock || !document.body) return;
    const body = document.body;
    const root = document.documentElement;
    const properties = ["position", "top", "left", "right", "width", "overflow"];
    reachDialogScrollLock = {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      bodyStyles: Object.fromEntries(properties.map((property) =>
        [property, body.style[property]])),
      rootOverflow: root.style.overflow,
    };
    root.classList.add("dltracker-reach-open");
    body.classList.add("dltracker-reach-open");
    root.style.overflow = "hidden";
    body.style.position = "fixed";
    body.style.top = `${-reachDialogScrollLock.scrollY}px`;
    body.style.left = `${-reachDialogScrollLock.scrollX}px`;
    body.style.right = "0";
    body.style.width = "100%";
    body.style.overflow = "hidden";
  }

  function unlockReachDialogScroll() {
    if (!reachDialogScrollLock || !document.body) return;
    const state = reachDialogScrollLock;
    reachDialogScrollLock = null;
    const body = document.body;
    const root = document.documentElement;
    root.classList.remove("dltracker-reach-open");
    body.classList.remove("dltracker-reach-open");
    for (const [property, value] of Object.entries(state.bodyStyles)) {
      body.style[property] = value;
    }
    root.style.overflow = state.rootOverflow;
    window.scrollTo(state.scrollX, state.scrollY);
  }

  function closeReachDialog() {
    openReachRenderToken += 1;
    document.querySelector(".dltracker-reach-overlay")?.remove();
    unlockReachDialogScroll();
    openReachProductId = "";
    openReachDialogMode = "price";
  }

  function openReachDialog(insight, lowestPrice, mode = "price") {
    closeReachDialog();
    openReachProductId = String(insight?.product?.id || "").toUpperCase();
    openReachDialogMode = mode === "status" ? "status" : "price";
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeReachDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeReachDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = openReachDialogMode === "status"
      ? cartDealStatusLabel(cartDealStatus(insight))
      : "本次可到计算";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeReachDialog);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    body.textContent = "正在计算…";
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
    void renderReachDialog(insight, lowestPrice, openReachDialogMode).catch((error) => {
      console.warn(`[${APP_NAME}] reach dialog calculation failed:`, error);
      body.textContent = error instanceof Error ? error.message : String(error);
    });
  }

  function refreshOpenReachDialog() {
    if (!openReachProductId) return;
    const insight = dealInsightById.get(openReachProductId);
    if (!insight) return;
    const card = document.querySelector(
      `.${UI_CLASSNAME}[data-product-id="${openReachProductId}"]`,
    );
    const lowestPrice = Number(card?.dataset.lowestPrice);
    void renderReachDialog(
      insight,
      Number.isFinite(lowestPrice) ? lowestPrice : undefined,
      openReachDialogMode,
    );
  }

  function saleHistoryDate(value) {
    if (typeof value !== "string" || !value.trim()) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function saleHistoryTargetFromProduct(rjCode, product) {
    const requestedId = String(rjCode || "").toUpperCase();
    if (product?.id && String(product.id).toUpperCase() !== requestedId) {
      return { requestedId, id: requestedId };
    }
    const rawInfo = Object.keys(product?.translationInfo || {}).length
      ? product.translationInfo : product?.raw?.translation_info;
    const info = typeof rawInfo === "string" ? parseTranslationInfo(rawInfo) : rawInfo;
    const parent = String(info?.parent_workno || "").toUpperCase();
    // 只使用已确认的同语言父编号，original_workno 属于另一语言，不能回退。
    return {
      requestedId,
      id: info?.is_child && isValidRjCode(parent) ? parent : requestedId,
    };
  }

  async function resolveSaleHistoryTarget(rjCode, knownProduct = null) {
    const id = String(rjCode || "").toUpperCase();
    if (!isValidRjCode(id)) throw new Error("暂不支持这个作品编号的打折记录。");
    const raw = loadDealCache().metadata[id]?.raw;
    const products = [knownProduct, dealInsightById.get(id)?.product, raw ? { id, raw } : null];
    let product = products.find((item) => item &&
      (!item.id || String(item.id).toUpperCase() === id) &&
      (item.raw?.translation_info || Object.keys(item.translationInfo || {}).length));
    // 原作元数据没有翻译信息时也无需再读；只有完全没有元数据才按点击补查一次。
    product ||= products.find((item) => item?.raw &&
      (!item.id || String(item.id).toUpperCase() === id));
    if (!product) product = (await ensureProductMetadata([id])).get(id);
    return saleHistoryTargetFromProduct(id, product);
  }

  function extractSaleHistory(json, rjCode, fetchedAt = Date.now()) {
    // rjCode 已归一化为当前语言作品编号，不接受其他语言或其他作品的数据。
    if (json?.productId !== rjCode) return null;
    const annualDays = json.discountDaysOfLastYear;
    const logs = [];
    for (const item of Array.isArray(json.recentSalePriceLog) ? json.recentSalePriceLog : []) {
      const start = saleHistoryDate(item?.start);
      const end = saleHistoryDate(item?.end);
      const price = item?.priceInfo?.price;
      const regularPrice = item?.priceInfo?.regularPrice;
      if (!start || !end || start > end || !Number.isFinite(price) ||
          !Number.isFinite(regularPrice) || price < 0 || !(regularPrice > price)) continue;
      const nextRegular = saleHistoryDate(item.nextRegulerPriceDate || item.nextRegularPriceDate);
      logs.push({
        start, end, price, regularPrice,
        nextRegular: nextRegular && nextRegular >= end ? nextRegular : null,
      });
    }
    const uniqueLogs = [...new Map(logs.map((log) =>
      [`${log.start}/${log.end}/${log.price}/${log.regularPrice}`, log])).values()];
    return {
      version: 1,
      rjCode,
      fetchedAt,
      title: typeof json.productName === "string" ? json.productName : rjCode,
      lowestPrice: Number.isFinite(json.lowestPrice?.priceInfo?.price)
        ? json.lowestPrice.priceInfo.price : null,
      lowestRegularPrice: Number.isFinite(json.lowestPrice?.priceInfo?.regularPrice)
        ? json.lowestPrice.priceInfo.regularPrice : null,
      releaseDate: saleHistoryDate(json.releaseDate),
      annualDays: Number.isInteger(annualDays) && annualDays >= 0 && annualDays <= 366
        ? annualDays : null,
      logs: uniqueLogs.sort((a, b) => a.start.localeCompare(b.start)),
    };
  }

  function summarizeSaleHistory(history, now = Date.now()) {
    const logs = history?.logs || [];
    const rounds = [];
    for (const log of logs) {
      const previous = rounds[rounds.length - 1];
      // 恢复原价之前的力度变化、重叠区间属于同一轮。
      if (previous && (log.start <= previous.end ||
          (previous.nextRegular && log.start < previous.nextRegular))) {
        previous.end = previous.end > log.end ? previous.end : log.end;
        previous.nextRegular = log.nextRegular;
      } else {
        rounds.push({ ...log });
      }
    }
    const intervals = [];
    for (let index = 1; index < rounds.length; index += 1) {
      const before = rounds[index - 1];
      const after = rounds[index];
      if (before.nextRegular && before.nextRegular <= after.start) {
        intervals.push((Date.parse(after.start) - Date.parse(before.start)) / 86400000);
      }
    }
    intervals.sort((a, b) => a - b);
    const middle = Math.floor(intervals.length / 2);
    const median = intervals.length < 2 ? null : intervals.length % 2
      ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2;
    const release = Date.parse(history?.releaseDate);
    // 最近一次促销可以很久以前结束；它不是作品的发行年限截止日。
    const asOf = Math.min(now, history?.fetchedAt || now);
    const fullYear = Number.isFinite(release) && asOf - release >= 365 * 86400000;
    return {
      intervalDays: median === null ? null : Math.round(median),
      intervalSamples: intervals.length,
      annualPercent: fullYear && Number.isFinite(history?.annualDays)
        ? Math.min(100, Math.round(history.annualDays / 365 * 100)) : null,
      fullYear,
    };
  }

  async function getSaleHistory(rjCode) {
    if (!isValidRjCode(rjCode)) throw new Error("暂不支持这个作品编号的打折记录。");
    if (saleHistoryRequests.has(rjCode)) return saleHistoryRequests.get(rjCode);
    const read = async () => {
      // 在跨标签锁内重新查库，让另一标签刚写好的结果也能被复用。
      const cached = await getPriceRecord(rjCode);
      const history = cached?.saleHistory;
      const age = Date.now() - history?.fetchedAt;
      if (history?.version === 1 && history.rjCode === rjCode &&
          age >= 0 && age < (history.notFound ? SALE_HISTORY_NOT_FOUND_TTL_MS : CACHE_TTL_MS)) return history;
      let next;
      try {
        const json = await gmRequestJson(buildApiUrl(rjCode), REQUEST_TIMEOUT_MS);
        next = extractSaleHistory(json, rjCode);
      } catch (error) {
        if (String(error?.message || error) !== "HTTP 404") throw error;
        next = { ...extractSaleHistory({ productId: rjCode }, rjCode), notFound: true };
      }
      if (!next) throw new Error("没有取得这个作品编号的打折记录。");
      try {
        // 只更新历史字段，不覆盖其他并发任务刚写入的价格或收藏标记。
        await upsertPriceRecord({ rjCode, saleHistory: next });
      } catch (error) {
        console.warn(`[${APP_NAME}] persist sale history failed:`, error);
      }
      return next;
    };
    const request = (async () => {
      try {
        return typeof navigator !== "undefined" && navigator.locks?.request
          ? await navigator.locks.request(`dltracker-sale-history-${rjCode}`, read)
          : await read();
      } finally {
        saleHistoryRequests.delete(rjCode);
      }
    })();
    saleHistoryRequests.set(rjCode, request);
    return request;
  }

  function saleHistoryDisplayDate(value) {
    return new Date(value).toLocaleDateString("zh-CN", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    });
  }

  function appendSaleHistorySource(body, history) {
    const trend = document.createElement("a");
    trend.textContent = "打开完整价格趋势";
    trend.href = buildDlwatcherPageUrl(history.rjCode);
    trend.target = "_blank";
    trend.rel = "noopener noreferrer";
    body.appendChild(trend);
    const note = document.createElement("p");
    note.className = "dltracker-sale-history-note";
    note.textContent = `数据来源：DLwatcher；读取于 ${saleHistoryDisplayDate(new Date(history.fetchedAt).toISOString())}。仅统计当前语言作品的平台直降，不含优惠券和多件活动。时间为采集记录，可能与实际活动边界有偏差；不预测下次打折日期。`;
    body.appendChild(note);
  }

  function renderSaleHistory(body, history, record, target = null) {
    body.replaceChildren();
    const add = (text, className = "") => {
      const paragraph = document.createElement("p");
      paragraph.className = className;
      paragraph.textContent = text;
      body.appendChild(paragraph);
    };
    add(`${history.title || record?.title || history.rjCode} · ${history.rjCode}`, "dltracker-sale-history-title");
    if (target && target.requestedId !== history.rjCode) {
      add(`当前购买编号 ${target.requestedId}；以下按同语言作品父编号 ${history.rjCode} 统计。`, "dltracker-sale-history-note");
    }
    const lowest = history.lowestPrice ?? record?.lowestPrice;
    if (Number.isFinite(lowest)) add(`${history.notFound ? "已缓存史低" : "史低"} ${toYen(lowest)}${history.lowestRegularPrice > lowest
      ? ` · ${Math.round((1 - lowest / history.lowestRegularPrice) * 100)}%OFF` : ""}`);
    if (history.notFound) {
      add(`DLwatcher 暂未收录 ${history.rjCode} 的打折记录，无法统计打折频率。`);
      add("已有史低缓存不包含完整折扣记录，不能据此推算频率；不会借用日语原版或其他语言的数据。", "dltracker-sale-history-note");
      appendSaleHistorySource(body, history);
      return;
    }
    const summary = summarizeSaleHistory(history);
    if (history.annualDays !== null) {
      add(`过去一年打折 ${history.annualDays} 天${summary.annualPercent === null
        ? "" : `，约占全年 ${summary.annualPercent}%`}`, "dltracker-sale-history-summary");
      if (!summary.fullYear) add("发行未满一年或发行日期未确认，仅显示来源提供的天数。", "dltracker-sale-history-note");
    } else add("暂无年度打折天数数据。");
    add(summary.intervalDays === null
      ? "近期可确认的独立轮次不足，暂不估算打折间隔。"
      : `近期打折通常间隔约 ${summary.intervalDays} 天（${summary.intervalSamples} 个可确认的开始到开始间隔，中位数）`);
    if (history.logs.length) {
      add("近期折扣记录（仅为来源返回的近期记录，不代表全年次数）");
      const wrap = document.createElement("div");
      wrap.className = "dltracker-sale-history-table-wrap";
      const table = document.createElement("table");
      const head = document.createElement("thead");
      const header = document.createElement("tr");
      for (const text of ["采集日期区间", "折扣", "价格"]) {
        const th = document.createElement("th");
        th.textContent = text;
        header.appendChild(th);
      }
      head.appendChild(header);
      const rows = document.createElement("tbody");
      for (const log of [...history.logs].reverse()) {
        const row = document.createElement("tr");
        for (const text of [
          `${saleHistoryDisplayDate(log.start)} ～ ${saleHistoryDisplayDate(log.end)}`,
          `${Math.round((1 - log.price / log.regularPrice) * 100)}%OFF`,
          toYen(log.price),
        ]) {
          const cell = document.createElement("td");
          cell.textContent = text;
          row.appendChild(cell);
        }
        rows.appendChild(row);
      }
      table.append(head, rows);
      wrap.appendChild(table);
      body.appendChild(wrap);
      add(`近期记录截至 ${saleHistoryDisplayDate(history.logs[history.logs.length - 1].end)}（中国时间）。`, "dltracker-sale-history-note");
    } else add("暂无近期折扣记录；这不代表从未打折。");
    appendSaleHistorySource(body, history);
  }

  async function openSaleHistoryDialog(rjCode, record = null, knownProduct = null) {
    closeReachDialog();
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay dltracker-sale-history-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeReachDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-sale-history-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "打折记录");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeReachDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "打折记录";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeReachDialog);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    body.textContent = "正在读取打折记录…";
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
    try {
      const target = await resolveSaleHistoryTarget(rjCode, knownProduct);
      if (!overlay.isConnected) return;
      const history = await getSaleHistory(target.id);
      const matchingRecord = (record?.sourceRjCode || record?.rjCode) === target.id ? record : null;
      if (overlay.isConnected) renderSaleHistory(body, history, matchingRecord, target);
    } catch (error) {
      if (overlay.isConnected) {
        const message = String(error?.message || error).replace(/[。.!！]+$/, "");
        body.textContent = `打折记录读取失败（${rjCode}）：${message}。${error?.code === "GM_API_UNAVAILABLE" ? "" : "可稍后重新点击史低查看。"}`;
      }
    }
  }

  function createSingleBuyBadge() {
    const badge = document.createElement("div");
    badge.className = "dltracker-single-buy-badge";
    badge.textContent = "单买可用";
    return badge;
  }

  function isSameLanguageHistoryRecord(record, product) {
    const current = String(product?.id || record?.rjCode || "").toUpperCase();
    const source = String(record?.sourceRjCode || record?.rjCode || "").toUpperCase();
    if (!source || source === current) return true;
    const info = product?.translationInfo || product?.raw?.translation_info || {};
    const original = String(info.original_workno || "").toUpperCase();
    const parent = String(info.parent_workno || product?.raw?.parent_workno || "").toUpperCase();
    // 仅拒绝有明确跨语言证据的旧缓存，不把译者 SKU 对应的同语言父作品误删。
    return !(original && source === original && source !== parent);
  }

  function historyPricePresentation(record, currentPrice, product = null) {
    const lowest = isSameLanguageHistoryRecord(record, product)
      ? safeNumber(record?.lowestPrice) : undefined;
    const current = product?.priceKnown === false ? undefined : safeNumber(currentPrice);
    const regular = safeNumber(record?.regularPrice);
    const recordedRate = safeNumber(record?.discountRate);
    const rate = !Number.isFinite(lowest) ? null : Number.isFinite(recordedRate)
      ? Math.max(0, Math.min(100, recordedRate))
      : Number.isFinite(lowest) && regular > 0
        ? Math.max(0, (1 - lowest / regular) * 100)
        : null;
    if (!Number.isFinite(lowest)) return {
      lowest, rate, atLowest: false,
      status: record?.historyStatus === "error" ? "史低读取失败"
        : record?.historyStatus === "not-found" ? "暂未收录" : "暂无史低数据",
    };
    if (!hasEffectiveDiscount(record)) return { lowest, rate: null, atLowest: false, status: "无折扣记录" };
    if (!Number.isFinite(current)) return { lowest, rate, atLowest: false, status: "现价未确认" };
    const difference = Math.round(current) - Math.round(lowest);
    return {
      lowest,
      rate,
      atLowest: difference <= 0,
      status: difference < 0
        ? `新史低 · 比历史记录低 ${toYen(-difference)}`
        : difference === 0 ? "持平史低" : `距史低 +${toYen(difference)}`,
    };
  }

  function purchasePricePresentation(insight) {
    const reach = insight?.bestReach || {};
    const current = insight?.product?.priceKnown === false
      ? undefined : safeNumber(insight?.product?.price);
    const single = Number.isFinite(current) ? safeNumber(reach.singlePrice) ?? current : undefined;
    const conditional = reach.conditional === true &&
      Number.isFinite(reach.price) && reach.price < single ? reach.price : null;
    return { current, single, conditional, requiresSpend: dealNumber(reach.requiresSpend, 0) };
  }

  function createBrowseAnalysisFrame({
    tag = "div",
    className = "",
    label,
    value = "",
    valueClass = "",
    note = "",
    rate = null,
    href = "",
    onActivate = null,
  }) {
    const frame = document.createElement(href ? "a" : tag);
    frame.className = `dltracker-browse-analysis-frame ${className}`.trim();
    if (frame.tagName === "BUTTON") frame.type = "button";
    if (href) {
      frame.href = href;
      frame.target = "_blank";
      frame.rel = "noopener noreferrer";
    }
    const title = document.createElement("strong");
    title.textContent = label;
    frame.appendChild(title);
    if (value) {
      const price = document.createElement("span");
      price.className = `dltracker-browse-analysis-price ${valueClass}`.trim();
      price.textContent = value;
      frame.appendChild(price);
    }
    if (Number.isFinite(rate) && rate > 0) {
      const off = document.createElement("span");
      off.className = "dltracker-browse-analysis-off";
      off.textContent = compactOff(rate);
      frame.appendChild(off);
    }
    if (note) {
      const detail = document.createElement("small");
      detail.className = "dltracker-price-note";
      detail.textContent = note;
      frame.appendChild(detail);
    }
    if (onActivate) {
      frame.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      });
    } else if (href) {
      frame.addEventListener("click", (event) => event.stopPropagation());
    }
    return frame;
  }

  function browseAnalysisSignature(record, insight, stacked) {
    return JSON.stringify({
      stacked,
      record: record ? {
        rjCode: record.rjCode,
        lowestPrice: record.lowestPrice,
        regularPrice: record.regularPrice,
        discountRate: record.discountRate,
        dlwatcherUrl: record.dlwatcherUrl,
        historyStatus: record.historyStatus,
        historyError: record.historyError,
        historyStale: record.historyStale,
      } : null,
      insight: insight ? {
        product: {
          id: insight.product?.id,
          price: insight.product?.price,
          officialPrice: insight.product?.officialPrice,
          cnyPrice: insight.product?.cnyPrice,
          currencyJpyPrice: insight.product?.currencyJpyPrice,
          priceKnown: insight.product?.priceKnown,
          bulkbuyKey: insight.product?.bulkbuyKey,
        },
        bestReach: insight.bestReach,
        couponOptions: insight.couponOptions,
        bulkRule: insight.bulkRule,
        cart: activeCartFingerprint(insight.cartProducts || []),
        partial: insight.partial,
        partialReasons: insight.partialReasons,
      } : null,
    });
  }

  function createCompactPriceTags(record, insight = null, {
    loading = false, context = "compact", comparisonProduct = insight?.product,
  } = {}) {
    const card = document.createElement("div");
    card.className = `${UI_CLASSNAME} dltracker-compact-prices${context === "detail" ? " dltracker-detail-prices" : ""}`;
    const id = String(record?.rjCode || insight?.product?.id || "").toUpperCase();
    if (id) card.dataset.productId = id;
    const product = insight?.product;
    const current = product?.priceKnown === false ? undefined
      : safeNumber(product?.price) ?? safeNumber(record?.currentPrice);
    const sameLanguage = isSameLanguageHistoryRecord(record, product);
    const lowest = sameLanguage ? safeNumber(record?.lowestPrice) : undefined;
    const discounted = Number.isFinite(lowest) && hasEffectiveDiscount(record);
    // 标签保留原有显示来源；颜色只以官网现价判断，沿用原版橙色史低框。
    const atLowest = isRecordNewLowest(record, comparisonProduct?.price, comparisonProduct);
    if (Number.isFinite(current)) {
      const chip = document.createElement("span");
      chip.className = "dltracker-chip dltracker-chip-current";
      chip.textContent = `当前 ${toYen(current)}`;
      card.appendChild(chip);
    }
    const history = document.createElement("button");
    history.type = "button";
    history.className = `dltracker-chip dltracker-history-chip ${discounted
      ? atLowest ? "dltracker-chip-hot" : "dltracker-chip-normal" : "dltracker-chip-current"}`;
    const label = document.createElement("span");
    label.className = "dltracker-chip-text";
    label.textContent = discounted ? `史低 ${toYen(lowest)}`
      : Number.isFinite(lowest) ? "无折扣记录"
        : record?.historyStatus === "error" ? "史低读取失败"
          : record?.historyStatus === "not-found" ? "暂未收录"
            : loading ? "史低读取中…" : "暂无史低数据";
    history.appendChild(label);
    if (discounted || (Number.isFinite(lowest) && record?.historyStale)) {
      const rate = discounted ? historyPricePresentation(record, current, product).rate : null;
      if ((Number.isFinite(rate) && rate > 0) || record?.historyStale) {
        const off = document.createElement("span");
        off.className = "dltracker-off-badge";
        off.textContent = [Number.isFinite(rate) && rate > 0 ? `${Math.round(rate)}OFF` : "",
          record?.historyStale ? "缓存" : ""].filter(Boolean).join(" · ");
        history.appendChild(off);
      }
    }
    history.disabled = loading || !id;
    history.title = atLowest ? "官网现价已达史低 · 查看打折记录" : "查看打折记录";
    if (record?.historyStale) {
      history.title = `显示上次成功的历史缓存（${record.lastChecked || "时间未知"}）；${record.historyError || "本次未取得新数据"}。点击查看打折记录。`;
    } else if (record?.historyStatus === "error") {
      history.title = `${record.historyError || "史低请求失败"}。点击查看具体原因。`;
    }
    history.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!history.disabled) void openSaleHistoryDialog(id, record, product);
    });
    card.appendChild(history);
    if (record?.dlwatcherUrl) {
      const trend = document.createElement("a");
      trend.className = "dltracker-btn dltracker-compact-trend";
      trend.textContent = "查看价格趋势";
      trend.href = record.dlwatcherUrl;
      trend.target = "_blank";
      trend.rel = "noopener noreferrer";
      trend.addEventListener("click", (event) => event.stopPropagation());
      card.appendChild(trend);
    }
    return card;
  }

  function renderBrowseCardAnalysis(host, record, insight) {
    if (!host) return;
    const previousLayout = host.querySelector(":scope > .dltracker-browse-analysis");
    if (!insight && previousLayout?.dataset.analysisComplete === "true") return;
    const owner = host.dltrackerPriceOwner;
    const comparisonProduct = owner ? officialSortProduct(owner, insight?.product) : insight?.product;
    const signature = `${browseAnalysisSignature(record, insight, false)}:${isCouponDetailsEnabled()}:${comparisonProduct?.price}:${comparisonProduct?.priceKnown}`;
    if (previousLayout?.dataset.analysisSignature === signature) return;
    const existingReminders = previousLayout?.querySelector(":scope > .dltracker-account-reminders");
    const purchased = previousLayout?.classList.contains("is-account-purchased");
    const layout = document.createElement("section");
    layout.className = `${UI_CLASSNAME} dltracker-browse-analysis${purchased ? " is-account-purchased" : ""}`;
    layout.dataset.analysisSignature = signature;
    layout.dataset.analysisComplete = insight ? "true" : "false";
    const id = String(record?.rjCode || insight?.product?.id || "").toUpperCase();
    if (id) layout.dataset.productId = id;
    if (existingReminders) layout.appendChild(existingReminders);
    const compact = createCompactPriceTags(record, insight, {
      loading: !record && !insight, comparisonProduct,
    });
    if (owner) ensureBrowsePriceRenderHost(owner).replaceChildren(compact);
    else layout.appendChild(compact);
    if (insight) appendCartActivityTable(layout, insight);
    if (insight && isCouponDetailsEnabled()) {
      appendCartCouponTable(layout, insight);
      if (insight.partial) {
        const partial = document.createElement("div");
        partial.className = "dltracker-deal-partial";
        applyPartialReasonText(partial, insight);
        layout.appendChild(partial);
      }
    }
    host.replaceChildren(layout);
  }

  function accountIndexTimeText(value) {
    const time = dealNumber(value, 0);
    if (!time) return "尚未读取";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(time));
  }

  function accountIndexProgressText(index, reading) {
    const indexed = dealNumber(index?.indexed, 0);
    const total = dealNumber(index?.total, 0);
    const sharedReading = reading || (
      Boolean(index?.indexing) && accountIndexLockIsActive()
    );
    const stage = dealPlainText(index?.stage);
    if (sharedReading && (!index?.complete || indexed < total)) {
      return `${indexed}/${total}（读取中${stage ? `：${stage}` : ""}）`;
    }
    if (index?.complete) return `${indexed}/${total}`;
    const failedIds = Array.isArray(index?.failedIds) ? index.failedIds : [];
    const failed = failedIds.length;
    if (failed) {
      const preview = failedIds.slice(0, 3).map(dealPlainText).filter(Boolean).join("、");
      return `${indexed}/${total}（${failed}项未取得${preview ? `：${preview}` : ""}${
        failed > 3 ? "等" : ""
      }）`;
    }
    const processed = Object.keys(index?.entries || {}).length;
    const remaining = Math.max(0, total - processed);
    const reason = dealPlainText(index?.pausedReason);
    return `${indexed}/${total}${remaining
      ? reason
        ? `（已暂停：${reason}；剩余${remaining}项）`
        : `（未完成${stage ? `：中断于${stage}` : ""}；剩余${remaining}项）`
      : `（未完成${stage ? `：中断于${stage}` : ""}）`}`;
  }

  // 「已购买」对外只报作品数；编号数只在两者不等时作为附注。
  function boughtCountLabel(breakdown) {
    const skus = (breakdown?.bought || []).length;
    const works = Number.isFinite(breakdown?.workCount) ? breakdown.workCount : skus;
    return skus > works ? `${works} 部（${skus} 条编号）` : `${skus} 部`;
  }

  function renderAccountInformationPanel(panel) {
    if (!panel) return;
    const index = loadAccountIndex();
    const breakdown = pageScopedBoughtBreakdown(
      index, loadLanguageFamilyCache(), loadDealCache());
    const localReading = Boolean(
      accountReadFlowInFlight || accountIndexRefreshInFlight,
    );
    const foreignReading = !localReading && accountIndexForeignReadActive();
    const reading = localReading || foreignReading;
    panel.className = "dltracker-account-info-panel";
    const summary = document.createElement("div");
    summary.className = "dltracker-account-info-summary";
    // 「已购买」只按已购买作品页里列出的作品统计；接口里多出来的单独标一行，
    // 免得又出现「页面 39 部、这里 43 条」的口径错觉。
    const offPageNote = breakdown.scopedByPage && breakdown.offPage.length
      ? `页面未列 ${breakdown.offPage.length} 条`
      : "";
    const loadedValues = [
      ["优惠券", accountCouponSummaryText()],
      ["立即购买", index.active.length],
      ["稍后再买", index.later.length],
      ["已购买", offPageNote
        ? `${boughtCountLabel(breakdown)}（${offPageNote}）`
        : boughtCountLabel(breakdown)],
      ["语言索引", accountIndexProgressText(index, reading)],
      ["上次读取", accountIndexTimeText(index.updatedAt)],
    ];
    if (index.loaded) {
      // 数字对不上时，这一行要能同时看到「页面列出几条」和「接口返回几条」，
      // 否则光看一个 3 分不清是页面被筛了还是接口就只有 3 条。
      const pageCount = Array.isArray(index.pageIds) ? index.pageIds.length : 0;
      const apiCount = Array.isArray(index.bought) ? index.bought.length : 0;
      const pageInfo = index.pageNote || (pageCount
        ? `列出 ${pageCount} 条（接口 ${apiCount} 条）`
        : "");
      if (pageInfo) loadedValues.push(["已购页", pageInfo]);
    }
    if (index.loaded && index.pageTotalText) {
      loadedValues.push(["页面合计", index.pageTotalText]);
    }
    let values;
    if (!isDlsiteMemberLoggedIn()) {
      values = [["状态", "未登录"]];
    } else if (localReading) {
      values = [
        ["状态", index.loaded ? "正在重新读取…" : "正在读取购物车和已购清单…"],
        ...(index.loaded ? loadedValues : []),
      ];
    } else if (foreignReading) {
      values = [
        ["状态", "另一页面正在读取（可点「接管读取」接手）"],
        ...(index.loaded ? loadedValues : []),
      ];
    } else if (accountIndexRuntimeError || index.pausedReason) {
      values = [
        ["状态", index.pausedReason
          ? `读取暂停：${index.pausedReason}`
          : `读取失败：${accountIndexRuntimeError}`],
        ...(index.loaded ? loadedValues : []),
      ];
    } else {
      values = index.loaded ? loadedValues : [["状态", "尚未读取"]];
    }
    for (const [label, value] of values) {
      const row = document.createElement("span");
      const strong = document.createElement("strong");
      strong.textContent = `${label}：`;
      row.append(strong, document.createTextNode(String(value)));
      summary.appendChild(row);
    }
    const action = document.createElement("button");
    action.type = "button";
    action.className = "dltracker-account-refresh";
    const incomplete = index.loaded && !index.complete;
    action.textContent = localReading
      ? `读取中 ${index.indexed}/${index.total || "?"}`
      : foreignReading
        ? "接管读取"
        : incomplete
          ? "继续读取账号信息（优惠券、购物车、已购清单）"
          : "读取账号信息（优惠券、购物车、已购清单）";
    if (foreignReading) {
      action.title = "另一页面正在读取账号信息，点击后由本页接管";
    }
    const cooldown = Date.now() - dealNumber(index.lastManualAt) < ACCOUNT_REFRESH_COOLDOWN_MS;
    action.disabled = localReading || (!foreignReading && cooldown) ||
      !isDlsiteMemberLoggedIn();
    if (cooldown && !reading) {
      const remaining = ACCOUNT_REFRESH_COOLDOWN_MS -
        (Date.now() - dealNumber(index.lastManualAt));
      setTimeout(() => {
        if (panel.isConnected) renderAccountInformationPanel(panel);
      }, Math.max(100, remaining + 50));
    }
    action.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      action.disabled = true;
      action.textContent = "正在读取…";
      try {
        await runAccountReadFlow({ manual: true });
      } catch (error) {
        showDealToast(error instanceof Error ? error.message : String(error), true, 6000);
      } finally {
        refreshAccountInformationPanels();
      }
    });
    const diagnose = document.createElement("button");
    diagnose.type = "button";
    diagnose.className = "dltracker-account-diagnose";
    diagnose.textContent = "已购清单核对";
    diagnose.title = "列出脚本读到的全部已购编号和标题，用来核对已购数量";
    diagnose.disabled = reading || !index.loaded;
    diagnose.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openBoughtDiagnosticDialog();
    });
    const actionRow = document.createElement("div");
    actionRow.className = "dltracker-account-actions";
    actionRow.append(action, diagnose);
    if (reading) {
      panel.replaceChildren(
        summary,
        createAccountReadProgressBlock(index),
        actionRow,
      );
      return;
    }
    panel.replaceChildren(summary, actionRow);
  }

  function refreshAccountInformationPanels() {
    document.querySelectorAll(".dltracker-account-info-panel")
      .forEach(renderAccountInformationPanel);
    refreshAccountReadFabs();
    // 对面那页崩溃时不会有释放事件，靠租约到期唤醒一次重绘。
    watchAccountLockExpiry();
  }

  // 「已购买 N 部」诊断：把本地记录、作品家族归并结果和 DLsite 已购接口
  // 的原始条目放在一起对照，用来判断多算/少算到底出在哪一层。
  // 读取当前页面（已购买作品页）上实际列出的作品编号，用来和接口清单做差集。
  function pageProductIds(root = document) {
    const ids = [];
    if (!root?.querySelectorAll) return ids;
    for (const link of root.querySelectorAll('a[href*="product_id/"]')) {
      const matched = String(link.getAttribute("href") || "").match(/([RBV]J\d{6,})/i);
      if (!matched) continue;
      const id = matched[1].toUpperCase();
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  function pageFilterSummary(root = document) {
    const filters = [];
    if (!root?.querySelectorAll) return filters;
    for (const select of root.querySelectorAll("select")) {
      const options = select.options ? [...select.options] : [];
      const selected = String(select.value || "") ||
        String(options.find((option) => option.selected)?.value || "");
      if (!selected && !options.length) continue;
      filters.push({
        name: String(select.getAttribute("name") || select.getAttribute("id") || "select"),
        selected,
        options: options.length,
      });
    }
    return filters.slice(0, 6);
  }

  // 已购买作品页上可能有推荐位、「新着」等模块，用「含作品链接最多的表格」限定范围，
  // 避免把推荐作品也算进清单，导致差集算错。
  function purchasedPageIds(doc) {
    // 表格和手机卡片都会给出按作品去重的行，直接用；都没有才退回全文档扫描。
    const { rows } = purchasedRowsFromRoot(doc);
    if (rows.length) return rows.map((row) => row.id);
    return pageProductIds(doc);
  }

  // 页面自己写的「全 38 件」这类总数，用来和脚本解析出的条数对照。
  function purchasedPageTotalText(doc) {
    const text = String(doc?.body?.textContent || "")
      .replace(/[\u00a0\u3000]/g, " ")
      .replace(/\s+/g, " ");
    const matched = text.match(/(?:全|計|共)\s*([0-9][0-9,]*)\s*(?:件|点|作品)/);
    return matched ? matched[0].trim() : "";
  }

  // ---- 「已购买页是不是被筛选过」----
  // DLsite 的筛选走的是路径段：/mypage/userbuy/=/year/2026/month/10/。
  // 这种筛选不会出现在 location.search 里，只看查询串会把「只看 10 月」的 3 条
  // 当成页面全量（用户遇到的就是这个：读完还是 10 月那 3 部）。
  const PURCHASED_FILTER_PATH_RE = /\/=\/|\/(?:year|month|work_type|keyword|page|sort)\//i;
  const PURCHASED_PERIOD_FIELD_RE = /year|month|period|nen|getsu|期間|年月|月份/i;
  const PURCHASED_PERIOD_LABEL_RE = /\d{4}\s*年\s*\d{1,2}\s*月|\d{1,2}\s*月|\d{4}[-/]\d{1,2}/;
  // 「全期間 / すべて」这类能退回全量的入口。
  const PURCHASED_ALL_PERIOD_TEXT_RE = /全期間|すべての期間|全ての期間|全件|すべて表示|全て表示|すべてを表示|期間指定なし|all\s*periods?/i;
  // 筛选表单里「提交」按钮的字样（切り替え后必须点它才生效）。
  const PURCHASED_SUBMIT_TEXT_RE = /表示|検索|絞り込|適用|更新|show|search|apply/i;

  // 地址必须是「裸的已购买页」才能直接复用眼前的 DOM：带路径筛选、查询串、
  // 锚点都说明这一页不是全量列表。
  function purchasedPageIsUnfiltered(url) {
    if (!isPurchasedWorksPage(url)) return false;
    let parsed = null;
    try {
      parsed = new URL(String(url || ""), location.origin);
    } catch {
      return false;
    }
    if (parsed.search || parsed.hash) return false;
    const path = parsed.pathname.replace(/\/+$/, "");
    if (!/\/mypage\/userbuy$/i.test(path)) return false;
    return !PURCHASED_FILTER_PATH_RE.test(path);
  }

  // 未筛选的已购买页地址（读取账号信息时一律从这里开始，绝不继承当前页的筛选）。
  function purchasedPageBaseUrl() {
    return new URL(`/${currentDlsiteSection()}/mypage/userbuy`, location.origin).toString();
  }

  // 页面上还选着年份/月份（下拉框或高亮的月份标签）就说明只列了一个月。
  // 只认「2026年10月 / 10月 / 2026-10 / 202610」这种明确的月份文案：
  // 纯数字或空值当全量，免得把普通的排序下拉误判成筛选、把全量又裁回接口全量。
  function purchasedPeriodFilterLabel(doc) {
    if (!doc?.querySelectorAll) return "";
    const looksLikePeriod = (label, value) => PURCHASED_PERIOD_LABEL_RE.test(label) ||
      /^\d{6}$/.test(value) || /^\d{4}[-/]\d{1,2}$/.test(value);
    for (const select of doc.querySelectorAll("select")) {
      const field = `${select.getAttribute("name") || ""} ${select.getAttribute("id") || ""}`;
      if (!PURCHASED_PERIOD_FIELD_RE.test(field)) continue;
      const options = select.options ? [...select.options] : [];
      const selectedOption = options.find((option) => option.selected);
      const value = String(select.value || selectedOption?.value || "");
      if (!value) continue;
      const label = String(selectedOption?.textContent || value).replace(/\s+/g, " ").trim();
      if (looksLikePeriod(label, value)) return label || value;
    }
    for (const node of doc.querySelectorAll(
      'a.is-active, a.is-current, a.is-selected, li.is-active > a, .active > a, [aria-current="page"]',
    )) {
      const label = String(node.textContent || "").replace(/\s+/g, " ").trim();
      if (label && label.length <= 20 && PURCHASED_PERIOD_LABEL_RE.test(label)) return label;
    }
    return "";
  }

  // 找到「全期間 / すべて」那个链接，用来把列表拉回全量。
  function purchasedAllPeriodUrl(doc, base) {
    if (!doc?.querySelectorAll) return "";
    for (const link of doc.querySelectorAll("a[href]")) {
      const text = String(link.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 24) continue;
      if (!PURCHASED_ALL_PERIOD_TEXT_RE.test(text)) continue;
      let absolute = "";
      try {
        absolute = new URL(link.getAttribute("href") || "", base).toString();
      } catch {
        continue;
      }
      if (!/\/mypage\/userbuy/i.test(absolute)) continue;
      // 还带年月就是「某个月的筛选」，不是全量入口。
      if (/\/year\/|\/month\/|[?&](?:year|month)=/i.test(absolute)) continue;
      return absolute;
    }
    return "";
  }

  // 「切换成全部」光改下拉是不生效的，必须再点一次「表示」才提交。
  // 这里不去真的点（会整页跳走、把正在进行的读取打断），而是把「切换成全部 + 点表示」
  // 之后浏览器会去的地址算出来，用它同源抓一次，等于替用户点了那一次「表示」。
  function purchasedAllPeriodFormUrl(doc) {
    if (!doc?.querySelectorAll) return "";
    for (const select of doc.querySelectorAll("select")) {
      const field = `${select.getAttribute("name") || ""} ${select.getAttribute("id") || ""}`;
      if (!PURCHASED_PERIOD_FIELD_RE.test(field)) continue;
      const form = select.form || (typeof select.closest === "function"
        ? select.closest("form")
        : null);
      if (!form || !form.querySelectorAll) continue;
      if (String(form.method || "get").toLowerCase() !== "get") continue;
      const options = select.options ? [...select.options] : [];
      const allOption = options.find((option) =>
        String(option.value || "") === "" ||
        PURCHASED_ALL_PERIOD_TEXT_RE.test(String(option.textContent || "")));
      if (!allOption) continue;
      const submitter = [...form.querySelectorAll('input[type="submit"], button')]
        .find((node) => PURCHASED_SUBMIT_TEXT_RE.test(
          `${node.value || ""} ${node.textContent || ""}`));
      let action = submitter?.formAction || form.action ||
        form.getAttribute?.("action") || "";
      if (!action) continue;
      let absolute = "";
      try {
        absolute = new URL(action, location.href).toString();
      } catch {
        continue;
      }
      // 只改 value、不派发 change：既不会触发原站的自动提交，也不会让用户
      // 看到下拉被改了；FormData 读的是 DOM 当前值，够用。算完立刻还原。
      const original = select.value;
      let params = null;
      try {
        select.value = String(allOption.value || "");
        const data = submitter && typeof FormData === "function" && submitter.name !== undefined
          ? new FormData(form, submitter)
          : new FormData(form);
        params = new URLSearchParams();
        for (const [key, value] of data.entries()) {
          if (String(value) === "") continue;
          params.append(key, String(value));
        }
      } catch {
        params = null;
      } finally {
        select.value = original;
      }
      if (!params) continue;
      const query = params.toString();
      return query ? `${absolute}${absolute.includes("?") ? "&" : "?"}${query}` : absolute;
    }
    return "";
  }

  // 页面自己带着年/月的筛选地址（/=/year/2026/month/10/ 或 ?year=…）。
  function purchasedUrlHasPeriodFilter(url) {
    return /\/year\/|\/month\/|[?&](?:year|month)=/i.test(String(url || ""));
  }

  // 切到「全部」后真正抓到的那一页：先按表单提交地址抓，再退「全期間」链接。
  // 抓到还带着月份筛选就换下一个候选，全都失败就返回 null 交给调用方兜底。
  async function followAllPeriodPage(doc, pageUrl, visited = null, requestSession = "deal") {
    const candidates = [purchasedAllPeriodFormUrl(doc), purchasedAllPeriodUrl(doc, pageUrl)]
      .filter(Boolean);
    for (const candidate of candidates) {
      if (candidate === pageUrl) continue;
      if (visited?.has?.(candidate)) continue;
      let html = "";
      try {
        html = await fetchSameOriginText(candidate, "已购买作品页", { requestSession });
      } catch (error) {
        continue;
      }
      if (visited?.add) visited.add(candidate);
      const page = new DOMParser().parseFromString(html, "text/html");
      if (purchasedPeriodFilterLabel(page)) continue;
      return { url: candidate, doc: page };
    }
    return null;
  }

  // ---- 「购买历史展开到全部」----
  // 已购买作品页默认只显示最近一批，底部还有「もっと見る」这类加载更多控件；
  // 不展开就去读，结算和清单都只覆盖眼前这几行（用户要求：展开到全部后再读取）。
  const PURCHASED_MORE_TEXT_RE = /もっと(?:見|み)る|もっと(?:見|み)たい|さらに(?:表示|見る|読み込む)|すべて(?:を)?(?:表示|見る)|全て(?:を)?(?:表示|見る)|続きを(?:見|読)む|読み込む|show\s*more|load\s*more|view\s*more|展开更多|查看更多|显示更多|加载更多|全部展开/i;
  const PURCHASED_EXPAND_MAX_CLICKS = 30;
  const PURCHASED_EXPAND_STEP_TIMEOUT_MS = 6000;
  const PURCHASED_EXPAND_TOTAL_TIMEOUT_MS = 60000;

  // 页面上「加载更多」的那一个控件。文本要短、指向本页或本页参数，
  // 否则容易误点导航里的「もっと見る」（作品推荐位也有同名链接）。
  function purchasedMoreControl(doc = document) {
    if (!doc?.querySelectorAll) return null;
    for (const node of doc.querySelectorAll("a, button")) {
      if (node.closest?.(`.${PURCHASED_TOOLBAR_CLASSNAME}`)) continue;
      const text = String(node.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 24) continue;
      if (!PURCHASED_MORE_TEXT_RE.test(text)) continue;
      const href = String(node.getAttribute?.("href") || "");
      if (href && !/^(?:#|javascript:)/i.test(href) &&
        !/userbuy|mypage|page=/i.test(href)) continue;
      if (node.hasAttribute?.("disabled") ||
        node.getAttribute?.("aria-disabled") === "true") continue;
      return node;
    }
    return null;
  }

  function purchasedVisibleRowCount(doc) {
    if (!doc?.querySelectorAll) return 0;
    const table = purchasedPriceTable(doc);
    if (table) return table.querySelectorAll('a[href*="product_id/"]').length;
    // 手机端按卡片计数：每条作品只有一个 <li>，不能数它里面的两个链接。
    const list = purchasedMobileList(doc);
    if (list) {
      return [...list.querySelectorAll("li")]
        .filter((li) => li.querySelector?.('a[href*="product_id/"]')).length;
    }
    // 弹窗里的作品链接同样要排除，否则「展开购买历史」会以为一直在加新行。
    return [...doc.querySelectorAll('a[href*="product_id/"]')]
      .filter((link) => !link.closest?.(".dltracker-reach-overlay")).length;
  }

  async function waitForPurchasedRows(doc, target, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (purchasedVisibleRowCount(doc) >= target) return true;
      await sleep(200);
    }
    return purchasedVisibleRowCount(doc) >= target;
  }

  // 反复点「もっと見る」直到点不出新行或超时。
  // 只点原站自己的控件，不注入任何界面；点了没长出新行的立刻收手，避免死循环。
  async function expandPurchasedListFully(doc = document, options = {}) {
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    const shouldStop = typeof options.shouldStop === "function" ? options.shouldStop : null;
    const maxClicks = Number.isFinite(options.maxClicks)
      ? Math.max(0, options.maxClicks)
      : PURCHASED_EXPAND_MAX_CLICKS;
    const totalTimeoutMs = Number.isFinite(options.totalTimeoutMs)
      ? options.totalTimeoutMs
      : PURCHASED_EXPAND_TOTAL_TIMEOUT_MS;
    let rows = purchasedVisibleRowCount(doc);
    const result = { clicks: 0, rows, stopped: "" };
    if (!doc?.querySelectorAll) {
      result.stopped = "no-document";
      return result;
    }
    const deadline = Date.now() + totalTimeoutMs;
    while (result.clicks < maxClicks) {
      if (shouldStop?.()) {
        result.stopped = "stopped";
        break;
      }
      const control = purchasedMoreControl(doc);
      if (!control) break;
      const before = rows;
      try {
        // 用「先 preventDefault 再派发」的方式点：如果这个是链到下一页的 <a>，
        // 导航会被挡掉（否则点一下整页就跳走了），原站自己的 click 监听照常跑。
        const view = doc.defaultView ||
          (typeof window !== "undefined" ? window : null);
        const EventCtor = view?.MouseEvent ||
          (typeof MouseEvent === "function" ? MouseEvent : null);
        if (EventCtor) {
          const event = new EventCtor("click", {
            bubbles: true,
            cancelable: true,
            view,
          });
          event.preventDefault();
          control.dispatchEvent(event);
        } else {
          control.click();
        }
      } catch (error) {
        console.warn(`[${APP_NAME}] purchased more click failed:`, error);
        result.stopped = "click-failed";
        break;
      }
      result.clicks += 1;
      const waitMs = Math.min(
        PURCHASED_EXPAND_STEP_TIMEOUT_MS,
        Math.max(500, deadline - Date.now()),
      );
      await waitForPurchasedRows(doc, before + 1, waitMs);
      rows = purchasedVisibleRowCount(doc);
      result.rows = rows;
      if (onProgress) onProgress(result.clicks, rows);
      if (shouldStop?.()) {
        result.stopped = "stopped";
        break;
      }
      if (rows <= before) {
        result.stopped = "no-growth";
        break;
      }
      if (Date.now() >= deadline) {
        result.stopped = "timeout";
        break;
      }
    }
    if (!result.stopped && result.clicks >= maxClicks) result.stopped = "max-clicks";
    return result;
  }

  // 已购买作品页禁止注入任何界面，所以改为同源读取该页 HTML 再解析，
  // 拿页面实际列出的编号与筛选条件，和已购接口清单做差集。
  // seedDoc 传入「眼前这份 DOM」时第一页不再重复请求（并先在真实页面上把列表展开到全部）；
  // startUrl 用当前地址，这样页面上已经选好的月份/类型筛选会被带进翻页对比。
  async function fetchBoughtPageSnapshot({
    maxPages = 12,
    seedDoc = null,
    startUrl = null,
    expand = true,
    onExpandProgress = null,
    followAllPeriod = true,
    requestSession = "deal",
  } = {}) {
    const shouldStop = () => requestSessionStopped(requestSession);
    const section = currentDlsiteSection();
    const firstUrl = startUrl || new URL(`/${section}/mypage/userbuy`, location.origin).toString();
    const ids = [];
    let filters = [];
    let totalText = "";
    let pages = 0;
    let expanded = { clicks: 0, rows: 0, stopped: "" };
    // 远程抓来的 HTML 里如果还挂着「もっと見る」按钮（纯 JS、没有对应链接），
    // 说明这一页本来就只显示了一部分，翻页也补不回来，要告诉调用方。
    let expandBlocked = false;
    // 这一页是不是只列了一个月：是的话条数会被裁小，不能当全量。
    let periodFiltered = false;
    let periodLabel = "";
    let followedAllPeriod = false;
    // 用来认定「哪一页才是这一轮列表的基准」：切到全期間时第一页作废，要重取一次表头/总数。
    let metaReady = false;
    const visited = new Set();
    const queue = [firstUrl];
    while (queue.length && pages < maxPages) {
      if (shouldStop()) break;
      const next = queue.shift();
      if (visited.has(next)) continue;
      visited.add(next);
      let doc = null;
      let pageUrl = next;
      if (seedDoc && !pages) {
        doc = seedDoc;
        // 用户要求「购买历史要展开到全部后读取」：眼前这页只显示了一部分，
        // 先把原站的「もっと見る」点到消失，再解析，否则结算/清单只覆盖前几条。
        if (expand) {
          try {
            expanded = await expandPurchasedListFully(doc, {
              onProgress: onExpandProgress,
              shouldStop,
            });
          } catch (error) {
            console.warn(`[${APP_NAME}] purchased expand failed:`, error);
          }
        }
      } else {
        let html = "";
        try {
          html = await fetchSameOriginText(next, "已购买作品页", { requestSession });
        } catch (error) {
          if (!pages) throw error;
          break;
        }
        doc = new DOMParser().parseFromString(html, "text/html");
        if (purchasedMoreControl(doc)) expandBlocked = true;
      }
      pages += 1;
      if (!metaReady) {
        periodLabel = purchasedPeriodFilterLabel(doc);
        // 页面还停在某个月（下拉选着月份，或地址本身就是 /year/…/month/…）：
        // 切换成「全部」还得再点一次「表示」才生效，所以这里直接把那次提交算出来抓一遍。
        if (followAllPeriod && (periodLabel || purchasedUrlHasPeriodFilter(pageUrl))) {
          const switched = await followAllPeriodPage(doc, pageUrl, visited, requestSession);
          if (switched) {
            const switchedLabel = purchasedPeriodFilterLabel(switched.doc);
            if (!switchedLabel) {
              doc = switched.doc;
              pageUrl = switched.url;
              followedAllPeriod = true;
              periodLabel = "";
            }
          }
        }
        filters = pageFilterSummary(doc);
        totalText = purchasedPageTotalText(doc);
        periodFiltered = Boolean(periodLabel);
        metaReady = true;
      }
      for (const id of purchasedPageIds(doc)) {
        if (!ids.includes(id)) ids.push(id);
      }
      for (const link of doc.querySelectorAll('a[href*="userbuy"]')) {
        const href = link.getAttribute("href") || "";
        if (!/page\/\d+|[?&]page=\d+|p=\d+/i.test(href)) continue;
        const absolute = new URL(href, pageUrl).toString();
        if (!visited.has(absolute) && !queue.includes(absolute)) queue.push(absolute);
      }
    }
    // 队列还有没读的页说明 maxPages 被截断了，数量会比页面真实条数少，
    // 调用方要据此提示「未读全」，不能当成页面全量用。
    return {
      ids,
      filters,
      pages,
      totalText,
      complete: queue.length === 0,
      expanded,
      expandBlocked,
      periodFiltered,
      periodLabel,
      followedAllPeriod,
    };
  }

  // ---- 已购买作品页：史低标注 + 「亏了多少」结算 ----
  // 这一页以前完全不注入界面。按用户要求改为只做两件事：在「价格（含税）」
  // 列里补一行史低，在列头放一个结算按钮；不碰原站的排列、筛选和下载入口。
  const PURCHASED_ROW_ATTRIBUTE = "data-dltracker-purchased-row";
  const PURCHASED_PAID_ATTRIBUTE = "data-dltracker-purchased-paid";
  const PURCHASED_PAID_CURRENCY_ATTRIBUTE = "data-dltracker-purchased-currency";
  // 第一次解析时记下价格单元格的原文：注入史低标签后单元格文本会被污染，
  // 二次解析（弹窗、重复点击）必须从这份原文取数，否则「史低379 JPY」会被当成实付。
  const PURCHASED_PAID_RAW_ATTRIBUTE = "data-dltracker-purchased-raw";
  const PURCHASED_LOW_CLASSNAME = "dltracker-purchased-low";
  // 已购页表头里「价格」那一列的字样：日文界面是「価格（税込）」，中文界面是「价格（含税）」。
  const PURCHASED_PRICE_HEADER_RE = /価格|价格|價格|料金|price/i;
  // DLsite 的作品类型代码（`work_type`）。已购页本身不显示类型，但「音声」「漫画」
  // 「游戏」在结算列表里差别很大，所以按代码补一列中文简称；不认识的代码原样显示。
  const PURCHASED_WORK_TYPE_LABELS = { SOU: "音声", MNG: "漫画", GAM: "游戏", ICG: "CG/插画", NRE: "小说", ACN: "动画", MUS: "音乐", IMT: "素材", TOL: "工具", ETC: "其他" };
  const PURCHASED_TOOLBAR_CLASSNAME = "dltracker-purchased-toolbar";
  const PURCHASED_LOSS_OVERLAY_CLASSNAME = "dltracker-purchased-loss-overlay";
  const PURCHASED_LOW_BATCH_SIZE = 5;
  const PURCHASED_LOW_BATCH_PAUSE_MS = 400;
  const purchasedLowCache = new Map();
  let purchasedLowBusy = false;
  // 记录「已经点过按钮、取过史低」的那张表。换页或改筛选后表格会被整张替换，
  // 这里就不相等，按钮重新可点——不在用户点之前发任何请求。
  let purchasedLowStartedFor = null;
  let purchasedLowBusySince = 0;
  // 上一次读取卡死（例如 IndexedDB 被其它标签页占住）时不要把按钮永久锁住。
  const PURCHASED_LOW_BUSY_TIMEOUT_MS = 120000;
  let purchasedCnyRateMemo;

  // 从「1,980円」「￥1,980」「1,980 日元」「¥62.00」里取金额和币种。
  // 一格里有多个金额时取最后一个：DLsite 的划线原价在前、实付在后。
  // 中文界面（currency=CNY）会把价格显示成带两位小数的人民币，只认「円/JPY」会解析失败，
  // 所以这里把人民币标记和小数写法一起认下来，交给上层换算。
  function parseAmountInfo(value) {
    const text = String(value ?? "").replace(/[\u00a0\u3000]/g, " ");
    const AMOUNT = "([0-9][0-9,，]*(?:\\.[0-9]+)?)";
    const collect = (pattern) => [...text.matchAll(pattern)]
      .map((matched) => ({
        amount: Number(String(matched[1]).replace(/[,，]/g, "")),
        raw: String(matched[0]).trim(),
      }))
      .filter((item) => Number.isFinite(item.amount));
    const last = (list) => list[list.length - 1];
    const yen = collect(new RegExp(`${AMOUNT}\\s*(?:円|日元|日圓|JPY|yen)`, "gi"));
    if (yen.length) return { ...last(yen), currency: "JPY" };
    const cny = collect(new RegExp(`${AMOUNT}\\s*(?:元|人民币|人民幣|CNY|RMB)`, "gi"));
    if (cny.length) return { ...last(cny), currency: "CNY" };
    // 也有把币种写在前面的（「CNY 1,234.50」「JPY 1980」）。
    const cnyPrefix = collect(new RegExp(`(?:CNY|RMB)\\s*${AMOUNT}`, "gi"));
    if (cnyPrefix.length) return { ...last(cnyPrefix), currency: "CNY" };
    const yenPrefix = collect(new RegExp(`(?:JPY|yen)\\s*${AMOUNT}`, "gi"));
    if (yenPrefix.length) return { ...last(yenPrefix), currency: "JPY" };
    const symbolic = collect(new RegExp(`[¥￥]\\s*${AMOUNT}`, "g"));
    if (symbolic.length) {
      const picked = last(symbolic);
      // 只有符号时靠小数位判断：「¥62.00」是人民币，「￥2,530」是日元。
      return { ...picked, currency: /\./.test(picked.raw) ? "CNY" : "JPY" };
    }
    return { amount: null, currency: "", raw: "" };
  }

  function parseYenAmount(value) {
    return parseAmountInfo(value).amount;
  }

  // 页面里可能有多张表（筛选、分页等），取包含作品链接最多的那张。
  function purchasedPriceTable(root = document) {
    let best = null;
    let bestCount = 0;
    for (const table of root?.querySelectorAll?.("table") || []) {
      // 脚本自己弹出的窗口里也有带作品链接的表格（「算算亏了多少」的明细表）。
      // 手机端整页只有这张表，不排除的话就会被当成页面价格表，工具栏反被搬进弹窗里。
      if (table.closest?.(".dltracker-reach-overlay")) continue;
      const count = table.querySelectorAll('a[href*="product_id/"]').length;
      if (count > bestCount) {
        best = table;
        bestCount = count;
      }
    }
    return best;
  }

  // 表头行不一定是第一行（上面可能还有筛选/合计行），取第一张有 TH 的行。
  function purchasedHeaderCells(table) {
    const rows = [...(table?.rows || [])];
    const header = rows.find((row) =>
      [...(row.cells || [])].some((cell) =>
        String(cell?.tagName || "").toUpperCase() === "TH")) || rows[0] || null;
    return header ? [...(header.cells || [])] : [];
  }

  // 列号只作为「参考」：已购页的数据行首列有时带 colspan/rowspan，
  // 列序会和表头错开一格，光靠表头文字会把史低标签塞进「支付方式」列。
  // 所以这里先用表头取候选，再用「这一列有多少行真能解析出金额」复核。
  function purchasedPriceColumnIndex(table) {
    const headerCells = purchasedHeaderCells(table);
    const labelIndex = headerCells.findIndex((cell) =>
      PURCHASED_PRICE_HEADER_RE.test(cell.textContent || ""));
    const counts = new Map();
    for (const row of [...(table?.rows || [])]) {
      if (!row.querySelector?.('a[href*="product_id/"]')) continue;
      [...(row.cells || [])].forEach((cell, index) => {
        if (parseAmountInfo(purchasedCellText(cell)).amount === null) return;
        counts.set(index, (counts.get(index) || 0) + 1);
      });
    }
    let bestIndex = -1;
    let bestCount = 0;
    for (const [index, count] of counts) {
      if (count > bestCount) {
        bestIndex = index;
        bestCount = count;
      }
    }
    if (labelIndex >= 0 && (counts.get(labelIndex) || 0) > 0) {
      // 表头指的列确实有金额，但若另一列金额覆盖得更全（表头错位一格），以覆盖全的为准。
      if (bestIndex >= 0 && bestCount > (counts.get(labelIndex) || 0)) return bestIndex;
      return labelIndex;
    }
    if (bestIndex >= 0) return bestIndex;
    return labelIndex;
  }

  // 按钮要挂在「价格（含税）」那一列表头上，所以先按表头文字找，
  // 找不到再退回统计出来的列号。
  function purchasedPriceHeaderCell(table, priceIndex = -1) {
    const cells = purchasedHeaderCells(table);
    const byLabel = cells.find((cell) =>
      PURCHASED_PRICE_HEADER_RE.test(cell.textContent || ""));
    if (byLabel) return byLabel;
    if (priceIndex >= 0 && cells[priceIndex]) return cells[priceIndex];
    return null;
  }

  // 已购页在中文界面下按人民币显示；史低永远是日元，所以这里统一折算成日元再比较，
  // 同时记下原始人民币金额与原文，方便在弹窗里解释「为什么这一行没算」。
  function purchasedPaidToYen(amount, currency) {
    if (!Number.isFinite(amount)) return { yen: null, cny: null };
    if (currency !== "CNY") return { yen: amount, cny: null };
    const rate = typeof purchasedCnyRate === "function" ? purchasedCnyRate() : null;
    return {
      yen: Number.isFinite(rate) && rate > 0 ? amount / rate : null,
      cny: amount,
    };
  }

  // 价格单元格里可能已经有我们注入的史低标签，解析金额时必须把它排除，
  // 否则「史低379 JPY / 16.16 RMB」会被读成实付金额，整行差额直接变 0。
  function purchasedCellText(cell) {
    if (!cell) return "";
    const nodes = cell.childNodes;
    if (nodes && typeof nodes.length === "number" && nodes.length) {
      let text = "";
      for (const node of nodes) {
        if (node?.nodeType === 1 &&
          node.classList?.contains(PURCHASED_LOW_CLASSNAME)) continue;
        text += String(node?.textContent || "");
      }
      if (text.trim()) return text.replace(/\s+/g, " ").trim();
    }
    const fallback = String(cell.textContent || "");
    const chipText = String(
      cell.querySelector?.(`.${PURCHASED_LOW_CLASSNAME}`)?.textContent || "",
    );
    return (chipText ? fallback.split(chipText).join(" ") : fallback)
      .replace(/\s+/g, " ")
      .trim();
  }

  // 有些语言/货币组合下价格格只剩「1,980」「62.00」这种不带币种的数字。
  // 这种写法只在「整格就是一个金额」时才认，避免把数量、日期当成价格。
  function purchasedAmountFromText(value, hint = "") {
    const info = parseAmountInfo(value);
    if (Number.isFinite(info.amount)) return info;
    const text = String(value ?? "").replace(/[\u00a0\u3000]/g, " ").trim();
    const matched = text.match(/^[¥￥]?\s*([0-9][0-9,，]*(?:\.[0-9]+)?)\s*(?:元|円|日元|JPY|CNY)?$/i);
    if (!matched) return { amount: null, currency: "", raw: "" };
    const amount = Number(matched[1].replace(/[,，]/g, ""));
    if (!Number.isFinite(amount)) return { amount: null, currency: "", raw: "" };
    let currency = "";
    if (/元/.test(text)) currency = "CNY";
    else if (/円|日元|JPY/i.test(text)) currency = "JPY";
    else if (/CNY/i.test(text)) currency = "CNY";
    else if (hint) currency = hint;
    // 只有裸数字时按小数位猜：两位小数更像人民币，整数更像日元。
    else currency = /\./.test(matched[1]) ? "CNY" : "JPY";
    return { amount, currency, raw: text };
  }

  // 页面当前用哪种货币结算（中文界面的已购页是 currency=CNY）。
  // 只用来给「裸数字」兜底，拿不到就按日元处理。
  function purchasedCurrencyHint() {
    try {
      if (typeof location !== "undefined" && location?.search) {
        const value = new URLSearchParams(location.search).get("currency");
        if (value) return String(value).toUpperCase();
      }
    } catch (error) {
      console.warn(`[${APP_NAME}] currency hint failed:`, error);
    }
    return "";
  }

  // 逐行定位「价格（含税）」那一格：以「这一格里真的有金额」为准，
  // 表头列号只在多个候选之间决定优先级。这样即使数据行列序和表头错开一格，
  // 史低标签也不会再被塞进「支付方式」列。
  function purchasedRowPriceCell(tr, priceIndex = -1, hint = "") {
    const cells = [...(tr?.cells || [])];
    if (!cells.length) return null;
    const picked = [];
    cells.forEach((cell, index) => {
      const text = purchasedCellText(cell);
      // 带币种的金额最可信；裸数字容易和数量、日期混淆，只认「整格就是一个短数字」。
      if (Number.isFinite(parseAmountInfo(text).amount)) {
        picked.push({ cell, index, level: 2 });
        return;
      }
      if (text.length > 12) return;
      if (Number.isFinite(purchasedAmountFromText(text, hint).amount)) {
        picked.push({ cell, index, level: 1 });
      }
    });
    if (!picked.length) {
      return priceIndex >= 0 ? cells[priceIndex] || null : null;
    }
    const atPrice = picked.find((item) => item.index === priceIndex);
    const trusted = picked.filter((item) => item.level === 2);
    // 表头指的那一格只有在「本来是金额」或「整行都没有带币种的金额」时才优先。
    if (atPrice && (atPrice.level === 2 || !trusted.length)) return atPrice.cell;
    if (trusted.length) return trusted[trusted.length - 1].cell;
    return picked[picked.length - 1].cell;
  }

  // ---- 手机端（xxx-touch）已购买作品页 ----
  // 手机版没有 <table>，每条购买记录是一个卡片：
  //   li > dl > dt.work_thumb / dd.work_name / dd.work_price / dd.work_genre / dd.work_date
  // 先找出包含作品链接最多的 ul.work_list，再按卡片结构逐条解析；
  // 解析出来的行与桌面表格完全相同，后面的结算、史低、弹窗全部复用。
  function purchasedMobileList(root = document) {
    let best = null;
    let bestCount = 0;
    const nodes = root?.querySelectorAll?.(".buy_work_list ul, ul.work_list") || [];
    for (const list of nodes) {
      // 同理：弹窗里若出现作品列表，也不能当成已购列表。
      if (list.closest?.(".dltracker-reach-overlay")) continue;
      const count = list.querySelectorAll('a[href*="product_id/"]').length;
      if (count > bestCount) {
        best = list;
        bestCount = count;
      }
    }
    return best;
  }

  // 金额拆成 <span class="work_price_base">379</span><span class="work_price_suffix"> JPY</span>，
  // 后面还跟着「/ 全额点数」。只拼前两段，避免把支付方式当成金额。
  function purchasedMobilePriceText(li) {
    const base = li?.querySelector?.(".work_price_base");
    if (base) {
      const suffix = li.querySelector(".work_price_suffix");
      return `${base.textContent || ""} ${suffix?.textContent || ""}`
        .replace(/[\u00a0\u3000]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
    const box = li?.querySelector?.(".work_price");
    if (!box) return "";
    const method = box.querySelector?.(".payment_method");
    const text = nativePriceText(box);
    return (method?.textContent ? text.split(method.textContent).join(" ") : text)
      .replace(/[\u00a0\u3000]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // 卡片自带类型图标（<span class="icon_MNG" title="漫画">），用作品类型码表翻译成中文。
  // icon_GEN（全年龄）这类年龄分级不在码表里，会被自动跳过。
  function purchasedMobileWorkType(li) {
    for (const span of li?.querySelectorAll?.(".work_genre span") || []) {
      const code = String(span?.className || "").match(/icon_([A-Za-z0-9]+)/)?.[1]?.toUpperCase();
      if (code && Object.prototype.hasOwnProperty.call(PURCHASED_WORK_TYPE_LABELS, code)) {
        return { code, label: PURCHASED_WORK_TYPE_LABELS[code] };
      }
    }
    return { code: "", label: "" };
  }

  function purchasedMobileRows(root = document) {
    const list = purchasedMobileList(root);
    if (!list) return { list: null, rows: [] };
    const hint = purchasedCurrencyHint();
    const rows = [];
    for (const li of list.querySelectorAll("li")) {
      const link = li.querySelector?.('a[href*="product_id/"]');
      if (!link) continue;
      const matched = String(link.getAttribute("href") || "").match(/([RBV]J\d{6,})/i);
      if (!matched) continue;
      const id = matched[1].toUpperCase();
      if (rows.some((row) => row.id === id)) continue;
      const cell = li.querySelector(".work_price");
      // 注入史低标签后卡片文本会被污染，所以优先用第一次解析时记下的原文。
      const storedRaw = li.getAttribute(PURCHASED_PAID_RAW_ATTRIBUTE);
      const rawText = storedRaw !== null && storedRaw !== undefined
        ? String(storedRaw).replace(/\s+/g, " ").trim()
        : purchasedMobilePriceText(li);
      const stored = li.getAttribute(PURCHASED_PAID_ATTRIBUTE);
      const parsedAmount = purchasedAmountFromText(rawText, hint);
      let amount = stored !== null && stored !== ""
        ? Number(stored)
        : parsedAmount.amount;
      let currency = stored !== null && stored !== ""
        ? (li.getAttribute(PURCHASED_PAID_CURRENCY_ATTRIBUTE) || "")
        : parsedAmount.currency;
      if (!Number.isFinite(amount)) amount = null;
      if (amount !== null && !currency) currency = "JPY";
      const normalized = purchasedPaidToYen(amount, currency);
      // 元数据缓存里有类型就用它，没有就用卡片上的图标兜底（手机版本来就会显示）。
      const cachedType = purchasedWorkTypeOf(id);
      const type = cachedType.code ? cachedType : purchasedMobileWorkType(li);
      const titleNode = li.querySelector(".work_name a, .work_name");
      rows.push({
        id,
        tr: li,
        cell,
        paid: normalized.yen,
        paidCny: normalized.cny,
        paidRaw: rawText,
        currency,
        typeCode: type.code,
        typeLabel: type.label,
        title: (titleNode?.textContent || link.textContent || "")
          .replace(/\s+/g, " ").trim().slice(0, 90),
        href: link.href || link.getAttribute("href") || "",
      });
    }
    return { list, rows };
  }

  function purchasedRowsFromRoot(root = document) {
    const table = purchasedPriceTable(root);
    if (!table) {
      // 手机端没有表格：退回卡片解析，key 用列表元素做「同一份列表」的身份。
      const mobile = purchasedMobileRows(root);
      if (mobile.list) {
        return {
          table: null,
          list: mobile.list,
          key: mobile.list,
          priceIndex: -1,
          rows: mobile.rows,
          mode: "list",
        };
      }
      return { table: null, list: null, key: null, priceIndex: -1, rows: [], mode: "" };
    }
    const priceIndex = purchasedPriceColumnIndex(table);
    const hint = purchasedCurrencyHint();
    const rows = [];
    for (const tr of table.querySelectorAll("tr")) {
      const link = tr.querySelector('a[href*="product_id/"]');
      if (!link) continue;
      const matched = String(link.getAttribute("href") || "").match(/([RBV]J\d{6,})/i);
      if (!matched) continue;
      const id = matched[1].toUpperCase();
      if (rows.some((row) => row.id === id)) continue;
      const cell = purchasedRowPriceCell(tr, priceIndex, hint);
      // 注入史低后单元格文本会被污染，所以优先用第一次解析时记下的原文。
      const storedRaw = tr.getAttribute(PURCHASED_PAID_RAW_ATTRIBUTE);
      const rawText = storedRaw !== null && storedRaw !== undefined
        ? String(storedRaw).replace(/\s+/g, " ").trim()
        : purchasedCellText(cell);
      const stored = tr.getAttribute(PURCHASED_PAID_ATTRIBUTE);
      const parsedAmount = purchasedAmountFromText(rawText, hint);
      let amount = stored !== null && stored !== ""
        ? Number(stored)
        : parsedAmount.amount;
      let currency = stored !== null && stored !== ""
        ? (tr.getAttribute(PURCHASED_PAID_CURRENCY_ATTRIBUTE) || "")
        : parsedAmount.currency;
      if (!Number.isFinite(amount)) amount = null;
      // 老版本只写过日元金额，没有币种属性；那时页面也只会显示日元。
      if (amount !== null && !currency) currency = "JPY";
      const normalized = purchasedPaidToYen(amount, currency);
      const workType = purchasedWorkTypeOf(id);
      rows.push({
        id,
        tr,
        cell,
        paid: normalized.yen,
        paidCny: normalized.cny,
        paidRaw: rawText,
        currency,
        typeCode: workType.code,
        typeLabel: workType.label,
        title: (link.textContent || "").replace(/\s+/g, " ").trim().slice(0, 90),
        href: link.href || "",
      });
    }
    return { table, list: null, key: table, priceIndex, rows, mode: "table" };
  }

  function purchasedLowestFor(id) {
    return purchasedLowCache.get(String(id || "").toUpperCase()) || null;
  }

  function purchasedWorkTypeLabel(code) {
    const key = String(code || "").toUpperCase();
    if (!key) return "";
    return PURCHASED_WORK_TYPE_LABELS[key] || key;
  }

  // 类型只能从商品元数据里拿：缓存里没有就返回空，由 ensurePurchasedWorkTypes 去补。
  function purchasedWorkTypeOf(id, cache = null) {
    const key = String(id || "").toUpperCase();
    if (!key) return { code: "", label: "" };
    const store = (cache ||
      (typeof loadDealCache === "function" ? loadDealCache() : null))?.metadata || {};
    const code = String(store[key]?.raw?.work_type || "").toUpperCase();
    if (!code) return { code: "", label: "" };
    return { code, label: purchasedWorkTypeLabel(code) };
  }

  // 弹窗要标类型：缓存里没有的编号批量补一次（走商品元数据接口，本身就带 30 分钟缓存）。
  // 失败不影响结算，类型列显示「-」。
  async function ensurePurchasedWorkTypes(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : [])
      .map((id) => String(id || "").toUpperCase())
      .filter(Boolean))];
    const missing = list.filter((id) => !purchasedWorkTypeOf(id).code);
    if (!missing.length) return;
    try {
      await ensureProductMetadata(missing);
    } catch (error) {
      console.warn(`[${APP_NAME}] purchased work type failed:`, error);
    }
  }

  // 日元在前，人民币按本地价格对估算并明确标注。
  function purchasedLowChipText(row, cnyRate = null) {
    const cached = purchasedLowestFor(row?.id);
    if (!cached) return { text: "史低读取中…", tone: "pending" };
    const lowest = Number.isFinite(cached.lowest) ? cached.lowest : null;
    if (lowest === null) return { text: "无史低数据", tone: "unknown" };
    const rate = Number.isFinite(cnyRate)
      ? cnyRate
      : (typeof purchasedCnyRate === "function" ? purchasedCnyRate() : null);
    const cny = Number.isFinite(rate) && rate > 0
      ? ` ≈ ${(Math.round(lowest) * rate).toFixed(2)} RMB`
      : "";
    const head = `史低${Math.round(lowest)} JPY${cny}`;
    // 和表格用同一套取整：标签上的数字必须能直接相减得到弹窗里的差额。
    const paid = Number.isFinite(row?.paid) ? Math.round(row.paid) : null;
    if (paid === null) return { text: head, tone: "info" };
    const diff = paid - Math.round(lowest);
    if (diff > 0) return { text: head, tone: "loss" };
    if (diff < 0) return { text: head, tone: "win" };
    return { text: head, tone: "even" };
  }

  // 逐条对比实付与史低。lowestOf 可注入，便于测试不依赖缓存。
  // 金额一律先取整成「整数円」再参与加总：表格里显示的就是参与计算的那个数，
  // 这样把「差额」列加起来一定等于合计差额，不会出现「表格和汇总对不上」。
  function purchasedLossSummary(rows, lowestOf = null) {
    const resolve = typeof lowestOf === "function"
      ? lowestOf
      : (row) => {
        const cached = purchasedLowestFor(row?.id);
        return Number.isFinite(cached?.lowest) ? cached.lowest : null;
      };
    const compared = [];
    const missing = [];
    const unparsed = [];
    let totalPaid = 0;
    let totalLowest = 0;
    let overpaidCount = 0;
    let cheaperCount = 0;
    let evenCount = 0;
    let overpaidTotal = 0;
    let savedTotal = 0;
    let rowsTotal = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      rowsTotal += 1;
      const paidValue = Number.isFinite(row?.paid) ? Math.round(row.paid) : null;
      if (paidValue === null) {
        // 价格列解析不到金额的行单独留档，弹窗里要摊出原文来定位格式。
        unparsed.push({ ...row });
        continue;
      }
      const lowestValue = resolve(row);
      const lowest = Number.isFinite(lowestValue) ? Math.round(lowestValue) : null;
      if (lowest === null) {
        // 没读到史低的条目只列出来，不参与两边合计，避免差额被单边拉偏。
        missing.push({ ...row, paid: paidValue });
        continue;
      }
      totalPaid += paidValue;
      totalLowest += lowest;
      const diff = paidValue - lowest;
      if (diff > 0) {
        overpaidCount += 1;
        overpaidTotal += diff;
      } else if (diff < 0) {
        cheaperCount += 1;
        savedTotal += -diff;
      } else {
        evenCount += 1;
      }
      compared.push({ ...row, paid: paidValue, lowest, diff });
    }
    compared.sort((left, right) => right.diff - left.diff);
    const netDiff = totalPaid - totalLowest;
    // 自检：明细差额之和必须等于合计差额，否则说明有行被漏算或重复计入。
    const diffSum = compared.reduce((sum, row) => sum + row.diff, 0);
    return {
      compared,
      missing,
      unparsed,
      rowsTotal,
      countedCount: compared.length,
      totalPaid,
      totalLowest,
      overpaidCount,
      cheaperCount,
      evenCount,
      overpaidTotal,
      savedTotal,
      netDiff,
      diffSum,
      selfCheckOk: diffSum === netDiff,
    };
  }

  // 用本地已缓存的商品元数据估算人民币汇率，估不出来就只显示日元。结果会记住，
  // 避免给每一行渲染标签时都重算一遍。
  // 之前取「第一个同时有 JPY/CNY 价格的商品」，那条要是早期缓存或价格被改过，
  // 整页人民币折算就会跟着偏，和页面上的数字对不上。改成取多条的**中位数**。
  function purchasedCnyRate() {
    if (purchasedCnyRateMemo !== undefined) return purchasedCnyRateMemo;
    const metadata = loadDealCache()?.metadata || {};
    const ratios = [];
    for (const id of Object.keys(metadata).slice(0, 400)) {
      const product = normalizedMetadataProduct(id, metadata[id]?.raw);
      const yen = product.price;
      const cny = product.cnyPrice;
      if (!(yen > 0) || !(cny > 0)) continue;
      const ratio = cny / yen;
      // DLsite 的人民币定价大致在 1 元兑 7～40 円之间，超出这个范围的多半是脏数据。
      if (ratio > 0.025 && ratio < 0.15) ratios.push(ratio);
    }
    let rate = null;
    if (ratios.length) {
      ratios.sort((left, right) => left - right);
      const middle = Math.floor(ratios.length / 2);
      rate = ratios.length % 2
        ? ratios[middle]
        : (ratios[middle - 1] + ratios[middle]) / 2;
    }
    purchasedCnyRateMemo = Number.isFinite(rate) && rate > 0 ? rate : null;
    return purchasedCnyRateMemo;
  }

  // 差额和汇总里的金额也要能直接对上页面上的人民币：折算值跟在日元后面，
  // 形如「+1,076円 ≈ +¥45.84」。估不出汇率时只返回日元部分，不留半截括号。
  function purchasedCnyAmountText(yen, rate = null, options = {}) {
    if (!Number.isFinite(yen)) return "";
    const resolved = Number.isFinite(rate)
      ? rate
      : (typeof purchasedCnyRate === "function" ? purchasedCnyRate() : null);
    if (!(resolved > 0)) return "";
    const sign = yen < 0 ? "-" : options.plus && yen > 0 ? "+" : "";
    return `${sign}¥${(Math.abs(yen) * resolved).toFixed(2)}`;
  }

  function purchasedYenCnyText(yen, rate = null, options = {}) {
    if (!Number.isFinite(yen)) return "-";
    const head = `${options.plus && yen > 0 ? "+" : ""}${toYen(yen)}`;
    const cny = purchasedCnyAmountText(yen, rate, options);
    return cny ? `${head} ≈ ${cny}` : head;
  }

  async function persistPurchasedLowest(item) {
    if (!isValidRjCode(item?.rjCode)) return;
    const now = nowIso();
    const existing = await getPriceRecord(item.rjCode);
    const input = {
      rjCode: item.rjCode,
      lowestPrice: item.lowestPrice,
      lastChecked: now,
      updatedAt: now,
      dlwatcherUrl: item.dlwatcherUrl || buildDlwatcherPageUrl(item.rjCode),
    };
    if (Number.isFinite(item.regularPrice)) input.regularPrice = item.regularPrice;
    if (Number.isFinite(item.discountRate)) input.discountRate = item.discountRate;
    if (item.saleHistory) input.saleHistory = item.saleHistory;
    if (existing && !Number.isFinite(existing.lowestPrice)) {
      // 历史专用记录可能尚无价格；直接补齐，同时保留已有收藏和历史字段。
      await storePut(STORE_PRICES, { ...existing, ...input });
      return;
    }
    await upsertPriceRecord(input);
  }

  // 先查本地 IndexedDB，再按小批量补请求 DLwatcher，成功后顺手落到同一个库里，
  // 下次打开这一页就不用再联网。
  async function ensurePurchasedLowestPrices(rows, onProgress = null) {
    const targets = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row?.id) continue;
      const id = String(row.id).toUpperCase();
      // VJ 这类 DLwatcher 不收录的编号直接标记为无数据，避免一直停在「读取中」。
      if (!isValidRjCode(id) && !purchasedLowCache.has(id)) {
        purchasedLowCache.set(id, { lowest: null, source: "unsupported" });
        continue;
      }
      if (targets.some((item) => item.id === id)) continue;
      targets.push(row);
    }
    const total = targets.length;
    let done = 0;
    const report = () => {
      if (typeof onProgress !== "function") return;
      try {
        onProgress(done, total);
      } catch (error) {
        console.warn(`[${APP_NAME}] purchased progress failed:`, error);
      }
    };
    const pending = [];
    for (const row of targets) {
      if (purchasedLowCache.has(row.id)) {
        done += 1;
        continue;
      }
      let record = null;
      try {
        record = await getPriceRecord(row.id);
      } catch {
        record = null;
      }
      if (record && Number.isFinite(record.lowestPrice)) {
        purchasedLowCache.set(row.id, {
          lowest: record.lowestPrice,
          regular: Number.isFinite(record.regularPrice) ? record.regularPrice : null,
          source: "cache",
        });
        done += 1;
        continue;
      }
      pending.push(row);
    }
    report();
    for (let index = 0; index < pending.length; index += PURCHASED_LOW_BATCH_SIZE) {
      const batch = pending.slice(index, index + PURCHASED_LOW_BATCH_SIZE);
      const fetched = await Promise.all(batch.map((row) =>
        fetchPriceFromDlwatcher(row.id).catch(() => ({
          rjCode: row.id,
          lowestPrice: null,
        }))));
      for (const item of fetched) {
        purchasedLowCache.set(item.rjCode, {
          lowest: Number.isFinite(item?.lowestPrice) ? item.lowestPrice : null,
          regular: Number.isFinite(item?.regularPrice) ? item.regularPrice : null,
          source: "dlwatcher",
          fetchedAt: Date.now(),
        });
        done += 1;
      }
      await Promise.all(fetched
        .filter((item) => Number.isFinite(item?.lowestPrice))
        .map((item) => persistPurchasedLowest(item).catch((error) => {
          console.warn(`[${APP_NAME}] persist lowest failed:`, error);
        })));
      report();
      if (index + PURCHASED_LOW_BATCH_SIZE < pending.length) {
        await sleep(PURCHASED_LOW_BATCH_PAUSE_MS);
      }
    }
    return purchasedLowCache;
  }

  function renderPurchasedLowChip(row) {
    if (!row?.cell) return;
    let chip = row.cell.querySelector(`.${PURCHASED_LOW_CLASSNAME}`);
    if (!chip) {
      chip = document.createElement("span");
      chip.className = PURCHASED_LOW_CLASSNAME;
      row.cell.appendChild(chip);
    }
    const state = purchasedLowChipText(row);
    chip.dataset.tone = state.tone;
    if (chip.textContent !== state.text) chip.textContent = state.text;
    const lowest = purchasedLowestFor(row.id)?.lowest;
    const paid = Number.isFinite(row.paid) ? row.paid : null;
    const lowestRounded = Number.isFinite(lowest) ? Math.round(lowest) : null;
    const paidRounded = paid === null ? null : Math.round(paid);
    const diff = lowestRounded !== null && paidRounded !== null
      ? paidRounded - lowestRounded
      : null;
    chip.title = [
      `实付 ${paidRounded === null ? "-" : toYen(paidRounded)}`,
      `史低 ${lowestRounded === null ? "-" : toYen(lowestRounded)}`,
      diff === null ? "" : diff > 0 ? `贵 ${toYen(diff)}` : diff < 0 ? `省 ${toYen(-diff)}` : "持平",
    ].filter(Boolean).join("｜");
  }

  function renderPurchasedLowChips(rows) {
    for (const row of Array.isArray(rows) ? rows : []) renderPurchasedLowChip(row);
  }

  function setPurchasedToolbarStatus(text) {
    const status = document.querySelector(
      `.${PURCHASED_TOOLBAR_CLASSNAME} .dltracker-purchased-status`,
    );
    if (status && status.textContent !== text) status.textContent = text;
  }

  function ensurePurchasedToolbar(table, priceIndex, rows, list = null) {
    const host = purchasedPriceHeaderCell(table, priceIndex);
    let toolbar = document.querySelector(`.${PURCHASED_TOOLBAR_CLASSNAME}`);
    if (toolbar && host && toolbar.parentElement !== host) {
      // 旧版本在列序错位时把工具栏挂到了「支付方式」列，这里搬回价格列。
      host.appendChild(toolbar);
    } else if (toolbar && !host && list?.parentElement &&
      (toolbar.parentElement !== list.parentElement || toolbar.nextElementSibling !== list)) {
      // 手机端没有表头：工具栏固定挂在作品列表 ul.work_list 的前面。
      list.parentElement.insertBefore(toolbar, list);
    }
    if (!toolbar) {
      toolbar = document.createElement("div");
      toolbar.className = PURCHASED_TOOLBAR_CLASSNAME;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dltracker-purchased-button dltracker-purchased-loss-button";
      button.textContent = "算算亏了多少";
      const diffButton = document.createElement("button");
      diffButton.type = "button";
      diffButton.className = "dltracker-purchased-button dltracker-purchased-diff-button";
      diffButton.textContent = "数量对不上？";
      diffButton.title = "把本页（含翻页）列出的作品和 DLsite 已购接口清单逐条对比，看少了哪几部";
      // 事件挂在工具栏上而不是按钮上：页面重绘可能把按钮克隆成新节点，
      // 那样直接挂在按钮上的监听就丢了，表现为「点了没反应」。
      toolbar.addEventListener("click", (event) => {
        const target = event.target?.closest?.(".dltracker-purchased-button") || null;
        if (!target || !toolbar.contains(target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (target.classList.contains("dltracker-purchased-diff-button")) {
          void openPurchasedDiffDialog();
        } else {
          void runPurchasedLowestComparison();
        }
      });
      const status = document.createElement("span");
      status.className = "dltracker-purchased-status";
      toolbar.append(button, diffButton, status);
      if (host) {
        host.appendChild(toolbar);
      } else if (list?.parentElement) {
        // 手机端没有表头，挂在作品列表上方。
        list.parentElement.insertBefore(toolbar, list);
      } else if (table?.parentElement) {
        table.parentElement.insertBefore(toolbar, table);
      } else {
        return;
      }
    }
    const button = toolbar.querySelector(".dltracker-purchased-loss-button");
    const withPaid = (Array.isArray(rows) ? rows : []).filter((row) =>
      Number.isFinite(row.paid)).length;
    if (button) {
      // 以前这里按「有没有解析到实付金额」禁用按钮：价格列一旦换了格式（比如中文界面
      // 按人民币显示），整页都解析不到金额，按钮就变成点不动的灰按钮，用户只能以为坏了。
      // 现在永远可点，解析不到就在弹窗里把价格列原文摊出来。
      button.disabled = false;
      button.title = withPaid
        ? "点一下才去读史低：把本页每一部的实付价和历史最低价对比，算出多花了多少"
        : "价格列还没解析到金额，点一下会打开弹窗并显示价格列原文，方便反馈";
    }
  }

  // 只有用户点了「算算亏了多少」才去取史低、才往价格列写标签。
  // 没点之前这一页保持原样，不发任何史低请求。
  async function runPurchasedLowestComparison() {
    if (!isPurchasedWorksPage(location.href)) return;
    if (purchasedLowBusy) {
      // 上一次读取卡住了才允许重入，正常读取中忽略重复点击。
      if (Date.now() - purchasedLowBusySince < PURCHASED_LOW_BUSY_TIMEOUT_MS) return;
      purchasedLowBusy = false;
    }
    purchasedLowBusy = true;
    purchasedLowBusySince = Date.now();
    const button = document.querySelector(
      `.${PURCHASED_TOOLBAR_CLASSNAME} .dltracker-purchased-loss-button`,
    );
    if (button) button.disabled = true;
    let table = null;
    try {
      // 用户要求「购买历史要展开到全部后读取」：这一页默认只列出最近一批，
      // 先点原站的「もっと見る」到点不出新行为止，否则结算只覆盖眼前几行。
      setPurchasedToolbarStatus("展开购买历史…");
      const expanded = await expandPurchasedListFully(document, {
        onProgress: (clicks, rows) => {
          setPurchasedToolbarStatus(`展开购买历史（第 ${clicks} 次，${rows} 条）`);
        },
      });
      const parsed = purchasedRowsFromRoot(document);
      // 桌面端用表格、手机端用列表元素做「同一份列表」的身份标记。
      table = parsed.key;
      const rows = parsed.rows;
      if (expanded.clicks) {
        setPurchasedToolbarStatus(`已展开 ${rows.length} 条`);
      }
      // 页面被月份/类型筛过的时候，结算只能覆盖眼前这几条 —— 说清楚，
      // 免得又以为「就买了这么点」。
      if (rows.length && !purchasedPageIsUnfiltered(location.href)) {
        setPurchasedToolbarStatus(
          `本页有筛选，只结算这 ${rows.length} 条（看全部请清掉筛选）`,
        );
      }
      if (!rows.length) {
        setPurchasedToolbarStatus("没读到作品行，刷新页面后再点");
        return;
      }
      // 已经全部命中缓存（例如刚点过一次）就不必再跑进度，直接出结果。
      if (rows.every((row) => purchasedLowestFor(row.id))) {
        purchasedLowStartedFor = table;
        renderPurchasedLowChips(rows);
        setPurchasedToolbarStatus(`史低 ${rows.length}/${rows.length}`);
      } else {
        setPurchasedToolbarStatus(`读取史低 0/${rows.length}`);
        await ensurePurchasedLowestPrices(rows, (done, total) => {
          setPurchasedToolbarStatus(total ? `读取史低 ${done}/${total}` : "");
          renderPurchasedLowChips(rows);
        });
        purchasedLowStartedFor = table;
        renderPurchasedLowChips(rows);
        const resolved = rows.filter((row) =>
          Number.isFinite(purchasedLowestFor(row.id)?.lowest)).length;
        setPurchasedToolbarStatus(`史低 ${resolved}/${rows.length}`);
      }
      // 弹窗里要标作品类型（音声/漫画/游戏），缓存里没有的顺手补一次，再读一遍表格。
      await ensurePurchasedWorkTypes(rows.map((row) => row.id));
      openPurchasedLossDialog();
    } catch (error) {
      console.warn(`[${APP_NAME}] purchased lowest failed:`, error);
      setPurchasedToolbarStatus("史低读取失败");
    } finally {
      purchasedLowBusy = false;
      const current = document.querySelector(
        `.${PURCHASED_TOOLBAR_CLASSNAME} .dltracker-purchased-loss-button`,
      );
      const currentTable = purchasedRowsFromRoot(document).key;
      // 无论表格有没有被换掉，按钮都要回到可点状态，否则一次异常就永久卡死。
      if (current) current.disabled = false;
      // 读取过程中翻页了：表格已被替换，重新挂按钮，等用户再点。
      if (currentTable && currentTable !== table) enhancePurchasedWorksPage();
    }
  }

  // ---- 「数量对不上？」：把已购页（含当前筛选与翻页）和已购接口清单做差集 ----
  function purchasedDiffTitle(id, cache = null) {
    const metadata = (cache || loadDealCache())?.metadata || {};
    const raw = metadata[id]?.raw;
    if (!raw) return null;
    const product = normalizedMetadataProduct(id, raw);
    return product || null;
  }

  // 同源探测单个编号的作品页最终地址：DLsite 会把「同一作品的旧编号/语言版编号」
  // 302 到当前主编号，作品被删掉则直接 404。只发 HEAD，不下载页面内容。
  async function probeProductIdTarget(id) {
    const section = currentDlsiteSection();
    const url = new URL(`/${section}/work/=/product_id/${id}.html`, location.origin);
    const send = (method) => fetch(url, {
      method,
      credentials: "same-origin",
      redirect: "follow",
      headers: { Accept: "text/html" },
    });
    try {
      let response = await send("HEAD");
      if (response.status === 405 || response.status === 501) {
        response = await send("GET");
      }
      const matched = String(response.url || "").match(/product_id\/([RBV]J\d{6,})/i);
      return {
        status: response.status,
        target: matched ? matched[1].toUpperCase() : "",
      };
    } catch (error) {
      return {
        status: 0,
        target: "",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // 同一作品的另一个编号：标题去掉【簡体中文版】/译者后缀后的键相同，就算同一部作品。
  // 优先在「本页列出的编号」里找，这样能直接告诉用户「你手上还有一个能用的编号」。
  function purchasedDiffSiblingOf(id, options = {}) {
    const titleKeyOf = typeof options.titleKeyOf === "function"
      ? options.titleKeyOf
      : () => "";
    const key = titleKeyOf(id);
    if (!key) return "";
    const groups = [
      Array.isArray(options.pageIds) ? options.pageIds : [],
      Array.isArray(options.apiIds) ? options.apiIds : [],
    ];
    for (const group of groups) {
      for (const other of group) {
        if (String(other) === String(id)) continue;
        if (titleKeyOf(other) === key) return String(other);
      }
    }
    return "";
  }

  function purchasedDiffReasonOf(id, probe, pageSet, context = {}) {
    if (!probe) return { kind: "unknown", text: "未能探测" };
    if (probe.target && probe.target !== id) {
      // 用鸭子类型判断，避免跨上下文 instanceof Set 失效。
      const onPage = Boolean(pageSet && typeof pageSet.has === "function" &&
        pageSet.has(probe.target));
      return {
        kind: "alias",
        target: probe.target,
        text: `同一作品换号/语言版，页面显示 ${probe.target}${onPage ? "（本页已列出）" : ""}`,
      };
    }
    if (probe.status === 404 || probe.status === 410) {
      const sibling = typeof context.siblingOf === "function"
        ? context.siblingOf(id) || ""
        : "";
      if (sibling) {
        return {
          kind: "alias-removed",
          target: sibling,
          text: `原版销售页已下架，同一作品的 ${sibling} 仍在售/可下载` +
            "（购买记录不受影响）",
        };
      }
      return {
        kind: "gone",
        text: "销售页已下架（404）；购买记录仍在「購入履歴」里，可尝试再下载",
      };
    }
    if (probe.status >= 400) {
      return { kind: "error", text: `作品页返回 HTTP ${probe.status}` };
    }
    return { kind: "same", text: "作品页正常，页面把它并到了同一作品的其它条目" };
  }

  // 只探测「接口有、页面没有」的编号，最多 24 条、并发 4，点按钮才跑。
  async function explainMissingOnPage(missingIds, pageSet, options = {}) {
    const targets = missingIds.slice(0, 24);
    const reasons = new Map();
    if (!targets.length) return reasons;
    // 先补一次作品元数据：作品页 404 时 info/ajax 仍然返回标题，
    // 靠标题键就能认出「同一作品当前还在售的另一个编号」。
    const pageIds = Array.isArray(options.pageIds) ? options.pageIds : [];
    let metadata = options.metadata instanceof Map ? options.metadata : new Map();
    if (!metadata.size) {
      try {
        metadata = await ensureProductMetadataBatches(
          [...targets, ...pageIds],
          options.metadataOptions || {},
        );
      } catch (error) {
        console.warn(`[${APP_NAME}] purchased diff metadata failed:`, error);
      }
    }
    const titleKeyOf = (id) => {
      const product = metadata.get(id) || purchasedDiffTitle(id);
      return product?.title
        ? boughtWorkTitleKey(product.title, product.siteId || "")
        : "";
    };
    const siblingOf = (id) => purchasedDiffSiblingOf(id, {
      titleKeyOf,
      pageIds,
      apiIds: options.apiIds || [],
    });
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const id = targets[cursor];
        cursor += 1;
        const probe = await probeProductIdTarget(id);
        reasons.set(id, purchasedDiffReasonOf(id, probe, pageSet, { siblingOf }));
      }
    };
    const lanes = Math.min(4, targets.length);
    await Promise.all(Array.from({ length: lanes }, () => worker()));
    return reasons;
  }

  function purchasedDiffReasonText(reason) {
    if (!reason) return "";
    return reason.text || "";
  }

  // 纯函数，便于单测：把差集整理成可复制的文本。
  function purchasedDiffText({
    apiIds = [],
    pageIds = [],
    missingOnPage = [],
    extraOnPage = [],
    filters = [],
    totalText = "",
    pages = 0,
    apiNote = "",
    cache = null,
    workCount = 0,
    duplicateWorks = [],
    reasons = null,
  }) {
    const lines = [
      "已购买作品页 vs 已购接口清单",
      `接口清单 ${apiIds.length} 条｜本页（含翻页 ${pages} 页）${pageIds.length} 部｜` +
        `差 ${apiIds.length - pageIds.length} 条`,
    ];
    if (Number.isFinite(workCount) && workCount > 0) {
      lines.push(`按作品归组：${apiIds.length} 条编号 = ${workCount} 部作品` +
        (duplicateWorks.length
          ? `（${duplicateWorks.length} 部作品有多个编号）`
          : ""));
    }
    if (totalText) lines.push(`页面自称总数：${totalText}`);
    if (filters.length) {
      lines.push(`页面筛选：${filters
        .map((filter) => `${filter.name}=${filter.selected || "?"}`)
        .join("　")}`);
    }
    if (apiNote) lines.push(`备注：${apiNote}`);
    lines.push("", `接口有但页面没有（${missingOnPage.length}）`);
    if (!missingOnPage.length) lines.push("  （无）");
    for (const id of missingOnPage) {
      const product = purchasedDiffTitle(id, cache);
      const extra = [
        product?.title && product.title !== id ? product.title : "",
        product?.siteId ? product.siteId : "",
        Number.isFinite(product?.price) ? `${product.price}円` : "",
        purchasedDiffReasonText(reasons?.get?.(id)),
      ].filter(Boolean);
      lines.push(`  ${id}${extra.length ? `｜${extra.join("｜")}` : ""}`);
    }
    if (extraOnPage.length) {
      lines.push("", `页面有但接口没有（${extraOnPage.length}）`);
      for (const id of extraOnPage) lines.push(`  ${id}`);
    }
    if (duplicateWorks.length) {
      lines.push("", `同一部作品的多个编号（${duplicateWorks.length} 部）`);
      for (const group of duplicateWorks) {
        lines.push(`  ${group.ids.join(" / ")}｜${group.title || "（无标题缓存）"}`);
      }
    }
    return lines.join("\n");
  }

  async function collectPurchasedDiff() {
    const index = loadAccountIndex();
    let apiIds = boughtCountBreakdown(index, loadLanguageFamilyCache(), loadDealCache()).bought;
    let apiNote = "";
    try {
      const section = currentDlsiteSection();
      const url = new URL(`/${section}${DLSITE_BOUGHT_PRODUCTS_PATH}`, location.origin);
      const token = dlsiteBoughtToken();
      if (token) url.searchParams.set("_", token);
      const payload = await fetchSameOriginJson(url, "已购清单");
      const items = boughtDiagnosticItems(payload);
      if (items.ids.length) {
        apiIds = items.ids;
      } else {
        apiNote = "接口没有返回任何编号，下面用的是本地记录";
      }
    } catch (error) {
      apiNote = `接口读取失败，改用本地记录：${
        error instanceof Error ? error.message : String(error)}`;
    }
    // 核对弹窗要的是「页面此刻列出的东西」，所以沿用当前地址（含筛选），
    // 也不去追「全期間」——否则差异永远为 0，这个弹窗就没意义了。
    const snapshot = await fetchBoughtPageSnapshot({
      seedDoc: document,
      startUrl: location.href,
      followAllPeriod: false,
    });
    const pageSet = new Set(snapshot.ids);
    const apiSet = new Set(apiIds);
    const cache = loadDealCache();
    const breakdown = boughtCountBreakdown(index, loadLanguageFamilyCache(), cache);
    const groups = boughtWorkGroups(apiIds, {
      titleOf: (id) => purchasedDiffTitle(id, cache)?.title || "",
      siteOf: (id) => purchasedDiffTitle(id, cache)?.siteId || "",
      workKeyOf: (id) => index?.entries?.[id]?.workKey || "",
      familyKeyOf: breakdown.familyKeyOf,
    });
    const missingOnPage = apiIds.filter((id) => !pageSet.has(id));
    // 逐条探测差异原因（同作品换号 / 原版下架但简中版在售 / 彻底下架），只探测缺的那几条。
    let reasons = new Map();
    try {
      reasons = await explainMissingOnPage(missingOnPage, pageSet, {
        pageIds: snapshot.ids,
        apiIds,
      });
    } catch (error) {
      console.warn(`[${APP_NAME}] purchased diff probe failed:`, error);
    }
    return {
      apiIds,
      pageIds: snapshot.ids,
      workCount: groups.count,
      duplicateWorks: groups.duplicates,
      reasons,
      missingOnPage,
      extraOnPage: snapshot.ids.filter((id) => !apiSet.has(id)),
      filters: snapshot.filters,
      totalText: snapshot.totalText,
      pages: snapshot.pages,
      apiNote,
    };
  }

  function purchasedSummaryChip(label, value, tone) {
    const node = document.createElement("span");
    if (tone) node.className = `is-${tone}`;
    const strong = document.createElement("strong");
    strong.textContent = `${label}：`;
    node.append(strong, document.createTextNode(String(value)));
    return node;
  }

  function closePurchasedDiffDialog() {
    document.querySelector(".dltracker-purchased-diff-overlay")?.remove();
    unlockReachDialogScroll();
  }

  async function openPurchasedDiffDialog() {
    if (!isPurchasedWorksPage(location.href)) return;
    closePurchasedDiffDialog();
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay dltracker-purchased-diff-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closePurchasedDiffDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-purchased-loss-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closePurchasedDiffDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "为什么数量对不上";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closePurchasedDiffDialog);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    const loading = document.createElement("p");
    loading.className = "dltracker-purchased-loss-note";
    loading.textContent = "正在同源读取已购买作品页（含翻页）并对比已购接口…";
    body.appendChild(loading);
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
    let result = null;
    try {
      result = await collectPurchasedDiff();
    } catch (error) {
      loading.textContent = `对比失败：${
        error instanceof Error ? error.message : String(error)}`;
      return;
    }
    const summaryBox = document.createElement("div");
    summaryBox.className = "dltracker-purchased-loss-summary";
    const diff = result.apiIds.length - result.pageIds.length;
    summaryBox.append(
      purchasedSummaryChip("已购接口编号", `${result.apiIds.length} 条`),
      purchasedSummaryChip("按作品归组", `${result.workCount ?? result.apiIds.length} 部`),
      purchasedSummaryChip("本页列出的作品", `${result.pageIds.length} 部`),
      purchasedSummaryChip(
        "差额",
        diff === 0
          ? "一致"
          : `${diff > 0 ? "页面少" : "页面多"} ${Math.abs(diff)} 条`,
        diff > 0 ? "loss" : diff < 0 ? "win" : "",
      ),
    );
    if (result.totalText) {
      summaryBox.appendChild(purchasedSummaryChip("页面自称总数", result.totalText));
    }
    if (result.filters.length) {
      summaryBox.appendChild(purchasedSummaryChip(
        "页面筛选",
        result.filters
          .map((filter) => `${filter.name}=${filter.selected || "?"}`)
          .join("　"),
      ));
    }
    const reasonOf = (id) => result.reasons?.get?.(id) || null;
    const aliasCount = result.missingOnPage
      .filter((id) => reasonOf(id)?.kind === "alias").length;
    const removedCount = result.missingOnPage
      .filter((id) => reasonOf(id)?.kind === "alias-removed").length;
    const goneCount = result.missingOnPage
      .filter((id) => reasonOf(id)?.kind === "gone").length;
    if (aliasCount) summaryBox.appendChild(purchasedSummaryChip("同作品换号", `${aliasCount} 条`));
    if (removedCount) {
      summaryBox.appendChild(purchasedSummaryChip("原版下架·简中版在售", `${removedCount} 条`, "win"));
    }
    if (goneCount) {
      summaryBox.appendChild(purchasedSummaryChip("销售页已下架", `${goneCount} 条`, "loss"));
    }
    const tableWrap = document.createElement("div");
    tableWrap.className = "dltracker-purchased-loss-table-wrap";
    if (result.missingOnPage.length) {
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      for (const label of ["#", "编号", "标题", "站点", "价格", "原因"]) {
        const th = document.createElement("th");
        th.textContent = label;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      const tbody = document.createElement("tbody");
      result.missingOnPage.forEach((id, position) => {
        const product = purchasedDiffTitle(id);
        const tr = document.createElement("tr");
        const reason = reasonOf(id);
        tr.className = reason?.kind === "gone" ? "is-loss" : "is-alias";
        const cells = [
          String(position + 1),
          id,
          product?.title && product.title !== id ? product.title : "（无标题缓存）",
          product?.siteId || "-",
          Number.isFinite(product?.price) ? `${product.price} 円` : "-",
          purchasedDiffReasonText(reason) || "（探测中未完成）",
        ];
        cells.forEach((text, cellIndex) => {
          const td = document.createElement("td");
          td.textContent = text;
          if (cellIndex === 1) td.className = "is-diff";
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.append(thead, tbody);
      tableWrap.appendChild(table);
    } else {
      const same = document.createElement("p");
      same.className = "dltracker-purchased-loss-note";
      same.textContent = "本页列出的作品和接口清单完全一致，一条没少。";
      tableWrap.appendChild(same);
    }
    const blocks = [];
    if (result.duplicateWorks?.length) {
      const heading = document.createElement("p");
      heading.className = "dltracker-purchased-loss-note";
      heading.textContent = `同一部作品的多个编号（${result.duplicateWorks.length} 部）：` +
        "DLsite 给同一部作品的原版和它並存的其它版本各发了一个编号，" +
        "已购接口按编号返回，已购页只列出一条，所以按编号数会偏多。";
      blocks.push(heading);
      for (const group of result.duplicateWorks) {
        const line = document.createElement("p");
        line.className = "dltracker-purchased-loss-note";
        line.textContent = `${group.ids.join(" / ")}｜${group.title || "（无标题缓存）"}`;
        blocks.push(line);
      }
    }
    const notes = [];
    if (result.extraOnPage.length) {
      notes.push(`页面有但接口没有 ${result.extraOnPage.length} 条：` +
        `${result.extraOnPage.join("、")}。`);
    }
    if (result.missingOnPage.length) {
      notes.push("「原因」列是逐条同源探测作品页得到的：" +
        "「同作品换号」= 这个编号现在 302 到另一个主编号；" +
        "「原版下架·简中版在售」= 原版的销售页撤了，但同一部作品的简中版还活着，" +
        "你也已经拥有它，作品本身没有失效；" +
        "只有「销售页已下架」才是连销售页都没了。");
      notes.push("不管是哪一种，你买过的东西都不会因为页面消失而失效：" +
        "购买记录一直在「マイページ → 購入履歴（ダウンロード履歴）」里，" +
        "DLsite 官方规则是 2016 年以后停售的作品仍可再下载（社团注销账号除外）；" +
        "DLsite Play 的「My Items」不显示停售作品，所以那边看不到不代表没了。");
    }
    if (result.apiNote) notes.push(result.apiNote);
    notes.push(`对比时共读取了 ${result.pages} 页已购买作品页。`);
    const noteNode = document.createElement("p");
    noteNode.className = "dltracker-purchased-loss-note";
    noteNode.textContent = notes.join("");
    const actions = document.createElement("div");
    actions.className = "dltracker-purchased-loss-actions";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "is-primary";
    copyButton.textContent = "复制文本版";
    const status = document.createElement("span");
    copyButton.addEventListener("click", async () => {
      const copied = await copyCartDiagnosticText(purchasedDiffText(result));
      status.textContent = copied ? "已复制" : "复制失败，可先截图";
    });
    actions.append(copyButton, status);
    body.replaceChildren(summaryBox, tableWrap, ...blocks, noteNode, actions);
  }

  function enhancePurchasedWorksPage() {
    if (!isPurchasedWorksPage(location.href)) return;
    // 弹窗开着时页面上的 DOM 变动与已购列表无关（弹窗自己也会引起变动）。
    // 这时重挂工具栏没有意义，手机端还容易把按钮挂到弹窗里，直接跳过。
    if (document.querySelector(`.${PURCHASED_LOSS_OVERLAY_CLASSNAME}`)) return;
    injectStyle();
    const { table, list, key, priceIndex, rows } = purchasedRowsFromRoot(document);
    // 桌面端是表格、手机端是卡片列表，两者只要解析出作品行就都算数。
    if (!rows.length) return;
    for (const row of rows) {
      row.tr.setAttribute(PURCHASED_ROW_ATTRIBUTE, "1");
      // 原文先存一份：之后往这个单元格里注入史低标签，文本就不干净了。
      row.tr.setAttribute(PURCHASED_PAID_RAW_ATTRIBUTE, row.paidRaw || "");
      if (Number.isFinite(row.paid)) {
        row.tr.setAttribute(PURCHASED_PAID_ATTRIBUTE, String(row.paid));
        // 存进去的是已折算成日元的金额，读回时按 JPY 处理，避免人民币被当成日元再用一次。
        row.tr.setAttribute(PURCHASED_PAID_CURRENCY_ATTRIBUTE, "JPY");
      }
    }
    ensurePurchasedToolbar(table, priceIndex, rows, list);
    // 同一张表/同一份列表已经点过按钮（例如 SPA 局部重绘）才把标签补回来；
    // 没点过就什么都不加，页面保持原样。
    if (purchasedLowStartedFor === key) renderPurchasedLowChips(rows);
  }

  // 价格列解析不到金额时，把表头与几行单元格原文摊出来：用户复制这一块就能定位格式。
  function purchasedPriceDiagnosticText(rows, priceIndex = -1, table = null) {
    const list = Array.isArray(rows) ? rows : [];
    const headerCells = table ? purchasedHeaderCells(table) : [];
    const lines = [
      priceIndex >= 0
        ? `价格列：第 ${priceIndex + 1} 列`
        : "没定位到「价格」列（表头里没有 価格/价格/價格/price 字样）",
      `本页作品行：${list.length}`,
    ];
    if (headerCells.length) {
      lines.push(`表头：${headerCells
        .map((cell, index) => `${index + 1}.${
          String(cell?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 14) || "-"}`)
        .join(" ｜ ")}`);
    }
    const samples = list.slice(0, 5).map((row) => {
      const text = String(row?.paidRaw || "").slice(0, 48);
      return `${row?.id || "?"}｜${text || "（空）"}${row?.currency ? `｜${row.currency}` : ""}`;
    });
    if (samples.length) lines.push("价格列原文：", ...samples.map((line) => `  ${line}`));
    // 列序和表头错开时，从整行原文里能一眼看出金额到底落在第几列。
    const wide = list.slice(0, 2).map((row) => {
      const cells = [...(row?.tr?.cells || [])].map((cell, index) =>
        `${index + 1}:${purchasedCellText(cell).slice(0, 18) || "-"}`);
      return `${row?.id || "?"}｜${cells.join(" ｜ ")}`;
    });
    if (wide.length) lines.push("整行各列原文：", ...wide.map((line) => `  ${line}`));
    return lines.join("\n");
  }

  function purchasedLossText(summary, diagnostic = "") {
    const rate = typeof purchasedCnyRate === "function" ? purchasedCnyRate() : null;
    // 三列统一成「主（≈另一种货币）」：实付、史低、差额都能同时看到日元和人民币。
    const money = (yen, options = {}) => {
      const head = `${options.plus && yen > 0 ? "+" : ""}${toYen(yen)}`;
      const cny = purchasedCnyAmountText(yen, rate, options);
      return cny ? `${head}（≈${cny}）` : head;
    };
    const lines = [
      "已购买作品｜实付 vs 史低",
      `本页 ${summary.rowsTotal} 部｜计入合计 ${summary.countedCount} 部` +
        `｜未计入 ${summary.missing.length + summary.unparsed.length} 部` +
        `（无史低 ${summary.missing.length}／价格未解析 ${summary.unparsed.length}）`,
      `实付合计 ${money(summary.totalPaid)}｜史低合计 ${money(summary.totalLowest)}` +
        `｜差额 ${summary.netDiff === 0 ? "持平" : money(summary.netDiff, { plus: true })}`,
      `比史低贵 ${summary.overpaidCount} 部，多花 ${money(summary.overpaidTotal)}` +
        `；比史低便宜 ${summary.cheaperCount} 部，省 ${money(summary.savedTotal)}` +
        `；持平 ${summary.evenCount} 部`,
      `自检：明细差额之和 ${money(summary.diffSum)}` +
        `（与合计差额${summary.selfCheckOk ? "一致" : "不一致"}）`,
      "",
      "编号｜类型｜实付｜史低｜差额",
    ];
    for (const row of summary.compared) {
      // 人民币界面下实付的「原文」就是人民币，主行保留原文、副行给折算日元；其余一律日元主行。
      const paid = row.currency === "CNY" && Number.isFinite(row.paidCny)
        ? `${row.paidRaw || `${row.paidCny} 元`}（≈${toYen(row.paid)}）`
        : money(row.paid);
      lines.push([
        row.id,
        row.typeLabel || "-",
        paid,
        money(row.lowest),
        row.diff === 0 ? "持平" : money(row.diff, { plus: true }),
      ].join("｜"));
    }
    if (summary.missing.length) {
      lines.push("", `无史低（未计入）：${summary.missing
        .map((row) => `${row.id}${row.typeLabel ? `（${row.typeLabel}）` : ""}`)
        .join(", ")}`);
    }
    if (summary.unparsed.length) {
      lines.push("", "价格未解析（未计入）：", ...summary.unparsed.map((row) =>
        `  ${row.id}${row.typeLabel ? `｜${row.typeLabel}` : ""}` +
        `｜${String(row.paidRaw || "").slice(0, 48) || "（空）"}`));
    }
    if (diagnostic) lines.push("", "价格列解析情况：", diagnostic);
    return lines.join("\n");
  }

  function closePurchasedLossDialog() {
    document.querySelector(`.${PURCHASED_LOSS_OVERLAY_CLASSNAME}`)?.remove();
    unlockReachDialogScroll();
  }

  function openPurchasedLossDialog() {
    closePurchasedLossDialog();
    const { table: pageTable, rows, priceIndex } = purchasedRowsFromRoot(document);
    const summary = purchasedLossSummary(rows);
    const diagnostic = purchasedPriceDiagnosticText(rows, priceIndex, pageTable);
    const cnyRate = purchasedCnyRate();
    const overlay = document.createElement("div");
    overlay.className = `dltracker-reach-overlay ${PURCHASED_LOSS_OVERLAY_CLASSNAME}`;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closePurchasedLossDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-purchased-loss-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closePurchasedLossDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "算算亏了多少";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closePurchasedLossDialog);
    header.append(title, close);

    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    const summaryBox = document.createElement("div");
    summaryBox.className = "dltracker-purchased-loss-summary";
    const chip = (label, value, tone) => {
      const node = document.createElement("span");
      if (tone) node.className = `is-${tone}`;
      const strong = document.createElement("strong");
      strong.textContent = `${label}：`;
      node.append(strong, document.createTextNode(String(value)));
      return node;
    };
    const excluded = summary.missing.length + summary.unparsed.length;
    const amount = (yen, options = {}) => purchasedYenCnyText(yen, cnyRate, options);
    summaryBox.append(
      chip("本页", `${summary.rowsTotal} 部`),
      chip("计入合计", `${summary.countedCount} 部`),
      chip("比史低贵", `${summary.overpaidCount} 部`, "loss"),
      chip("多花", amount(summary.overpaidTotal), "loss"),
      chip("比史低便宜", `${summary.cheaperCount} 部`, "win"),
      chip("省下", amount(summary.savedTotal), "win"),
      chip("持平", `${summary.evenCount} 部`),
      chip(
        "合计差额",
        summary.netDiff > 0
          ? `多花 ${amount(summary.netDiff)}`
          : summary.netDiff < 0
            ? `省 ${amount(-summary.netDiff)}`
            : "持平",
        summary.netDiff > 0 ? "loss" : summary.netDiff < 0 ? "win" : "",
      ),
    );
    if (excluded) {
      summaryBox.appendChild(chip(
        "未计入",
        `${excluded} 部（表格末尾单列）`,
        "",
      ));
    }
    if (cnyRate) {
      const cny = document.createElement("span");
      cny.className = "is-note";
      cny.textContent = `人民币金额按本地商品估算的汇率折算：1 元 ≈ ${(1 / cnyRate).toFixed(1)} 円` +
        "（实际扣款以支付时为准）";
      summaryBox.appendChild(cny);
    }
    if (summary.selfCheckOk === false) {
      const warn = document.createElement("span");
      warn.className = "is-loss";
      warn.textContent = "明细差额之和与合计差额不一致，请复制文本版反馈";
      summaryBox.appendChild(warn);
    }
    const tableWrap = document.createElement("div");
    tableWrap.className = "dltracker-purchased-loss-table-wrap";
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const label of ["#", "作品", "类型", "实付", "史低", "差额", "说明"]) {
      const th = document.createElement("th");
      th.textContent = label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    const tbody = document.createElement("tbody");
    // 三列金额都渲染成「日元主行 + 人民币小字」：之前只有差额带人民币，实付/史低
    // 在人民币界面下还得自己心算，对不上页面上的数字。
    const moneyCell = (yen, options = {}) => {
      if (!Number.isFinite(yen)) return { main: "-" };
      const main = `${options.plus && yen > 0 ? "+" : ""}${toYen(yen)}`;
      const cny = purchasedCnyAmountText(yen, cnyRate, options);
      return { main, sub: cny ? `≈ ${cny}` : "" };
    };
    const paidCell = (row) => {
      if (!Number.isFinite(row.paid)) return { main: "-" };
      if (row.currency === "CNY" && Number.isFinite(row.paidCny)) {
        // 页面原文就是人民币：主行保留原文（¥62.00），副行给折算的日元。
        return {
          main: row.paidRaw || `${row.paidCny} 元`,
          sub: `≈ ${toYen(row.paid)}`,
        };
      }
      return moneyCell(row.paid);
    };
    const appendRow = (row, position, options = {}) => {
      const tr = document.createElement("tr");
      if (options.excluded) tr.classList.add("is-muted");
      else if (row.diff > 0) tr.classList.add("is-loss");
      else if (row.diff < 0) tr.classList.add("is-win");
      const diffCell = options.excluded
        ? { main: "未计入" }
        : row.diff === 0
          ? { main: "持平" }
          : moneyCell(row.diff, { plus: true });
      const cells = [
        String(position + 1),
        row.title ? `${row.id} ${row.title}` : row.id,
        row.typeLabel || "-",
        paidCell(row),
        options.excluded || !Number.isFinite(row.lowest) ? { main: "-" } : moneyCell(row.lowest),
        diffCell,
        options.note || "",
      ];
      cells.forEach((cell, cellIndex) => {
        const td = document.createElement("td");
        const value = cell && typeof cell === "object" ? cell : { main: String(cell) };
        if (cellIndex === 1 && row.href) {
          const link = document.createElement("a");
          link.href = row.href;
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = value.main;
          td.appendChild(link);
        } else {
          td.appendChild(document.createTextNode(value.main));
          if (value.sub) {
            const small = document.createElement("small");
            small.className = "is-cny";
            small.textContent = value.sub;
            td.appendChild(small);
          }
        }
        // 金额列不换行，人民币折行放在小字里。
        if (cellIndex >= 3 && cellIndex <= 5) td.classList.add("is-money");
        if (cellIndex === 5) td.classList.add("is-diff");
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    };
    summary.compared.forEach((row, position) => appendRow(row, position, {
      note: row.currency === "CNY" ? "人民币价按汇率折成円" : "",
    }));
    // 没算进来的行也要出现在表里，否则「本页 N 部」和表里的行数永远对不上。
    summary.missing.forEach((row, offset) => appendRow(row, summary.compared.length + offset, {
      excluded: true,
      note: "DLwatcher 没有这部作品的史低，未计入合计",
    }));
    summary.unparsed.forEach((row, offset) => appendRow(
      row,
      summary.compared.length + summary.missing.length + offset,
      { excluded: true, note: "价格列没解析出金额，未计入合计" },
    ));
    table.append(thead, tbody);
    tableWrap.appendChild(table);
    if (!summary.compared.length) {
      const empty = document.createElement("p");
      empty.className = "dltracker-purchased-loss-note";
      empty.textContent = summary.unparsed.length
        ? `这一页有 ${summary.unparsed.length} 部作品，但价格列一个金额都没解析出来，` +
          "所以算不出亏了多少。下面是价格列原文，复制给助手就能按你页面的实际格式修。"
        : "史低只在点了「算算亏了多少」之后才读取；若点了仍为空，请刷新页面再点一次。";
      tableWrap.appendChild(empty);
      if (summary.unparsed.length) {
        const pre = document.createElement("pre");
        pre.className = "dltracker-purchased-loss-note";
        pre.style.whiteSpace = "pre-wrap";
        pre.style.margin = "0";
        pre.textContent = diagnostic;
        tableWrap.appendChild(pre);
      }
    }
    const notes = [];
    if (summary.missing.length) {
      notes.push(
        `有 ${summary.missing.length} 部没读到史低（${summary.missing
          .map((row) => row.id)
          .join("、")}），未计入合计。`,
      );
    }
    if (summary.unparsed.length) {
      notes.push(`有 ${summary.unparsed.length} 部的价格没解析出来，未计入合计。`);
    }
    notes.push(
      "口径：实付与史低都先取整成整数円，再逐行相减、逐行累加，" +
        `所以「差额」列加起来正好等于合计差额（${toYen(summary.diffSum)}）。`,
    );
    notes.push("只统计当前页列出的作品；史低来自 DLwatcher，读到的结果会缓存到本地。");
    const noteNode = document.createElement("p");
    noteNode.className = "dltracker-purchased-loss-note";
    noteNode.textContent = notes.join("");
    const actions = document.createElement("div");
    actions.className = "dltracker-purchased-loss-actions";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "is-primary";
    copyButton.textContent = "复制文本版";
    const status = document.createElement("span");
    copyButton.addEventListener("click", async () => {
      const copied = await copyCartDiagnosticText(
        purchasedLossText(summary, summary.unparsed.length ? diagnostic : ""),
      );
      status.textContent = copied ? "已复制" : "复制失败，可先截图";
    });
    actions.append(copyButton, status);
    body.append(summaryBox, tableWrap, noteNode, actions);
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
  }

  // DLsite 已购接口返回的是「买过的编号(SKU)」，同一部作品往往同时存在
  // 日本語原版、簡体中文版、繁體中文版的独立编号；已购买作品页只显示其中一条。
  // 所以「已购买 N 部」必须按作品归组，不能直接数编号。
  const WORK_EDITION_WORD =
    "(?:簡体中文|简体中文|繁體中文|繁体中文|中国語|中文|英語|英语|韓国語|韩国语|日本語|翻訳|翻译)(?:版)?";
  const WORK_TITLE_EDITION_PREFIX = new RegExp(
    `^\\s*(?:[【\\[（(]\\s*${WORK_EDITION_WORD}\\s*[】\\]）)]|${WORK_EDITION_WORD})`,
    "u",
  );
  const WORK_TITLE_TRANSLATOR_SUFFIX =
    /(?:[【\[（(]\s*みんなで翻訳\s*[】\]）)])+\s*$/;

  // 纯函数，便于单测：把标题归一化成「作品键」，语言版标记与译者后缀都不参与比较。
  function boughtWorkTitleKey(title, siteId = "") {
    let text = String(title || "").replace(/\s+/gu, "");
    if (!text) return "";
    for (let guard = 0; guard < 4; guard += 1) {
      const next = text.replace(WORK_TITLE_EDITION_PREFIX, "");
      if (next === text) break;
      text = next;
    }
    for (let guard = 0; guard < 4; guard += 1) {
      const next = text.replace(WORK_TITLE_TRANSLATOR_SUFFIX, "");
      if (next === text) break;
      text = next;
    }
    text = text.toLowerCase();
    if (!text) return "";
    return `${text}|${String(siteId || "").toLowerCase()}`;
  }

  // 纯函数，便于单测：把已购编号按作品归组。
  // 优先用标题归组（原版与译名只差一个前缀），标题缺失时退回作品家族，再用家族把
  // 「有标题的一条」和「没标题的一条」并回同一组。
  function boughtWorkGroups(bought, options = {}) {
    const list = (Array.isArray(bought) ? bought : [])
      .map((id) => String(id || "").toUpperCase())
      .filter(Boolean);
    const titleOf = typeof options.titleOf === "function" ? options.titleOf : () => "";
    const siteOf = typeof options.siteOf === "function" ? options.siteOf : () => "";
    // 账号索引里持久化的作品键优先，标题只在没索引时兜底（元数据缓存会过期）。
    const workKeyOf = typeof options.workKeyOf === "function" ? options.workKeyOf : () => "";
    const familyKeyOf = typeof options.familyKeyOf === "function"
      ? options.familyKeyOf
      : (id) => String(id || "").toUpperCase();
    const titleKeyById = new Map();
    const familyTitleKey = new Map();
    for (const id of list) {
      const key = workKeyOf(id) || boughtWorkTitleKey(titleOf(id), siteOf(id));
      titleKeyById.set(id, key);
      if (key) familyTitleKey.set(familyKeyOf(id), key);
    }
    const keyOf = new Map();
    for (const id of list) {
      const direct = titleKeyById.get(id);
      const viaFamily = familyTitleKey.get(familyKeyOf(id));
      keyOf.set(id, direct || viaFamily || `#${familyKeyOf(id)}`);
    }
    const groups = new Map();
    for (const id of list) {
      const key = keyOf.get(id);
      if (!groups.has(key)) groups.set(key, { key, ids: [] });
      groups.get(key).ids.push(id);
    }
    // 同一作品家族里若出现两个键（一条有标题、一条没有），并到条目多的那个键上。
    const familyKeys = new Map();
    for (const id of list) {
      const family = familyKeyOf(id);
      if (!familyKeys.has(family)) familyKeys.set(family, new Set());
      familyKeys.get(family).add(keyOf.get(id));
    }
    for (const keys of familyKeys.values()) {
      if (keys.size < 2) continue;
      const ordered = [...keys].sort((a, b) =>
        (groups.get(b)?.ids.length || 0) - (groups.get(a)?.ids.length || 0));
      const target = groups.get(ordered[0]);
      if (!target) continue;
      for (const other of ordered.slice(1)) {
        const merged = groups.get(other);
        if (!merged) continue;
        target.ids.push(...merged.ids);
        groups.delete(other);
      }
    }
    const result = [...groups.values()].map((group) => {
      const withTitle = group.ids.find((id) => titleOf(id)) || group.ids[0];
      return {
        key: group.key,
        ids: group.ids.slice().sort(),
        title: titleOf(withTitle) || "",
        siteId: siteOf(withTitle) || "",
      };
    }).sort((a, b) => (a.ids[0] < b.ids[0] ? -1 : a.ids[0] > b.ids[0] ? 1 : 0));
    return {
      groups: result,
      count: result.length,
      duplicates: result.filter((group) => group.ids.length > 1),
      keyOf,
    };
  }

  function boughtCountBreakdown(
    index = loadAccountIndex(),
    languageCache = loadLanguageFamilyCache(),
    metadataCache = null,
  ) {
    const entries = index?.entries || {};
    const parents = languageCache?.parents || {};
    const metadata = (metadataCache && metadataCache.metadata) || {};
    const normalize = (list) => (Array.isArray(list) ? list : [])
      .map((id) => String(id || "").toUpperCase())
      .filter(Boolean);
    const bought = normalize(index?.bought);
    const active = normalize(index?.active);
    const later = normalize(index?.later);
    const activeSet = new Set(active);
    const laterSet = new Set(later);
    const familyKeyOf = (id) => String(
      entries[id]?.familyId || entries[id]?.parentId || parents[id] || id,
    ).toUpperCase() || id;
    const productOf = (id) => {
      const raw = metadata[id]?.raw;
      if (!raw || typeof normalizedMetadataProduct !== "function") return null;
      try {
        return normalizedMetadataProduct(id, raw);
      } catch {
        return null;
      }
    };
    const works = boughtWorkGroups(bought, {
      titleOf: (id) => productOf(id)?.title || "",
      siteOf: (id) => productOf(id)?.siteId || "",
      workKeyOf: (id) => entries[id]?.workKey || "",
      familyKeyOf,
    });
    const families = new Map();
    for (const id of bought) {
      const key = familyKeyOf(id);
      if (!families.has(key)) families.set(key, []);
      families.get(key).push(id);
    }
    return {
      bought,
      active,
      later,
      inActive: bought.filter((id) => activeSet.has(id)),
      inLater: bought.filter((id) => laterSet.has(id)),
      familyKeyOf,
      families,
      familyCount: families.size,
      multiSkuFamilies: [...families.entries()].filter(([, ids]) => ids.length > 1),
      works: works.groups,
      workCount: works.count,
      duplicateWorks: works.duplicates,
      missingEntries: bought.filter((id) => !entries[id]),
    };
  }

  // 已购数量按「已购买作品页」的口径统计：接口里多出来的条目（跨分区、已下架、
  // 被 302 到主编号的旧编号、赠品）不计入「已购买」，与页面上看到的条数一致。
  // 没有读到页面时退回接口全量，保证「已购买」不会因为页面读取失败而变 0。
  function pageScopedBoughtBreakdown(
    index = loadAccountIndex(),
    languageCache = loadLanguageFamilyCache(),
    metadataCache = null,
  ) {
    const all = boughtCountBreakdown(index, languageCache, metadataCache);
    const pageIds = (Array.isArray(index?.pageIds) ? index.pageIds : [])
      .map((id) => String(id || "").toUpperCase())
      .filter(Boolean);
    if (!pageIds.length) {
      return { ...all, apiBought: all.bought, offPage: [], scopedByPage: false };
    }
    // 页面明显只是全量的一部分：以接口为准。这条兜底不依赖任何页面结构判断，
    // 所以就算月份筛选、翻页、结构变化全都没认出来，也不会把已购买缩成几条。
    const pagePartial = index?.pagePartial === true || (
      all.bought.length >= 8 &&
      pageIds.length < all.bought.length * 0.6 &&
      all.bought.length - pageIds.length >= 5
    );
    if (pagePartial) {
      return {
        ...all,
        apiBought: all.bought,
        offPage: [],
        extraOnPage: [],
        scopedByPage: false,
        pagePartial: true,
      };
    }
    const pageSet = new Set(pageIds);
    // 以页面为准：页面上列出的就算已购买（含极少数还没进接口的新购），
    // 接口里有但页面没列的单独归到 offPage，不参与统计。
    const breakdown = boughtCountBreakdown(
      { ...index, bought: pageIds },
      languageCache,
      metadataCache,
    );
    return {
      ...breakdown,
      apiBought: all.bought,
      offPage: all.bought.filter((id) => !pageSet.has(id)),
      extraOnPage: pageIds.filter((id) => !all.bought.includes(id)),
      scopedByPage: true,
    };
  }

  function boughtDiagnosticItems(payload) {
    const nested = payload?.bought;
    const list = Array.isArray(nested?.boughts)
      ? nested.boughts
      : Array.isArray(payload?.boughts)
        ? payload.boughts
        : Array.isArray(nested)
          ? nested
          : Array.isArray(payload)
            ? payload
            : [];
    const ids = [];
    const rejected = [];
    for (const item of list) {
      const raw = item && typeof item === "object"
        ? item.product_id || item.workno || item.id || ""
        : item || "";
      const id = String(raw).toUpperCase();
      if (!id) continue;
      if (!isValidProductCode(id)) {
        if (!rejected.includes(id)) rejected.push(id);
        continue;
      }
      if (!ids.includes(id)) ids.push(id);
    }
    return { list, ids, rejected };
  }

  function boughtCountDiagnosticText({
    index,
    breakdown,
    payload,
    fetchError,
    cache = null,
    pageIds = null,
    pageFilters = [],
    pageNote = "",
    samples = 60,
  }) {
    const entries = index?.entries || {};
    const metadata = (cache || loadDealCache())?.metadata || {};
    const siteOf = (id) => {
      const raw = metadata[id]?.raw;
      if (!raw) return "";
      return String(normalizedMetadataProduct(id, raw).siteId || "");
    };
    const priceOf = (id) => {
      const raw = metadata[id]?.raw;
      if (!raw) return null;
      const value = normalizedMetadataProduct(id, raw).price;
      return Number.isFinite(value) ? value : null;
    };
    const siteCounts = {};
    let freeCount = 0;
    for (const id of breakdown.bought) {
      const site = siteOf(id) || "未知";
      siteCounts[site] = (siteCounts[site] || 0) + 1;
      if (priceOf(id) === 0) freeCount += 1;
    }
    const currentSection = currentDlsiteSection();
    const otherSite = breakdown.bought.filter((id) => {
      const site = siteOf(id);
      return site && site !== currentSection;
    });
    const items = payload ? boughtDiagnosticItems(payload) : null;
    const nested = payload?.bought;
    const totalFields = {};
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      for (const [key, value] of Object.entries(nested)) {
        if (/total|count|num|size|all/i.test(key) &&
          (typeof value === "number" || typeof value === "string")) {
          totalFields[key] = value;
        }
      }
    }
    const firstItem = items?.list.find((item) => item && typeof item === "object");
    const itemKeys = firstItem ? Object.keys(firstItem).slice(0, 12) : [];
    const unique = (list) => [...new Set(list)];
    const onlyApi = items
      ? items.ids.filter((id) => !breakdown.bought.includes(id))
      : [];
    const onlyLocal = items
      ? breakdown.bought.filter((id) => !items.ids.includes(id))
      : [];
    const lines = [
      `DLsite 已购计数诊断 v${APP_VERSION}`,
      `时间：${new Date().toISOString()}`,
      `页面分区：${currentDlsiteSection()}`,
      "",
      "—— 脚本记录 ——",
      `已购=${breakdown.bought.length}　立即购买=${breakdown.active.length}　稍后再买=${breakdown.later.length}`,
      `已购∩立即购买=${breakdown.inActive.length}${
        breakdown.inActive.length ? ` [${breakdown.inActive.join(", ")}]` : ""}`,
      `已购∩稍后再买=${breakdown.inLater.length}${
        breakdown.inLater.length ? ` [${breakdown.inLater.join(", ")}]` : ""}`,
      `账号索引：loaded=${Boolean(index?.loaded)} complete=${Boolean(index?.complete)} ` +
        `indexed=${dealNumber(index?.indexed, 0)}/${dealNumber(index?.total, 0)} ` +
        `未读到元数据=${breakdown.missingEntries.length}`,
      // 页面口径单独一行：数字对不上时先看这里（页面被筛过就会标 pagePartial）。
      `页面口径：pagePartial=${Boolean(index?.pagePartial)} ` +
        `页面条数=${(Array.isArray(index?.pageIds) ? index.pageIds.length : 0)} ` +
        `页面合计=${index?.pageTotalText || "-"} 说明=${index?.pageNote || "-"}`,
      `按作品归组=${breakdown.workCount}（${breakdown.duplicateWorks.length} 部作品有多个编号）`,
      `按作品家族去重=${breakdown.familyCount}（多编号家族 ${breakdown.multiSkuFamilies.length} 组）`,
      `站点分布：${Object.entries(siteCounts)
        .map(([site, count]) => `${site}=${count}`)
        .join("　") || "-"}`,
      `价格 0 円的条目=${freeCount}　不在当前分区（${currentSection}）的条目=${otherSite.length}${
        otherSite.length ? ` [${otherSite.join(", ")}]` : ""}`,
    ];
    if (breakdown.duplicateWorks.length) {
      for (const group of breakdown.duplicateWorks.slice(0, 10)) {
        lines.push(`  · 同一作品 ${group.ids.join(", ")}：${group.title || "（无标题缓存）"}`);
      }
    }
    if (breakdown.multiSkuFamilies.length) {
      for (const [familyId, ids] of breakdown.multiSkuFamilies.slice(0, 10)) {
        lines.push(`  · 家族 ${familyId}: ${ids.join(", ")}`);
      }
    }
    let missingOnPage = [];
    let extraOnPage = [];
    if (pageIds) {
      const pageSet = new Set(pageIds);      missingOnPage = breakdown.bought.filter((id) => !pageSet.has(id));
      extraOnPage = pageIds.filter((id) => !breakdown.bought.includes(id));
      lines.push("", "—— 已购买作品页（脚本同源读取）——");
      lines.push(`本页列出的作品=${pageIds.length}　接口清单=${breakdown.bought.length}${
        pageNote ? `　${pageNote}` : ""}`);
      lines.push(`接口有但本页没有=${missingOnPage.length}${
        missingOnPage.length ? ` [${missingOnPage.join(", ")}]` : ""}`);
      lines.push(`本页有但接口没有=${extraOnPage.length}${
        extraOnPage.length ? ` [${extraOnPage.join(", ")}]` : ""}`);
      if (pageFilters.length) {
        lines.push(`页面筛选控件：${pageFilters
          .map((filter) => `${filter.name}=${filter.selected || "?"}(${filter.options}项)`)
          .join("　")}`);
      }
    } else if (pageNote) {
      lines.push("", "—— 已购买作品页 ——", pageNote);
    }
    lines.push("", "—— DLsite 已购接口 ——");
    if (fetchError) {
      lines.push(`接口读取失败：${fetchError}`);
    } else if (items) {
      lines.push(
        `条目数=${items.list.length}　去重编号=${items.ids.length}　` +
          `被过滤编号=${unique(items.rejected).length}${
            items.rejected.length ? ` [${unique(items.rejected).slice(0, 10).join(", ")}]` : ""}`,
      );
      lines.push(`疑似总数字段：${JSON.stringify(totalFields)}`);
      lines.push(`条目字段：${itemKeys.length ? itemKeys.join(", ") : "（无对象条目）"}`);
      lines.push(`接口有而脚本没记=${onlyApi.length}${onlyApi.length ? ` [${onlyApi.join(", ")}]` : ""}`);
      lines.push(`脚本记了但接口没有=${onlyLocal.length}${onlyLocal.length ? ` [${onlyLocal.join(", ")}]` : ""}`);
    }
    lines.push("", "—— 明细（编号｜元数据｜家族｜语言｜站点｜价格｜在购物车）——");
    const detailIds = breakdown.bought.slice(0, samples);
    for (const id of detailIds) {
      const entry = entries[id] || {};
      const price = priceOf(id);
      const cartFlag = breakdown.inActive.includes(id)
        ? "立即购买"
        : breakdown.inLater.includes(id)
          ? "稍后再买"
          : "-";
      lines.push([
        id,
        entry.id ? "有" : "无",
        breakdown.familyKeyOf(id),
        entry.lang ? languageDisplayName(entry.lang) : "-",
        siteOf(id) || "-",
        price === null ? "-" : price === 0 ? "0円" : String(price),
        cartFlag,
      ].join("｜"));
    }
    if (breakdown.bought.length > detailIds.length) {
      lines.push(`……其余 ${breakdown.bought.length - detailIds.length} 条略`);
    }
    lines.push("", "—— 初步判断 ——");
    if (fetchError) {
      lines.push("· 已购接口没读成功，先看上面的脚本记录；可稍后重试诊断。");
    } else if (items && (onlyApi.length || onlyLocal.length)) {
      lines.push("· 本地记录与接口不一致，本地可能是旧数据：请先「读取账号信息」再诊断。");
    } else if (missingOnPage.length) {
      lines.push(
        `· 接口比本页多 ${missingOnPage.length} 条：已知两类成因——` +
          "① 同一部作品的旧编号/语言版编号被 DLsite 302 到当前主编号，已购页只列主编号；" +
          "② 作品页已被删除（404），已购页不再列出。点已购页上的「数量对不上？」会逐条探测确认。",
      );
    } else if (pageIds) {
      lines.push(
        `· 本页与接口清单完全一致（${pageIds.length} 条），页面没有筛掉任何编号；` +
          `按作品归组后为 ${breakdown.workCount} 部` +
          (breakdown.duplicateWorks.length
            ? `，差的 ${breakdown.bought.length - breakdown.workCount} 条是同一部作品的多个编号。`
            : "。"),
      );
    } else if (otherSite.length) {
      lines.push(
        `· 有 ${otherSite.length} 条不在当前分区（${currentSection}）：` +
          "已购接口返回了跨分区（不同站点）的购买记录，DLsite 已购页按站点分区显示，两边数量本来就会不同。",
      );
    } else if (freeCount) {
      lines.push(
        `· 有 ${freeCount} 条价格为 0 円：免费领取/活动赠送的作品会被已购接口返回，但已购页可能不计入。`,
      );
    } else if (breakdown.duplicateWorks.length) {
      lines.push(
        `· 有 ${breakdown.duplicateWorks.length} 部作品存在多个编号（原版与语言版各一个编号），` +
          `按作品归组后为 ${breakdown.workCount} 部。`,
      );
    } else if (breakdown.multiSkuFamilies.length) {
      lines.push(
        `· 有 ${breakdown.multiSkuFamilies.length} 组同一作品的多个编号，` +
          `按家族合并后为 ${breakdown.familyCount} 部。`,
      );
    } else if (breakdown.inActive.length || breakdown.inLater.length) {
      lines.push(
        `· 有 ${breakdown.inActive.length + breakdown.inLater.length} 个编号同时在购物车，` +
          "可能被算进已购。",
      );
    } else if (items) {
      lines.push(
        `· 本地记录与接口条数一致（${items.ids.length} 条），且都在同一分区、无 0 円条目、` +
          "没有同作品多编号，说明差异来自 DLsite 已购接口与已购页的统计口径（例如已下架、赠品/特典）。",
      );
    }
    return lines.join("\n");
  }

  async function buildBoughtCountDiagnostic() {
    if (accountReadFlowInFlight || accountIndexRefreshInFlight) {
      throw new Error("账号信息正在读取，请等读取结束后再诊断");
    }
    const index = loadAccountIndex();
    const cache = loadDealCache();
    const breakdown = boughtCountBreakdown(index, loadLanguageFamilyCache(), cache);
    let pageIds = null;
    let pageFilters = [];
    let pageNote = "";
    // 读取账号信息时已经同源读过已购买作品页，这里优先用那份结果，
    // 省掉一次翻页抓取；只有从未读过页面时才现读。
    const cachedPageIds = (Array.isArray(index?.pageIds) ? index.pageIds : [])
      .map((id) => String(id || "").toUpperCase())
      .filter(Boolean);
    if (cachedPageIds.length && !index?.pagePartial) {
      pageIds = cachedPageIds;
      pageNote = index.pageNote || (
        index.pageSection && index.pageSection !== currentDlsiteSection()
          ? `读取时在 ${index.pageSection} 分区`
          : ""
      );
    } else if (isDlsiteMemberLoggedIn()) {
      try {
        // 就在已购买作品页时复用眼前 DOM 并展开到全部，否则远程抓（翻页 + 提示需展开）。
        // 地址带月份/类型筛选（含路径段形式）时不复用，改读未筛选的全量列表。
        const onPurchasedPage = purchasedPageIsUnfiltered(location.href);
        const snapshot = await fetchBoughtPageSnapshot({
          seedDoc: onPurchasedPage ? document : null,
          startUrl: onPurchasedPage ? location.href : purchasedPageBaseUrl(),
        });
        if (snapshot.ids.length) {
          pageIds = snapshot.ids;
          pageFilters = snapshot.filters;
          if (snapshot.pages > 1) pageNote = `共 ${snapshot.pages} 页`;
          if (snapshot.followedAllPeriod) {
            pageNote = `${pageNote ? `${pageNote}；` : ""}已切到「全期間」`;
          }
          if (snapshot.expanded?.clicks) {
            pageNote = `${pageNote ? `${pageNote}；` : ""}已展开 ${snapshot.expanded.clicks} 次` +
              `→ ${snapshot.expanded.rows} 条`;
          }
          if (snapshot.expandBlocked) pageNote = `${pageNote ? `${pageNote}；` : ""}页面需展开才能读全`;
          if (snapshot.periodFiltered) {
            pageNote = `${pageNote ? `${pageNote}；` : ""}页面停在` +
              `${snapshot.periodLabel || "月份筛选"}，可能不是全量`;
          }
        } else {
          pageNote = "已购买作品页没有解析到作品编号（可能未登录或页面结构变化）";
        }
      } catch (error) {
        pageNote = `已购买作品页读取失败：${
          error instanceof Error ? error.message : String(error)}`;
      }
    }
    let payload = null;
    let fetchError = "";
    const section = currentDlsiteSection();
    const url = new URL(`/${section}${DLSITE_BOUGHT_PRODUCTS_PATH}`, location.origin);
    const token = dlsiteBoughtToken();
    if (token) url.searchParams.set("_", token);
    try {
      payload = await fetchSameOriginJson(url, "已购清单");
    } catch (error) {
      fetchError = error instanceof Error ? error.message : String(error);
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return {
      text: boughtCountDiagnosticText({
        index,
        breakdown,
        payload,
        fetchError,
        cache,
        pageIds,
        pageFilters,
        pageNote,
      }),
      filename: `dltracker-bought-diagnostic-${timestamp}.txt`,
      pageIds,
    };
  }

  function boughtDiagnosticSummaryRows(index, breakdown) {
    return [
      ["已购买（按作品）", breakdown.workCount],
      ["已购买（按编号）", breakdown.bought.length],
      ["同作品多编号", breakdown.duplicateWorks.length],
      ["与购物车重叠", breakdown.inActive.length + breakdown.inLater.length],
      ["无本地元数据", breakdown.missingEntries.length],
    ];
  }

  // 标题、价格、站点都取自本地已缓存的商品信息，不额外联网。
  function boughtCountRows(index, breakdown, cache = loadDealCache(), pageIds = null) {
    const metadata = cache?.metadata || {};
    const entries = index?.entries || {};
    const pageSet = pageIds ? new Set(pageIds) : null;
    // 按作品归组后每组几条，用来在清单里标出「同一部作品的其它编号」。
    const workSizeById = new Map();
    for (const group of breakdown.works || []) {
      for (const id of group.ids) workSizeById.set(id, group.ids.length);
    }
    const rows = breakdown.bought.map((id) => {
      const raw = metadata[id]?.raw;
      const product = raw ? normalizedMetadataProduct(id, raw) : null;
      const familyKey = breakdown.familyKeyOf(id);
      return {
        id,
        title: product?.title && product.title !== id ? product.title : "",
        price: product ? product.price : null,
        siteId: product?.siteId || "",
        lang: entries[id]?.lang ? languageDisplayName(entries[id].lang) : "",
        familyKey,
        familySize: Math.max(
          (breakdown.families.get(familyKey) || []).length,
          workSizeById.get(id) || 1,
        ),
        onPage: pageSet ? pageSet.has(id) : null,
      };
    });
    return rows.sort((left, right) => {
      if (left.familyKey !== right.familyKey) {
        return left.familyKey < right.familyKey ? -1 : 1;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
  }

  function closeBoughtDiagnosticDialog() {
    document.querySelector(".dltracker-bought-diagnostic-overlay")?.remove();
    unlockReachDialogScroll();
  }

  async function openBoughtDiagnosticDialog() {
    closeBoughtDiagnosticDialog();
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay dltracker-bought-diagnostic-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeBoughtDiagnosticDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-bought-diagnostic-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeBoughtDiagnosticDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "已购清单核对";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeBoughtDiagnosticDialog);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    const hint = document.createElement("p");
    hint.className = "dltracker-bought-diagnostic-hint";
    hint.textContent = "下面是已购接口读到的全部编号和本地缓存标题；" +
      "红底行代表「已购买作品页没有显示这一条」。点「复制文本版」发我即可。";
    const summary = document.createElement("div");
    summary.className = "dltracker-bought-diagnostic-summary";
    summary.textContent = "正在读取…";
    const tableWrap = document.createElement("div");
    tableWrap.className = "dltracker-bought-diagnostic-table-wrap";
    const pre = document.createElement("pre");
    pre.className = "dltracker-bought-diagnostic-text";
    pre.textContent = "正在读取 DLsite 已购接口…";
    const details = document.createElement("details");
    details.className = "dltracker-bought-diagnostic-details";
    const detailsTitle = document.createElement("summary");
    detailsTitle.textContent = "文本版（复制给开发者用）";
    details.append(detailsTitle, pre);
    const actions = document.createElement("div");
    actions.className = "dltracker-bought-diagnostic-actions";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "is-primary";
    copyButton.textContent = "复制文本版";
    copyButton.disabled = true;
    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.textContent = "下载 txt";
    downloadButton.disabled = true;
    const status = document.createElement("span");
    status.className = "dltracker-bought-diagnostic-status";
    let payload = null;
    const renderRows = () => {
      const index = loadAccountIndex();
      const breakdown = boughtCountBreakdown(
        index, loadLanguageFamilyCache(), loadDealCache());
      summary.replaceChildren();
      for (const [label, value] of boughtDiagnosticSummaryRows(index, breakdown)) {
        const chip = document.createElement("span");
        const strong = document.createElement("strong");
        strong.textContent = `${label}：`;
        chip.append(strong, document.createTextNode(String(value)));
        summary.appendChild(chip);
      }
      const pageIds = payload?.pageIds || null;
      const rows = boughtCountRows(index, breakdown, undefined, pageIds);
      if (pageIds) {
        const missing = rows.filter((row) => row.onPage === false).length;
        const chip = document.createElement("span");
        const strong = document.createElement("strong");
        strong.textContent = "本页未显示：";
        chip.append(strong, document.createTextNode(String(missing)));
        summary.appendChild(chip);
      }
      const blocked = rows.filter((row) => !row.title).length;
      if (blocked) {
        const note = document.createElement("span");
        note.className = "dltracker-bought-diagnostic-note";
        note.textContent = `其中 ${blocked} 条没有本地标题缓存（不影响计数）`;
        summary.appendChild(note);
      }
      const section = currentDlsiteSection();
      const table = document.createElement("table");
      const head = document.createElement("thead");
      const headRow = document.createElement("tr");
      const headers = pageIds
        ? ["#", "编号", "标题", "价格", "站点", "语言", "本页"]
        : ["#", "编号", "标题", "价格", "站点", "语言"];
      for (const label of headers) {
        const th = document.createElement("th");
        th.textContent = label;
        headRow.appendChild(th);
      }
      head.appendChild(headRow);
      const tbody = document.createElement("tbody");
      rows.forEach((row, position) => {
        const tr = document.createElement("tr");
        if (row.familySize > 1) tr.className = "is-same-work";
        if (row.price === 0) tr.classList.add("is-free");
        if (row.onPage === false) tr.classList.add("is-missing-on-page");
        const cells = [
          String(position + 1),
          row.id,
          row.title || "（无标题缓存）",
          row.price === null ? "-" : row.price === 0 ? "0 円" : `¥${row.price}`,
          row.siteId || "-",
          row.lang || "-",
        ];
        if (pageIds) cells.push(row.onPage ? "有" : "未显示");
        cells.forEach((text, cellIndex) => {
          const td = document.createElement("td");
          td.textContent = text;
          if (cellIndex === 1) td.className = "is-id";
          if (cellIndex === 2) td.className = "is-title";
          if (cellIndex === 4 && row.siteId && row.siteId !== section) {
            td.className = "is-other-site";
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.append(head, tbody);
      tableWrap.replaceChildren(table);
    };
    copyButton.addEventListener("click", async () => {
      if (!payload) return;
      const copied = await copyCartDiagnosticText(payload.text);
      if (copied) {
        status.textContent = "已复制，直接粘贴发我即可";
      } else {
        downloadText(payload.filename, payload.text, "text/plain;charset=utf-8");
        status.textContent = "无法复制，已改为下载 txt 文件";
      }
    });
    downloadButton.addEventListener("click", () => {
      if (!payload) return;
      downloadText(payload.filename, payload.text, "text/plain;charset=utf-8");
      status.textContent = "已下载 txt 文件";
    });
    actions.append(copyButton, downloadButton, status);
    body.append(hint, summary, tableWrap, actions, details);
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
    try {
      payload = await buildBoughtCountDiagnostic();
      pre.textContent = payload.text;
      renderRows();
      copyButton.disabled = false;
      downloadButton.disabled = false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      summary.textContent = `读取失败：${message}`;
      tableWrap.replaceChildren();
      pre.textContent = `诊断失败：${message}`;
    }
  }

  function closeAccountInformationDialog() {
    document.querySelector(".dltracker-account-overlay")?.remove();
    unlockReachDialogScroll();
  }

  function openAccountInformationDialog() {
    closeLanguageDialog();
    closeReachDialog();
    const overlay = document.createElement("div");
    overlay.className = "dltracker-reach-overlay dltracker-account-overlay";
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeAccountInformationDialog();
    });
    const dialog = document.createElement("section");
    dialog.className = "dltracker-reach-dialog dltracker-account-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeAccountInformationDialog();
    });
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "账号信息";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeAccountInformationDialog);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "dltracker-reach-dialog-body";
    const panel = document.createElement("section");
    renderAccountInformationPanel(panel);
    body.appendChild(panel);
    dialog.append(header, body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    lockReachDialogScroll();
    dialog.focus({ preventScroll: true });
  }

  function groupedAccountEntries(entries, ids) {
    const idSet = new Set((ids || []).map((id) => String(id).toUpperCase()));
    const groups = new Map();
    for (const entry of entries) {
      if (!idSet.has(String(entry?.id || "").toUpperCase())) continue;
      const key = normalizedLanguageCode(entry.lang);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    return groups;
  }

  function compressedLanguageNames(groups, currentLang = "") {
    const names = [...groups.keys()]
      .filter((lang) => lang !== currentLang)
      .map((lang) => `${languageDisplayName(lang)}版`);
    const visible = names.slice(0, 2);
    if (names.length > 2) visible.push(`+${names.length - 2}个版本`);
    return visible.join("、");
  }

  function metadataProductFromCache(id, cache = null) {
    const entry = (cache || loadDealCache()).metadata[String(id || "").toUpperCase()];
    return entry?.raw
      ? normalizedMetadataProduct(String(id).toUpperCase(), entry.raw)
      : null;
  }

  async function theoreticalPriceForAccountEntry(entry, context = null) {
    const id = String(entry?.parentId || entry?.id || "").toUpperCase();
    const tasks = context?.theoreticalPriceTasks;
    if (tasks?.has(id)) return tasks.get(id);
    const task = (async () => {
      let insight = dealInsightById.get(id);
      if (!insight) {
        let product = metadataProductFromCache(id, context?.dealCache);
        if (!product && !context?.cacheOnly) {
          const metadata = await ensureProductMetadataBatches([id]);
          product = metadata.get(id);
        }
        if (!product) return null;
        let options = {};
        if (context?.cacheOnly) {
          const key = String(product.bulkbuyKey || "");
          const cachedRule = key ? context.dealCache?.bulkRules?.[key] : null;
          if (key && cachedBulkRuleDecision(cachedRule) !== cachedRule) {
            return null;
          }
          options = { bulkRule: cachedRule };
        }
        insight = await buildInsight(
          product,
          latestDealContext.coupons,
          latestDealContext.cartSnapshot.active || [],
          [],
          options,
        );
      }
      const price = calculateHypotheticalPrice(insight.product, insight.bestReach);
      return Number.isFinite(price) ? { price, insight } : null;
    })();
    if (tasks) tasks.set(id, task);
    return task;
  }

  function createAccountReminderContext({ cacheOnly = false } = {}) {
    return {
      index: loadAccountIndex(),
      languageCache: loadLanguageFamilyCache(),
      dealCache: loadDealCache(),
      theoreticalPriceTasks: new Map(),
      cacheOnly,
    };
  }

  function shouldHideCartedCard(currentPrice, cartedPrices) {
    if (!Number.isFinite(currentPrice) || !cartedPrices?.length ||
      cartedPrices.some((price) => !Number.isFinite(price))) {
      return false;
    }
    return currentPrice >= Math.min(...cartedPrices);
  }

  async function accountReminderData(
    productId,
    { evaluateCartVisibility = false, includeCartStatus = true, context = null } = {},
  ) {
    const id = String(productId || "").toUpperCase();
    const index = context?.index || loadAccountIndex();
    if (!index.loaded) return null;
    let product = dealInsightById.get(id)?.product ||
      metadataProductFromCache(id, context?.dealCache);
    if (!product && !context?.cacheOnly) {
      product = (await ensureProductMetadataBatches([id])).get(id);
    }
    if (!product) return null;
    const identity = productLanguageIdentity(product, id);
    const languageCache = context?.languageCache || loadLanguageFamilyCache();
    let familyId = languageCache.parents[id] ||
      languageCache.parents[identity.parentId] || identity.familyId;
    if (productNeedsLanguageFamilyLookup(product) && !languageCache.parents[id] &&
      !context?.cacheOnly) {
      try {
        const family = await ensureLanguageFamily(id, { knownProduct: product });
        familyId = family.familyId;
      } catch (error) {
        console.warn(`[${APP_NAME}] card language family failed for ${id}:`, error);
      }
    }
    const familyEntries = accountEntriesForFamily(familyId, index, languageCache);
    const exactIndexed = index.entries[id];
    const exactKnown = index.active.includes(id) || index.later.includes(id) ||
      index.bought.includes(id);
    if (exactKnown && !familyEntries.some((entry) => entry.id === id)) {
      familyEntries.push({
        ...(exactIndexed || {}),
        id,
        parentId: identity.parentId,
        familyId,
        lang: identity.lang,
        language: languageDisplayName(identity.lang),
      });
    }
    if (!familyEntries.length) return null;
    const boughtGroups = groupedAccountEntries(familyEntries, index.bought);
    const activeGroups = groupedAccountEntries(familyEntries, index.active);
    const laterGroups = groupedAccountEntries(familyEntries, index.later);
    const carted = activeGroups.size > 0 || laterGroups.size > 0;
    const cartEntries = [...activeGroups.values(), ...laterGroups.values()]
      .flat().filter((entry, position, values) => values.findIndex((candidate) =>
        String(candidate?.id || "").toUpperCase() ===
        String(entry?.id || "").toUpperCase()) === position);
    let currentPrice = null;
    const cartPriceById = new Map();
    const getCurrentPrice = async () => {
      if (!currentPrice) {
        currentPrice = await theoreticalPriceForAccountEntry({
          id,
          parentId: identity.parentId,
        }, context);
      }
      return currentPrice;
    };
    const getCartPrice = async (entry) => {
      const key = String(entry?.id || entry?.parentId || "").toUpperCase();
      if (!cartPriceById.has(key)) {
        cartPriceById.set(key, await theoreticalPriceForAccountEntry(entry, context));
      }
      return cartPriceById.get(key);
    };
    let hideCarted = false;
    if (carted && evaluateCartVisibility) {
      if (activeGroups.has(identity.lang) || laterGroups.has(identity.lang)) {
        // 同一语言的母编号与实际译者 SKU 价格一致，无需重复计算。
        hideCarted = true;
      } else {
        const [visiblePrice, cartPrices] = await Promise.all([
          getCurrentPrice(),
          Promise.all(cartEntries.map((entry) => getCartPrice(entry))),
        ]);
        hideCarted = shouldHideCartedCard(
          visiblePrice?.price,
          cartPrices.map((item) => item?.price),
        );
      }
    }
    const lines = [];
    let purchased = false;
    if (boughtGroups.has(identity.lang)) {
      lines.push("已购买");
      purchased = true;
    } else {
      const otherBought = compressedLanguageNames(boughtGroups, identity.lang);
      if (otherBought) {
        lines.push(`已购买${otherBought}`);
        purchased = true;
      }
    }
    if (includeCartStatus) {
      if (activeGroups.has(identity.lang)) {
        lines.push("已在购物车");
      } else if (laterGroups.has(identity.lang)) {
        lines.push("已在稍后再买");
      } else {
        const otherCartEntries = [];
        for (const [lang, values] of activeGroups) {
          if (lang !== identity.lang) otherCartEntries.push({ lang, entry: values[0], area: "购物车" });
        }
        for (const [lang, values] of laterGroups) {
          if (lang !== identity.lang && !otherCartEntries.some((item) => item.lang === lang)) {
            otherCartEntries.push({ lang, entry: values[0], area: "稍后再买" });
          }
        }
        if (otherCartEntries.length) {
          const visiblePrice = await getCurrentPrice();
          const parts = [];
          for (const item of otherCartEntries.slice(0, 2)) {
            const otherPrice = await getCartPrice(item.entry);
            let compare = "";
            if (visiblePrice && otherPrice) {
              if (otherPrice.price < visiblePrice.price) compare = "，比当前便宜";
              else if (otherPrice.price > visiblePrice.price) compare = "，当前更便宜";
              else compare = "，与当前同价";
            }
            parts.push(`${languageDisplayName(item.lang)}版在${item.area}${compare}`);
          }
          if (otherCartEntries.length > 2) parts.push(`+${otherCartEntries.length - 2}个版本`);
          lines.push(parts.join("｜"));
        }
      }
    }
    return lines.length
      ? { lines, purchased, carted, hideCarted, identity: { ...identity, familyId } }
      : null;
  }

  async function renderAccountReminderForCard(node, id, context = null) {
    const browseLayout = node?.querySelector?.(
      ".dltracker-browse-analysis-host .dltracker-browse-analysis",
    );
    const cartLayout = node?.querySelector?.(
      ".dltracker-cart-host .dltracker-cart-layout",
    );
    const cartOwned = isCartPageWorkItem(node);
    const layout = cartOwned && cartLayout ? cartLayout : (browseLayout || cartLayout);
    if (!layout) return;
    const unusedLayout = layout === cartLayout ? browseLayout : cartLayout;
    if (unusedLayout && unusedLayout !== layout) {
      unusedLayout.querySelector(".dltracker-account-reminders")?.remove();
      unusedLayout.classList.remove("is-account-purchased");
    }
    const isBrowseLayout = layout === browseLayout;
    const includeCartStatus = isBrowseLayout && !cartOwned;
    const renderToken = (accountReminderRenderTokens.get(layout) || 0) + 1;
    accountReminderRenderTokens.set(layout, renderToken);
    const data = await accountReminderData(id, {
      evaluateCartVisibility: includeCartStatus,
      includeCartStatus,
      context,
    });
    if (!layout.isConnected || accountReminderRenderTokens.get(layout) !== renderToken) return;
    const existing = layout.querySelector(".dltracker-account-reminders");
    if (!data) {
      existing?.remove();
      layout.classList.remove("is-account-purchased");
      if (isBrowseLayout) {
        node.classList.remove("dltracker-browse-purchased-card");
        node.classList.remove("dltracker-browse-carted-card");
        syncBrowseCardVisibility(node);
      }
      return;
    }
    if (isBrowseLayout) {
      node.classList.toggle("dltracker-browse-purchased-card", Boolean(data.purchased));
      node.classList.toggle("dltracker-browse-carted-card", Boolean(data.hideCarted));
      syncBrowseCardVisibility(node);
    }
    const signature = JSON.stringify({
      lines: data.lines,
      purchased: data.purchased,
      carted: data.carted,
      hideCarted: data.hideCarted,
    });
    if (existing?.dataset.reminderSignature === signature &&
      layout.classList.contains("is-account-purchased") === Boolean(data.purchased)) {
      return;
    }
    const reminders = document.createElement("div");
    reminders.className = "dltracker-account-reminders";
    reminders.dataset.reminderSignature = signature;
    for (const line of data.lines) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dltracker-account-reminder";
      button.textContent = line;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void openLanguageComparison(id, button);
      });
      reminders.appendChild(button);
    }
    layout.classList.toggle("is-account-purchased", Boolean(data.purchased));
    if (existing) existing.replaceWith(reminders);
    else layout.prepend(reminders);
  }

  async function refreshAllAccountReminders() {
    const cards = collectBrowseCards();
    const context = createAccountReminderContext({ cacheOnly: true });
    if (!context.index.loaded) return;
    await mapWithConcurrency(cards, BROWSE_RENDER_CONCURRENCY, ({ node, id }) =>
      accountReadStopRequested
        ? null
        : renderAccountReminderForCard(node, id, context));
  }

  function languageDetailUrl(parentId, childId = "", siteId = "") {
    const section = /^[a-z][a-z0-9-]*$/i.test(siteId)
      ? siteId.replace(/-touch$/i, "") : currentDlsiteSection();
    const url = new URL(
      `/${section}/work/=/product_id/${String(parentId).toUpperCase()}.html`,
      location.origin,
    );
    if (childId && String(childId).toUpperCase() !== String(parentId).toUpperCase()) {
      url.searchParams.set("translation", String(childId).toUpperCase());
    }
    return url.href;
  }

  function currentTranslationSelection() {
    return String(new URL(location.href).searchParams.get("translation") || "").toUpperCase();
  }

  function cartStateIdSets() {
    const index = loadAccountIndex();
    const snapshot = latestDealContext.cartSnapshot || loadCartSnapshot();
    return {
      active: new Set([
        ...index.active,
        ...(snapshot.active || snapshot.products || []).map((item) => item.id),
      ].map((id) => String(id).toUpperCase())),
      later: new Set([
        ...index.later,
        ...(snapshot.later || []).map((item) => item.id),
      ].map((id) => String(id).toUpperCase())),
      bought: new Set(index.bought.map((id) => String(id).toUpperCase())),
    };
  }

  function firstMatchingId(ids, set) {
    return ids.find((id) => set.has(String(id).toUpperCase())) || "";
  }

  function translationChildrenFromMetadata(childIds, childMetadata) {
    const expectedIds = [...new Set((childIds || [])
      .map((id) => String(id).toUpperCase())
      .filter(isValidProductCode))];
    const children = expectedIds
      .map((id) => childMetadata.get(id))
      .filter(Boolean);
    return {
      children,
      missingChildIds: expectedIds.filter((id) => !childMetadata.has(id)),
    };
  }

  async function buildLanguageComparisonRows(state, onlyParents = null) {
    const sourceMetadata = await ensureProductMetadataBatches([state.sourceId]);
    const sourceProduct = sourceMetadata.get(state.sourceId) || { id: state.sourceId };
    const sourceIdentity = productLanguageIdentity(sourceProduct, state.sourceId);
    state.currentParentId = sourceIdentity.parentId;
    const editions = state.family.editions;
    const parentIds = onlyParents || editions.map((edition) => edition.parentId);
    const parentMetadata = await ensureProductMetadataBatches(parentIds);
    const childIds = [];
    for (const edition of editions) {
      const info = parentMetadata.get(edition.parentId)?.translationInfo || {};
      childIds.push(...dealTokens(info.child_worknos)
        .map((id) => String(id).toUpperCase())
        .filter(isValidProductCode));
    }
    const childMetadata = await ensureProductMetadataBatches(childIds);
    const cartSets = cartStateIdSets();
    const querySelection = currentTranslationSelection();
    const rows = [];
    for (const edition of editions) {
      if (onlyParents && !onlyParents.includes(edition.parentId)) continue;
      try {
        const product = parentMetadata.get(edition.parentId);
        if (!product) throw new Error("作品信息读取失败");
        const info = product.translationInfo || {};
        const editionChildIds = dealTokens(info.child_worknos)
          .map((id) => String(id).toUpperCase())
          .filter(isValidProductCode);
        const { children, missingChildIds } = translationChildrenFromMetadata(
          editionChildIds,
          childMetadata,
        );
        if (editionChildIds.length && !children.length) {
          throw new Error("译者信息读取失败");
        }
        const purchasableChildren = children.filter((child) => child.onSale);
        const purchasableIds = purchasableChildren.length
          ? purchasableChildren.map((child) => child.id)
          : product.onSale ? [edition.parentId] : [];
        const allIds = [...new Set([edition.parentId, ...editionChildIds])];
        const statusId = firstMatchingId(allIds, cartSets.active) ||
          firstMatchingId(allIds, cartSets.later) ||
          firstMatchingId(allIds, cartSets.bought);
        const rememberedSelection = state.selectedByParent[edition.parentId] || "";
        const chosen = (purchasableIds.includes(rememberedSelection) ? rememberedSelection : "") ||
          (purchasableIds.includes(querySelection) ? querySelection : "") ||
          (purchasableIds.includes(statusId) ? statusId : "") ||
          (purchasableIds.length === 1 ? purchasableIds[0] : "");
        if (chosen) state.selectedByParent[edition.parentId] = chosen;
        // 语言母作品用于归并和同语言史低；现价只读实际译者 SKU 的平台价格。
        const quoteProduct = children.find((child) => child.id === chosen) ||
          (chosen === edition.parentId ? product : null);
        if (quoteProduct && (quoteProduct.priceKnown === false ||
          !Number.isFinite(quoteProduct.price) || quoteProduct.price < 0)) {
          throw new Error("该译者商品的平台价格未取得，请重试");
        }
        const currentPrice = quoteProduct ? quoteProduct.price : Number.POSITIVE_INFINITY;
        const record = /^[RB]J/i.test(edition.parentId)
          ? await buildOrUpdateRecord({
              rjCode: edition.parentId,
              title: product.title || edition.parentId,
              currentPrice: product.price || undefined,
              forceFetch: false,
            })
          : null;
        const activeId = firstMatchingId(allIds, cartSets.active);
        const laterId = firstMatchingId(allIds, cartSets.later);
        const boughtId = firstMatchingId(allIds, cartSets.bought);
        rows.push({
          ...edition,
          product,
          quoteProduct,
          children,
          missingChildIds,
          purchasableIds,
          allIds,
          selectedId: chosen,
          selectedProduct: quoteProduct,
          activeId,
          laterId,
          boughtId,
          purchased: Boolean(boughtId),
          stopped: purchasableIds.length === 0,
          currentPrice,
          record: record && isSameLanguageHistoryRecord(record, product)
            ? record : { rjCode: edition.parentId },
          current: edition.parentId === sourceIdentity.parentId,
          error: "",
        });
      } catch (error) {
        rows.push({
          ...edition,
          current: edition.parentId === sourceIdentity.parentId,
          stopped: true,
          error: error instanceof Error ? error.message : String(error),
          currentPrice: Number.POSITIVE_INFINITY,
        });
      }
    }
    return rows;
  }

  function sortLanguageComparisonRows(rows) {
    return [...rows].sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      const aPrice = Number.isFinite(a.currentPrice)
        ? a.currentPrice
        : Number.POSITIVE_INFINITY;
      const bPrice = Number.isFinite(b.currentPrice)
        ? b.currentPrice
        : Number.POSITIVE_INFINITY;
      return aPrice - bPrice || a.displayOrder - b.displayOrder;
    });
  }

  function languageWinnerRows(rows) {
    const eligible = rows.filter((row) => !row.error && !row.stopped &&
      Number.isFinite(row.currentPrice));
    if (!eligible.length) return [];
    const best = Math.min(...eligible.map((row) => row.currentPrice));
    return eligible.filter((row) => row.currentPrice === best);
  }

  function languageComparisonConclusion(rows, cnyRate) {
    const winners = languageWinnerRows(rows);
    const current = rows.find((row) => row.current && !row.error);
    const failed = rows.filter((row) => row.error).length;
    if (!winners.length || !current || !Number.isFinite(current.currentPrice)) {
      return `比较数据不足${failed ? `，${failed} 个语言读取失败` : ""}`;
    }
    const suffix = failed ? `｜另有 ${failed} 个语言读取失败` : "";
    if (winners.some((row) => row.current)) {
      if (winners.length > 1) {
        return `${winners.map((row) => row.language).join("、")}平台现价并列最低${suffix}`;
      }
      return `当前${current.language}版本平台现价最低${suffix}`;
    }
    const winner = winners[0];
    const difference = Math.max(0, current.currentPrice - winner.currentPrice);
    return `${winner.language}版本平台现价更低，比当前便宜${cartLocalizedMoney(difference, cnyRate)}${suffix}`;
  }

  function languageRowStatusText(row) {
    const states = [];
    if (row.purchased) states.push("已购买");
    if (row.activeId) states.push("已在购物车");
    else if (row.laterId) states.push("已在稍后再买");
    else if (row.stopped) states.push("停售");
    else states.push("可购买");
    if (row.missingChildIds?.length) {
      states.push(`${row.missingChildIds.length}个译者信息未取得`);
    }
    if (row.children?.length > 1) {
      const selected = row.selectedProduct;
      states.push(`当前选择：${selected
        ? `${selected.makerName || "译者"}（${selected.id}）`
        : "未选择"}`);
    }
    return `状态：${states.join("｜")}`;
  }

  async function postOfficialCartAdd(productId) {
    const response = await fetch(`/${currentDlsiteSection()}/cart/ajax`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: new URLSearchParams({
        mode: "cart",
        obj_nocheck: "1",
        product_id: String(productId).toUpperCase(),
      }),
    });
    const text = await response.text();
    if (response.status === 403 || response.status === 429) {
      stopDealRequests(`购物车操作 HTTP ${response.status}`);
      throw new Error(`购物车操作返回 HTTP ${response.status}`);
    }
    if (!response.ok) throw new Error(`购物车操作返回 HTTP ${response.status}`);
    const xml = new DOMParser().parseFromString(text, "text/xml");
    const result = xml.querySelector("result_code")?.textContent || "-1";
    const message = dealPlainText(xml.querySelector("res_msg")?.textContent);
    if (result === "-1") throw new Error(message || "DLsite 未能加入购物车");
    return true;
  }

  function mutateAccountCartId(id, nextArea) {
    const index = loadAccountIndex();
    if (!index.loaded) return;
    // 别的页面正在读时不要用本页旧状态覆盖购物车分区。
    if (index.indexing && accountIndexForeignReadActive()) return;
    const target = String(id || "").toUpperCase();
    const active = index.active.filter((value) => String(value).toUpperCase() !== target);
    const later = index.later.filter((value) => String(value).toUpperCase() !== target);
    if (nextArea === "active") active.push(target);
    if (nextArea === "later") later.push(target);
    const product = metadataProductFromCache(target);
    const entries = { ...index.entries };
    if (nextArea && product) entries[target] = accountEntryFromProduct(target, product);
    saveAccountIndex({
      ...index,
      active: [...new Set(active)],
      later: [...new Set(later)],
      entries,
      updatedAt: Date.now(),
    });
  }

  function concreteCartProductId(item) {
    if (!item) return "";
    const nativeAction = item.querySelector(
      "a.link_delete, button.link_delete, a.link_move_cart, button.link_move_cart, " +
      "a.link_move_later, button.link_move_later",
    );
    const detailLinks = typeof item.querySelectorAll === "function"
      ? [...item.querySelectorAll('a[href*="product_id/"]')]
      : [item.querySelector('a[href*="product_id/"]')].filter(Boolean);
    const detailLink = detailLinks
      .find((node) => !node.closest?.("[class^='dltracker-'], [class*=' dltracker-']"));
    return cartSkuFromSignals({
      actionProductId: nativeAction?.getAttribute("data-product-id"),
      actionWorkno: nativeAction?.getAttribute("data-workno"),
      actionHref: nativeAction?.getAttribute("href"),
      detailHref: detailLink?.getAttribute("href"),
      dataProductId: item.getAttribute("data-product-id"),
      dataWorkno: item.getAttribute("data-workno"),
    });
  }

  function nativeCartItemForProduct(id) {
    const target = String(id || "").toUpperCase();
    return getCartItems().find((item) => concreteCartProductId(item) === target) || null;
  }

  async function waitForNativeCartAction(productId, action) {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const item = nativeCartItemForProduct(productId);
      if (action === "remove") {
        if (!item || isHiddenOrRemovedCartItem(item)) return;
      } else if (item && !isHiddenOrRemovedCartItem(item) && isBuyNowCartItem(item)) {
        return;
      }
      await sleep(200);
    }
    throw new Error("DLsite 购物车操作未完成，请稍后手动重试");
  }

  async function triggerNativeCartAction(productId, action) {
    const item = nativeCartItemForProduct(productId);
    const selector = action === "remove" ? "a.link_delete" : "a.link_move_cart";
    const nativeAction = item?.querySelector?.(selector);
    if (!nativeAction) {
      location.href = `/${currentDlsiteSection()}/cart`;
      return false;
    }
    nativeAction.click();
    await waitForNativeCartAction(productId, action);
    const snapshot = saveCartSnapshot(cartSnapshotFromRoot(document));
    latestDealContext = {
      ...latestDealContext,
      cartSnapshot: snapshot,
    };
    updateAccountIndexCart(
      snapshot.active.map((item) => item.id),
      snapshot.later.map((item) => item.id),
    );
    return snapshot;
  }

  async function performLanguageCartAction(row, button) {
    const selectedId = row.activeId || row.laterId || row.selectedId || row.purchasableIds?.[0];
    if (!selectedId) throw new Error("请先选择译者");
    button.disabled = true;
    try {
      if (row.activeId) {
        const confirmed = window.confirm([
          `确认从购物车永久移出【${row.language}】版本吗？`,
          `语言母作品：${row.parentId}`,
          `实际商品：${row.activeId}`,
        ].join("\n"));
        if (!confirmed) return;
        await triggerNativeCartAction(row.activeId, "remove");
      } else if (row.laterId) {
        await triggerNativeCartAction(row.laterId, "move");
      } else {
        await postOfficialCartAdd(selectedId);
        mutateAccountCartId(selectedId, "active");
        if (isCartPage(location.href)) {
          saveLanguageDialogRestoreState(openLanguageDialogState);
          location.reload();
          return;
        }
        const snapshot = await refreshCartSnapshotAfterAdd();
        if (snapshot?.loaded) {
          latestDealContext = {
            ...latestDealContext,
            cartSnapshot: snapshot,
          };
          updateAccountIndexCart(
            (snapshot.active || []).map((item) => item.id),
            (snapshot.later || []).map((item) => item.id),
          );
        }
      }
      await refreshOpenLanguageDialog();
      await refreshAllAccountReminders();
    } catch (error) {
      showDealToast(error instanceof Error ? error.message : String(error), true, 7000);
      throw error;
    } finally {
      if (button.isConnected) button.disabled = false;
      refreshAccountInformationPanels();
    }
  }

  function appendLanguageDiscountCell(row, parent) {
    const sameLanguageHistory = isSameLanguageHistoryRecord(row.record, row.product || row.quoteProduct);
    const rates = [
      Number.isFinite(row.currentPrice) && dealNumber(row.quoteProduct?.officialPrice) > 0
        ? Math.max(0, (1 - row.currentPrice / row.quoteProduct.officialPrice) * 100) : null,
      sameLanguageHistory && Number.isFinite(row.record?.lowestPrice) && dealNumber(row.record?.regularPrice) > 0
        ? (1 - row.record.lowestPrice /
          dealNumber(row.record.regularPrice)) * 100
        : null,
    ];
    const max = Math.max(...rates.filter(Number.isFinite));
    rates.forEach((rate, index) => {
      if (index) parent.appendChild(document.createTextNode("/"));
      const span = document.createElement("span");
      span.textContent = Number.isFinite(rate)
        ? rate > 0 ? compactOff(rate) : "无折扣"
        : index === 1 ? "暂无" : "—";
      if (Number.isFinite(rate) && rate > 0 && Math.abs(rate - max) < 0.01) {
        span.className = "dltracker-language-best-rate";
      }
      parent.appendChild(span);
    });
  }

  function languageActionCell(row, state) {
    const cell = document.createElement("td");
    if (row.error || row.stopped && !row.activeId) {
      const disabled = document.createElement("button");
      disabled.type = "button";
      disabled.disabled = true;
      disabled.textContent = row.error ? "读取失败" : "停售";
      cell.appendChild(disabled);
      return cell;
    }
    if (row.purchased && !row.activeId) {
      const disabled = document.createElement("button");
      disabled.type = "button";
      disabled.disabled = true;
      disabled.textContent = "已购买";
      cell.appendChild(disabled);
      return cell;
    }
    if (!row.activeId && !row.laterId && row.purchasableIds.length > 1 && !row.selectedId) {
      const choose = document.createElement("button");
      choose.type = "button";
      choose.textContent = "选择译者";
      choose.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const select = document.createElement("select");
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "请选择译者";
        select.appendChild(placeholder);
        row.purchasableIds.forEach((id) => {
          const product = row.children.find((child) => child.id === id);
          const option = document.createElement("option");
          option.value = id;
          option.textContent = `${product?.makerName || "译者"}（${id}）`;
          select.appendChild(option);
        });
        select.addEventListener("change", () => {
          if (!select.value) return;
          state.selectedByParent[row.parentId] = select.value;
          void refreshOpenLanguageDialog();
        });
        cell.replaceChildren(select);
        select.focus();
      });
      cell.appendChild(choose);
      return cell;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = row.activeId ? "移出购物车" : "加购物车";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void performLanguageCartAction(row, button).catch(() => {});
    });
    cell.appendChild(button);
    return cell;
  }

  async function renderLanguageComparisonDialog() {
    const state = openLanguageDialogState;
    const body = document.querySelector(".dltracker-language-dialog-body");
    if (!state || !body) return;
    const token = ++state.renderToken;
    const initialRender = !state.rows.length || !body.firstElementChild;
    if (initialRender) body.textContent = "正在读取语言版本与平台现价…";
    body.setAttribute("aria-busy", "true");
    const retryParents = Array.isArray(state.retryParents) && state.retryParents.length
      ? [...state.retryParents]
      : null;
    state.retryParents = null;
    const refreshedRows = await buildLanguageComparisonRows(state, retryParents);
    const mergedRows = retryParents && state.rows.length
      ? state.rows.map((row) =>
          refreshedRows.find((candidate) => candidate.parentId === row.parentId) || row)
      : refreshedRows;
    const rows = sortLanguageComparisonRows(mergedRows);
    if (!openLanguageDialogState || token !== state.renderToken || !body.isConnected) return;
    state.rows = rows;
    const cnyRate = currencyRateFromProducts(rows.map((row) => row.quoteProduct || row.product));
    const winners = new Set(languageWinnerRows(rows).map((row) => row.parentId));
    const root = document.createDocumentFragment();
    const conclusion = document.createElement("p");
    conclusion.className = "dltracker-language-conclusion";
    conclusion.textContent = languageComparisonConclusion(rows, cnyRate);
    root.appendChild(conclusion);
    if (state.family.warning) {
      const warning = document.createElement("p");
      warning.textContent = state.family.warning;
      root.appendChild(warning);
    }
    const reread = document.createElement("button");
    reread.type = "button";
    reread.className = "dltracker-language-retry";
    reread.textContent = "重新读取语言版本";
    reread.addEventListener("click", async () => {
      reread.disabled = true;
      try {
        const family = await ensureLanguageFamily(state.sourceId, { forceRefresh: true });
        if (openLanguageDialogState !== state) return;
        state.family = family;
        state.rows = [];
        await refreshOpenLanguageDialog();
      } catch (error) {
        showDealToast(error instanceof Error ? error.message : String(error), true, 7000);
      } finally {
        reread.disabled = false;
      }
    });
    root.appendChild(reread);
    const wrap = document.createElement("div");
    wrap.className = "dltracker-language-table-wrap";
    const table = document.createElement("table");
    table.className = "dltracker-language-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["语言", "作品", "现价（日元 / 约人民币）", "现价折扣 / 史低折扣", "备注", "看详情", "购物车"]
      .forEach((label) => {
        const th = document.createElement("th");
        th.textContent = label;
        headRow.appendChild(th);
      });
    head.appendChild(headRow);
    const tbody = document.createElement("tbody");
    for (const row of rows) {
      const tr = document.createElement("tr");
      if (winners.has(row.parentId)) tr.classList.add("is-best");
      if (row.purchased || row.stopped || row.error) tr.classList.add("is-muted");
      const language = document.createElement("td");
      language.textContent = row.language;
      if (row.current) {
        const badge = document.createElement("small");
        badge.textContent = "当前";
        language.appendChild(badge);
      }
      if (winners.has(row.parentId)) {
        const badge = document.createElement("small");
        badge.textContent = "平台价最低";
        language.appendChild(badge);
      }
      const work = document.createElement("td");
      work.textContent = row.parentId;
      const price = document.createElement("td");
      const priceText = document.createElement("span");
      priceText.textContent = row.error
        ? "读取失败"
        : !row.quoteProduct ? row.stopped ? "停售" : "请选择译者"
          : cartFrameLocalizedMoney(row.currentPrice, cnyRate);
      price.appendChild(priceText);
      const discounts = document.createElement("td");
      if (row.error) discounts.textContent = "—/—";
      else {
        appendLanguageDiscountCell(row, discounts);
      }
      const note = document.createElement("td");
      note.textContent = row.error ? "状态：读取失败" : languageRowStatusText(row);
      const detail = document.createElement("td");
      const detailLink = document.createElement("a");
      detailLink.href = languageDetailUrl(row.parentId, row.selectedId, row.product?.siteId);
      detailLink.target = "_blank";
      detailLink.rel = "noopener noreferrer";
      detailLink.textContent = "看详情";
      detail.appendChild(detailLink);
      tr.append(language, work, price, discounts, note, detail, languageActionCell(row, state));
      tbody.appendChild(tr);
    }
    table.append(head, tbody);
    wrap.appendChild(table);
    root.appendChild(wrap);
    const failed = rows.filter((row) => row.error);
    if (failed.length) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "dltracker-language-retry";
      retry.textContent = `重试失败项（${failed.length}）`;
      retry.addEventListener("click", () => {
        state.retryParents = failed.map((row) => row.parentId);
        void refreshOpenLanguageDialog();
      });
      root.appendChild(retry);
    }
    const account = document.createElement("details");
    account.className = "dltracker-language-account-details";
    const accountSummary = document.createElement("summary");
    accountSummary.textContent = "账号信息";
    const accountPanel = document.createElement("section");
    renderAccountInformationPanel(accountPanel);
    account.append(accountSummary, accountPanel);
    root.appendChild(account);
    body.replaceChildren(root);
    body.removeAttribute("aria-busy");
  }

  function saveLanguageDialogRestoreState(state) {
    if (!state?.sourceId) return;
    try {
      sessionStorage.setItem(LANGUAGE_DIALOG_RESTORE_STORAGE_KEY, JSON.stringify({
        sourceId: String(state.sourceId).toUpperCase(),
        selectedByParent: state.selectedByParent && typeof state.selectedByParent === "object"
          ? state.selectedByParent
          : {},
        expiresAt: Date.now() + 2 * 60 * 1000,
      }));
    } catch {
      // sessionStorage 不可用时仍允许正常刷新购物车页。
    }
  }

  function takeLanguageDialogRestoreState() {
    try {
      const raw = sessionStorage.getItem(LANGUAGE_DIALOG_RESTORE_STORAGE_KEY);
      sessionStorage.removeItem(LANGUAGE_DIALOG_RESTORE_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || dealNumber(parsed.expiresAt) < Date.now() ||
        !isValidProductCode(parsed.sourceId)) return null;
      return {
        sourceId: String(parsed.sourceId).toUpperCase(),
        selectedByParent: parsed.selectedByParent && typeof parsed.selectedByParent === "object"
          ? parsed.selectedByParent
          : {},
      };
    } catch {
      return null;
    }
  }

  function closeLanguageDialog() {
    if (!openLanguageDialogState) return;
    openLanguageDialogState.renderToken += 1;
    openLanguageDialogState = null;
    document.querySelector(".dltracker-language-overlay")?.remove();
    unlockReachDialogScroll();
  }

  async function refreshOpenLanguageDialog() {
    if (!openLanguageDialogState) return;
    return renderLanguageComparisonDialog();
  }

  async function openLanguageComparison(productId, trigger = null, options = {}) {
    const id = String(productId || "").toUpperCase();
    if (!isValidProductCode(id)) return;
    const originalText = trigger?.textContent;
    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = "正在读取…";
    }
    try {
      const family = await ensureLanguageFamily(id, { forceRefresh: Boolean(options.forceRefresh) });
      if (family.status === "complete" && family.editions.length <= 1) {
        if (trigger) {
          trigger.textContent = "仅检测到当前语言 · 重查";
          trigger.dataset.languageSingle = "true";
        }
        showDealToast("本次仅检测到当前语言，可再次点击重新读取", false, 5000);
        return;
      }
      if (trigger) {
        trigger.dataset.languageSingle = "false";
        trigger.textContent = "比较语言版本";
      }
      closeAccountInformationDialog();
      closeReachDialog();
      openLanguageDialogState = {
        sourceId: id,
        family,
        selectedByParent: { ...(options.selectedByParent || {}) },
        rows: [],
        renderToken: 0,
      };
      const overlay = document.createElement("div");
      overlay.className = "dltracker-reach-overlay dltracker-language-overlay";
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeLanguageDialog();
      });
      const dialog = document.createElement("section");
      dialog.className = "dltracker-reach-dialog dltracker-language-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.tabIndex = -1;
      dialog.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeLanguageDialog();
      });
      const header = document.createElement("header");
      const title = document.createElement("strong");
      title.textContent = "语言版本价格比较";
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "×";
      close.setAttribute("aria-label", "关闭");
      close.addEventListener("click", closeLanguageDialog);
      header.append(title, close);
      const body = document.createElement("div");
      body.className = "dltracker-reach-dialog-body dltracker-language-dialog-body";
      dialog.append(header, body);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      lockReachDialogScroll();
      dialog.focus({ preventScroll: true });
      if (options.deferRender) {
        body.textContent = "正在恢复语言版本价格比较…";
      } else {
        await renderLanguageComparisonDialog();
      }
    } catch (error) {
      if (trigger) {
        trigger.textContent = "重新读取语言版本";
        trigger.dataset.languageSingle = "true";
      }
      showDealToast(error instanceof Error ? error.message : String(error), true, 7000);
    } finally {
      if (trigger) {
        trigger.disabled = false;
        if (trigger.textContent === "正在读取…") {
          trigger.textContent = originalText || "比较语言版本";
        }
      }
    }
  }

  async function restoreLanguageDialogAfterReload({ deferRender = false } = {}) {
    const pending = takeLanguageDialogRestoreState();
    if (!pending || !isCartPage(location.href)) return;
    await openLanguageComparison(pending.sourceId, null, {
      selectedByParent: pending.selectedByParent,
      deferRender,
    });
  }

  function createLanguageComparisonEntry(productId) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dltracker-language-entry-button";
    button.dataset.productId = String(productId || "").toUpperCase();
    const cache = loadLanguageFamilyCache();
    const familyId = cache.parents[button.dataset.productId];
    const family = familyId ? cache.families[familyId] : null;
    const noOther = family?.status === "complete" &&
      Date.now() - dealNumber(family.fetchedAt) < LANGUAGE_FAMILY_TTL_MS &&
      family.editions?.length <= 1;
    button.textContent = noOther ? "仅检测到当前语言 · 重查" : "比较语言版本";
    button.dataset.languageSingle = noOther ? "true" : "false";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void openLanguageComparison(button.dataset.productId, button, {
        forceRefresh: button.dataset.languageSingle === "true",
      });
    });
    return button;
  }

  function syncLanguageEntryButtonSize(entry, nativeAction) {
    const button = entry?.querySelector(".dltracker-language-entry-button");
    if (!button || !nativeAction) return;
    const apply = () => {
      if (!button.isConnected || !nativeAction.isConnected) return false;
      const rect = nativeAction.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return true;
      const dimensions = {
        inlineSize: `${rect.width}px`, blockSize: `${rect.height}px`,
        minInlineSize: `${rect.width}px`, maxInlineSize: `${rect.width}px`,
        minBlockSize: `${rect.height}px`, maxBlockSize: `${rect.height}px`,
      };
      for (const [property, value] of Object.entries(dimensions)) {
        if (button.style[property] !== value) button.style[property] = value;
      }
      return true;
    };
    requestAnimationFrame(apply);
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => {
        if (!apply()) observer.disconnect();
      });
      // 只观察原生按钮尺寸。按其横坐标反写相邻入口的 margin 会在 flex 换行中反复反馈。
      observer.observe(nativeAction);
    }
  }

  function syncMobileLanguageEntryText(entry, nativeAction) {
    const button = entry?.querySelector(".dltracker-language-entry-button");
    if (!button || !nativeAction) return;
    const style = getComputedStyle(nativeAction);
    button.style.color = style.color;
    button.style.fontFamily = style.fontFamily;
    button.style.fontSize = style.fontSize;
    button.style.fontWeight = style.fontWeight;
    button.style.lineHeight = style.lineHeight;
    button.style.textDecoration = style.textDecoration;
  }

  function injectCartLanguageEntries() {
    for (const item of getCartItems()) {
      if (!isRenderableCartItem(item)) continue;
      const id = extractRjCodeFromCartItem(item);
      if (!id) continue;
      const owner = item.closest("li.cart_list_item, li.n_work_list_item") || item;
      if (owner.querySelector(":scope .dltracker-language-entry")) continue;
      const nativeAction = owner.querySelector(
        "a.link_move_later, button.link_move_later, a.link_move_cart, button.link_move_cart",
      );
      const nativeHost = nativeAction?.parentElement;
      const mobileText = isTouchPath(location.href) || shouldStackBrowseAnalysis();
      const entry = document.createElement(mobileText ? "span" : "div");
      entry.className = `dltracker-language-entry dltracker-language-entry-cart ${
        mobileText ? "is-mobile-text" : "is-desktop-button"
      }`;
      entry.appendChild(createLanguageComparisonEntry(id));
      if (nativeHost && nativeAction) {
        nativeHost.insertBefore(entry, nativeAction);
      } else {
        owner.querySelector(".dltracker-cart-host")?.insertAdjacentElement("beforebegin", entry);
      }
      if (nativeAction) {
        if (mobileText) syncMobileLanguageEntryText(entry, nativeAction);
        else syncLanguageEntryButtonSize(entry, nativeAction);
      }
    }
  }

  function injectDetailLanguageEntry(productId) {
    if (!isProductPage(location.href)) return;
    const host = findProductRenderHost();
    if (!host) return;
    let entry = host.querySelector(":scope > .dltracker-language-entry");
    if (!entry) {
      entry = document.createElement("div");
      entry.className = "dltracker-language-entry dltracker-language-entry-detail";
      host.appendChild(entry);
    }
    if (!entry.querySelector(".dltracker-language-entry-button")) {
      entry.appendChild(createLanguageComparisonEntry(productId));
    }
  }

  function renderCompactInsight(host, insight) {
    if (!host) return;
    host.querySelector(`.${DEAL_INSIGHT_CLASSNAME}`)?.remove();
    if (!insight.bulkRule && !insight.couponOptions.length && !insight.partial) return;
    const box = document.createElement("div");
    box.className = `${DEAL_INSIGHT_CLASSNAME} dltracker-deal-compact`;
    if (insight.bulkRule) {
      const activity = document.createElement("div");
      activity.className = "dltracker-deal-row dltracker-activity-row";
      activity.textContent = bulkRuleLabel(insight.bulkRule);
      box.appendChild(activity);
    }
    if (insight.couponOptions.length) {
      const coupons = document.createElement("div");
      coupons.className = "dltracker-deal-row dltracker-coupon-row";
      const visible = insight.couponOptions.slice(0, 3).map(compactCouponListLabel);
      for (const label of visible) {
        const line = document.createElement("span");
        line.className = "dltracker-coupon-compact-line";
        line.textContent = label;
        coupons.appendChild(line);
      }
      if (insight.couponOptions.length > 3) {
        const more = document.createElement("span");
        more.className = "dltracker-coupon-compact-line";
        more.textContent = `+${insight.couponOptions.length - 3}种`;
        coupons.appendChild(more);
      }
      box.appendChild(coupons);
    }
    if (insight.partial) {
      const partial = document.createElement("span");
      partial.className = "dltracker-deal-partial";
      applyPartialReasonText(partial, insight);
      box.appendChild(partial);
    }
    const languageEntry = host.querySelector(":scope > .dltracker-language-entry");
    if (languageEntry) host.insertBefore(box, languageEntry);
    else host.appendChild(box);
  }

  function renderDetailInsight(host, insight) {
    if (!host) return;
    host.querySelector(`.${DEAL_INSIGHT_CLASSNAME}`)?.remove();
    if (!insight.bulkRule && !insight.couponOptions.length && !insight.partial) return;
    const box = document.createElement("section");
    box.className = `${DEAL_INSIGHT_CLASSNAME} dltracker-deal-detail`;
    if (insight.bulkRule) {
      const activity = document.createElement("div");
      activity.className = "dltracker-deal-section dltracker-activity-row";
      const activityTitle = document.createElement("strong");
      activityTitle.textContent = "平台活动";
      const cartBulkCount = insight.cartProducts.filter((item) =>
        item.bulkbuyKey && item.bulkbuyKey === insight.product.bulkbuyKey,
      ).length;
      const shortfall = Math.max(0, insight.bulkRule.minCount - cartBulkCount);
      const activityText = document.createElement("span");
      activityText.textContent = [
        bulkRuleLabel(insight.bulkRule),
        shortfall ? `还差${shortfall}件` : "已满足",
        chinaExpiryText(insight.bulkRule.expiresAt),
      ].join("｜");
      activity.append(activityTitle, activityText);
      box.appendChild(activity);
    }
    if (insight.couponOptions.length) {
      const couponSection = document.createElement("div");
      couponSection.className = "dltracker-deal-section dltracker-coupon-row";
      const couponTitle = document.createElement("strong");
      couponTitle.textContent = "可用优惠券";
      couponSection.appendChild(couponTitle);
      for (const option of insight.couponOptions) {
        const line = document.createElement("div");
        line.className = "dltracker-coupon-line";
        line.textContent = [
          compactOff(option.equivalentRate),
          compactCouponCondition(option, true),
          compactCouponUsage(option),
          compactCouponExpiry(option),
        ].join("｜");
        couponSection.appendChild(line);
      }
      box.appendChild(couponSection);
    }
    if (insight.partial) {
      const partial = document.createElement("div");
      partial.className = "dltracker-deal-partial";
      applyPartialReasonText(partial, insight);
      box.appendChild(partial);
    }
    const languageEntry = host.querySelector(":scope > .dltracker-language-entry");
    if (languageEntry) host.insertBefore(box, languageEntry);
    else host.appendChild(box);
  }

  function cartDealStatus(insight) {
    if (!insight) return "loading";
    if (insight.bestReach?.requiresSpend > 0) return "needs";
    if (insight.singleBuyOptimal) return "single";
    const reach = insight.bestReach || {};
    const requirements = [];
    if (reach.bulkRate > reach.saleRate + 0.001 && insight.bulkRule) {
      const count = (insight.cartProducts || []).filter((item) =>
        item.bulkbuyKey && item.bulkbuyKey === insight.product.bulkbuyKey,
      ).length;
      requirements.push(count >= dealNumber(insight.bulkRule.minCount, 1));
    }
    if (reach.bestCoupon) {
      requirements.push(Boolean(reach.bestCoupon.ready));
    }
    return requirements.length && requirements.every(Boolean)
      ? "met"
      : "needs";
  }

  function cartDealStatusLabel(status) {
    if (status === "single") return "单买可用";
    if (status === "met") return "门槛已满足";
    if (status === "needs") return "需凑单";
    return "价格读取中";
  }

  function cartLocalizedMoney(value, cnyRate = null) {
    const yenValue = dealNumber(value, NaN);
    if (!Number.isFinite(yenValue)) return "价格读取中";
    const rounded = Math.round(yenValue);
    const yen = toYen(rounded);
    return Number.isFinite(cnyRate) && cnyRate > 0
      ? `${yen} ≈${(rounded * cnyRate).toFixed(2)}元`
      : yen;
  }

  function cartFrameLocalizedMoney(value, cnyRate = null) {
    const yenValue = dealNumber(value, NaN);
    if (!Number.isFinite(yenValue)) return "价格读取中";
    const rounded = Math.round(yenValue);
    const yen = toYen(rounded);
    return Number.isFinite(cnyRate) && cnyRate > 0
      ? `${yen} ≈${(rounded * cnyRate).toFixed(2)}元`
      : yen;
  }

  function cartCouponConditionText(option) {
    const conditions = [];
    if (dealNumber(option?.minCount, 1) > 1) {
      conditions.push(`${Math.round(option.minCount)}部起用`);
    }
    if (dealNumber(option?.minSpend) > 0) {
      const threshold = Math.round(option.minSpend);
      conditions.push(option.discountType === "fixed" && option.discount > 0
        ? `满${threshold}-${Math.round(option.discount)}`
        : `满${threshold}円`);
    }
    if (!conditions.length) conditions.push("无门槛");
    const progress = [];
    if (dealNumber(option?.countShortfall) > 0) {
      progress.push(`还差${Math.round(option.countShortfall)}部`);
    }
    if (dealNumber(option?.spendShortfall) > 0) {
      progress.push(`还差${toYen(option.spendShortfall)}`);
    }
    return `${conditions.join("＋")}·${progress.join("＋") || "可用"}`;
  }

  function cartTableExpiryText(value, earliest = false) {
    return chinaExpiryText(value, earliest).replace(/中国时间到期$/, "");
  }

  function createCartDealPriceFrame({
    tag = "div",
    className = "",
    label,
    price,
    rate,
    note = "",
    onActivate = null,
  }) {
    const frame = document.createElement(tag);
    frame.className = `dltracker-cart-deal-frame dltracker-cart-price-frame ${className}`.trim();
    if (tag === "button") frame.type = "button";
    const title = document.createElement("strong");
    title.textContent = label;
    const amount = document.createElement("span");
    amount.className = "dltracker-cart-deal-price";
    amount.textContent = price;
    frame.append(title, amount);
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      const off = document.createElement("span");
      off.className = "dltracker-cart-deal-off";
      off.textContent = compactOff(rate);
      frame.appendChild(off);
    }
    if (note) {
      const detail = document.createElement("small");
      detail.className = "dltracker-price-note";
      detail.textContent = note;
      frame.appendChild(detail);
    }
    if (onActivate) {
      frame.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      });
    }
    return frame;
  }

  function appendCartCouponTable(parent, insight) {
    if (!insight?.couponOptions?.length) return;
    const section = document.createElement("section");
    section.className = "dltracker-cart-offer-section dltracker-cart-coupon-section";
    const heading = document.createElement("h4");
    heading.textContent = "可用优惠券";
    const scroll = document.createElement("div");
    scroll.className = "dltracker-cart-offer-table-wrap";
    const table = document.createElement("table");
    table.className = "dltracker-cart-offer-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["折扣", "使用条件", "可用次数", "到期（中国时间）"].forEach((text) => {
      const cell = document.createElement("th");
      cell.textContent = text;
      headRow.appendChild(cell);
    });
    head.appendChild(headRow);
    const body = document.createElement("tbody");
    insight.couponOptions.forEach((option, index) => {
      const row = document.createElement("tr");
      if (index >= 2) {
        row.hidden = true;
        row.className = "dltracker-cart-coupon-extra";
      }
      const expiries = new Set((option.originals || [])
        .map((original) => original.expiresAt)
        .filter(Boolean));
      [
        compactOff(option.equivalentRate),
        cartCouponConditionText(option),
        compactCouponUsage(option),
        cartTableExpiryText(option.earliestExpiry, expiries.size > 1),
      ].forEach((text) => {
        const cell = document.createElement("td");
        cell.textContent = text;
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
    table.append(head, body);
    scroll.appendChild(table);
    section.append(heading, scroll);
    if (insight.couponOptions.length > 2) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "dltracker-cart-coupon-toggle";
      toggle.textContent = `展开其余 ${insight.couponOptions.length - 2} 种优惠券`;
      toggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const expanded = toggle.dataset.expanded === "true";
        body.querySelectorAll(".dltracker-cart-coupon-extra")
          .forEach((row) => { row.hidden = expanded; });
        toggle.dataset.expanded = expanded ? "false" : "true";
        toggle.textContent = expanded
          ? `展开其余 ${insight.couponOptions.length - 2} 种优惠券`
          : "收起到前 2 种";
      });
      section.appendChild(toggle);
    }
    parent.appendChild(section);
  }

  function appendCartActivityTable(parent, insight) {
    if (!insight?.bulkRule) return;
    const count = (insight.cartProducts || []).filter((item) =>
      item.bulkbuyKey && item.bulkbuyKey === insight.product.bulkbuyKey,
    ).length;
    const missing = Math.max(0, dealNumber(insight.bulkRule.minCount, 1) - count);
    const condition = `${bulkRuleLabel(insight.bulkRule)}·${missing ? `还差${missing}件` : "可用"}`;
    const section = document.createElement("section");
    section.className = "dltracker-cart-offer-section dltracker-cart-activity-section";
    const heading = document.createElement("h4");
    heading.textContent = "平台活动";
    const scroll = document.createElement("div");
    scroll.className = "dltracker-cart-offer-table-wrap";
    const table = document.createElement("table");
    table.className = "dltracker-cart-offer-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["活动条件", "到期（中国时间）"].forEach((text) => {
      const cell = document.createElement("th");
      cell.textContent = text;
      headRow.appendChild(cell);
    });
    head.appendChild(headRow);
    const body = document.createElement("tbody");
    const row = document.createElement("tr");
    [condition, cartTableExpiryText(insight.bulkRule.expiresAt)].forEach((text) => {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.appendChild(cell);
    });
    body.appendChild(row);
    table.append(head, body);
    scroll.appendChild(table);
    section.append(heading, scroll);
    parent.appendChild(section);
  }

  function renderCartDealLayout(host, record, insight) {
    if (!host || !record) return;
    const previousLayout = host.querySelector(".dltracker-cart-layout");
    const preservedReminders = previousLayout?.querySelector(":scope > .dltracker-account-reminders");
    const wasPurchased = previousLayout?.classList.contains("is-account-purchased");
    const card = document.createElement("section");
    card.className = `${UI_CLASSNAME} dltracker-cart-layout${wasPurchased ? " is-account-purchased" : ""}`;
    card.dataset.productId = String(record.rjCode || insight?.product?.id || "").toUpperCase();
    const owner = host.dltrackerPriceOwner || getCartOwnerItem(host);
    const compact = createCompactPriceTags(record, insight, {
      comparisonProduct: owner && owner !== host ? officialSortProduct(owner, insight?.product) : insight?.product,
    });
    if (owner && owner !== host) ensureCartPriceRenderHost(owner).replaceChildren(compact);
    else card.appendChild(compact);
    if (insight) appendCartActivityTable(card, insight);
    if (insight && isCouponDetailsEnabled()) {
      appendCartCouponTable(card, insight);
      if (insight.partial) {
        const partial = document.createElement("div");
        partial.className = "dltracker-deal-partial";
        applyPartialReasonText(partial, insight);
        card.appendChild(partial);
      }
    }
    if (preservedReminders) card.prepend(preservedReminders);
    host.replaceChildren(card);
  }

  function createBestReachBadge(insight, lowestPrice) {
    const badge = document.createElement("div");
    const prices = purchasePricePresentation(insight);
    const price = prices.single;
    badge.className = [
      "dltracker-chip",
      "dltracker-best-reach-badge",
      bestReachColorClass(price, lowestPrice),
    ].join(" ");
    badge.setAttribute("role", "button");
    badge.setAttribute("tabindex", "0");
    badge.setAttribute("aria-label", "查看单买价格与凑单条件");
    const text = document.createElement("span");
    text.className = "dltracker-chip-text";
    const label = "单买可用";
    const cnyRate = currencyRateFromProducts([insight?.product]);
    text.textContent = Number.isFinite(price)
      ? `${label} ${cartFrameLocalizedMoney(price, cnyRate)}`
      : label;
    badge.appendChild(text);
    if (Number.isFinite(prices.conditional) || prices.requiresSpend > 0) {
      const note = document.createElement("small");
      note.className = "dltracker-price-note";
      note.textContent = Number.isFinite(prices.conditional)
        ? `凑单条件价 ${cartFrameLocalizedMoney(prices.conditional, cnyRate)}起；非单买价`
        : `还差 ${toYen(prices.requiresSpend)} 可考虑满减券`;
      badge.appendChild(note);
    }
    const open = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openReachDialog(insight, lowestPrice);
    };
    badge.addEventListener("click", open);
    badge.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") open(event);
    });
    return badge;
  }

  function refreshHistoryReachBadges(id) {
    const key = String(id).toUpperCase();
    const insight = dealInsightById.get(key);
    const record = browseRecordById.get(key);
    for (const card of document.querySelectorAll(`.${UI_CLASSNAME}[data-product-id="${key}"]`)) {
      // 独立价格列由对应下方信息宿主一并更新，避免重复或重新插入旧理论价。
      if (card.closest(".dltracker-cart-price-host, .dltracker-browse-price-host")) continue;
      const cartHost = card.closest(".dltracker-cart-host");
      const browseHost = card.closest(".dltracker-browse-analysis-host");
      if (cartHost) renderCartDealLayout(cartHost, record || { rjCode: key }, insight);
      else if (browseHost) renderBrowseCardAnalysis(browseHost, record, insight);
      else if (card.parentElement) renderPriceCard(record || { rjCode: key }, card.parentElement);
    }
  }

  async function buildInsight(
    product,
    coupons,
    cartProducts,
    partialReasons = [],
    buildOptions = {},
  ) {
    const bulkRule = Object.prototype.hasOwnProperty.call(buildOptions, "bulkRule")
      ? buildOptions.bulkRule
      : await ensureBulkRule(product);
    const bulkRules = new Map(latestDealContext.bulkRules || []);
    if (product?.bulkbuyKey && bulkRule) {
      bulkRules.set(String(product.bulkbuyKey), bulkRule);
    }
    const cartSubtotal = platformSubtotalWithBulkRules(
      cartProducts,
      bulkRules,
    );
    const options = buildDealCouponOptions(
      coupons,
      product,
      cartProducts,
      cartSubtotal,
    );
    const bestReach = calculateBestReach(product, options, bulkRule);
    const reasonSet = new Set([
      ...(Array.isArray(partialReasons) ? partialReasons : []),
      ...(Array.isArray(latestDealContext.partialReasons)
        ? latestDealContext.partialReasons
        : []),
    ]);
    if (product?.bulkbuyKey && !bulkRule) reasonSet.add("activity");
    if (product?.priceKnown === false) reasonSet.add("metadata");
    const insight = {
      product,
      couponOptions: options,
      cartProducts,
      bulkRule,
      bestReach,
      singleBuyOptimal: isSingleBuyOptimal(product, options, bulkRule, bestReach),
      partial: reasonSet.size > 0,
      partialReasons: PARTIAL_REASON_ORDER.filter((key) => reasonSet.has(key)),
    };
    dealInsightById.set(product.id, insight);
    if (!buildOptions.deferRender) {
      refreshHistoryReachBadges(product.id);
    }
    return insight;
  }

  async function preloadBrowseBulkRules(products) {
    const rules = new Map();
    for (const product of products || []) {
      const key = String(product?.bulkbuyKey || "");
      if (!key || rules.has(key)) continue;
      rules.set(key, await ensureBulkRule(product));
    }
    return rules;
  }

  async function enhanceGenericBrowseCards(coupons, cartProducts) {
    const cartPage = isCartPage(location.href);
    const cards = collectBrowseCards().filter(({ id, node }) =>
      cartPage ||
      needsDealProcessing(node, id) ||
      !node.querySelector(".dltracker-browse-analysis"));
    if (!cards.length) return;
    // 价格、声优和活动信息可能需要数秒才处理完，先把排序/筛选入口放到主列表。
    injectBrowseControls(false);
    const metadata = await ensureProductMetadataBatches(cards.map((entry) => entry.id));
    const enrichedCartProducts = cartProducts.map((item) => enrichCartSnapshotItem(item, metadata));
    const preparedCards = [];
    for (const { id, node, cartItem } of cards) {
      const priceHost = findBrowsePriceHost(node);
      if (!priceHost) {
        markDealProcessed(node, id);
        continue;
      }
      const domPrice = cartItem ? cartCurrentPriceFromNode(node)
        : lastYenPriceFromText(nativePriceText(priceHost, { priceKind: "current" }));
      const priceKnown = Number.isFinite(domPrice);
      let product = metadata.get(id) || {
        id,
        title: node.querySelector('a[href*="product_id/"]')?.textContent?.trim() || id,
        price: priceKnown ? domPrice : 0,
        priceKnown,
        officialPrice: priceKnown ? domPrice : 0,
        cnyPrice: 0,
        voiceActors: [],
        makerId: "",
        siteId: location.pathname.split("/").filter(Boolean)[0] || "",
        workType: "",
        customGenres: [],
        bulkbuyKey: "",
        alternateIds: [],
      };
      // 购物车会原位更新金额，元数据缓存可能仍是旧价。已确认的原生
      // 日元价用于本行和整车分析；人民币换算仍保留同次接口价格对。
      if (cartItem && priceKnown) {
        product = enrichCartSnapshotItem({ ...product, price: domPrice, priceKnown: true }, metadata);
      }
      const partial = !metadata.has(id);
      const partialReasons = partial ? ["metadata"] : [];
      const usableCoupons = partial
        ? coupons.filter((coupon) =>
            ["payment", "id_all"].includes(coupon.conditionType) &&
            (!coupon.maxPrice || product.price > 0),
          )
        : coupons;
      if (cartPage) {
        priceHost.querySelector(".dltracker-jpy-price")?.remove();
      } else {
        appendJpyPrice(priceHost, product);
      }
      const analysisHost = cartItem ? null : ensureBrowseAnalysisHost(node);
      if (analysisHost) {
        removeLegacyBrowseAnalysis(node, analysisHost);
        renderBrowseCardAnalysis(analysisHost, { rjCode: id }, null);
      }
      renderBrowseVoiceActors(node, product);
      preparedCards.push({
        id,
        node,
        cartItem,
        product,
        partialReasons,
        usableCoupons,
        analysisHost,
      });
    }
    // 先串行读取同源活动页并完成全部卡片的本地分析，再并行补全 DLwatcher 史低。
    // 这样不会增加 DLsite 的同源并发访问，也不会让一张慢卡片堵住整个列表。
    const browseBulkRules = await preloadBrowseBulkRules([...metadata.values()]);
    await Promise.all(preparedCards.map(async (card) => {
      try {
        const bulkbuyKey = String(card.product.bulkbuyKey || "");
        card.insight = await buildInsight(
          card.product,
          card.usableCoupons,
          enrichedCartProducts,
          card.partialReasons,
          bulkbuyKey && browseBulkRules.has(bulkbuyKey)
            ? { bulkRule: browseBulkRules.get(bulkbuyKey) }
            : {},
        );
        card.cartHost = card.cartItem
          ? card.node.querySelector(".dltracker-cart-host") ||
            ensureCartRenderHost(card.node)
          : null;
        if (card.cartHost) {
          const record = browseRecordById.get(String(card.id).toUpperCase()) || {
            rjCode: card.id,
          };
          renderCartDealLayout(card.cartHost, record, card.insight);
        }
      } catch (error) {
        card.failed = true;
        markDealProcessed(card.node, card.id);
        console.warn(`[${APP_NAME}] local browse analysis failed for ${card.id}:`, error);
      }
    }));
    injectBrowseControls();
    await applyBrowseSortAndFilter();
    void refreshAllAccountReminders().catch((error) => {
      console.warn(`[${APP_NAME}] account reminder refresh failed:`, error);
    });
    await mapWithConcurrency(
      preparedCards.filter((card) => !card.failed),
      BROWSE_RENDER_CONCURRENCY,
      async (card) => {
        try {
          let record = browseRecordById.get(String(card.id).toUpperCase()) || {
            rjCode: card.id,
          };
          if (/^[RB]J/i.test(card.id)) {
            const link = card.node.querySelector('a[href*="product_id/"]');
            record = await buildOrUpdateRecord({
              rjCode: card.id,
              title: link?.textContent?.trim() || card.id,
              currentPrice: card.product.price || undefined,
              forceFetch: false,
            }) || { rjCode: card.id };
            browseRecordById.set(
              String(card.id).toUpperCase(),
              record || { rjCode: card.id },
            );
            if (record?.voiceActors?.length) {
              renderBrowseVoiceActors(card.node, {
                ...card.product,
                voiceActors: extractVoiceActorNames([
                  card.product.voiceActors || [],
                  record.voiceActors,
                ]),
              });
            }
          }
          if (card.cartHost) {
            renderPriceCard(record, card.cartHost);
          } else if (card.analysisHost) {
            renderBrowseCardAnalysis(card.analysisHost, record, card.insight);
          }
        } catch (error) {
          console.warn(`[${APP_NAME}] history browse analysis failed for ${card.id}:`, error);
          if (card.analysisHost) {
            renderBrowseCardAnalysis(
              card.analysisHost,
              browseRecordById.get(String(card.id).toUpperCase()) || { rjCode: card.id },
              card.insight,
            );
          }
        } finally {
          markDealProcessed(card.node, card.id);
        }
      },
    );
    await applyBrowseSortAndFilter();
    void refreshAllAccountReminders().catch((error) => {
      console.warn(`[${APP_NAME}] final account reminder refresh failed:`, error);
    });
  }

  async function enhanceProductDealDetail(coupons, cartProducts) {
    if (!isProductPage(location.href)) return;
    const matched = location.pathname.match(/product_id\/([RBV]J\d{6,})/i);
    const id = matched ? matched[1].toUpperCase() : productIdFromNode(document.body);
    if (!id) return;
    const domProduct = detailProductFromDom(id);
    const metadata = await ensureProductMetadataBatches([
      id,
      ...cartProducts.map((item) => item.id),
    ]);
    const product = metadata.get(id) || domProduct;
    const enrichedCart = cartProducts.map((item) => enrichCartSnapshotItem(item, metadata));
    const partial = !metadata.has(id) && coupons.some((coupon) =>
      ["custom_genre", "common", "site_ids", "worktype"].includes(coupon.conditionType),
    );
    const insight = await buildInsight(
      product,
      coupons,
      enrichedCart,
      partial ? ["metadata"] : [],
    );
    const priceHost = findProductPriceHost();
    appendJpyPrice(priceHost, product);
    const renderHost = findProductRenderHost();
    renderDetailInsight(renderHost, insight);
    injectDetailLanguageEntry(id);
    markDealProcessed(renderHost, id);
  }

  async function enhanceDealInsights() {
    if (insightBootstrapInFlight) return insightBootstrapInFlight;
    insightBootstrapInFlight = (async () => {
      invalidateCouponCacheAfterPurchase();
      let rawCoupons = [];
      let dealDataPartial = false;
      try {
        const forceCouponRefresh = isCouponPage(location.href) &&
          importedCouponPageUrl !== location.href;
        if (forceCouponRefresh) importedCouponPageUrl = location.href;
        rawCoupons = await ensureDealCoupons(forceCouponRefresh);
      } catch (error) {
        dealDataPartial = true;
        console.warn(`[${APP_NAME}] coupon insight load failed:`, error);
        stopDealRequests("优惠券读取失败");
        showDealToast("优惠券读取失败，本页已停止自动请求", true, 8000);
      }
      const coupons = groupDealCoupons(rawCoupons);
      const rawCartSnapshot = await ensureCartSnapshot();
      const currentProductMatch = location.pathname.match(/product_id\/([RBV]J\d{6,})/i);
      const metadataIds = [
        ...(rawCartSnapshot.active || rawCartSnapshot.products || []).map((item) => item.id),
        ...(rawCartSnapshot.later || []).map((item) => item.id),
        ...collectBrowseCards().map((entry) => entry.id),
        ...(currentProductMatch ? [currentProductMatch[1]] : []),
      ];
      const cartMetadata = await ensureProductMetadataBatches(metadataIds);
      const enrich = (item) => enrichCartSnapshotItem(item, cartMetadata);
      const cartSnapshot = {
        ...rawCartSnapshot,
        active: (rawCartSnapshot.active || rawCartSnapshot.products || []).map(enrich),
        later: (rawCartSnapshot.later || []).map(enrich),
      };
      cartSnapshot.products = cartSnapshot.active;
      const bulkRules = await bulkRuleMapForProducts(cartSnapshot.active);
      latestDealContext = {
        coupons,
        cartSnapshot,
        bulkRules,
        partial: dealDataPartial || !rawCartSnapshot.loaded,
        partialReasons: [
          ...(dealDataPartial ? ["coupon"] : []),
          ...(rawCartSnapshot.loaded ? [] : ["cart"]),
        ],
      };
      const cartProducts = cartSnapshot.loaded ? cartSnapshot.active : [];
      if (isProductPage(location.href)) {
        await enhanceProductDealDetail(coupons, cartProducts);
      }
      await enhanceGenericBrowseCards(coupons, cartProducts);
      if (isCartPage(location.href)) await sortBuyLaterItems();
      refreshOpenReachDialog();
      await refreshOpenLanguageDialog();
    })().finally(() => {
      insightBootstrapInFlight = null;
      // 即使当页优惠分析中途失败，账号索引仍会独立调度。
      scheduleInitialAccountIndex();
    });
    return insightBootstrapInFlight;
  }

  async function importDlsiteCoupons() {
    if (couponImportInFlight) return couponImportInFlight;
    couponImportInFlight = (async () => {
      const raw = await ensureDealCoupons(false);
      return syncPlannerCouponsFromRaw(raw);
    })().catch((error) => {
      console.warn(`[${APP_NAME}] import coupons failed:`, error);
      stopDealRequests("优惠券读取失败");
      showDealToast("优惠券读取失败，本页已停止自动请求", true, 8000);
      return [];
    }).finally(() => {
      couponImportInFlight = null;
    });
    return couponImportInFlight;
  }

  async function ensureDlsiteCoupons(force = false) {
    const raw = await ensureDealCoupons(force);
    return syncPlannerCouponsFromRaw(raw);
  }

  async function enhanceCouponPage() {
    if (!isCouponPage(location.href)) return;
    if (importedCouponPageUrl === location.href) return;
    importedCouponPageUrl = location.href;
    const raw = await ensureDealCoupons(true);
    syncPlannerCouponsFromRaw(raw);
  }

  function productRecordsFromPayload(payload) {
    const rawRecords = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.products)
        ? payload.products
        : payload?.products && typeof payload.products === "object"
          ? Object.entries(payload.products).map(([id, value]) => ({
              ...(value || {}),
              product_id: value?.product_id || id,
            }))
          : payload && typeof payload === "object"
            ? Object.entries(payload).map(([id, value]) => ({
                ...(value || {}),
                product_id: value?.product_id || id,
              }))
            : [];
    const records = new Map();
    for (const record of rawRecords) {
      const id = String(
        record?.product_id || record?.workno || record?.id || "",
      ).toUpperCase();
      if (id) records.set(id, record);
    }
    return records;
  }

  async function fetchCartProductMetadata(items) {
    const url = new URL(DLSITE_PRODUCT_INFO_PATH, location.origin);
    url.searchParams.set("product_id", items.map((item) => item.id).join(","));
    const response = await fetch(url, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`作品条件接口返回 HTTP ${response.status}`);
    return productRecordsFromPayload(await response.json());
  }

  function couponMatchesProduct(coupon, item, metadata) {
    const type = coupon.sourceConditionType;
    const conditions = coupon.sourceConditions || {};
    const maximumPrice = firstNumberish(
      [conditions],
      ["maximum_applicable_price", "maximum_price", "max_price"],
      0,
    );
    const productPrice =
      parseNumberish(metadata?.price) ?? item.regularPrice;
    if (maximumPrice > 0 && productPrice > maximumPrice) return false;
    if (type === "custom_genre") {
      const allowed = new Set(conditionTokens(conditions.custom_genre));
      return conditionTokens(metadata?.custom_genres).some((id) => allowed.has(id));
    }
    if (type === "site_ids") {
      const allowed = new Set(conditionTokens(conditions.site_ids));
      return conditionTokens(metadata?.site_id).some((id) => allowed.has(id));
    }
    if (type === "worktype") {
      const allowed = new Set(conditionTokens(conditions.worktype));
      return conditionTokens(metadata?.work_type).some((id) => allowed.has(id));
    }
    if (type === "common") {
      const allowed = new Set(conditionTokens(conditions.maker_id));
      return conditionTokens(metadata?.maker_id).some((id) => allowed.has(id));
    }
    if (type === "payment") return true;
    return false;
  }

  async function resolveImportedCouponEligibility(items, coupons) {
    const dynamicTypes = new Set(["custom_genre", "site_ids", "worktype", "common"]);
    const needsMetadata = coupons.some(
      (coupon) =>
        coupon?.source === "dlsite" &&
        dynamicTypes.has(coupon.sourceConditionType),
    );
    const metadata = needsMetadata
      ? await fetchCartProductMetadata(items)
      : new Map();
    return coupons.map((coupon) => {
      if (coupon?.source !== "dlsite") return coupon;
      if (!dynamicTypes.has(coupon.sourceConditionType)) return coupon;
      return {
        ...coupon,
        allEligible: false,
        eligibleIds: items
          .filter((item) =>
            couponMatchesProduct(coupon, item, metadata.get(item.id)),
          )
          .map((item) => item.id),
      };
    });
  }

  function cartItemAttribute(item, names) {
    for (const name of names) {
      const direct = item.getAttribute(name);
      if (direct !== null && direct !== "") return direct;
      const nested = item.querySelector(`[${name}]`)?.getAttribute(name);
      if (nested !== null && nested !== undefined && nested !== "") {
        return nested;
      }
    }
    return null;
  }

  function parseYenFromCartText(item) {
    const candidates = [
      item.querySelector(".n_work_price_wrap"),
      item.querySelector(".work_price"),
      item.querySelector('[class*="price"]'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      const price = lastYenPriceFromText(nativePriceText(candidate, { priceKind: "current" }));
      if (Number.isFinite(price)) return price;
    }
    return 0;
  }

  function extractPlannerItemsFromCart(itemOverrides = {}) {
    const result = [];
    const seen = new Set();
    for (const rawItem of getCartItems()) {
      const item =
        rawItem.closest("li.cart_list_item, li.n_work_list_item") || rawItem;
      if (!isRenderableCartItem(item) || isBuyLaterCartItem(item)) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      const id = extractRjCodeFromCartItem(item);
      if (!id) continue;

      const title =
        item.querySelector(".work_name a")?.textContent?.trim() ||
        item.querySelector(".n_work_name a")?.textContent?.trim() ||
        item.querySelector('a[href*="product_id/"]')?.textContent?.trim() ||
        id;
      const originPrice = parseNumberish(
        cartItemAttribute(item, [
          "data-bulkbuy_origin_price",
          "data-origin-price",
          "data-price",
        ]),
      );
      const detectedSetPrice = parseNumberish(
        cartItemAttribute(item, [
          "data-bulkbuy_price",
          "data-bulk-price",
        ]),
      );
      const detected = {
        id,
        title,
        regularPrice:
          typeof originPrice === "number" ? originPrice : parseYenFromCartText(item),
        setPrice:
          typeof detectedSetPrice === "number" ? detectedSetPrice : null,
        setGroup:
          cartItemAttribute(item, ["data-bulkbuy_key", "data-bulkbuy-key"]) ||
          "",
        setMinCount: 3,
      };
      const override = itemOverrides[id];
      result.push(override ? { ...detected, ...override, id, title } : detected);
    }
    return result;
  }

  function plannerInput(type, value, onInput, options = {}) {
    const input = document.createElement("input");
    input.type = type;
    input.value = value ?? "";
    input.className = "dltracker-planner-input";
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    if (options.placeholder) input.placeholder = options.placeholder;
    input.addEventListener("input", () => onInput(input.value));
    return input;
  }

  function plannerSelect(value, entries, onChange) {
    const select = document.createElement("select");
    select.className = "dltracker-planner-input";
    for (const [entryValue, label] of entries) {
      const option = document.createElement("option");
      option.value = entryValue;
      option.textContent = label;
      option.selected = entryValue === value;
      select.appendChild(option);
    }
    select.addEventListener("change", () => onChange(select.value));
    return select;
  }

  function plannerField(label, control) {
    const wrapper = document.createElement("label");
    wrapper.className = "dltracker-planner-field";
    const title = document.createElement("span");
    title.textContent = label;
    wrapper.appendChild(title);
    wrapper.appendChild(control);
    return wrapper;
  }

  function renderPlannerItems(container, items, state, rerender) {
    const heading = document.createElement("div");
    heading.className = "dltracker-planner-section-title";
    heading.textContent = `购物车作品（${items.length}/${DEAL_PLANNER_MAX_ITEMS}）`;
    container.appendChild(heading);

    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "dltracker-planner-muted";
      empty.textContent = "没有读到购物车作品。请确认作品在“现在购买”列表并刷新页面。";
      container.appendChild(empty);
      return;
    }

    for (const item of items) {
      const row = document.createElement("div");
      row.className = "dltracker-planner-item";
      const name = document.createElement("div");
      name.className = "dltracker-planner-item-name";
      name.textContent = `${item.id} · ${item.title}`;
      row.appendChild(name);
      const grid = document.createElement("div");
      grid.className = "dltracker-planner-grid";
      const update = (field, value) => {
        state.itemOverrides[item.id] = {
          ...(state.itemOverrides[item.id] || {}),
          [field]: ["regularPrice", "setPrice", "setMinCount"].includes(field)
            ? value === ""
              ? field === "setPrice"
                ? null
                : 0
              : Number(value)
            : value,
        };
        savePlannerState(state);
      };
      grid.appendChild(
        plannerField(
          "普通/当前价",
          plannerInput("number", item.regularPrice, (value) =>
            update("regularPrice", value),
          { min: 0 }),
        ),
      );
      grid.appendChild(
        plannerField(
          "三件折后价",
          plannerInput(
            "number",
            item.setPrice ?? "",
            (value) => update("setPrice", value),
            { min: 0, placeholder: "不参加则留空" },
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "同组标识",
          plannerInput("text", item.setGroup, (value) =>
            update("setGroup", value),
          { placeholder: "例如 3x60" }),
        ),
      );
      grid.appendChild(
        plannerField(
          "成组数量",
          plannerInput("number", item.setMinCount, (value) =>
            update("setMinCount", value),
          { min: 2, max: 20 }),
        ),
      );
      row.appendChild(grid);

      if (state.itemOverrides[item.id]) {
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "dltracker-planner-link-button";
        reset.textContent = "恢复页面识别值";
        reset.addEventListener("click", () => {
          delete state.itemOverrides[item.id];
          savePlannerState(state);
          rerender();
        });
        row.appendChild(reset);
      }
      container.appendChild(row);
    }
  }

  function newPlannerCoupon(items, index) {
    return {
      id: `coupon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: `优惠券 ${index + 1}`,
      type: "percent",
      value: 20,
      minSpend: 0,
      maxDiscount: 0,
      scope: "all",
      minSpendScope: "order",
      stackMode: "after",
      repeatable: false,
      allEligible: false,
      eligibleIds: items.map((item) => item.id),
    };
  }

  function renderPlannerCoupons(container, items, state, rerender) {
    const titleRow = document.createElement("div");
    titleRow.className = "dltracker-planner-title-row";
    const heading = document.createElement("div");
    heading.className = "dltracker-planner-section-title";
    heading.textContent = `优惠券（${state.coupons.length}/${DEAL_PLANNER_MAX_COUPONS}）`;
    const add = document.createElement("button");
    add.type = "button";
    add.className = "dltracker-planner-secondary";
    add.textContent = "添加优惠券";
    add.disabled = !items.length || state.coupons.length >= DEAL_PLANNER_MAX_COUPONS;
    add.addEventListener("click", () => {
      state.coupons.push(newPlannerCoupon(items, state.coupons.length));
      savePlannerState(state);
      rerender();
    });
    titleRow.appendChild(heading);
    titleRow.appendChild(add);
    container.appendChild(titleRow);

    for (const coupon of state.coupons) {
      if (!Array.isArray(coupon.eligibleIds)) coupon.eligibleIds = [];
      const card = document.createElement("div");
      card.className = "dltracker-planner-coupon";
      const header = document.createElement("div");
      header.className = "dltracker-planner-title-row";
      const nameWrap = document.createElement("div");
      nameWrap.className = "dltracker-planner-coupon-name-wrap";
      const name = plannerInput("text", coupon.name, (value) => {
        coupon.name = value;
        savePlannerState(state);
      });
      name.classList.add("dltracker-planner-coupon-name");
      nameWrap.appendChild(name);
      if (coupon.source === "dlsite") {
        const badge = document.createElement("span");
        badge.className = "dltracker-planner-source-badge";
        badge.textContent = "DLsite 自动导入";
        nameWrap.appendChild(badge);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "dltracker-planner-danger";
      remove.textContent = "删除";
      remove.addEventListener("click", () => {
        state.coupons = state.coupons.filter((item) => item.id !== coupon.id);
        savePlannerState(state);
        rerender();
      });
      header.appendChild(nameWrap);
      header.appendChild(remove);
      card.appendChild(header);

      const update = (field, value) => {
        coupon[field] = value;
        savePlannerState(state);
      };
      const grid = document.createElement("div");
      grid.className = "dltracker-planner-grid";
      grid.appendChild(
        plannerField(
          "优惠类型",
          plannerSelect(
            coupon.type,
            [
              ["percent", "百分比券"],
              ["fixed", "固定金额/满减券"],
            ],
            (value) => update("type", value),
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "优惠值",
          plannerInput("number", coupon.value, (value) =>
            update("value", Number(value)),
          { min: 0 }),
        ),
      );
      grid.appendChild(
        plannerField(
          "最低消费",
          plannerInput("number", coupon.minSpend, (value) =>
            update("minSpend", Number(value)),
          { min: 0 }),
        ),
      );
      grid.appendChild(
        plannerField(
          "减免上限（0=无）",
          plannerInput("number", coupon.maxDiscount, (value) =>
            update("maxDiscount", Number(value)),
          { min: 0 }),
        ),
      );
      grid.appendChild(
        plannerField(
          "优惠几部",
          plannerSelect(
            coupon.scope,
            [
              ["all", "订单内全部适用作品"],
              ["one", "仅一部适用作品"],
            ],
            (value) => update("scope", value),
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "门槛计算范围",
          plannerSelect(
            coupon.minSpendScope,
            [
              ["order", "整单金额"],
              ["eligible", "适用作品金额"],
            ],
            (value) => update("minSpendScope", value),
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "与三件折扣关系",
          plannerSelect(
            coupon.stackMode,
            [
              ["after", "折后继续用券"],
              ["replace-target", "用券作品恢复普通价，但仍计入三件"],
              ["exclude-target", "用券作品恢复普通价且不计入三件"],
            ],
            (value) => update("stackMode", value),
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "使用次数",
          plannerSelect(
            coupon.repeatable ? "repeatable" : "once",
            [
              ["once", "整次购买中使用一次"],
              ["repeatable", "期限内可在不同订单重复"],
            ],
            (value) => update("repeatable", value === "repeatable"),
          ),
        ),
      );
      grid.appendChild(
        plannerField(
          "适用范围",
          plannerSelect(
            coupon.allEligible ? "all" : "selected",
            [
              ["all", "购物车全部作品"],
              ["selected", "仅下方勾选作品"],
            ],
            (value) => {
              update("allEligible", value === "all");
              rerender();
            },
          ),
        ),
      );
      card.appendChild(grid);

      const eligibilityTitle = document.createElement("div");
      eligibilityTitle.className = "dltracker-planner-eligibility-title";
      eligibilityTitle.textContent = coupon.source === "dlsite"
        ? "当前购物车中的适用作品（类型/站点条件会在计算时自动解析）"
        : "当前购物车中的适用作品";
      card.appendChild(eligibilityTitle);
      const eligibility = document.createElement("div");
      eligibility.className = "dltracker-planner-checkboxes";
      for (const item of items) {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = coupon.eligibleIds.includes(item.id);
        checkbox.addEventListener("change", () => {
          const next = new Set(coupon.eligibleIds);
          if (checkbox.checked) next.add(item.id);
          else next.delete(item.id);
          coupon.eligibleIds = [...next];
          coupon.allEligible = false;
          savePlannerState(state);
        });
        const text = document.createElement("span");
        text.textContent = `${item.id} ${item.title}`;
        label.appendChild(checkbox);
        label.appendChild(text);
        eligibility.appendChild(label);
      }
      card.appendChild(eligibility);
      if (coupon.expiresAt || coupon.repeatable || coupon.autoWarnings?.length) {
        const meta = document.createElement("p");
        meta.className = "dltracker-planner-muted";
        const parts = [];
        if (coupon.expiresAt) {
          parts.push(`有效期至 ${new Date(coupon.expiresAt).toLocaleString("zh-CN")}`);
        }
        if (coupon.repeatable) parts.push("期限内可重复使用");
        if (coupon.autoWarnings?.length) {
          parts.push(`注意：${coupon.autoWarnings.join("；")}`);
        }
        meta.textContent = parts.join(" · ");
        card.appendChild(meta);
      }
      container.appendChild(card);
    }
  }

  function renderPlannerResult(container, result) {
    container.replaceChildren();
    const summary = document.createElement("div");
    summary.className = "dltracker-planner-result-summary";
    summary.textContent = `不使用优惠券 ${toYen(result.baseline)} → 推荐付款 ${toYen(result.total)}，节省 ${toYen(result.savings)}`;
    container.appendChild(summary);

    result.orders.forEach((order, index) => {
      const card = document.createElement("div");
      card.className = "dltracker-planner-order";
      const title = document.createElement("strong");
      title.textContent = order.couponName
        ? `第 ${index + 1} 单：使用「${order.couponName}」`
        : `第 ${index + 1} 单：不使用优惠券`;
      card.appendChild(title);
      const list = document.createElement("ul");
      for (const line of order.lines) {
        const item = document.createElement("li");
        const tags = [];
        if (line.dealApplied) tags.push("三件折扣");
        if (line.couponTarget) tags.push("用券");
        item.textContent = `${line.id} ${line.title}：${toYen(line.price)}${tags.length ? `（${tags.join("、")}）` : ""}`;
        list.appendChild(item);
      }
      card.appendChild(list);
      const total = document.createElement("div");
      total.className = "dltracker-planner-order-total";
      total.textContent = `小计 ${toYen(order.subtotal)} − 优惠 ${toYen(order.discount)} = ${toYen(order.total)}`;
      card.appendChild(total);
      container.appendChild(card);
    });

    const note = document.createElement("p");
    note.className = "dltracker-planner-warning";
    note.textContent =
      "这是按所填规则得到的估算值。DLsite 可能采用不同的计税、取整或互斥规则，请在付款确认页核对最终金额。脚本不会自动改购物车或下单。";
    container.appendChild(note);
  }

  // <selected-cart-planner>
  function normalizeSelectedPlanIds(ids) {
    return [...new Set((Array.isArray(ids) ? ids : [])
      .map((id) => String(id).toUpperCase())
      .filter((id) => /^[RBV]J\d{6,}$/.test(id)))].slice(0, 1000);
  }

  function loadSelectedPlanIds() {
    const key = `dltracker-selected-plan-v1:${currentAccountKey()}`;
    if (loadSelectedPlanIds.key === key && loadSelectedPlanIds.ids) {
      return [...loadSelectedPlanIds.ids];
    }
    let ids = [];
    try { ids = normalizeSelectedPlanIds(JSON.parse(sessionStorage.getItem(key) || "[]")); } catch { /* empty */ }
    loadSelectedPlanIds.key = key;
    loadSelectedPlanIds.ids = ids;
    return [...ids];
  }

  function saveSelectedPlanIds(ids) {
    loadSelectedPlanIds();
    loadSelectedPlanIds.ids = normalizeSelectedPlanIds(ids);
    try {
      sessionStorage.setItem(loadSelectedPlanIds.key, JSON.stringify(loadSelectedPlanIds.ids));
    } catch { /* Keep selection in this page when storage is unavailable. */ }
  }

  function selectedPlannerProducts(snapshot, selectedIds) {
    const products = new Map([...(snapshot?.active || []), ...(snapshot?.later || [])]
      .map((product) => [String(product.id).toUpperCase(), product]));
    const ids = normalizeSelectedPlanIds(selectedIds);
    const missing = ids.filter((id) => !products.has(id));
    if (missing.length) {
      throw new Error(`有 ${missing.length} 件已选作品暂未读到（${missing.join("、")}），请恢复列表显示或取消这些选择后重新计算。`);
    }
    return ids.map((id) => products.get(id));
  }

  function selectedPlanFingerprint(products) {
    return JSON.stringify((products || []).map((product) => [
      String(product.id).toUpperCase(), product.price, product.officialPrice,
      product.bulkbuyKey, product.siteId, product.workType,
    ]).sort((a, b) => a[0].localeCompare(b[0])));
  }

  function selectedPlannerSafeUrl(value, { productId = "", parentId = "", image = false } = {}) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      const url = new URL(value, location.origin);
      if (!["https:", "http:"].includes(url.protocol)) return "";
      if (image) return url.href;
      if (!/(^|\.)dlsite\.com$/i.test(url.hostname)) return "";
      const linkedId = url.pathname.match(/\/product_id\/([RBV]J\d{6,})/i)?.[1]?.toUpperCase();
      const translation = String(url.searchParams.get("translation") || "").toUpperCase();
      if (translation && translation !== productId) return "";
      if (linkedId === productId || (linkedId === parentId && translation === productId)) return url.href;
    } catch { /* Invalid or non-product URLs are not used. */ }
    return "";
  }

  function selectedPlannerProductDisplay(product, nativeItems = []) {
    const id = String(product.id || "").toUpperCase();
    const info = product.translationInfo || product.raw?.translation_info || {};
    const parentId = info.is_child ? String(info.parent_workno || id).toUpperCase() : id;
    const native = nativeItems.find((item) => extractRjCodeFromCartItem(item) === id);
    const titleNode = native?.querySelector?.(".work_name a, .n_work_name a, a[data-product-name]");
    const cleanTitle = (value) => {
      const text = dealPlainText(value);
      return text && text.toUpperCase() !== id ? text : "";
    };
    const title = cleanTitle(titleNode?.textContent) || cleanTitle(product.title) ||
      cleanTitle(product.raw?.product_name || product.raw?.work_name) || "作品名称暂未取得";
    const urlOptions = { productId: id, parentId };
    const href = selectedPlannerSafeUrl(titleNode?.href || titleNode?.getAttribute?.("href"), urlOptions) ||
      selectedPlannerSafeUrl(product.raw?.product_url || product.raw?.work_url, urlOptions) ||
      languageDetailUrl(parentId, parentId !== id ? id : "", product.siteId || "");
    const cover = native?.querySelector?.(".work_thumb img, .n_work_thumb img, .work_img img, .work_image img");
    const rawImage = product.raw?.work_image;
    const image = [cover?.getAttribute?.("data-src"), cover?.getAttribute?.("data-original"),
      cover?.currentSrc, cover?.getAttribute?.("src")]
      .map((value) => selectedPlannerSafeUrl(value, { image: true })).find(Boolean) ||
      selectedPlannerSafeUrl(typeof rawImage === "string" ? rawImage : rawImage?.main, { image: true });
    const nativeLanguage = dealPlainText(native?.querySelector?.(".work_language, .language_name, [data-language-label]")?.textContent);
    const explicitLanguage = String(info.lang || "");
    const language = nativeLanguage || (explicitLanguage ? languageDisplayName(explicitLanguage) : "");
    const nativeMaker = dealPlainText(native?.querySelector?.(".work_maker, .maker_name")?.textContent);
    const translator = info.is_child ? dealPlainText(product.makerName || nativeMaker) : "";
    return { id, parentId, title, href, image, language, translator };
  }

  async function prepareSelectedPlannerProducts(products) {
    const nativeItems = typeof getCartItems === "function" ? getCartItems() : [];
    return Promise.all(products.map(async (product) => {
      const plannerDisplay = selectedPlannerProductDisplay(product, nativeItems);
      let historyRecord = null;
      try {
        // 只读取已缓存的同语言历史，不为分单展示追加逐作品网络请求。
        historyRecord = await getPriceRecord(plannerDisplay.parentId);
        if (!isSameLanguageHistoryRecord(historyRecord, product)) historyRecord = null;
      } catch { /* Missing history never blocks a valid price quote. */ }
      return { ...product, title: plannerDisplay.title, plannerDisplay, historyRecord };
    }));
  }

  function appendSelectedPlannerProduct(parent, product, line, finalPrice, money) {
    const display = product.plannerDisplay || selectedPlannerProductDisplay(product);
    const row = document.createElement("li");
    row.className = "dltracker-selected-product";
    row.dataset.productId = display.id;
    const artwork = document.createElement("a");
    artwork.className = "dltracker-selected-artwork";
    artwork.href = display.href;
    artwork.target = "_blank";
    artwork.rel = "noopener noreferrer";
    artwork.setAttribute("aria-label", `查看 ${display.title}`);
    const placeholder = () => {
      const empty = document.createElement("span");
      empty.className = "dltracker-selected-cover-placeholder";
      empty.textContent = "暂无封面";
      artwork.replaceChildren(empty);
    };
    if (display.image) {
      const image = document.createElement("img");
      image.src = display.image;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", placeholder, { once: true });
      artwork.appendChild(image);
    } else placeholder();
    const content = document.createElement("div");
    content.className = "dltracker-selected-product-content";
    const title = document.createElement("a");
    title.className = "dltracker-selected-product-title";
    title.href = display.href;
    title.target = "_blank";
    title.rel = "noopener noreferrer";
    title.textContent = display.title;
    content.appendChild(title);
    const metadata = [display.language, display.translator ? `译者：${display.translator}` : ""].filter(Boolean);
    if (metadata.length) {
      const meta = document.createElement("p");
      meta.className = "dltracker-selected-product-meta";
      meta.textContent = metadata.join(" · ");
      content.appendChild(meta);
    }
    const price = document.createElement("p");
    price.className = "dltracker-selected-product-price";
    price.textContent = `${line.couponTarget ? "本单券后分摊" : line.dealApplied ? "本单活动价" : "本单价格"} ${money(finalPrice)}`;
    content.appendChild(price);
    const facts = document.createElement("p");
    facts.className = "dltracker-selected-product-facts";
    const pieces = [`平台 ${toYen(product.price)}`];
    const record = product.historyRecord;
    const lowest = record && isSameLanguageHistoryRecord(record, product) ? safeNumber(record.lowestPrice) : undefined;
    if (Number.isFinite(lowest) && hasEffectiveDiscount(record)) {
      const difference = Math.round(product.price - lowest);
      pieces.push(`史低 ${toYen(lowest)}`);
      pieces.push(difference === 0 ? "持平史低" : difference < 0
        ? `低于记录 ${toYen(-difference)}` : `高于史低 ${toYen(difference)}`);
    } else if (Number.isFinite(lowest)) pieces.push(`历史记录价 ${toYen(lowest)} · 无折扣记录`);
    else pieces.push("暂无同语言史低记录");
    if (line.dealApplied) pieces.push("参加本单平台活动");
    facts.textContent = pieces.join(" · ");
    content.appendChild(facts);
    const details = document.createElement("details");
    details.className = "dltracker-selected-product-details";
    const summary = document.createElement("summary");
    summary.textContent = "商品详情";
    const sku = document.createElement("p");
    sku.textContent = `实际商品：${display.id}${display.parentId !== display.id ? ` · 同语言母作品：${display.parentId}` : ""}`;
    details.append(summary, sku);
    content.appendChild(details);
    row.append(artwork, content);
    parent.appendChild(row);
  }

  function selectedPlanCouponStamp() {
    const cache = loadDealCache().coupons || {};
    return `${currentAccountKey()}:${cache.loaded}:${cache.fetchedAt}:${quickHash(JSON.stringify(cache.raw || []))}`;
  }

  function invalidateSelectedPlan(root, message = "选择或购物车已变化，请重新计算。") {
    if (!root) return;
    root.dataset.planRevision = String(Number(root.dataset.planRevision || 0) + 1);
    delete root.dataset.planCouponStamp;
    delete root.selectedPlanContext;
    const result = root.querySelector(".dltracker-planner-result");
    if (result?.childNodes.length) {
      result.replaceChildren();
      const notice = document.createElement("p");
      notice.className = "dltracker-planner-muted";
      notice.textContent = message;
      result.appendChild(notice);
    }
  }

  function refreshSelectedPlanner(root = document.querySelector(".dltracker-deal-planner")) {
    if (!root) return;
    if (root.dataset.planCouponStamp && root.dataset.planCouponStamp !== selectedPlanCouponStamp()) {
      invalidateSelectedPlan(root, "账号或官方优惠券已更新，请重新计算。");
    }
    const selected = new Set(loadSelectedPlanIds());
    for (const input of document.querySelectorAll(".dltracker-plan-selection input")) {
      input.checked = selected.has(input.dataset.productId);
    }
    const launcher = root.querySelector(".dltracker-planner-launcher");
    if (launcher) launcher.textContent = `分单建议 · 已选 ${selected.size} 件`;
    const summary = root.querySelector(".dltracker-selected-summary");
    if (summary) summary.textContent = selected.size
      ? `已选 ${selected.size} 件 · 只计算选中作品，不额外加购`
      : "请在购物车或“稍后再买”中勾选想买的作品。";
    const calculate = root.querySelector(".dltracker-selected-calculate");
    if (calculate) calculate.disabled = !selected.size || root.dataset.calculating === "true";
    const cache = loadDealCache().coupons;
    const stamp = root.querySelector(".dltracker-selected-coupon-status");
    if (stamp) stamp.textContent = cache.loaded
      ? `官方优惠券：${(cache.raw || []).length} 张 · 更新于 ${new Date(cache.fetchedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}（中国时间）`
      : "尚未读取官方优惠券；计算时会读取当前账号的优惠券。";
  }

  function injectSelectedPlannerChoices() {
    if (!isCartPage(location.href)) return;
    const root = document.querySelector(".dltracker-deal-planner");
    for (const item of getCartItems()) {
      if (!isRenderableCartItem(item)) continue;
      const id = extractRjCodeFromCartItem(item);
      if (!id) continue;
      let label = item.querySelector(".dltracker-plan-selection");
      if (label?.dataset.productId === id) continue;
      label?.remove();
      label = document.createElement("label");
      label.className = "dltracker-plan-selection";
      label.dataset.productId = id;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.productId = id;
      input.checked = loadSelectedPlanIds().includes(id);
      const text = document.createElement("span");
      text.textContent = "加入分单计算";
      label.append(input, text);
      label.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("change", () => {
        const selected = new Set(loadSelectedPlanIds());
        if (input.checked) selected.add(id); else selected.delete(id);
        saveSelectedPlanIds([...selected]);
        invalidateSelectedPlan(root);
        refreshSelectedPlanner(root);
      });
      item.appendChild(label);
    }
    const snapshot = cartSnapshotFromRoot(document);
    const fingerprint = selectedPlanFingerprint([...(snapshot.active || []), ...(snapshot.later || [])]);
    if (root && root.dataset.cartFingerprint && root.dataset.cartFingerprint !== fingerprint) {
      invalidateSelectedPlan(root, "购物车作品或价格已变化，请重新计算。");
    }
    if (root) root.dataset.cartFingerprint = fingerprint;
    refreshSelectedPlanner(root);
  }

  function renderSelectedPlanResults(container, calculation, products, context = null) {
    container.replaceChildren();
    const plans = calculation.orderPlans?.length ? calculation.orderPlans
      : [calculation.currentPlan || { total: calculation.singleQuote.total, orders: [calculation.singleQuote] }];
    const cnyRate = currencyRateFromProducts(products);
    const money = (value) => cartLocalizedMoney(value, cnyRate);
    const limitations = calculation.limitations || [];
    const byId = new Map(products.map((product) => [String(product.id).toUpperCase(), product]));
    const intro = document.createElement("p");
    intro.className = "dltracker-planner-result-summary";
    intro.textContent = `${calculation.exact && !limitations.length ? "所选作品最低总价" : "按已确认规则找到的方案"} ${money(calculation.currentBestTotal)} · ${products.length} 件`;
    container.appendChild(intro);
    if (calculation.singleQuote) {
      const comparison = document.createElement("p");
      comparison.className = "dltracker-planner-muted";
      comparison.textContent = `单笔合法方案 ${money(calculation.singleQuote.total)}；推荐方案少付 ${money(Math.max(0, calculation.singleQuote.total - calculation.currentBestTotal))}。`;
      container.appendChild(comparison);
    }
    const recommendedOrders = plans[0]?.orders || [];
    const couponSavings = recommendedOrders.reduce((sum, order) => sum + Math.max(0, order.discount || 0), 0);
    const advice = document.createElement("p");
    advice.className = "dltracker-selected-purchase-advice";
    advice.textContent = `用券共省 ${toYen(couponSavings)}；下列券后金额为本单分摊，不能视作独立单买价。`;
    container.appendChild(advice);
    const seen = new Set();
    plans.forEach((plan, planIndex) => {
      const signature = JSON.stringify(plan.orders.map((order) => [order.couponId, order.lines.map((line) => line.id).sort()]).sort());
      if (seen.has(signature)) return;
      seen.add(signature);
      const group = document.createElement("details");
      group.className = "dltracker-selected-plan";
      group.open = planIndex === 0;
      const heading = document.createElement("summary");
      const extra = plan.total - calculation.currentBestTotal;
      heading.textContent = `${planIndex === 0 ? "推荐方案" : "少分单备选"} · ${plan.orders.length} 单 · ${money(plan.total)}${extra > 0 ? `（多付 ${money(extra)}）` : ""}`;
      group.appendChild(heading);
      const finalPrices = recommendationFinalPriceMap({ currentPlan: plan });
      plan.orders.forEach((order, index) => {
        const card = document.createElement("section");
        card.className = "dltracker-planner-order";
        const title = document.createElement("strong");
        title.textContent = `第 ${index + 1} 单 · ${order.couponName || "不使用优惠券"}`;
        card.appendChild(title);
        const list = document.createElement("ul");
        list.className = "dltracker-selected-product-list";
        for (const line of order.lines) {
          const product = byId.get(String(line.id).toUpperCase()) || { id: line.id, title: line.title, price: line.price };
          appendSelectedPlannerProduct(list, product, line,
            finalPrices.get(String(line.id).toUpperCase()) ?? line.price, money);
        }
        card.appendChild(list);
        const coupon = calculation.plannerCoupons?.find((entry) => entry.id === order.couponId);
        if (coupon) {
          const conditions = [];
          if (coupon.minSpend > 0) conditions.push(`满 ${toYen(coupon.minSpend)}`);
          if (coupon.minEligibleCount > 1) conditions.push(`${coupon.minEligibleCount} 件起用`);
          const valid = document.createElement("p");
          valid.className = "dltracker-planner-muted";
          valid.textContent = `本单全部作品适用${conditions.length ? `，${conditions.join("、")}已满足` : "，无金额/件数门槛"}。`;
          card.appendChild(valid);
        }
        const total = document.createElement("p");
        total.className = "dltracker-planner-order-total";
        total.textContent = `活动后小计 ${money(order.subtotal)} − 券优惠 ${money(order.discount)} = 应付 ${money(order.total)}`;
        card.appendChild(total);
        group.appendChild(card);
      });
      container.appendChild(group);
    });
    if (limitations.length) {
      const note = document.createElement("p");
      note.className = "dltracker-planner-warning";
      note.textContent = limitations.join("；");
      container.appendChild(note);
    }
    const note = document.createElement("p");
    note.className = "dltracker-planner-muted";
    note.textContent = "按上述分组在官网分别结算；未选作品需暂时留在稍后再买。建议不会移动作品、套券或下单，最终金额以官网结算为准。";
    container.appendChild(note);
    if (context?.later?.length) appendSelectedPlannerExtras(container, context);
  }

  function selectedPlannerContextIsCurrent(context) {
    if (Number.isFinite(context.createdAt) && Date.now() - context.createdAt > 60000) return false;
    const root = context.root;
    if (root.selectedPlanContext !== context || context.accountKey !== currentAccountKey() ||
      context.couponStamp !== selectedPlanCouponStamp() ||
      context.revision !== (root.dataset.planRevision || "0")) return false;
    try {
      const current = selectedPlannerProducts(cartSnapshotFromRoot(document), context.ids);
      return JSON.stringify(context.ids) === JSON.stringify(loadSelectedPlanIds()) &&
        context.fingerprint === selectedPlanFingerprint(current);
    } catch { return false; }
  }

  function appendSelectedPlannerExtras(container, context) {
    const section = document.createElement("section");
    section.className = "dltracker-selected-extras";
    const heading = document.createElement("h3");
    heading.textContent = "可选凑单建议";
    const note = document.createElement("p");
    note.className = "dltracker-planner-muted";
    note.textContent = "额外作品不在上方已选方案中。可以比较加选后整单多付或少付多少，再决定是否加入本次选择。";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dltracker-planner-secondary";
    button.textContent = "比较稍后再买中的凑单方案";
    const results = document.createElement("div");
    results.className = "dltracker-selected-extra-results";
    button.addEventListener("click", () => void calculateSelectedPlannerExtras(context, results, button));
    section.append(heading, note, button, results);
    container.appendChild(section);
  }

  async function calculateSelectedPlannerExtras(context, container, button) {
    if (!selectedPlannerContextIsCurrent(context)) {
      container.textContent = "方案已超过一分钟，或选品、价格、优惠券已变化，请重新计算已选作品方案。";
      return;
    }
    button.disabled = true;
    container.textContent = "正在比较凑单前后的完整付款金额…";
    try {
      // 有限候选搜索，避免大量稍后再买作品触发长时间组合计算；范围在结果中明示。
      const seeds = context.later.slice(0, 40);
      const metadata = await ensureProductMetadataBatches(seeds.map((product) => product.id), { maxAgeMs: 60000 });
      const usable = seeds.map((item) => {
        const product = metadata.get(item.id);
        return product && product.onSale && product.priceKnown !== false && Number.isFinite(product.price)
          ? { ...item, ...product, id: item.id } : null;
      }).filter(Boolean);
      const candidates = await prepareSelectedPlannerProducts(usable);
      const alternativesBySelection = new Map();
      for (const target of context.products) {
        if (!selectedPlannerContextIsCurrent(context)) throw new Error("选品或优惠券已变化，请重新计算。");
        const groups = await buildBundleRecommendations(context.products, candidates,
          context.coupons, context.calculation.rules, target);
        for (const group of groups) {
          for (const alternative of group.alternatives || []) {
            const key = alternative.added.map((item) => item.id).sort().join(",");
            const existing = alternativesBySelection.get(key);
            if (!existing || alternative.total < existing.total) alternativesBySelection.set(key, alternative);
          }
        }
      }
      if (!selectedPlannerContextIsCurrent(context)) throw new Error("选品或优惠券已变化，请重新计算。");
      const alternatives = [...alternativesBySelection.values()].sort((a, b) =>
        a.netAdditionalSpend - b.netAdditionalSpend || a.added.length - b.added.length).slice(0, 3);
      container.replaceChildren();
      const scope = document.createElement("p");
      scope.className = "dltracker-planner-muted";
      scope.textContent = `已比较稍后再买中前 ${seeds.length} 件，${seeds.length - usable.length} 件资料不全或停售未参与；每种优惠最多预筛 30 个组合。仅展示当前候选中较省的方案，尚未加选任何作品。`;
      container.appendChild(scope);
      if (!alternatives.length) {
        const empty = document.createElement("p");
        empty.textContent = "当前候选中没有找到已确认可行的凑单方案，可直接采用上方已选作品方案。";
        container.appendChild(empty);
      }
      const cnyRate = currencyRateFromProducts(context.products);
      const money = (value) => cartLocalizedMoney(value, cnyRate);
      for (const alternative of alternatives) {
        const card = document.createElement("section");
        card.className = "dltracker-selected-extra-plan";
        const heading = document.createElement("h4");
        const difference = alternative.netAdditionalSpend;
        heading.textContent = `加选 ${alternative.added.length} 件 · ${difference < 0
          ? `整单少付 ${money(-difference)}` : difference > 0 ? `整单多付 ${money(difference)}` : "整单付款不变"}`;
        const comparison = document.createElement("p");
        comparison.className = "dltracker-selected-purchase-advice";
        comparison.textContent = `不加选 ${money(alternative.baselineTotal)} → 包含额外作品 ${money(alternative.total)}`;
        const list = document.createElement("ul");
        list.className = "dltracker-selected-product-list";
        const finalPrices = recommendationFinalPriceMap(alternative.calculation);
        const orders = alternative.calculation.currentPlan?.orders || [alternative.calculation.singleQuote];
        const lines = new Map(orders.flatMap((order) => order.lines.map((line) => [line.id, line])));
        for (const product of alternative.added) {
          const line = lines.get(product.id) || { price: product.price };
          appendSelectedPlannerProduct(list, product, line, finalPrices.get(product.id) ?? line.price, money);
        }
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "查看加选后的完整分单";
        const full = document.createElement("div");
        renderSelectedPlanResults(full, alternative.calculation, [...context.products, ...alternative.added]);
        details.append(summary, full);
        const select = document.createElement("button");
        select.type = "button";
        select.className = "dltracker-planner-secondary";
        select.textContent = `将这 ${alternative.added.length} 件加入本次选择`;
        select.addEventListener("click", () => {
          if (!selectedPlannerContextIsCurrent(context)) {
            container.textContent = "方案已过时，请重新计算。";
            return;
          }
          saveSelectedPlanIds([...context.ids, ...alternative.added.map((product) => product.id)]);
          invalidateSelectedPlan(context.root, "已加入本次选择；购物车未移动作品，请重新计算。" );
          refreshSelectedPlanner(context.root);
        });
        card.append(heading, comparison, list, details, select);
        container.appendChild(card);
      }
    } catch (error) {
      container.textContent = `凑单比较未完成：${error instanceof Error ? error.message : String(error)}。上方已选方案未加入额外作品。`;
    } finally {
      button.disabled = false;
    }
  }

  async function calculateSelectedCartPlan(root) {
    if (root.dataset.calculating === "true") return;
    const ids = loadSelectedPlanIds();
    if (!ids.length) return;
    root.dataset.calculating = "true";
    const accountKey = currentAccountKey();
    const revision = root.dataset.planRevision || "0";
    const resultBox = root.querySelector(".dltracker-planner-result");
    resultBox.textContent = "正在核对所选作品、官方优惠券与平台活动…";
    refreshSelectedPlanner(root);
    try {
      const snapshot = cartSnapshotFromRoot(document);
      const selected = selectedPlannerProducts(snapshot, ids);
      const startFingerprint = selectedPlanFingerprint(selected);
      const metadata = await ensureProductMetadataBatches(ids, { maxAgeMs: 60000 });
      const products = await prepareSelectedPlannerProducts(selected.map((item) => {
        const product = metadata.get(item.id);
        if (!product || product.priceKnown === false || !Number.isFinite(product.price) || product.price < 0) {
          throw new Error(`${item.id} 的官方价格或作品条件尚未读全，请稍后重试。`);
        }
        if (!product.onSale) throw new Error(`${item.id} 暂不可购买，请核对所选语言和译者商品。`);
        return { ...item, ...product, id: item.id, title: product.title || item.title };
      }));
      const couponCache = loadDealCache().coupons;
      const stale = accountKey === "account-unresolved" || !couponCache.loaded || Date.now() - Number(couponCache.fetchedAt || 0) > 60000;
      const rawCoupons = await ensureDealCoupons(stale);
      const couponStamp = selectedPlanCouponStamp();
      const coupons = groupDealCoupons(rawCoupons);
      const calculation = await calculateCartPlans(products, coupons);
      if (calculation.blocked) {
        throw new Error((calculation.limitations || []).join("；") || "所选作品信息不完整，暂不能计算。");
      }
      const freshSelected = selectedPlannerProducts(cartSnapshotFromRoot(document), ids);
      if (revision !== (root.dataset.planRevision || "0") ||
        accountKey !== currentAccountKey() || couponStamp !== selectedPlanCouponStamp() ||
        JSON.stringify(ids) !== JSON.stringify(loadSelectedPlanIds()) ||
        startFingerprint !== selectedPlanFingerprint(freshSelected)) {
        throw new Error("计算期间选择或价格发生变化，请重新计算。");
      }
      const context = { root, products, calculation, coupons, ids, accountKey, revision, createdAt: Date.now(),
        couponStamp, fingerprint: startFingerprint,
        later: (snapshot.later || []).filter((product) => !ids.includes(product.id)) };
      root.selectedPlanContext = context;
      renderSelectedPlanResults(resultBox, calculation, products, context);
      root.dataset.planCouponStamp = couponStamp;
    } catch (error) {
      resultBox.replaceChildren();
      const message = document.createElement("p");
      message.className = "dltracker-planner-warning";
      message.textContent = error instanceof Error ? error.message : String(error);
      resultBox.appendChild(message);
    } finally {
      root.dataset.calculating = "false";
      refreshSelectedPlanner(root);
    }
  }
  // </selected-cart-planner>

  function renderDealPlanner(root) {
    const panel = root.querySelector(".dltracker-planner-panel");
    const body = root.querySelector(".dltracker-planner-body");
    const resultBox = root.querySelector(".dltracker-planner-result");
    if (!panel || !body || !resultBox) return;
    body.replaceChildren();
    const summary = document.createElement("p");
    summary.className = "dltracker-selected-summary";
    const stamp = document.createElement("p");
    stamp.className = "dltracker-planner-muted dltracker-selected-coupon-status";
    const actions = document.createElement("div");
    actions.className = "dltracker-selected-actions";
    const addAction = (title, action) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dltracker-planner-secondary";
      button.textContent = title;
      button.addEventListener("click", action);
      actions.appendChild(button);
      return button;
    };
    addAction("选择当前显示作品", () => {
      const ids = new Set(loadSelectedPlanIds());
      for (const item of getCartItems()) {
        if (!isRenderableCartItem(item) || item.hidden || item.closest("[hidden], .dltracker-buy-later-filtered-out, .dltracker-browse-filtered-out") || !item.getClientRects().length) continue;
        const id = extractRjCodeFromCartItem(item);
        if (id) ids.add(id);
      }
      saveSelectedPlanIds([...ids]);
      invalidateSelectedPlan(root);
      refreshSelectedPlanner(root);
    });
    addAction("清空选择", () => {
      saveSelectedPlanIds([]);
      invalidateSelectedPlan(root);
      refreshSelectedPlanner(root);
    });
    const refresh = addAction("刷新官方优惠券", async () => {
      refresh.disabled = true;
      try {
        await ensureDealCoupons(true);
        invalidateSelectedPlan(root, "官方优惠券已更新，请重新计算。");
      } catch (error) {
        invalidateSelectedPlan(root);
        resultBox.textContent = `优惠券刷新失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        refresh.disabled = false;
        refreshSelectedPlanner(root);
      }
    });
    const calculate = document.createElement("button");
    calculate.type = "button";
    calculate.className = "dltracker-planner-primary dltracker-selected-calculate";
    calculate.textContent = "计算所选作品怎么买更省";
    calculate.addEventListener("click", () => void calculateSelectedCartPlan(root));
    body.append(summary, stamp, actions, calculate);
    refreshSelectedPlanner(root);
  }

  function injectDealPlanner() {
    if (!isCartPage(location.href)) return;
    if (document.querySelector(".dltracker-deal-planner")) {
      injectSelectedPlannerChoices();
      return;
    }
    const root = document.createElement("div");
    root.className = "dltracker-deal-planner";
    const launcher = document.createElement("button");
    launcher.type = "button";
    launcher.className = "dltracker-planner-launcher";
    launcher.textContent = "分单建议 · 已选 0 件";
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "dltracker-selected-planner-panel");
    const panel = document.createElement("section");
    panel.className = "dltracker-planner-panel";
    panel.id = "dltracker-selected-planner-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "所选作品的分单购买建议");
    panel.hidden = true;
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "所选作品的分单购买建议";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "dltracker-planner-close";
    close.textContent = "×";
    close.addEventListener("click", () => {
      panel.hidden = true;
      launcher.setAttribute("aria-expanded", "false");
      launcher.focus();
    });
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.click();
      }
    });
    header.appendChild(title);
    header.appendChild(close);
    const body = document.createElement("div");
    body.className = "dltracker-planner-body";
    const result = document.createElement("div");
    result.className = "dltracker-planner-result";
    panel.appendChild(header);
    panel.appendChild(body);
    panel.appendChild(result);
    launcher.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      launcher.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) renderDealPlanner(root);
    });
    root.appendChild(launcher);
    root.appendChild(panel);
    document.body.appendChild(root);
    injectSelectedPlannerChoices();
  }

  function isBuyLaterSortEnabled() {
    try {
      const raw = localStorage.getItem(BUY_LATER_SORT_STORAGE_KEY);
      if (raw === null) return true;
      return raw !== "0" && raw !== "false";
    } catch {
      return true;
    }
  }

  function setBuyLaterSortEnabled(enabled) {
    try {
      localStorage.setItem(BUY_LATER_SORT_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      // noop
    }
  }

  function getBuyLaterSortMode() {
    try {
      const raw = localStorage.getItem(BUY_LATER_SORT_MODE_STORAGE_KEY);
      if ([
        BUY_LATER_SORT_MODE_DISCOUNT,
        BUY_LATER_SORT_MODE_PRICE,
        BUY_LATER_SORT_MODE_PLATFORM_EXPIRY,
      ].includes(raw)) return raw;
      // 旧版 reach（含券/凑单）与 lowest 模式统一改用官网当前折扣。
      return BUY_LATER_SORT_MODE_DISCOUNT;
    } catch {
      return BUY_LATER_SORT_MODE_DISCOUNT;
    }
  }

  function setBuyLaterSortMode(mode) {
    const normalized = [
      BUY_LATER_SORT_MODE_DISCOUNT,
      BUY_LATER_SORT_MODE_PRICE,
      BUY_LATER_SORT_MODE_PLATFORM_EXPIRY,
    ].includes(mode) ? mode : BUY_LATER_SORT_MODE_DISCOUNT;
    try {
      localStorage.setItem(BUY_LATER_SORT_MODE_STORAGE_KEY, normalized);
    } catch {
      // noop
    }
  }

  function ensureBuyLaterSubtitleHost() {
    const desktopSection = document.querySelector("section.buy_later");
    const desktopHost = desktopSection?.querySelector(".contents_sub_title");
    const desktopTitle = desktopHost?.querySelector("h2");
    if (desktopHost && desktopTitle) {
      return { host: desktopHost, title: desktopTitle, isMobile: false };
    }

    const mobileSection = document.querySelector("section.cart_hold");
    if (!mobileSection) return null;

    // 兼容旧版本：把曾经包裹 h2 的临时容器移除，恢复 h2 为 section 直子元素。
    const legacyHost = mobileSection.querySelector(
      ":scope > .dltracker-buy-later-mobile-subtitle",
    );
    if (legacyHost) {
      const legacyTitle =
        legacyHost.querySelector(":scope > h2.sub_lead_01") ||
        legacyHost.querySelector(":scope > h2");
      if (legacyTitle) {
        mobileSection.insertBefore(legacyTitle, legacyHost);
      }
      legacyHost.remove();
    }

    const mobileTitle =
      mobileSection.querySelector(":scope > h2.sub_lead_01") ||
      mobileSection.querySelector(":scope > h2");
    if (!mobileTitle) return null;

    mobileSection.classList.add("dltracker-buy-later-mobile-section");
    return { host: mobileSection, title: mobileTitle, isMobile: true };
  }

  function injectBuyLaterSortToggle() {
    if (!isCartPage(location.href)) return;
    injectCartCouponDetailsToggle();

    const header = ensureBuyLaterSubtitleHost();
    if (!header?.host || !header.title) return;
    const subtitle = header.host;
    if (!header.isMobile) {
      subtitle.classList.add("dltracker-buy-later-subtitle");
    }

    let controls = header.isMobile
      ? subtitle.querySelector(":scope > .dltracker-buy-later-controls")
      : subtitle.querySelector(".dltracker-buy-later-controls");
    if (!controls) {
      controls = document.createElement("div");
      controls.className = "dltracker-buy-later-controls";

      const toggle = document.createElement("label");
      toggle.className = "dltracker-buy-later-toggle";

      const input = document.createElement("input");
      input.type = "checkbox";

      const text = document.createElement("span");
      text.textContent = "启用排序";

      toggle.appendChild(input);
      toggle.appendChild(text);

      const modeWrap = document.createElement("label");
      modeWrap.className = "dltracker-buy-later-mode";

      const modeLabel = document.createElement("span");
      modeLabel.textContent = "排序方式";

      const modeSelect = document.createElement("select");
      modeSelect.className = "dltracker-buy-later-mode-select";
      modeSelect.innerHTML = `
        <option value="${BUY_LATER_SORT_MODE_DISCOUNT}">当前平台折扣</option>
        <option value="${BUY_LATER_SORT_MODE_PRICE}">当前价格由低到高</option>
        <option value="${BUY_LATER_SORT_MODE_PLATFORM_EXPIRY}">平台折扣失效时间</option>
      `;

      const updateState = () => {
        modeSelect.disabled = !input.checked;
        modeWrap.classList.toggle("is-disabled", modeSelect.disabled);
      };

      input.addEventListener("change", () => {
        const enabled = Boolean(input.checked);
        setBuyLaterSortEnabled(enabled);
        updateState();
        stampBuyLaterOriginalOrder();
        void sortBuyLaterItems();
      });

      modeSelect.addEventListener("change", () => {
        setBuyLaterSortMode(modeSelect.value);
        if (input.checked) {
          void sortBuyLaterItems();
        }
      });

      modeWrap.appendChild(modeLabel);
      modeWrap.appendChild(modeSelect);

      const filterWrap = document.createElement("div");
      filterWrap.className = "dltracker-buy-later-filter";
      const offerFilterButton = document.createElement("button");
      offerFilterButton.type = "button";
      offerFilterButton.className = "dltracker-offer-filter-button";
      offerFilterButton.textContent = "优惠券和平台活动";
      filterWrap.appendChild(offerFilterButton);

      controls.appendChild(toggle);
      controls.appendChild(createLowestFirstToggle(() => void sortBuyLaterItems()));
      controls.appendChild(createCouponDetailsToggle());
      controls.appendChild(modeWrap);
      controls.appendChild(filterWrap);
      if (header.isMobile) {
        header.title.insertAdjacentElement("afterend", controls);
      } else {
        subtitle.appendChild(controls);
      }
    } else if (
      header.isMobile &&
      (controls.parentElement !== subtitle ||
        controls.previousElementSibling !== header.title)
    ) {
      header.title.insertAdjacentElement("afterend", controls);
    }

    const input = controls.querySelector(
      '.dltracker-buy-later-toggle input[type="checkbox"]',
    );
    const modeSelect = controls.querySelector(
      ".dltracker-buy-later-mode-select",
    );
    const modeWrap = controls.querySelector(".dltracker-buy-later-mode");
    const lowestToggle = controls.querySelector(".dltracker-lowest-first-toggle input");
    if (lowestToggle) lowestToggle.checked = isLowestFirstEnabled();

    if (input) {
      input.checked = isBuyLaterSortEnabled();
    }
    if (modeSelect) {
      modeSelect.value = getBuyLaterSortMode();
      modeSelect.disabled = !(input?.checked ?? true);
    }
    if (modeWrap && modeSelect) {
      modeWrap.classList.toggle("is-disabled", modeSelect.disabled);
    }
    syncBrowseOfferFilterButtons(buyLaterBrowseCards(), false);
  }

  function getCartOwnerItem(item) {
    return item?.closest("li.cart_list_item, li.n_work_list_item") || item;
  }

  function getBuyLaterOwnerItems() {
    const rawItems = getCartItems().filter(
      (item) => isRenderableCartItem(item) && isBuyLaterCartItem(item),
    );
    if (!rawItems.length) return [];

    const ownerItems = [];
    const seenOwners = new Set();
    for (const item of rawItems) {
      const owner = getCartOwnerItem(item);
      if (!owner || seenOwners.has(owner)) continue;
      seenOwners.add(owner);
      ownerItems.push(owner);
    }

    return ownerItems;
  }

  function buyLaterBrowseCards(ownerItems = getBuyLaterOwnerItems()) {
    return ownerItems.map((node) => ({
      id: extractRjCodeFromCartItem(node),
      node,
    })).filter(({ id }) => Boolean(id));
  }

  function applyBuyLaterBundleFilter(ownerItems) {
    const cards = buyLaterBrowseCards(ownerItems);
    const laterNodes = new Set(cards.map(({ node }) => node));
    for (const node of document.querySelectorAll(
      ".dltracker-buy-later-filtered-out",
    )) {
      if (!laterNodes.has(node)) {
        node.classList.remove("dltracker-buy-later-filtered-out");
      }
    }
    const hasInsights = cards.some(({ id }) =>
      dealInsightById.has(String(id).toUpperCase()));
    if (!hasInsights) return;

    syncBrowseOfferFilterButtons(cards);
    const selected = getBrowseOfferFilters();
    for (const { id, node } of cards) {
      const insight = dealInsightById.get(String(id).toUpperCase());
      node.classList.toggle(
        "dltracker-buy-later-filtered-out",
        !browseCardMatchesOfferFilters(insight, selected),
      );
    }
  }

  function stampBuyLaterOriginalOrder() {
    const ownerItems = getBuyLaterOwnerItems();
    if (!ownerItems.length) return;

    const parentCounters = new Map();
    for (const owner of ownerItems) {
      const parent = owner.parentElement;
      if (!parent) continue;

      const current = parentCounters.get(parent) || 0;
      if (!owner.dataset.dltrackerBuyLaterOrder) {
        owner.dataset.dltrackerBuyLaterOrder = String(current);
      }
      parentCounters.set(parent, current + 1);
    }
  }

  function restoreBuyLaterOriginalOrder() {
    if (!isCartPage(location.href)) return;

    stampBuyLaterOriginalOrder();
    const ownerItems = getBuyLaterOwnerItems();
    if (!ownerItems.length) return;

    const grouped = new Map();
    for (const owner of ownerItems) {
      const parent = owner.parentElement;
      if (!parent) continue;

      const parsed = Number(owner.dataset.dltrackerBuyLaterOrder);
      const order = Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;

      if (!grouped.has(parent)) grouped.set(parent, []);
      grouped.get(parent).push({ node: owner, order });
    }

    for (const [parent, entries] of grouped.entries()) {
      entries.sort((a, b) => a.order - b.order);
      for (const entry of entries) {
        parent.appendChild(entry.node);
      }
    }
  }

  function cartProductArea(item) {
    const owner = getCartOwnerItem(item);
    const anchor = owner || item;
    if (!anchor) return "unknown";

    if (anchor.matches?.(BUY_LATER_AREA_SELECTOR) ||
      anchor.closest?.(BUY_LATER_AREA_SELECTOR)) {
      return "later";
    }
    if (anchor.matches?.(BUY_NOW_AREA_SELECTOR) ||
      anchor.closest?.(BUY_NOW_AREA_SELECTOR)) {
      return "active";
    }

    let sawActive = false;
    let cursor = anchor;
    for (let depth = 0; cursor && depth < 12; depth += 1) {
      const marker = [
        cursor.id,
        typeof cursor.className === "string" ? cursor.className : "",
        cursor.getAttribute?.("data-cart-area"),
        cursor.getAttribute?.("data-area"),
      ].filter(Boolean).join(" ");
      const resolved = cartAreaFromMarkerText(marker);
      if (resolved === "later") return "later";
      if (resolved === "active") sawActive = true;
      cursor = cursor.parentElement;
    }
    return sawActive ? "active" : "unknown";
  }

  function isBuyLaterCartItem(item) {
    return cartProductArea(item) === "later";
  }

  function isBuyNowCartItem(item) {
    return cartProductArea(item) === "active";
  }

  function getRecordCompareCurrentPrice(record) {
    return (
      safeNumber(record?.dlwatcherCurrentPrice) ??
      safeNumber(record?.currentPrice)
    );
  }

  function officialSortProduct(node, metadata = null) {
    // 排序只接受官网当前页面与官网作品接口的数据。DLwatcher 的旧现价、
    // 历史原价及优惠券/多件活动报价均不能作为当前平台折扣的依据。
    const domPrice = cartCurrentPriceFromNode(node);
    const apiPrice = metadata?.priceKnown === false ? undefined : safeNumber(metadata?.price);
    const price = Number.isFinite(domPrice) && domPrice >= 0 ? domPrice : apiPrice;
    const priceKnown = Number.isFinite(price) && price >= 0;
    const domRegular = cartRegularPriceFromNode(node);
    const regular = Number.isFinite(domRegular) ? domRegular : safeNumber(metadata?.officialPrice);
    return {
      ...metadata,
      price,
      priceKnown,
      officialPrice: Number.isFinite(regular) && regular >= price ? regular : undefined,
    };
  }

  function currentPlatformDiscountRate(product) {
    if (product?.priceKnown === false || !Number.isFinite(product?.price) || product.price < 0 ||
      !Number.isFinite(product?.officialPrice) || product.officialPrice < product.price) return -1;
    if (product.officialPrice === 0) return 0;
    return Math.max(0, Math.min(100, (1 - product.price / product.officialPrice) * 100));
  }

  function historySortRank(record, currentPrice, product = null) {
    if (!isSameLanguageHistoryRecord(record, product) ||
      !Number.isFinite(safeNumber(record?.lowestPrice)) || !hasEffectiveDiscount(record)) return 2;
    return isRecordNewLowest(record, currentPrice, product) ? 0 : 1;
  }

  function isRecordNewLowest(record, currentPrice, product = null) {
    if (!hasEffectiveDiscount(record)) return false;
    if (product?.priceKnown === false) return false;
    if (!isSameLanguageHistoryRecord(record, product)) return false;
    // 史低优先只比较当前已确认的平台日元价，不使用第三方旧现价或理论券后价。
    const compareCurrent = safeNumber(currentPrice);
    const lowestPrice = safeNumber(record?.lowestPrice);
    if (typeof compareCurrent !== "number" || typeof lowestPrice !== "number") {
      return false;
    }
    return (
      compareCurrent <= lowestPrice + 0.01
    );
  }

  async function sortBuyLaterItems() {
    if (!isCartPage(location.href)) return;
    const revision = sortBuyLaterItems.revision = (sortBuyLaterItems.revision || 0) + 1;

    stampBuyLaterOriginalOrder();
    const ownerItems = getBuyLaterOwnerItems();
    if (!ownerItems.length) return;
    applyBuyLaterBundleFilter(ownerItems);
    const lowestFirst = isLowestFirstEnabled();
    if (!isBuyLaterSortEnabled() && !lowestFirst) {
      restoreBuyLaterOriginalOrder();
      return;
    }
    const sortMode = isBuyLaterSortEnabled() ? getBuyLaterSortMode() : BROWSE_SORT_MODE_NATIVE;

    const priceRecords = new Map();
    try {
      for (const record of await listPriceRecords()) {
        if (record?.rjCode) {
          priceRecords.set(String(record.rjCode).toUpperCase(), record);
        }
      }
    } catch (error) {
      console.warn(`[${APP_NAME}] price records bulk read failed:`, error);
    }

    if (accountReadStopRequested || revision !== sortBuyLaterItems.revision) return;
    const grouped = new Map();
    for (const owner of ownerItems) {
      const parent = owner.parentElement;
      if (!parent) continue;

      const rjCode = extractRjCodeFromCartItem(owner);
      const record = rjCode
        ? priceRecords.get(String(rjCode).toUpperCase()) || null
        : null;
      const insight = rjCode
        ? dealInsightById.get(String(rjCode).toUpperCase())
        : null;
      const product = officialSortProduct(owner, insight?.product);
      const isNewLowest = isRecordNewLowest(record, product.price, product);
      const platformDiscountExpiry = platformDiscountExpiryMillis(product);
      const originalOrder = Number(owner.dataset.dltrackerBuyLaterOrder);

      if (!grouped.has(parent)) grouped.set(parent, []);
      grouped.get(parent).push({
        node: owner,
        isNewLowest,
        historyRank: historySortRank(record, product.price, product),
        platformDiscountRate: currentPlatformDiscountRate(product),
        currentPrice: product.priceKnown ? product.price : Number.POSITIVE_INFINITY,
        platformDiscountExpiry,
        order: Number.isFinite(originalOrder)
          ? originalOrder
          : grouped.get(parent).length,
      });
    }

    for (const [parent, entries] of grouped.entries()) {
      entries.sort((a, b) => compareDealSortEntries(a, b, sortMode, lowestFirst));

      const sortedNodes = entries.map((entry) => entry.node);
      const memberNodes = new Set(sortedNodes);
      const currentNodes = [...parent.children].filter((node) => memberNodes.has(node));
      if (sortedNodes.some((node, index) => currentNodes[index] !== node)) {
        sortedNodes.forEach((node) => parent.appendChild(node));
      }
    }
  }

  function parseCurrentPrice() {
    const candidates = [
      document.querySelector(".c-purchaseBox__priceInfo .app-price"),
      document.querySelector(".c-purchaseBox__priceInfo .c-purchaseBox__value"),
      findProductPriceHost(),
      document.querySelector(".work_price_wrap"),
      document.querySelector('[class*="work_price"]'),
    ].filter(Boolean);

    for (const target of candidates) {
      const cleaned = nativePriceText(target, { priceKind: "current" });
      // 仅采集日元价格；RMB 等本地化货币不写入 currentPrice，避免与日元史低混比
      if (/rmb|usd|eur/i.test(cleaned)) continue;
      const price = lastYenPriceFromText(cleaned);
      if (Number.isFinite(price)) return price;
    }

    return undefined;
  }

  function parseTitle() {
    const h1 =
      document.querySelector("h1")?.textContent?.trim() ||
      document.querySelector(".work_name")?.textContent?.trim() ||
      document.querySelector('[class*="title"]')?.textContent?.trim();
    return h1 || document.title;
  }

  function isValidRjCode(code) {
    return typeof code === "string" && /^[RB]J\d{6,}$/i.test(code);
  }

  function isValidProductCode(code) {
    return typeof code === "string" && /^[RBV]J\d{6,}$/i.test(code);
  }

  function isCacheFresh(record) {
    if (!record?.lastChecked) return false;
    const checkedAt = new Date(record.lastChecked).getTime();
    return Number.isFinite(checkedAt) && Date.now() - checkedAt < CACHE_TTL_MS;
  }

  function hasUsableLowestPrice(record) {
    return typeof record?.lowestPrice === "number";
  }

  async function getReusablePriceRecord(rjCode) {
    if (!isValidRjCode(rjCode)) return null;
    const record = await getPriceRecord(String(rjCode).toUpperCase());
    if (!record) return null;
    const reusable = record.isFavorite || isCacheFresh(record);
    if (!reusable || !hasUsableLowestPrice(record)) return null;
    return record;
  }

  function openDb() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_PRICES)) {
          db.createObjectStore(STORE_PRICES, { keyPath: "rjCode" });
        }
        if (!db.objectStoreNames.contains(STORE_FAVORITES)) {
          db.createObjectStore(STORE_FAVORITES, { keyPath: "rjCode" });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error("IndexedDB open failed"));
    });

    return dbPromise;
  }

  async function storeGet(storeName, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error(`IDB get failed: ${storeName}`));
    });
  }

  async function storePut(storeName, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error(`IDB put failed: ${storeName}`));
    });
  }

  async function storeDelete(storeName, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error(`IDB delete failed: ${storeName}`));
    });
  }

  async function storeGetAll(storeName) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () =>
        resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () =>
        reject(request.error || new Error(`IDB getAll failed: ${storeName}`));
    });
  }

  async function storeGetAllKeys(storeName) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAllKeys();
      request.onsuccess = () => {
        const keys = Array.isArray(request.result) ? request.result : [];
        resolve(keys.map((x) => String(x)));
      };
      request.onerror = () =>
        reject(
          request.error || new Error(`IDB getAllKeys failed: ${storeName}`),
        );
    });
  }

  async function getPriceRecord(rjCode) {
    return storeGet(STORE_PRICES, rjCode);
  }

  async function listPriceRecords() {
    return storeGetAll(STORE_PRICES);
  }

  async function listFavoriteCodes() {
    return storeGetAllKeys(STORE_FAVORITES);
  }

  function priceRecordSourceCode(record) {
    return String(record?.sourceRjCode || record?.rjCode || "").toUpperCase();
  }

  async function upsertPriceRecord(input) {
    const existing = await getPriceRecord(input.rjCode);
    const now = nowIso();

    let merged;
    if (existing) {
      const sameSource = priceRecordSourceCode(existing) ===
        priceRecordSourceCode({ ...existing, ...input });
      const previous = sameSource ? existing : null;
      const safeLowest =
        Number.isFinite(input.lowestPrice)
          ? input.lowestPrice
          : previous?.lowestPrice;
      const keepPreviousLowest = Number.isFinite(previous?.lowestPrice) &&
        (!Number.isFinite(input.lowestPrice) || previous.lowestPrice < input.lowestPrice);
      merged = {
        ...existing,
        // 切换历史来源时不能把旧来源的任何价格或打折记录留给新来源。
        ...(!sameSource ? {
          dlwatcherCurrentPrice: undefined,
          regularPrice: undefined,
          discountRate: undefined,
          saleHistory: undefined,
          dlwatcherUrl: undefined,
        } : {}),
        ...input,
        lowestPrice: keepPreviousLowest ? previous.lowestPrice : safeLowest,
        ...(keepPreviousLowest ? {
          regularPrice: previous.regularPrice,
          discountRate: previous.discountRate,
        } : {}),
        updatedAt: now,
      };
    } else {
      merged = {
        ...input,
        createdAt: input.createdAt || now,
        updatedAt: input.updatedAt || now,
      };
    }

    await storePut(STORE_PRICES, merged);
  }

  async function markFavorites(rjCodes) {
    const now = nowIso();
    for (const rjCode of rjCodes) {
      await storePut(STORE_FAVORITES, { rjCode, addedAt: now });
      const existing = await getPriceRecord(rjCode);
      if (existing) {
        await upsertPriceRecord({
          ...existing,
          isFavorite: true,
          favoriteAddedAt: existing.favoriteAddedAt || now,
          updatedAt: now,
        });
      }
    }
  }

  async function clearFavoriteFlagForMissing(nextFavoriteSet) {
    const all = await listPriceRecords();
    const now = nowIso();
    for (const record of all) {
      if (record.isFavorite && !nextFavoriteSet.has(record.rjCode)) {
        await upsertPriceRecord({
          ...record,
          isFavorite: false,
          updatedAt: now,
        });
      }
    }

    const favoriteKeys = await listFavoriteCodes();
    for (const code of favoriteKeys) {
      if (!nextFavoriteSet.has(code)) {
        await storeDelete(STORE_FAVORITES, code);
      }
    }
  }

  async function deletePriceRecord(rjCode) {
    await storeDelete(STORE_PRICES, rjCode);
  }

  async function listNonFavoriteRecords() {
    const all = await listPriceRecords();
    return all.filter((record) => !record.isFavorite);
  }

  function buildApiUrl(rjCode) {
    return `${DLWATCHER_BASE}/${rjCode}.json`;
  }

  function buildDlwatcherPageUrl(rjCode) {
    return `${DLWATCHER_BASE}/${rjCode}/`;
  }

  function extractDlwatcherCurrentPrice(json) {
    const candidates = [
      json?.currentPrice?.priceInfo?.price,
      json?.currentPrice?.priceInfo?.currentPrice,
      json?.currentPrice?.priceInfo?.value,
      json?.currentPrice?.price,
      json?.currentPrice?.amount,
      json?.currentPrice?.value,
      json?.currentPrice,
      json?.priceInfo?.price,
      json?.priceInfo?.currentPrice,
      json?.price?.current,
      json?.price?.price,
      json?.price?.amount,
      json?.price,
    ];

    for (const item of candidates) {
      const parsed = parseNumberish(item);
      if (typeof parsed === "number") return parsed;
    }
    return undefined;
  }

  function hasDlwatcherCreatorData(record) {
    return Array.isArray(record?.voiceActors);
  }

  function isRetryableFetchError(error) {
    const message = String(error?.message || error || "");
    if (["GM_API_UNAVAILABLE", "INVALID_RESPONSE", "INVALID_PRICE_RESPONSE", "REQUEST_ABORTED"].includes(error?.code) ||
        /HTTP\s+(?:403|429)\b/i.test(message)) return false;
    return ["REQUEST_TIMEOUT", "REQUEST_FAILED"].includes(error?.code) ||
      /timeout|timed out|network|request failed|HTTP 5\d{2}/i.test(message);
  }

  function gmRequestJson(url, timeoutMs) {
    return new Promise((resolve, reject) => {
      const request = typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest
        : typeof GM !== "undefined" && typeof GM?.xmlHttpRequest === "function"
          ? GM.xmlHttpRequest.bind(GM) : null;
      const makeError = (message, code, status) => Object.assign(new Error(message), { code, status });
      if (!request) {
        reject(makeError("请求接口不可用。若使用 Safari Userscripts，请重新保存脚本并打开扩展面板，待加载完成后刷新页面。", "GM_API_UNAVAILABLE"));
        return;
      }
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        reject(error?.message ? error : makeError(String(error || "网络请求失败"), "REQUEST_FAILED"));
      };
      const onload = (response) => {
        if (settled) return;
        const status = Number(response?.status);
        if (!Number.isFinite(status)) {
          fail(makeError("服务返回了无法识别的响应", "INVALID_RESPONSE"));
          return;
        }
        if (status < 200 || status >= 300) {
          fail(makeError(`HTTP ${status}`, status === 0 ? "REQUEST_FAILED" : "HTTP_ERROR", status));
          return;
        }
        try {
          const body = typeof response.responseText === "string" && response.responseText.trim()
            ? response.responseText : response.response;
          const json = typeof body === "string" ? JSON.parse(body) : body;
          if (!json || (Object.prototype.toString.call(json) !== "[object Object]" && !Array.isArray(json))) {
            throw new Error("Invalid JSON response");
          }
          settled = true;
          resolve(json);
        } catch {
          fail(makeError("服务返回格式异常，请稍后重试", "INVALID_RESPONSE"));
        }
      };
      const options = {
        method: "GET",
        url,
        anonymous: true,
        timeout: timeoutMs,
        responseType: "text",
        headers: {
          Accept: "application/json",
        },
        onload,
        ontimeout: () => fail(makeError("请求超时，请稍后刷新重试", "REQUEST_TIMEOUT")),
        onerror: () => fail(makeError("网络请求失败，请稍后刷新重试", "REQUEST_FAILED")),
        onabort: () => fail(makeError("请求已取消", "REQUEST_ABORTED")),
      };
      try {
        const pending = request(options);
        // Userscripts 的现代 API 同时有回调与 Promise；始终接住拒绝，且只结算一次。
        if (pending && typeof pending.then === "function") {
          void Promise.resolve(pending).then(onload, fail).catch(fail);
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  async function fetchPriceFromDlwatcher(rjCode) {
    let attempt = 0;
    while (attempt <= RETRYABLE_FETCH_ATTEMPTS) {
      try {
        const json = await gmRequestJson(
          buildApiUrl(rjCode),
          REQUEST_TIMEOUT_MS,
        );
        const lowestPrice = safeNumber(json?.lowestPrice?.priceInfo?.price);
        if (!Number.isFinite(lowestPrice) || lowestPrice < 0 ||
            (json?.productId && String(json.productId).toUpperCase() !== String(rjCode).toUpperCase())) {
          throw Object.assign(new Error("史低服务未返回这个作品的有效价格记录，请稍后重试"), { code: "INVALID_PRICE_RESPONSE" });
        }
        return {
          rjCode,
          historyStatus: "ok",
          title:
            typeof json?.productName === "string"
              ? json.productName
              : undefined,
          dlwatcherCurrentPrice: extractDlwatcherCurrentPrice(json),
          lowestPrice,
          regularPrice: safeNumber(json?.lowestPrice?.priceInfo?.regularPrice),
          discountRate: safeNumber(json?.lowestPrice?.priceInfo?.discountRate),
          voiceActors: extractVoiceActorNames(json),
          saleHistory: extractSaleHistory(json, rjCode),
          dlwatcherUrl: buildDlwatcherPageUrl(rjCode),
        };
      } catch (error) {
        if (
          attempt < RETRYABLE_FETCH_ATTEMPTS &&
          isRetryableFetchError(error)
        ) {
          attempt += 1;
          await sleep(RETRY_BASE_DELAY_MS * attempt);
          continue;
        }

        const message = String(error?.message || error || "");
        const notFound = error?.status === 404 || /^HTTP 404$/.test(message);
        const historyError = error?.code === "GM_API_UNAVAILABLE" ? `史低${message}`
          : /HTTP\s+403\b/.test(message) ? "史低服务拒绝访问（HTTP 403），请稍后重试"
            : /HTTP\s+429\b/.test(message) ? "史低服务请求过于频繁（HTTP 429），请稍后重试"
              : /HTTP\s+5\d{2}\b/.test(message) ? "史低服务暂时不可用，请稍后重试"
                : error?.code === "INVALID_PRICE_RESPONSE" ? message
                  : ["INVALID_RESPONSE", "REQUEST_TIMEOUT", "REQUEST_FAILED", "REQUEST_ABORTED"].includes(error?.code) ? `史低${message}`
                  : /timeout|timed out/i.test(message) ? "史低请求超时，请稍后刷新重试"
                    : "史低请求失败，请检查扩展权限或网络后刷新重试";
        if (!notFound) console.warn(`[${APP_NAME}] fetch ${rjCode} failed:`, error);
        return {
          rjCode,
          lowestPrice: null,
          historyStatus: notFound ? "not-found" : "error",
          ...(notFound ? {} : { historyError }),
          dlwatcherUrl: buildDlwatcherPageUrl(rjCode),
        };
      }
    }

    return {
      rjCode,
      lowestPrice: null,
      historyStatus: "error",
      historyError: "史低请求失败，请稍后刷新重试",
      dlwatcherUrl: buildDlwatcherPageUrl(rjCode),
    };
  }

  async function batchFetchPrices(rjCodes) {
    const result = new Map();
    for (let i = 0; i < rjCodes.length; i += BATCH_SIZE) {
      const batch = rjCodes.slice(i, i + BATCH_SIZE);
      const prices = await Promise.all(
        batch.map((code) => fetchPriceFromDlwatcher(code)),
      );
      for (const item of prices) result.set(item.rjCode, item);
      if (i + BATCH_SIZE < rjCodes.length) {
        await sleep(BATCH_INTERVAL_MS);
      }
    }
    return result;
  }

  async function syncCurrentPrice(existing, currentPrice) {
    if (typeof currentPrice !== "number") return existing;
    if (currentPrice === existing.currentPrice) return existing;

    const next = { ...existing, currentPrice, updatedAt: nowIso() };
    await upsertPriceRecord(next);
    return next;
  }

  async function fetchRemoteAndPersist(
    rjCode,
    title,
    currentPrice,
    existing,
    forcePersist,
    fallbackRjCodes = [],
    resolveFallbackRjCode,
  ) {
    const queryCodes = [];
    const pushCode = (value) => {
      if (!isValidRjCode(value)) return;
      const code = String(value).toUpperCase();
      if (queryCodes.includes(code)) return;
      queryCodes.push(code);
    };
    pushCode(rjCode);
    for (const code of fallbackRjCodes) pushCode(code);

    let fetched = null;
    let resolvedRjCode = rjCode;
    let failure = null;
    const rememberFailure = (item) => {
      const historyStatus = item?.historyStatus === "not-found" ? "not-found" : "error";
      // 一个请求失败时，另一编号的404不能把整体结果改称“未收录”。
      if (!failure || (historyStatus === "error" && failure.historyStatus !== "error")) {
        failure = {
          historyStatus,
          historyError: item?.historyError || (historyStatus === "not-found"
            ? "DLwatcher 暂未收录该作品" : "史低读取失败，请稍后重试"),
        };
      }
    };
    const usablePrice = (item) => Number.isFinite(item?.lowestPrice) && item.lowestPrice >= 0 &&
      item.historyStatus !== "error" && item.historyStatus !== "not-found";

    for (const code of queryCodes) {
      const cached = await getReusablePriceRecord(code);
      if (usablePrice(cached) && priceRecordSourceCode(cached) === code && hasDlwatcherCreatorData(cached)) {
        fetched = {
          rjCode: code,
          title: cached.title,
          dlwatcherCurrentPrice: cached.dlwatcherCurrentPrice,
          lowestPrice: cached.lowestPrice,
          regularPrice: cached.regularPrice,
          discountRate: cached.discountRate,
          voiceActors: cached.voiceActors,
          saleHistory: cached.saleHistory,
          dlwatcherUrl: cached.dlwatcherUrl || buildDlwatcherPageUrl(code),
        };
        resolvedRjCode = code;
        break;
      }

      const item = await fetchPriceFromDlwatcher(code);
      if (!usablePrice(item)) {
        rememberFailure(item);
        continue;
      }
      fetched = item;
      resolvedRjCode = code;
      break;
    }

    if (!fetched && typeof resolveFallbackRjCode === "function") {
      let resolved;
      try {
        resolved = String(await resolveFallbackRjCode() || "").toUpperCase();
      } catch (error) {
        rememberFailure({ historyStatus: "error", historyError: error instanceof Error ? error.message : String(error) });
      }
      if (isValidRjCode(resolved) && !queryCodes.includes(resolved)) {
        pushCode(resolved);
        const cached = await getReusablePriceRecord(resolved);
        if (usablePrice(cached) && priceRecordSourceCode(cached) === resolved && hasDlwatcherCreatorData(cached)) {
          fetched = {
            rjCode: resolved,
            title: cached.title,
            dlwatcherCurrentPrice: cached.dlwatcherCurrentPrice,
            lowestPrice: cached.lowestPrice,
            regularPrice: cached.regularPrice,
            discountRate: cached.discountRate,
            voiceActors: cached.voiceActors,
            saleHistory: cached.saleHistory,
            dlwatcherUrl:
              cached.dlwatcherUrl || buildDlwatcherPageUrl(resolved),
          };
          resolvedRjCode = resolved;
        } else {
          const item = await fetchPriceFromDlwatcher(resolved);
          if (usablePrice(item)) {
            fetched = item;
            resolvedRjCode = resolved;
          } else rememberFailure(item);
        }
      }
    }

    if (!fetched) {
      // 只回退到本次确认可查询的同语言来源；旧跨语言记录不能借来充数。
      const existingSource = priceRecordSourceCode(existing);
      let sameLanguageSource = existing && queryCodes.includes(existingSource);
      if (existing && !sameLanguageSource) {
        // 普通列表未必传入父编号，但已经取得的官方译者关系仍可证明旧来源同语言。
        const knownProduct = dealInsightById.get(String(rjCode).toUpperCase())?.product;
        const raw = loadDealCache().metadata?.[String(rjCode).toUpperCase()]?.raw;
        const info = knownProduct?.translationInfo || knownProduct?.raw?.translation_info || raw?.translation_info;
        const translation = typeof info === "string" ? parseTranslationInfo(info) : info;
        sameLanguageSource = Boolean(translation?.is_child &&
          String(translation.parent_workno || "").toUpperCase() === existingSource);
      }
      const reusable = sameLanguageSource ? existing : null;
      const validOldPrice = Number.isFinite(reusable?.lowestPrice) && reusable.lowestPrice >= 0;
      return {
        ...(reusable || {}),
        rjCode,
        title: reusable?.title || title || rjCode,
        currentPrice: Number.isFinite(currentPrice) ? currentPrice : reusable?.currentPrice,
        lowestPrice: validOldPrice ? reusable.lowestPrice : null,
        dlwatcherUrl: reusable?.dlwatcherUrl || buildDlwatcherPageUrl(rjCode),
        ...(failure || { historyStatus: "error", historyError: "史低读取失败，请稍后重试" }),
        historyStale: validOldPrice,
      };
    }

    const favoriteSet = new Set(await listFavoriteCodes());
    const previous = priceRecordSourceCode(existing) === String(resolvedRjCode).toUpperCase()
      ? existing : null;
    const keepPreviousLowest = Number.isFinite(previous?.lowestPrice) &&
      previous.lowestPrice < fetched.lowestPrice;
    const record = {
      rjCode,
      title:
        existing?.title && existing.title !== rjCode
          ? existing.title
          : fetched.title || title || rjCode,
      currentPrice,
      dlwatcherCurrentPrice:
        fetched.dlwatcherCurrentPrice ?? previous?.dlwatcherCurrentPrice,
      lowestPrice: keepPreviousLowest ? previous.lowestPrice : fetched.lowestPrice,
      sourceRjCode: resolvedRjCode,
      regularPrice: keepPreviousLowest ? previous.regularPrice : fetched.regularPrice,
      discountRate: keepPreviousLowest ? previous.discountRate : fetched.discountRate,
      voiceActors: fetched.voiceActors ?? existing?.voiceActors ?? [],
      saleHistory: fetched.saleHistory || previous?.saleHistory,
      historyStatus: "ok",
      historyError: undefined,
      historyStale: false,
      lastChecked: nowIso(),
      dlwatcherUrl: fetched.dlwatcherUrl,
      isFavorite: Boolean(existing?.isFavorite || favoriteSet.has(rjCode)),
      favoriteAddedAt: existing?.favoriteAddedAt,
      tags: existing?.tags || [],
      createdAt: existing?.createdAt || nowIso(),
      updatedAt: nowIso(),
    };

    // 与扩展版一致：收藏记录和普通浏览记录都写入本地，用作 24h 缓存。
    // forcePersist 参数保留用于后续扩展能力，当前逻辑统一持久化。
    void forcePersist;
    await upsertPriceRecord(record);

    return record;
  }

  async function buildOrUpdateRecord(params) {
    const normalizedRjCode = String(params?.rjCode || "").toUpperCase();
    if (!isValidRjCode(normalizedRjCode)) return null;

    const inFlight = recordInFlight.get(normalizedRjCode);
    if (inFlight) return inFlight;

    const task = (async () => {
      const {
        title = normalizedRjCode,
        currentPrice,
        forceFetch = false,
        forcePersist = false,
        fallbackRjCodes = [],
        resolveFallbackRjCode,
      } = params;

      const existing = await getPriceRecord(normalizedRjCode);
      if (forceFetch) {
        return fetchRemoteAndPersist(
          normalizedRjCode,
          title,
          currentPrice,
          existing,
          forcePersist,
          fallbackRjCodes,
          resolveFallbackRjCode,
        );
      }

      if (existing) {
        const cacheReusable = existing.isFavorite || isCacheFresh(existing);
        if (cacheReusable && hasUsableLowestPrice(existing) &&
          hasDlwatcherCreatorData(existing)) {
          return syncCurrentPrice(existing, currentPrice);
        }
      }

      return fetchRemoteAndPersist(
        normalizedRjCode,
        title,
        currentPrice,
        existing,
        forcePersist,
        fallbackRjCodes,
        resolveFallbackRjCode,
      );
    })();

    recordInFlight.set(normalizedRjCode, task);
    try {
      return await task;
    } finally {
      if (recordInFlight.get(normalizedRjCode) === task) {
        recordInFlight.delete(normalizedRjCode);
      }
    }
  }

  async function handleImportFavorites(rjCodes, skipCache) {
    if (!Array.isArray(rjCodes) || rjCodes.length === 0) return { imported: 0 };

    const codes = rjCodes
      .filter(isValidRjCode)
      .map((code) => code.toUpperCase())
      .slice(0, MAX_FAVORITES);

    if (!codes.length) return { imported: 0 };

    await markFavorites(codes);
    await clearFavoriteFlagForMissing(new Set(codes));

    let imported = 0;
    const staleCodes = [];

    for (const code of codes) {
      if (skipCache) {
        staleCodes.push(code);
        continue;
      }

      const cached = await getPriceRecord(code);
      if (cached && isCacheFresh(cached)) {
        imported += 1;
      } else {
        staleCodes.push(code);
      }
    }

    if (!staleCodes.length) {
      return { imported };
    }

    const prices = await batchFetchPrices(staleCodes);
    for (const rjCode of staleCodes) {
      const fetched = prices.get(rjCode);
      if (!Number.isFinite(fetched?.lowestPrice) || fetched.lowestPrice < 0 ||
        fetched.historyStatus === "error" || fetched.historyStatus === "not-found") continue;

      const existing = await getPriceRecord(rjCode);
      const record = {
        rjCode,
        title:
          existing?.title && existing.title !== rjCode
            ? existing.title
            : fetched.title || rjCode,
        currentPrice: existing?.currentPrice,
        dlwatcherCurrentPrice:
          fetched.dlwatcherCurrentPrice ?? existing?.dlwatcherCurrentPrice,
        lowestPrice: Number.isFinite(existing?.lowestPrice)
          ? Math.min(existing.lowestPrice, fetched.lowestPrice)
          : fetched.lowestPrice,
        regularPrice: fetched.regularPrice,
        discountRate: fetched.discountRate,
        voiceActors: fetched.voiceActors ?? existing?.voiceActors ?? [],
        saleHistory: fetched.saleHistory || existing?.saleHistory,
        lastChecked: nowIso(),
        dlwatcherUrl: fetched.dlwatcherUrl,
        isFavorite: true,
        favoriteAddedAt: existing?.favoriteAddedAt || nowIso(),
        tags: existing?.tags || [],
        createdAt: existing?.createdAt || nowIso(),
        updatedAt: nowIso(),
      };

      await upsertPriceRecord(record);
      imported += 1;
    }

    return { imported };
  }

  function recordsToCsv(records) {
    const header = [
      "RJ/BJ",
      "Title",
      "CurrentPrice",
      "LowestPrice",
      "RegularPrice",
      "DiscountRate",
      "LastChecked",
      "DlwatcherUrl",
      "IsFavorite",
      "FavoriteAddedAt",
      "UpdatedAt",
    ];

    const lines = [header.map(toCsvCell).join(",")];
    for (const record of records) {
      lines.push(
        [
          record.rjCode,
          record.title || "",
          record.currentPrice,
          record.lowestPrice,
          record.regularPrice,
          record.discountRate,
          record.lastChecked || "",
          record.dlwatcherUrl || "",
          record.isFavorite ? "1" : "0",
          record.favoriteAddedAt || "",
          record.updatedAt || "",
        ]
          .map(toCsvCell)
          .join(","),
      );
    }
    return lines.join("\n");
  }

  function downloadText(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function historyChipLabel(record, cnyRate = null, currentPrice = undefined, product = null) {
    const history = historyPricePresentation(record, currentPrice ?? record?.currentPrice, product);
    if (!Number.isFinite(history.lowest)) return "暂无史低数据";
    const money = cartFrameLocalizedMoney(history.lowest, cnyRate);
    return `史低 ${money}${history.status === "现价未确认" ? "" : ` · ${history.status}`}`;
  }

  function renderPriceCard(record, host) {
    if (!host) return;
    const key = String(record?.rjCode || "").toUpperCase();
    if (key) browseRecordById.set(key, record);
    const insight = dealInsightById.get(key);
    if (isCartPage(location.href) && host.classList.contains("dltracker-cart-host")) {
      renderCartDealLayout(host, record || { rjCode: key }, insight);
      return;
    }
    host.querySelector(`.${UI_CLASSNAME}`)?.remove();
    const context = isProductPage(location.href) ? "detail" : "compact";
    const officialCurrentPrice = context === "detail" ? parseCurrentPrice() : undefined;
    const comparisonProduct = Number.isFinite(officialCurrentPrice)
      ? { ...insight?.product, price: officialCurrentPrice, priceKnown: true } : insight?.product;
    const card = createCompactPriceTags(record, insight, {
      context, comparisonProduct,
    });
    host.insertBefore(card, host.querySelector(":scope > .dltracker-language-entry-detail"));
  }

  function renderLoadingCard(host) {
    if (!host) return;
    const owner = host.dltrackerPriceOwner;
    if (isCartPage(location.href) && host.classList.contains("dltracker-cart-host") && owner) {
      const priceHost = ensureCartPriceRenderHost(owner);
      if (!priceHost.querySelector(".dltracker-compact-prices")) {
        priceHost.replaceChildren(createCompactPriceTags(null, null, { loading: true }));
      }
      return;
    }
    host.querySelector(`.${UI_CLASSNAME}`)?.remove();
    const card = createCompactPriceTags(null, null, {
      loading: true,
      context: isProductPage(location.href) ? "detail" : "compact",
    });
    host.insertBefore(card, host.querySelector(":scope > .dltracker-language-entry-detail"));
  }

  async function enhanceProductPage() {
    const pathMatch = location.pathname.match(/product_id\/([RB]J\d{6,})/i);
    const rjCode = pathMatch
      ? pathMatch[1].toUpperCase()
      : extractRjCodeFromUrl(location.href);
    if (!rjCode || !isValidRjCode(rjCode)) return;

    const host = findProductRenderHost();
    if (!host) return;

    // 清理旧位置残留的商品页卡片，避免布局策略切换后出现两份 UI。
    const allCards = document.querySelectorAll(`.${UI_CLASSNAME}`);
    for (const card of allCards) {
      if (!host.contains(card)) {
        card.remove();
      }
    }

    renderLoadingCard(host);

    const record = await buildOrUpdateRecord({
      rjCode,
      title: parseTitle(),
      currentPrice: parseCurrentPrice(),
      forceFetch: false,
    });
    renderPriceCard(record, host);
  }

  async function fetchFavoriteCodesFromApi() {
    const url = `${location.origin}${FAVORITE_API_PATH}?_=${Date.now()}`;
    const response = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`收藏接口返回异常: ${response.status}`);
    }

    const data = await response.json();
    const favorites = Array.isArray(data?.favorites) ? data.favorites : [];
    return favorites
      .map((x) => (typeof x === "string" ? x.toUpperCase() : ""))
      .filter((x) => RJ_CODE_REGEX.test(x));
  }

  function parseFavoriteCodesFromDom() {
    const links = document.querySelectorAll('a[href*="product_id/"]');
    const codeSet = new Set();
    for (const link of links) {
      const href = link.getAttribute("href") || "";
      const matched = href.match(/product_id\/([RB]J\d{6,})/i);
      if (matched) codeSet.add(matched[1].toUpperCase());
    }
    return [...codeSet];
  }

  function createActionButton(text) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    return button;
  }

  function removeFavoriteImportBox() {
    const panel = document.querySelector(".dltracker-import-box");
    if (panel) panel.remove();
  }

  function injectFavoriteImportBox() {
    if (document.querySelector(".dltracker-import-box")) return;

    const anchorInfo = findFavoritePanelAnchor();

    const box = document.createElement("div");
    box.className = "dltracker-import-box";

    const text = document.createElement("span");
    text.className = "dltracker-import-title";
    text.textContent = `${APP_NAME}：可导入收藏并抓取史低价`;

    const importBtn = createActionButton("导入收藏");
    const updateBtn = createActionButton("更新收藏价");
    const exportBtn = createActionButton("导出CSV");

    const status = document.createElement("span");
    status.className = "dltracker-import-status";

    importBtn.addEventListener("click", async () => {
      importBtn.disabled = true;
      status.textContent = "正在获取收藏列表...";

      try {
        let codes = parseFavoriteCodesFromDom();
        if (!codes.length) {
          codes = await fetchFavoriteCodesFromApi();
        }

        if (!codes.length) {
          status.textContent = "未获取到收藏作品";
          return;
        }

        status.textContent = `已获取 ${codes.length} 个收藏，正在同步史低...`;
        const result = await handleImportFavorites(codes, false);
        status.textContent = `导入完成：成功同步 ${result.imported} 条`;
      } catch (error) {
        const message = error instanceof Error ? error.message : "未知错误";
        status.textContent = `导入失败：${message}`;
      } finally {
        importBtn.disabled = false;
      }
    });

    updateBtn.addEventListener("click", async () => {
      updateBtn.disabled = true;
      status.textContent = "正在更新全部收藏...";

      try {
        const favoriteCodes = await listFavoriteCodes();
        if (!favoriteCodes.length) {
          status.textContent = "本地暂无收藏记录，请先导入收藏";
          return;
        }

        const result = await handleImportFavorites(favoriteCodes, true);
        status.textContent = `更新完成：成功同步 ${result.imported} 条`;
      } catch (error) {
        const message = error instanceof Error ? error.message : "未知错误";
        status.textContent = `更新失败：${message}`;
      } finally {
        updateBtn.disabled = false;
      }
    });

    exportBtn.addEventListener("click", async () => {
      exportBtn.disabled = true;
      status.textContent = "正在导出 CSV...";

      try {
        const records = (await listPriceRecords())
          .filter((record) => record.isFavorite)
          .sort((a, b) =>
            String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
          );

        const csv = recordsToCsv(records);
        const fileName = `dltracker-userscript-${new Date().toISOString().slice(0, 10)}.csv`;
        downloadText(fileName, csv, "text/csv;charset=utf-8;");
        status.textContent = `CSV 导出完成：${records.length} 条`;
      } catch (error) {
        const message = error instanceof Error ? error.message : "未知错误";
        status.textContent = `导出失败：${message}`;
      } finally {
        exportBtn.disabled = false;
      }
    });

    box.appendChild(text);
    box.appendChild(importBtn);
    box.appendChild(updateBtn);
    box.appendChild(exportBtn);
    box.appendChild(status);

    if (anchorInfo.before) {
      anchorInfo.parent.insertBefore(box, anchorInfo.before);
    } else {
      anchorInfo.parent.prepend(box);
    }
  }


  async function enhanceCartItems() {
    removeStaleCartEnhancements();
    injectBuyLaterSortToggle();
    injectDealPlanner();

    const items = getCartItems();
    if (!items.length) return;

    const tasks = [];
    for (const item of items) {
      if (!isRenderableCartItem(item)) continue;
      const renderHost = ensureCartRenderHost(item);
      if (!renderHost) continue;
      const existedCard = renderHost.querySelector(`.${UI_CLASSNAME}`);
      const priceCard = item.querySelector(".dltracker-cart-price-host .dltracker-compact-prices");
      if (existedCard && !existedCard.querySelector(".dltracker-error") && priceCard) {
        continue;
      }

      const rjCode = extractRjCodeFromCartItem(item);
      if (!rjCode) continue;
      if (!isValidRjCode(rjCode)) continue;

      const title =
        item.querySelector(".work_name a")?.textContent?.trim() ||
        item.querySelector(".n_work_name a")?.textContent?.trim() ||
        item.querySelector('a[href*="product_id/"]')?.textContent?.trim() ||
        rjCode;
      const productHref =
        item.querySelector('a[href*="product_id/"]')?.getAttribute("href") ||
        "";
      const fallbackRjCodes = extractFallbackRjCodesFromCartItem(item, rjCode);

      renderLoadingCard(renderHost);
      tasks.push({
        rjCode,
        title,
        renderHost,
        fallbackRjCodes,
        productHref,
      });
    }

    if (!tasks.length) {
      await sortBuyLaterItems();
      injectCartLanguageEntries();
      return;
    }

    await mapWithConcurrency(tasks, CART_RENDER_CONCURRENCY, async (task) => {
      try {
        const record = await buildOrUpdateRecord({
          rjCode: task.rjCode,
          title: task.title,
          forceFetch: false,
          fallbackRjCodes: task.fallbackRjCodes,
          resolveFallbackRjCode: () =>
            resolveCanonicalRjCodeFromProductHref(task.productHref),
        });
        const displayRecord = record || { rjCode: task.rjCode };
        browseRecordById.set(String(task.rjCode).toUpperCase(), displayRecord);
        renderPriceCard(displayRecord, task.renderHost);
      } catch (error) {
        console.warn(`[${APP_NAME}] cart render failed:`, error);
        const displayRecord = { rjCode: task.rjCode };
        browseRecordById.set(String(task.rjCode).toUpperCase(), displayRecord);
        renderPriceCard(displayRecord, task.renderHost);
      }
    });

    await sortBuyLaterItems();
    injectCartLanguageEntries();
    injectSelectedPlannerChoices();
  }

  function queueCartBootstrap() {
    let timer = null;
    return () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void bootstrap();
      }, 120);
    };
  }

  const scheduleCartBootstrap = queueCartBootstrap();

  function maybeBootstrapForCartMutation(currentUrl) {
    if (!isCartPage(currentUrl)) return false;
    removeStaleCartEnhancements();
    ensureAccountReadFab();
    injectSelectedPlannerChoices();
    const cartSnapshot = cartSnapshotFromRoot(document);
    const nextFingerprint = cartSnapshotFingerprint(cartSnapshot);
    const hadFingerprint = Boolean(lastCartSnapshotFingerprint);
    const thresholdChanged = hadFingerprint &&
      nextFingerprint !== lastCartSnapshotFingerprint;
    const shouldSave = !hadFingerprint || thresholdChanged;
    lastCartSnapshotFingerprint = nextFingerprint;
    if (shouldSave) {
      saveCartSnapshot(cartSnapshot);
      updateAccountIndexCart(
        cartSnapshot.active.map((item) => item.id),
        cartSnapshot.later.map((item) => item.id),
      );
    }
    if (thresholdChanged) {
      scheduleCartBootstrap();
      return true;
    }
    const items = getCartItems();
    if (
      items.some(
        (item) =>
          isRenderableCartItem(item) &&
          (!item.querySelector(`.${UI_CLASSNAME}`) ||
            !item.querySelector(".dltracker-cart-price-host .dltracker-compact-prices") ||
            needsDealProcessing(item)),
      )
    ) {
      scheduleCartBootstrap();
      return true;
    }
    const recommendationCards = collectBrowseCards().filter(
      ({ cartRecommendation }) => cartRecommendation,
    );
    if (recommendationCards.some(({ id, node }) =>
      !node.querySelector(`.${UI_CLASSNAME}`) ||
      needsDealProcessing(node, id))) {
      scheduleCartBootstrap();
    }
    return true;
  }

  function maybeBootstrapForWishlistMutation(currentUrl) {
    if (!isFavoritePage(currentUrl)) return false;
    const cards = getWishlistCards();
    if (cards.some((card) =>
      !card.querySelector(`.${UI_CLASSNAME}`) ||
      needsDealProcessing(card),
    )) {
      void bootstrap();
    }
    return true;
  }

  async function cleanExpiredCache() {
    const nonFavorites = await listNonFavoriteRecords();
    const retentionMs = 30 * 24 * 60 * 60 * 1000;
    for (const record of nonFavorites) {
      const age = Date.now() - new Date(record.lastChecked).getTime();
      const recentValidHistory = Number.isFinite(record.lowestPrice) && record.lowestPrice >= 0 &&
        Number.isFinite(age) && age <= retentionMs;
      // 24小时后仍需要刷新，但先保留最近30天的成功值供网络失败时回退。
      if (!isCacheFresh(record) && !recentValidHistory) {
        await deletePriceRecord(record.rjCode);
      }
    }
  }

  function waitForElement(url) {
    const checker = isProductPage(url)
      ? () => hasProductContainer()
      : isFavoritePage(url)
        ? () => hasWishlistContainer()
        : isCartPage(url)
          ? () => hasCartContainer()
          : null;
    if (!checker) return Promise.resolve();

    return new Promise((resolve) => {
      if (checker()) {
        resolve();
        return;
      }

      const observer = new MutationObserver(() => {
        if (checker()) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        resolve();
      }, 5000);
    });
  }

  function clearTrackerPresentation() {
    closeLanguageDialog();
    closeAccountInformationDialog();
    closeReachDialog();
    closePurchasedLossDialog();
    document.getElementById(STYLE_ID)?.remove();
    document.querySelectorAll([
      `.${UI_CLASSNAME}`,
      ".dltracker-browse-controls",
      ".dltracker-deal-planner",
      ".dltracker-plan-selection",
      ".dltracker-cart-diagnostic",
      ".dltracker-deal-toast",
      ".dltracker-mobile-product-host",
      ".dltracker-wishlist-host",
      ".dltracker-cart-host",
      ".dltracker-cart-price-host",
      ".dltracker-browse-price-host",
      ".dltracker-cart-display-controls",
      ".dltracker-language-entry-cart",
      ".dltracker-account-reminders",
      ".dltracker-account-fab",
      ".dltracker-purchased-toolbar",
      ".dltracker-purchased-low",
      ".dltracker-reach-overlay",
    ].join(",")).forEach((node) => node.remove());
    for (const node of document.querySelectorAll(`[${PURCHASED_ROW_ATTRIBUTE}]`)) {
      node.removeAttribute(PURCHASED_ROW_ATTRIBUTE);
      node.removeAttribute(PURCHASED_PAID_RAW_ATTRIBUTE);
      node.removeAttribute(PURCHASED_PAID_ATTRIBUTE);
      node.removeAttribute(PURCHASED_PAID_CURRENCY_ATTRIBUTE);
    }
    for (const node of document.querySelectorAll([
      `[${DEAL_PROCESSED_ATTRIBUTE}]`,
      ".dltracker-browse-filtered-out",
      ".dltracker-browse-purchased-card",
      ".dltracker-browse-carted-card",
      ".dltracker-buy-later-filtered-out",
    ].join(","))) {
      if (node.classList.contains("dltracker-browse-filtered-out") ||
        node.classList.contains("dltracker-buy-later-filtered-out")) node.hidden = false;
      node.removeAttribute(DEAL_PROCESSED_ATTRIBUTE);
      node.classList.remove(
        "dltracker-browse-filtered-out",
        "dltracker-browse-purchased-card",
        "dltracker-browse-carted-card",
        "dltracker-buy-later-filtered-out",
      );
    }
  }

  async function bootstrap() {
    const url = location.href;
    if (isPurchasedWorksPage(url)) {
      // 已购买作品页只补史低和结算按钮，不挂浏览/购物车那一套界面。
      clearTrackerPresentation();
      enhancePurchasedWorksPage();
      return;
    }
    injectStyle();
    if (!isCartPage(url)) {
      document.querySelector(".dltracker-deal-planner")?.remove();
      document.querySelectorAll(".dltracker-plan-selection").forEach((node) => node.remove());
    }
    ensureAccountReadFab();
    if (isCartPage(url)) refreshAccountReadFabs();
    if (isProductPage(url) || isCartPage(url)) {
      document.querySelector(".dltracker-browse-controls")?.remove();
      for (const node of document.querySelectorAll(".dltracker-browse-filtered-out")) {
        node.hidden = false;
        node.classList.remove("dltracker-browse-filtered-out");
      }
    }
    try {
      localStorage.removeItem(DEAL_PLANNER_STORAGE_KEY);
    } catch {
    }
    if (!isProductPage(url) && !isCartPage(url)) {
      // 不等待优惠券、购物车快照或史低请求，作品一览先显示控件。
      injectBrowseControls(false);
    }
    if (isProductPage(url)) {
      await enhanceProductPage();
    }
    if (isFavoritePage(url)) {
      // 收藏夹卡片改走统一浏览分析管线（enhanceGenericBrowseCards），
      // 与搜索/分类/排行页共用 史低/本次可到/趋势、优惠助手筛选、排序与隐藏，
      // 不再单独渲染，避免重复 UI。
      if (ENABLE_WISHLIST_ACTION_PANEL) {
        injectFavoriteImportBox();
      } else {
        removeFavoriteImportBox();
      }
    }
    let cartHistoryTask = null;
    if (isCartPage(url)) {
      document.querySelector(".dltracker-cart-diagnostic")?.remove();
      if (ENABLE_CART_DIAGNOSTIC_PANEL) injectCartDiagnosticPanel();
      if (!lastCartSnapshotFingerprint) {
        lastCartSnapshotFingerprint = cartSnapshotFingerprint(
          cartSnapshotFromRoot(document),
        );
      }
      // 史低依赖 DLwatcher，可能明显慢于 DLsite 本地优惠数据。两条链并行启动，
      // 让 enhanceDealInsights 先把平台价格、优惠券和活动渲染出来；史低随后原位补齐。
      cartHistoryTask = enhanceCartItems();
    }
    await enhanceDealInsights();
    if (cartHistoryTask) await cartHistoryTask;
    if (isCartPage(url)) injectDealPlanner();
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
.${UI_CLASSNAME} {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  max-width: 100%;
  box-sizing: border-box;
}

.${UI_CLASSNAME}.dltracker-product-wide {
  width: 100%;
  align-items: stretch;
}

.${UI_CLASSNAME}.dltracker-product-wide .dltracker-chip,
.${UI_CLASSNAME}.dltracker-product-wide .dltracker-btn {
  width: 100%;
  justify-content: center;
  text-align: center;
  box-sizing: border-box;
}

.${UI_CLASSNAME}.dltracker-wishlist-inline {
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  margin-top: -10px;
  margin-bottom: 10px;
}

.${UI_CLASSNAME}.dltracker-wishlist-inline .dltracker-chip,
.${UI_CLASSNAME}.dltracker-wishlist-inline .dltracker-btn {
  flex: 0 0 auto;
  white-space: nowrap;
}

.${UI_CLASSNAME}.dltracker-cart-inline {
  flex-direction: column;
  align-items: flex-start;
  flex-wrap: nowrap;
  margin-top: 6px;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip,
.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-btn {
  flex: 0 0 auto;
  width: fit-content;
  max-width: 100%;
  white-space: nowrap;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-current {
  width: 100%;
  align-self: stretch;
  justify-content: center;
  text-align: center;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-normal,
.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-hot {
  width: 100%;
  align-self: stretch;
  box-sizing: border-box;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-normal {
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 4px;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-hot {
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 4px;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-normal .dltracker-chip-text,
.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-chip-hot .dltracker-chip-text {
  width: 100%;
  text-align: center;
}

.${UI_CLASSNAME}.dltracker-cart-inline .dltracker-off-badge {
  margin-top: 0;
}

.${UI_CLASSNAME} .dltracker-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  max-width: 100%;
  padding: 4px 4px 4px 2px;
  border-radius: 6px;
  color: #fff;
  background: #2f7e49;
  box-sizing: border-box;
  word-break: break-word;
}

.${UI_CLASSNAME} button.dltracker-history-chip {
  border: 0;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.${UI_CLASSNAME} button.dltracker-history-chip:focus-visible {
  outline: 2px solid #245c82;
  outline-offset: 2px;
}

.dltracker-sale-history-dialog a {
  color: #245c82;
  text-decoration: underline;
}

.dltracker-sale-history-title {
  overflow-wrap: anywhere;
  font-weight: 600;
}

.dltracker-sale-history-summary {
  color: #2f7e49;
  font-size: 16px;
  font-weight: 600;
}

.dltracker-sale-history-note {
  color: #687780;
  font-size: 11px;
}

.dltracker-sale-history-table-wrap {
  max-width: 100%;
  overflow-x: auto;
  margin: 8px 0;
}

.dltracker-sale-history-dialog table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.dltracker-sale-history-dialog th,
.dltracker-sale-history-dialog td {
  padding: 7px 5px;
  border-bottom: 1px solid #d8e0e5;
  text-align: left;
}

.dltracker-sale-history-dialog p {
  margin: 0 0 10px;
}

.${UI_CLASSNAME} .dltracker-chip-hot {
  background: #d4571a;
}

.${UI_CLASSNAME} .dltracker-chip-current {
  background: #4c6379;
}

.${UI_CLASSNAME} .dltracker-chip-normal {
  background: #2f7e49;
}

.${UI_CLASSNAME} .dltracker-chip-text {
  line-height: 1.25;
}

.${UI_CLASSNAME} .dltracker-off-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.2);
  font-size: 11px;
  letter-spacing: 0.2px;
  line-height: 1.2;
  white-space: nowrap;
}

.${UI_CLASSNAME} .dltracker-best-reach-badge {
  align-self: flex-start;
  width: fit-content;
  max-width: 100%;
  cursor: pointer;
}

.dltracker-single-buy-badge {
  align-self: flex-start;
  width: fit-content;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 999px;
  background: #dff4e7;
  color: #24623b;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
  box-sizing: border-box;
}

.${UI_CLASSNAME} .dltracker-best-reach-gold {
  background: #e4ad2f;
  color: #4b2d00;
}

.${UI_CLASSNAME} .dltracker-best-reach-gold .dltracker-off-badge {
  background: rgba(95, 57, 0, 0.18);
}

.${UI_CLASSNAME} .dltracker-best-reach-bluegray {
  background: #587187;
  color: #fff;
}

.${UI_CLASSNAME}.dltracker-wishlist-inline > .dltracker-best-reach-badge {
  flex-basis: 100%;
}

.${UI_CLASSNAME}.dltracker-product-wide > .dltracker-best-reach-badge {
  width: 100%;
  justify-content: center;
}

.${UI_CLASSNAME}.dltracker-product-wide > .dltracker-single-buy-badge {
  width: 100%;
  text-align: center;
}

.dltracker-jpy-price {
  display: inline-block;
  margin-left: 5px;
  color: #666;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.dltracker-voice-actors {
  margin-top: 3px;
  color: #59666e;
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.dltracker-voice-label {
  margin-right: 2px;
  color: #59666e;
  font-size: 11px;
}

.dltracker-browse-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  width: 100%;
  margin: 8px 0;
  padding: 8px 10px;
  border: 1px solid #d8e0e5;
  border-radius: 8px;
  background: #f8fafb;
  box-sizing: border-box;
  color: #55636c;
  font-size: 12px;
}

.dltracker-browse-controls label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.dltracker-browse-controls select {
  max-width: min(68vw, 290px);
  height: 28px;
  border: 1px solid #bdc9d0;
  border-radius: 6px;
  background: #fff;
  color: #34434c;
  font-size: 12px;
}

.dltracker-account-info-button,
.dltracker-offer-filter-button,
.dltracker-hide-purchased-button,
.dltracker-hide-carted-button,
.dltracker-account-refresh,
.dltracker-language-entry-button,
.dltracker-language-table button,
.dltracker-language-retry {
  border: 1px solid #aebdc6;
  border-radius: 6px;
  background: #fff;
  color: #344b58;
  cursor: pointer;
  font: inherit;
}

.dltracker-account-info-button {
  min-height: 28px;
  padding: 3px 10px;
}

.dltracker-browse-controls > .dltracker-offer-filter-button {
  min-height: 28px;
  padding: 3px 10px;
}

.dltracker-offer-filter-button.is-active {
  border-color: #3f7a99;
  background: #e9f4fa;
  color: #245b78;
}

.dltracker-hide-purchased-button,
.dltracker-hide-carted-button {
  min-height: 28px;
  padding: 3px 10px;
}

.dltracker-account-info-button:hover,
.dltracker-account-refresh:hover,
.dltracker-language-entry-button:hover,
.dltracker-language-table button:hover,
.dltracker-language-retry:hover {
  border-color: #52758a;
  background: #f2f7fa;
}

.dltracker-account-info-button:disabled,
.dltracker-account-refresh:disabled,
.dltracker-language-entry-button:disabled,
.dltracker-language-table button:disabled {
  cursor: default;
  opacity: 0.58;
}

.dltracker-browse-filtered-out {
  display: none !important;
}

.${DEAL_INSIGHT_CLASSNAME} {
  width: 100%;
  margin-top: 5px;
  box-sizing: border-box;
  color: #444;
  font-size: 11px;
  line-height: 1.45;
}

.dltracker-browse-analysis-host {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
  box-sizing: border-box;
  clear: both;
  container-type: inline-size;
  overflow: hidden;
}

.n_work_item > .dltracker-browse-analysis-host,
dl > .dltracker-browse-analysis-host {
  grid-column: 1 / -1;
  width: auto;
  max-width: 100%;
  align-self: stretch;
}

.${UI_CLASSNAME}.dltracker-browse-analysis {
  width: 100%;
  max-width: 100%;
  margin: 5px 0 0;
  gap: 4px;
  color: #40515b;
  font-size: 8px;
}

.dltracker-account-reminders {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  width: 100%;
  margin-bottom: 3px;
}

.dltracker-account-reminder {
  max-width: 100%;
  padding: 3px 7px;
  border: 1px solid #bcc9d0;
  border-radius: 6px;
  background: #f6f8f9;
  color: #43535c;
  cursor: pointer;
  font: inherit;
  line-height: 1.35;
  overflow-wrap: anywhere;
  text-align: left;
}

.dltracker-browse-analysis.is-account-purchased {
  padding: 5px;
  border: 1px solid #c8ced2;
  border-radius: 7px;
  background: #f0f1f2;
  filter: grayscale(0.38);
}

.dltracker-cart-layout.is-account-purchased {
  filter: grayscale(0.38);
}

.dltracker-language-entry {
  display: flex;
  width: 100%;
  margin: 4px 0;
  box-sizing: border-box;
}

.dltracker-language-entry-button {
  width: 100%;
  min-height: 27px;
  padding: 4px 8px;
  font-size: 11px;
  line-height: 1.3;
}

.dltracker-language-entry-cart {
  width: auto;
  justify-content: flex-start;
}

.dltracker-language-entry-cart.is-desktop-button .dltracker-language-entry-button {
  width: auto;
  min-height: 0;
  padding: 2px 7px;
  box-sizing: border-box;
  font-size: 10px;
  line-height: 1.25;
  overflow: hidden;
  white-space: nowrap;
}

.dltracker-language-entry-cart.is-mobile-text {
  display: inline-flex;
  width: auto;
  margin: 0 8px 0 0;
  padding: 0;
  vertical-align: baseline;
}

.dltracker-language-entry-cart.is-mobile-text .dltracker-language-entry-button,
.dltracker-language-entry-cart.is-mobile-text .dltracker-language-entry-button:hover {
  width: auto;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  appearance: none;
  cursor: pointer;
  white-space: nowrap;
}

.dltracker-language-entry-detail {
  margin-top: 7px;
  min-width: 0;
  max-width: 100%;
}

.dltracker-language-entry-detail .dltracker-language-entry-button {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  min-height: 30px;
  font-size: 13px;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
}

.dltracker-browse-analysis-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: stretch;
  gap: 2px;
  width: 100%;
  min-width: 0;
}

.dltracker-browse-analysis-frame {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 5px;
  border: 1px solid #d4dee4;
  border-radius: 5px;
  box-sizing: border-box;
  color: #40515b;
  background: #fff;
  font: inherit;
  font-size: 10px;
  line-height: 1.4;
  text-align: left;
  text-decoration: none;
  white-space: normal;
  overflow: hidden;
}

.${UI_CLASSNAME}.dltracker-browse-analysis.is-stacked {
  margin: 2px 0 12px;
}

.dltracker-browse-analysis.is-stacked .dltracker-browse-analysis-grid {
  grid-template-columns: minmax(0, 1fr);
}

.dltracker-browse-analysis.is-stacked .dltracker-browse-analysis-frame {
  width: 100%;
}

.dltracker-browse-analysis-trend {
  padding-inline: 5px;
  grid-column: 1 / -1;
  min-height: 22px;
}

button.dltracker-browse-analysis-frame,
a.dltracker-browse-analysis-frame {
  cursor: pointer;
}

.dltracker-browse-analysis-frame strong,
.dltracker-browse-analysis-price,
.dltracker-browse-analysis-off {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dltracker-browse-analysis-amount {
  display: inline;
  font-weight: 700;
}

@container (max-width: 239px) {
  .dltracker-browse-analysis-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dltracker-price-note {
  flex: 1 0 100%;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: 10px;
  line-height: 1.4;
}

.dltracker-conditional-price {
  border-style: dashed !important;
  background: #fff8eb !important;
  color: #77511a !important;
}

.dltracker-lowest-first-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.dltracker-browse-analysis-off {
  flex: 0 0 auto;
  padding: 1px 3px;
  border-radius: 999px;
  color: #51616b;
  background: #edf2f5;
  font-weight: 800;
}

.dltracker-browse-analysis-frame.dltracker-browse-analysis-best {
  border-color: #dfb84f;
  color: #4b3a12;
  background: #fffdf6;
}

.dltracker-browse-analysis-frame.dltracker-browse-analysis-best .dltracker-browse-analysis-off {
  color: #6d4700;
  background: #ffd75a;
}

.dltracker-browse-analysis-frame.is-disabled {
  color: #89959b;
  background: #f5f7f8;
}

.dltracker-browse-analysis-offers {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 2px 8px;
  width: 100%;
  padding: 3px 5px;
  border-radius: 5px;
  box-sizing: border-box;
  color: #80500d;
  background: #fff4de;
  font-size: 9px;
  line-height: 1.3;
  overflow-wrap: normal;
}

.dltracker-browse-analysis-offer-group {
  display: inline-flex;
  flex: 0 1 auto;
  flex-wrap: wrap;
  max-width: 100%;
  min-width: 0;
  gap: 1px 4px;
}

.dltracker-browse-analysis-offer-group strong,
.dltracker-browse-analysis-offer-item {
  max-width: 100%;
  min-width: 0;
  white-space: normal;
  overflow-wrap: break-word;
  overflow-wrap: anywhere;
}

.dltracker-deal-compact {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.dltracker-deal-row {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: 5px;
  box-sizing: border-box;
}

.dltracker-activity-row {
  background: #e8f5ed;
  color: #22603a;
}

.dltracker-coupon-row {
  background: #fff4de;
  color: #80500d;
}

.dltracker-deal-row.dltracker-coupon-row {
  flex-direction: column;
  align-items: flex-start;
}

.dltracker-coupon-compact-line {
  display: block;
}

.dltracker-deal-detail {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
}

.dltracker-deal-section {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 5px 7px;
  border-radius: 6px;
}

.dltracker-deal-section strong {
  font-size: 12px;
}

.dltracker-coupon-line + .dltracker-coupon-line {
  padding-top: 3px;
  border-top: 1px dashed rgba(128, 80, 13, 0.25);
}

.dltracker-deal-partial {
  color: #a14716;
  font-size: 10px;
}

.dltracker-reach-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.5);
  box-sizing: border-box;
  overscroll-behavior: none;
}

.dltracker-reach-dialog {
  width: min(560px, 100%);
  max-height: min(760px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 13px;
  background: #fff;
  color: #263238;
  box-shadow: 0 20px 70px rgba(0, 0, 0, 0.32);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}

.dltracker-reach-dialog > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 11px 14px;
  background: #3f6074;
  color: #fff;
  font-size: 14px;
}

.dltracker-reach-dialog > header button {
  border: 0;
  padding: 0 3px;
  background: transparent;
  color: #fff;
  cursor: pointer;
  font-size: 24px;
  line-height: 1;
}

.dltracker-reach-dialog-body {
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 12px;
  font-size: 12px;
  line-height: 1.5;
}

.dltracker-account-dialog {
  width: min(520px, 100%);
}

.dltracker-offer-filter-dialog {
  width: min(520px, 100%);
}

.dltracker-offer-filter-form {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.dltracker-offer-filter-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.dltracker-offer-filter-field select {
  width: 100%;
  min-height: 34px;
  border: 1px solid #bdc9d0;
  border-radius: 6px;
  background: #fff;
  color: #34434c;
  font-size: 12px;
}

.dltracker-offer-filter-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 10px;
}

.dltracker-coupon-category-checks {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px 10px;
}

.dltracker-coupon-category-checks label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  font-weight: normal;
  color: #34434c;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.dltracker-coupon-category-checks input {
  margin: 0;
  accent-color: #3f7a99;
}

.dltracker-offer-filter-form p {
  margin: 0;
  color: #64727a;
  font-size: 11px;
}

.dltracker-offer-filter-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.dltracker-offer-filter-actions button {
  min-height: 30px;
  border: 1px solid #aebdc6;
  border-radius: 6px;
  padding: 4px 12px;
  background: #fff;
  color: #344b58;
  cursor: pointer;
}

.dltracker-offer-filter-actions button.is-primary {
  border-color: #3f6074;
  background: #3f6074;
  color: #fff;
}

.dltracker-account-info-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dltracker-account-info-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 9px;
  border-radius: 7px;
  background: #f4f7f9;
}

.dltracker-account-info-summary span {
  white-space: nowrap;
}

.dltracker-account-refresh {
  align-self: flex-start;
  padding: 6px 10px;
}

.dltracker-account-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dltracker-account-diagnose {
  padding: 6px 10px;
}

.dltracker-bought-diagnostic-dialog {
  width: min(760px, calc(100vw - 28px));
}

.dltracker-bought-diagnostic-hint {
  margin: 0 0 8px;
  color: #4a5b64;
  font-size: 12px;
  line-height: 1.5;
}

.dltracker-bought-diagnostic-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin-bottom: 8px;
  padding: 9px;
  border-radius: 7px;
  background: #f4f7f9;
}

.dltracker-bought-diagnostic-summary span {
  white-space: nowrap;
}

.dltracker-bought-diagnostic-note {
  color: #8a6d3d;
}

.dltracker-bought-diagnostic-table-wrap {
  max-height: 46vh;
  overflow: auto;
  border: 1px solid #dbe4e8;
  border-radius: 7px;
}

.dltracker-bought-diagnostic-table-wrap table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.dltracker-bought-diagnostic-table-wrap th,
.dltracker-bought-diagnostic-table-wrap td {
  padding: 4px 7px;
  border-bottom: 1px solid #e8eef1;
  text-align: left;
  vertical-align: top;
}

.dltracker-bought-diagnostic-table-wrap th {
  position: sticky;
  top: 0;
  background: #eef3f6;
  font-weight: 600;
}

.dltracker-bought-diagnostic-table-wrap tr.is-same-work td {
  background: #fff7e6;
}

.dltracker-bought-diagnostic-table-wrap td.is-id {
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.dltracker-bought-diagnostic-table-wrap td.is-title {
  overflow-wrap: anywhere;
}

.dltracker-bought-diagnostic-table-wrap td.is-other-site {
  color: #a3512b;
  font-weight: 600;
}

.dltracker-bought-diagnostic-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.dltracker-bought-diagnostic-actions button {
  padding: 6px 10px;
}

.dltracker-bought-diagnostic-status {
  color: #52616b;
  font-size: 12px;
}

.dltracker-purchased-toolbar {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-weight: 400;
  white-space: normal;
}

/* 手机端（xxx-touch）已购页没有价格表头，工具栏挂在作品列表 ul.work_list 前面 */
.buy_work_list > .dltracker-purchased-toolbar {
  box-sizing: border-box;
  margin: 6px 0 8px;
  padding: 0 8px;
}

.dltracker-purchased-status {
  flex-basis: 100%;
}

.dltracker-purchased-button {
  padding: 3px 8px;
  border: 1px solid #435a66;
  border-radius: 999px;
  background: #435a66;
  color: #fff;
  font: inherit;
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
}

.dltracker-purchased-button:hover:not(:disabled) {
  background: #374b56;
}

.dltracker-purchased-button:disabled {
  opacity: .5;
  cursor: default;
}

.dltracker-purchased-status {
  color: #5b6b75;
  font-size: 10px;
  line-height: 1.3;
}

.dltracker-purchased-low {
  display: block;
  margin-top: 2px;
  color: #44535c;
  font-size: 10px;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}

.dltracker-purchased-low[data-tone="pending"],
.dltracker-purchased-low[data-tone="unknown"] {
  color: #8a949b;
}

.dltracker-purchased-low[data-tone="loss"] {
  color: #c0392b;
  font-weight: 600;
}

.dltracker-purchased-low[data-tone="win"] {
  color: #1e8449;
  font-weight: 600;
}

.dltracker-purchased-loss-dialog {
  width: min(820px, calc(100vw - 28px));
}

.dltracker-purchased-loss-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin-bottom: 8px;
  padding: 9px;
  border-radius: 7px;
  background: #f4f7f9;
}

.dltracker-purchased-loss-summary span {
  white-space: nowrap;
}

.dltracker-purchased-loss-summary .is-loss {
  color: #c0392b;
}

.dltracker-purchased-loss-summary .is-win {
  color: #1e8449;
}

.dltracker-purchased-loss-summary .is-note {
  width: 100%;
  color: #6b7a84;
  font-size: 11px;
}

.dltracker-purchased-loss-table-wrap {
  max-height: 50vh;
  overflow: auto;
  border: 1px solid #dbe4e8;
  border-radius: 7px;
}

.dltracker-purchased-loss-table-wrap table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.dltracker-purchased-loss-table-wrap th,
.dltracker-purchased-loss-table-wrap td {
  padding: 4px 7px;
  border-bottom: 1px solid #e8eef1;
  text-align: left;
  vertical-align: top;
}

.dltracker-purchased-loss-table-wrap th {
  position: sticky;
  top: 0;
  background: #eef3f6;
  font-weight: 600;
}

.dltracker-purchased-loss-table-wrap td.is-money {
  white-space: nowrap;
}

.dltracker-purchased-loss-table-wrap td.is-diff {
  font-weight: 600;
}

/* 折算的另一种货币单独占一行、字号小一点，不跟主行金额抢宽度。 */
.dltracker-purchased-loss-table-wrap td small.is-cny {
  display: block;
  font-weight: 400;
  font-size: 11px;
  opacity: 0.78;
}

/* 自己有新版时的右下角提示条：只在真有新版时出现，可关闭。 */
.${UPDATE_BANNER_CLASSNAME} {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 9px;
  background: #22303d;
  color: #f2f6f9;
  font-size: 12.5px;
  line-height: 1.4;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}

.${UPDATE_BANNER_CLASSNAME} a {
  color: #8ecdfb;
  font-weight: 600;
}

.${UPDATE_BANNER_CLASSNAME} button {
  border: 0;
  background: transparent;
  color: #b8c6d2;
  font-size: 15px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.dltracker-purchased-loss-table-wrap tr.is-loss td.is-diff {
  color: #c0392b;
}

.dltracker-purchased-loss-table-wrap tr.is-win td.is-diff {
  color: #1e8449;
}

.dltracker-purchased-loss-table-wrap tr.is-muted td {
  color: #8b98a1;
  background: #fafcfd;
}

.dltracker-purchased-loss-note {
  margin: 8px 0 0;
  color: #6b7a84;
  font-size: 11px;
  line-height: 1.5;
}

.dltracker-purchased-loss-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.dltracker-purchased-loss-actions button {
  padding: 6px 10px;
}

.dltracker-purchased-loss-actions span {
  color: #52616b;
  font-size: 12px;
}

.dltracker-bought-diagnostic-details {
  margin-top: 10px;
}

.dltracker-bought-diagnostic-text {
  max-height: 30vh;
  overflow: auto;
  margin: 6px 0 0;
  padding: 8px;
  border-radius: 6px;
  background: #f4f7f9;
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dltracker-bought-diagnostic-table-wrap tr.is-missing-on-page td {
  background: #fdecec;
  color: #8a3030;
}

.dltracker-account-progress-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.dltracker-account-progress {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: #e2e9ed;
  overflow: hidden;
}

.dltracker-account-progress > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #3f7a99;
  transition: width 0.25s ease;
}

.dltracker-account-progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dltracker-account-progress-stage {
  color: #4a5b64;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.dltracker-account-stop {
  flex: none;
  min-height: 26px;
  padding: 3px 12px;
  border: 1px solid #c49a9a;
  border-radius: 6px;
  background: #fff;
  color: #8a3d3d;
  cursor: pointer;
  font: inherit;
}

.dltracker-account-stop:hover {
  background: #f9efef;
}

.dltracker-account-stop:disabled {
  cursor: default;
  opacity: 0.58;
}

.dltracker-account-fab {
  position: fixed;
  right: 16px;
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  z-index: 2147482000;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  max-width: min(320px, calc(100vw - 32px));
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}

.dltracker-account-fab-button {
  min-height: 38px;
  padding: 8px 16px;
  border: none;
  border-radius: 999px;
  background: #3f6074;
  color: #fff;
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
}

.dltracker-account-fab-button:hover:not(:disabled) {
  background: #355367;
}

.dltracker-account-fab-button:disabled {
  cursor: default;
  opacity: 0.62;
}

.dltracker-account-fab-panel {
  position: relative;
  width: min(300px, calc(100vw - 32px));
  padding: 10px 12px;
  border: 1px solid #ccd8de;
  border-radius: 10px;
  background: #fff;
  color: #34434c;
  font-size: 12px;
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.2);
  box-sizing: border-box;
}

.dltracker-account-fab-result {
  padding-right: 20px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.dltracker-account-fab-result.is-error {
  color: #8a3d3d;
}

.dltracker-account-fab-close {
  position: absolute;
  top: 4px;
  right: 6px;
  border: none;
  background: none;
  color: #6a7a83;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 4px;
}

.dltracker-language-dialog {
  width: min(1100px, 100%);
}

.dltracker-language-conclusion {
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: 7px;
  background: #eef5f8;
  color: #294c60;
  font-weight: 700;
}

.dltracker-language-table-wrap {
  width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
}

.dltracker-language-table {
  width: max-content;
  min-width: 100%;
  border-collapse: collapse;
  table-layout: auto;
}

.dltracker-language-table th,
.dltracker-language-table td {
  padding: 7px 8px;
  border: 1px solid #d9e1e5;
  vertical-align: middle;
  text-align: left;
  white-space: nowrap;
}

.dltracker-language-table th {
  background: #edf3f6;
  color: #40545f;
}

.dltracker-language-table tr.is-best:not(.is-muted) td {
  background: #fff3c4;
}

.dltracker-language-table tr.is-muted td {
  background: #eceff1;
  color: #68757c;
}

.dltracker-language-table td small {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 4px;
  border-radius: 999px;
  background: #d7e6ee;
  color: #36586b;
  font-size: 9px;
}

.dltracker-language-table tr.is-muted td small {
  background: #fff0b0;
  color: #6c5200;
}

.dltracker-language-table button,
.dltracker-language-table select {
  min-height: 25px;
  padding: 3px 7px;
  font-size: 11px;
}

.dltracker-language-price-button,
.dltracker-language-discount-button {
  white-space: nowrap;
}

.dltracker-language-best-rate {
  color: #a14800;
  font-weight: 800;
}

.dltracker-language-retry {
  margin-top: 9px;
  padding: 5px 9px;
}

.dltracker-language-account-details {
  margin-top: 10px;
  padding: 7px 9px;
  border: 1px solid #dce4e8;
  border-radius: 7px;
  background: #fafcfd;
}

.dltracker-language-account-details summary {
  cursor: pointer;
  font-weight: 700;
}

.dltracker-language-account-details .dltracker-account-info-panel {
  margin-top: 9px;
}

.dltracker-reach-section + .dltracker-reach-section {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid #e1e7eb;
}

.dltracker-reach-section h3,
.dltracker-reach-section h4 {
  margin: 0 0 7px;
  color: #263238;
}

.dltracker-reach-section h3 {
  font-size: 14px;
}

.dltracker-reach-section h4 {
  margin-top: 10px;
  font-size: 12px;
}

.dltracker-reach-work-formula,
.dltracker-reach-formula {
  margin: 5px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: #f3f7f9;
  word-break: break-word;
}

.dltracker-reach-work-step + .dltracker-reach-work-step {
  margin-top: 4px;
}

.dltracker-reach-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 5px;
}

.dltracker-reach-row span {
  text-align: right;
}

.dltracker-reach-row.is-current-best {
  color: #24623b;
}

.dltracker-reach-muted,
.dltracker-reach-warning {
  margin: 5px 0;
  color: #69757d;
  font-size: 11px;
}

.dltracker-reach-warning {
  color: #9a5b13;
}

.dltracker-reach-order,
.dltracker-reach-recommendation,
.dltracker-reach-alternatives,
.dltracker-reach-disclaimer {
  margin-top: 7px;
  padding: 7px 8px;
  border: 1px solid #dbe4e9;
  border-radius: 7px;
  background: #fbfcfd;
}

.dltracker-reach-order summary,
.dltracker-reach-recommendation summary,
.dltracker-reach-alternatives summary,
.dltracker-reach-disclaimer summary {
  cursor: pointer;
  font-weight: 700;
}

.dltracker-reach-recommendation-table-wrap {
  margin-top: 7px;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
}

.dltracker-reach-recommendation-table {
  width: max-content;
  min-width: 100%;
  table-layout: auto;
  border-collapse: collapse;
  color: #34434c;
  font-size: clamp(9px, 1.7vw, 11px);
}

.dltracker-reach-recommendation-table th,
.dltracker-reach-recommendation-table td {
  padding: clamp(3px, 0.8vw, 6px);
  border: 1px solid #dbe4e9;
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
  overflow-wrap: normal;
  line-height: 1.35;
}

.dltracker-reach-recommendation-table th:first-child {
  text-align: left;
}

.dltracker-reach-recommendation-table thead th {
  background: #eef4f7;
}

.dltracker-reach-recommendation-discounts {
  letter-spacing: -0.02em;
  overflow-wrap: normal !important;
  word-break: keep-all;
}

.dltracker-reach-recommendation-discounts .is-strongest {
  padding: 1px 2px;
  border-radius: 3px;
  color: #6d4700;
  background: #ffd75a;
  font-weight: 800;
}

.dltracker-reach-recommendation-summary {
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #f3f7f9;
}

.dltracker-reach-recommendation-toggle {
  margin-top: 7px;
  padding: 5px 9px;
  border: 1px solid #bccbd3;
  border-radius: 6px;
  color: #3f5967;
  background: #fff;
  cursor: pointer;
  font-size: 11px;
}

.dltracker-reach-recommendation-action-cell {
  text-align: left !important;
  vertical-align: middle !important;
}

.dltracker-reach-recommendation-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  padding: 4px 8px;
  border: 1px solid #b8cbd5;
  border-radius: 5px;
  box-sizing: border-box;
  color: #315f7d;
  background: #fff;
  font: inherit;
  font-weight: 700;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}

.dltracker-reach-recommendation-action:disabled {
  color: #8a979e;
  background: #f2f5f6;
  cursor: default;
}

.dltracker-reach-alternatives h5 {
  margin: 9px 0 0;
  color: #52616b;
  font-size: 11px;
}

.dltracker-reach-order ul,
.dltracker-reach-recommendation ul,
.dltracker-reach-disclaimer ul {
  margin: 7px 0 0;
  padding-left: 20px;
}

.dltracker-reach-disclaimer {
  margin-top: 12px;
  color: #5f6b72;
  font-size: 11px;
}

.dltracker-deal-toast {
  position: fixed;
  left: 50%;
  bottom: calc(64px + env(safe-area-inset-bottom, 0px));
  z-index: 2147483646;
  max-width: min(88vw, 520px);
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(34, 96, 58, 0.96);
  color: #fff;
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.22);
  opacity: 0;
  transform: translate(-50%, 8px);
  transition: opacity 0.18s ease, transform 0.18s ease;
  pointer-events: none;
}

.dltracker-deal-toast.is-visible {
  opacity: 1;
  transform: translate(-50%, 0);
}

.dltracker-deal-toast.is-error {
  background: rgba(178, 45, 45, 0.97);
}

.${UI_CLASSNAME} .dltracker-btn {
  display: inline-flex;
  width: fit-content;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 6px;
  border: none;
  color: #fff;
  background: #2463eb;
  cursor: pointer;
  box-sizing: border-box;
}

.dltracker-cart-price-host,
.dltracker-browse-price-host {
  min-width: 0;
  max-width: 100%;
  margin: 6px 0 0;
  padding: 0;
  box-sizing: border-box;
}

.${UI_CLASSNAME}.dltracker-compact-prices {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  width: max-content;
  max-width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
  font-size: 13px;
  line-height: 1.25;
}

.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-chip,
.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-btn {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  justify-content: center;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  font: inherit;
  text-align: center;
  text-decoration: none;
  white-space: normal;
  overflow-wrap: anywhere;
}

.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-history-chip {
  flex-direction: column;
  gap: 4px;
}

.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-chip-current { background: #4c6379; }
.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-chip-normal { background: #2f7e49; }
.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-compact-trend { background: #2463eb; }
.${UI_CLASSNAME}.dltracker-compact-prices .dltracker-off-badge { font-size: 11px; }

.${UI_CLASSNAME}.dltracker-compact-prices.dltracker-detail-prices {
  width: 100%;
  margin: 10px 0 0;
}

.${UI_CLASSNAME}.dltracker-detail-prices .dltracker-chip,
.${UI_CLASSNAME}.dltracker-detail-prices .dltracker-btn {
  display: flex;
  align-items: center;
  min-height: 30px;
}

.${UI_CLASSNAME}.dltracker-compact-prices.dltracker-detail-prices .dltracker-history-chip {
  flex-direction: row;
  flex-wrap: wrap;
  gap: 6px;
}

.${UI_CLASSNAME}.dltracker-detail-prices .dltracker-off-badge {
  flex: 0 0 auto;
  white-space: nowrap;
}

/* 详情购买栏占满自身宽度；列表与购物车保留按内容收紧的价格列。 */
.dltracker-mobile-product-host .${UI_CLASSNAME}.dltracker-detail-prices .dltracker-chip,
.dltracker-mobile-product-host .${UI_CLASSNAME}.dltracker-detail-prices .dltracker-btn,
.dltracker-mobile-product-host .dltracker-language-entry-detail .dltracker-language-entry-button {
  min-height: 44px;
}

@media (max-width: 768px), (hover: none) and (pointer: coarse) {
  .${UI_CLASSNAME}.dltracker-compact-prices .dltracker-history-chip,
  .${UI_CLASSNAME}.dltracker-compact-prices .dltracker-compact-trend,
  .${UI_CLASSNAME}.dltracker-detail-prices .dltracker-chip {
    display: flex;
    align-items: center;
    min-height: 44px;
  }

  .dltracker-language-entry .dltracker-language-entry-button {
    min-height: 44px !important;
    min-width: 44px !important;
    max-width: 100% !important;
  }

  .dltracker-language-entry-cart.is-mobile-text {
    min-width: 0;
    max-width: 100%;
  }

  .dltracker-language-entry-cart.is-mobile-text .dltracker-language-entry-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 8px 4px;
    box-sizing: border-box;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}

.dltracker-cart-layout:empty,
.dltracker-browse-analysis:empty { display: none; }

.dltracker-coupon-details-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  font-size: 12px;
}

.dltracker-cart-display-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}

.${UI_CLASSNAME} .dltracker-error {
  background: #cb2f2f;
}

.dltracker-inline-host {
  margin-top: 6px;
}

.dltracker-wishlist-host {
  margin-top: 6px;
  width: 100%;
  box-sizing: border-box;
  clear: both;
}

.dltracker-cart-host {
  margin-top: 6px;
  width: 100%;
  box-sizing: border-box;
}

.${UI_CLASSNAME}.dltracker-cart-layout {
  width: 100%;
  max-width: 100%;
  margin: 7px 0 0;
  gap: 7px;
  color: #34434c;
  font-size: 11px;
}

.dltracker-cart-deal-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  align-items: stretch;
  gap: 5px;
  width: 100%;
  min-width: 0;
}

.dltracker-cart-deal-frame {
  min-width: 0;
  min-height: 32px;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin: 0;
  padding: 5px 7px;
  border: 1px solid #d5dfe5;
  border-radius: 7px;
  box-sizing: border-box;
  color: #34434c;
  background: #fff;
  font: inherit;
  line-height: 1.25;
  text-align: center;
  text-decoration: none;
  white-space: nowrap;
}

button.dltracker-cart-deal-frame,
a.dltracker-cart-deal-frame {
  cursor: pointer;
}

button.dltracker-cart-deal-frame:focus-visible,
a.dltracker-cart-deal-frame:focus-visible {
  outline: 2px solid #4f7f9d;
  outline-offset: 1px;
}

.dltracker-cart-price-frame strong {
  flex: 0 0 auto;
  font-size: 10px;
}

.dltracker-cart-deal-price {
  min-width: 0;
  font-size: 10px;
}

.dltracker-cart-deal-off {
  flex: 0 0 auto;
  padding: 1px 4px;
  border-radius: 999px;
  color: #51616b;
  background: #edf2f5;
  font-size: 10px;
  font-weight: 800;
}

.dltracker-cart-price-frame.dltracker-best-reach-gold {
  border-color: #dfb84f;
  color: #4b3a12;
  background: #fffdf6;
}

.dltracker-cart-price-frame.dltracker-best-reach-gold .dltracker-cart-deal-off {
  color: #6d4700;
  background: #ffd75a;
}

.dltracker-cart-price-frame.dltracker-best-reach-bluegray {
  border-color: #9aabb8;
  color: #34434c;
  background: #f8fafb;
}

.dltracker-cart-price-frame.dltracker-best-reach-bluegray .dltracker-cart-deal-off {
  color: #fff;
  background: #587187;
}

.dltracker-cart-status {
  padding-inline: 10px;
  font-weight: 800;
}

.dltracker-cart-status.is-needs {
  border-color: #e6bd72;
  color: #81500b;
  background: #fff4de;
}

.dltracker-cart-status.is-met,
.dltracker-cart-status.is-single {
  border-color: #9bc9aa;
  color: #24623b;
  background: #e8f5ed;
}

.dltracker-cart-status.is-loading,
.dltracker-cart-status:disabled,
.dltracker-cart-layout-loading .dltracker-cart-deal-frame {
  cursor: default;
  color: #78868e;
  background: #f5f7f8;
}

.dltracker-cart-trend {
  padding-inline: 10px;
  color: #315f7d;
  font-weight: 700;
}

.dltracker-cart-offer-section {
  width: 100%;
  min-width: 0;
}

.dltracker-cart-offer-section h4 {
  margin: 0 0 4px;
  color: #485963;
  font-size: 11px;
}

.dltracker-cart-offer-table-wrap {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
}

.dltracker-cart-offer-table {
  width: 100%;
  min-width: max-content;
  border-collapse: collapse;
  color: #3f4e56;
  background: #fff;
  font-size: 10px;
}

.dltracker-cart-offer-table th,
.dltracker-cart-offer-table td {
  padding: 4px 6px;
  border: 1px solid #dbe4e9;
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
}

.dltracker-cart-offer-table th {
  color: #53636c;
  background: #f1f5f7;
  font-weight: 700;
}

.dltracker-cart-coupon-section .dltracker-cart-offer-table td:first-child {
  color: #80500d;
  font-weight: 800;
}

.dltracker-cart-activity-section .dltracker-cart-offer-table td:first-child {
  color: #22603a;
  font-weight: 800;
}

.dltracker-cart-coupon-toggle {
  margin-top: 4px;
  padding: 0;
  border: 0;
  color: #315f7d;
  background: transparent;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.dltracker-cart-coupon-extra[hidden] {
  display: none !important;
}

.dltracker-cart-diagnostic {
  position: fixed;
  z-index: 2147483000;
  right: max(12px, env(safe-area-inset-right));
  bottom: max(12px, env(safe-area-inset-bottom));
  display: flex;
  align-items: stretch;
  flex-direction: column;
  gap: 7px;
  width: min(210px, calc(100vw - 24px));
  margin: 0;
  padding: 10px;
  color: #52616b;
  background: rgba(245, 248, 250, .98);
  border: 1px solid #d6e0e5;
  border-radius: 9px;
  box-shadow: 0 5px 22px rgba(25, 39, 47, .24);
  font-size: 12px;
  box-sizing: border-box;
}

.dltracker-cart-diagnostic button {
  padding: 6px 10px;
  color: #fff;
  background: #435a66;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}

.dltracker-cart-diagnostic button:disabled {
  opacity: .55;
  cursor: wait;
}

.dltracker-cart-diagnostic span {
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.dltracker-mobile-product-host {
  margin: 0 0 10px;
  display: block;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  clear: both;
}

.dltracker-mobile-product-host .${UI_CLASSNAME} {
  margin-top: 0;
}

.dltracker-buy-later-subtitle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dltracker-buy-later-mobile-subtitle {
  width: 100%;
  box-sizing: border-box;
}

.dltracker-buy-later-controls {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  margin-left: auto;
  flex-wrap: wrap;
}

.dltracker-buy-later-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #666;
  user-select: none;
  white-space: nowrap;
}

.dltracker-buy-later-toggle input[type="checkbox"] {
  width: 14px;
  height: 14px;
  margin: 0;
  cursor: pointer;
}

.dltracker-buy-later-mode,
.dltracker-buy-later-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #666;
  white-space: nowrap;
  margin-left: auto;
}

.dltracker-buy-later-mode.is-disabled {
  opacity: 0.55;
}

.dltracker-buy-later-mode .dltracker-buy-later-mode-select {
  height: 22px;
  max-width: min(68vw, 290px);
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid #c9c9c9;
  background: #fff;
  color: #444;
  font-size: 12px;
}

.dltracker-buy-later-filter .dltracker-offer-filter-button {
  min-height: 22px;
  border: 1px solid #c9c9c9;
  border-radius: 6px;
  padding: 0 7px;
  background: #fff;
  color: #444;
  cursor: pointer;
  font-size: 12px;
}

.dltracker-buy-later-filtered-out {
  display: none !important;
}

.dltracker-browse-account-hidden {
  display: none !important;
}

.dltracker-buy-later-mobile-section > h2.sub_lead_01,
.dltracker-buy-later-mobile-section > h2 {
  width: 100%;
}

.dltracker-buy-later-mobile-section > .dltracker-buy-later-controls {
  width: 100%;
  margin: 8px 0 0;
  margin-left: 0;
  padding: 0 10px;
  box-sizing: border-box;
  justify-content: space-between;
}

.dltracker-import-box {
  margin: 10px 0 14px;
  padding: 10px 16px;
  border: 1px solid #a3cd8d;
  border-radius: 10px;
  background: #fbf1d7;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 13px;
  color: #3d6e2a;
  width: 100%;
  box-sizing: border-box;
  overflow: visible;
}

.dltracker-import-box .dltracker-import-title {
  flex: 1 1 100%;
  width: 100%;
  line-height: 1.4;
}

.dltracker-import-box button {
  border: none;
  border-radius: 6px;
  padding: 6px 14px;
  background: #73ae52;
  font-size: 13px;
  white-space: nowrap;
  color: #fff;
  cursor: pointer;
  transition: background 0.15s;
}

.dltracker-import-box button:hover {
  background: #5e9741;
}

.dltracker-import-box button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.dltracker-import-box .dltracker-import-status {
  flex: 1 1 100%;
  width: 100%;
  margin-top: 2px;
  color: #666;
  font-size: 12px;
}

.dltracker-deal-planner {
  position: fixed;
  right: 22px;
  bottom: 80px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  z-index: 2147483000;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #2d3748;
}

.dltracker-planner-launcher,
.dltracker-planner-primary,
.dltracker-planner-secondary,
.dltracker-planner-danger,
.dltracker-planner-close,
.dltracker-planner-link-button {
  cursor: pointer;
}

.dltracker-planner-launcher {
  order: 2;
  flex-shrink: 0;
  border: none;
  border-radius: 999px;
  padding: 11px 19px;
  background: #2f855a;
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  box-shadow: 0 7px 24px rgba(0, 0, 0, 0.2);
}

.dltracker-planner-panel[hidden] {
  display: none !important;
}

.dltracker-planner-panel {
  order: 1;
  width: min(720px, calc(100vw - 32px));
  max-height: min(820px, calc(100vh - 150px));
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #cbd5e0;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.28);
}

.dltracker-planner-panel > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 16px;
  background: #276749;
  color: #fff;
  font-size: 15px;
}

.dltracker-planner-close {
  border: 0;
  padding: 0 4px;
  background: transparent;
  color: #fff;
  font-size: 25px;
  line-height: 1;
}

.dltracker-planner-body,
.dltracker-planner-result {
  padding: 14px 16px;
  overflow-y: auto;
  min-height: 0;
  overflow-wrap: anywhere;
}

.dltracker-planner-body {
  border-bottom: 1px solid #e2e8f0;
  flex: 0 0 auto;
  max-height: 35vh;
}

.dltracker-plan-selection {
  display: flex;
  align-items: center;
  gap: 8px;
  clear: both;
  padding: 8px 0;
  font-size: 13px;
  color: #276749;
  cursor: pointer;
}

.dltracker-plan-selection input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: #276749;
}

.dltracker-selected-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 10px 0;
}

.dltracker-selected-plan > summary {
  cursor: pointer;
  padding: 12px 4px;
  font-weight: 700;
}

.dltracker-selected-plan + .dltracker-selected-plan {
  border-top: 1px solid #e2e8f0;
}

.dltracker-selected-summary {
  margin: 0 0 8px;
  font-weight: 700;
}

.dltracker-planner-order .dltracker-selected-product-list,
.dltracker-selected-product-list {
  display: grid;
  gap: 12px;
  margin: 12px 0;
  padding: 0;
  list-style: none;
}

.dltracker-selected-product {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
  padding: 10px 0;
  border-bottom: 1px solid #e2e8f0;
}

.dltracker-selected-product:last-child {
  border-bottom: 0;
}

.dltracker-selected-artwork {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 96px;
  height: 76px;
  overflow: hidden;
  border-radius: 5px;
  background: #e9edf1;
  color: #718096;
  text-decoration: none;
}

.dltracker-selected-artwork img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.dltracker-selected-cover-placeholder {
  font-size: 11px;
  text-align: center;
}

.dltracker-selected-product-content {
  min-width: 0;
  overflow-wrap: anywhere;
}

.dltracker-selected-product-title {
  display: block;
  color: #234e82;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.5;
  text-decoration: none;
}

.dltracker-selected-product-title:hover {
  text-decoration: underline;
}

.dltracker-selected-product-meta,
.dltracker-selected-product-facts {
  margin: 5px 0;
  color: #526172;
  font-size: 11px;
  line-height: 1.6;
}

.dltracker-selected-product-price {
  margin: 6px 0;
  color: #22543d;
  font-size: 13px;
  font-weight: 700;
}

.dltracker-selected-product-details {
  margin-top: 4px;
  color: #6a7581;
  font-size: 10px;
}

.dltracker-selected-product-details > summary,
.dltracker-selected-extra-plan > details > summary {
  cursor: pointer;
}

.dltracker-selected-purchase-advice {
  color: #425466;
  font-size: 12px;
  line-height: 1.7;
}

.dltracker-selected-extras {
  margin-top: 20px;
  padding-top: 12px;
  border-top: 1px solid #cad4df;
}

.dltracker-selected-extras > h3,
.dltracker-selected-extra-plan > h4 {
  margin: 8px 0;
  font-size: 14px;
}

.dltracker-selected-extra-plan {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid #d6dee6;
  border-radius: 8px;
  background: #fff;
}

.dltracker-selected-extra-plan > button {
  margin-top: 12px;
}

@media (max-width: 480px) {
  .dltracker-selected-product {
    grid-template-columns: 64px minmax(0, 1fr);
    gap: 9px;
  }
  .dltracker-selected-artwork {
    width: 64px;
    height: 54px;
  }
  .dltracker-selected-product-title {
    font-size: 13px;
  }
  .dltracker-selected-extra-plan {
    padding: 8px;
  }
}

.dltracker-planner-result:empty {
  display: none;
}

.dltracker-planner-section-title {
  margin: 5px 0 9px;
  font-size: 14px;
  font-weight: 700;
}

.dltracker-planner-item,
.dltracker-planner-coupon,
.dltracker-planner-order {
  margin-bottom: 10px;
  padding: 10px;
  border: 1px solid #e2e8f0;
  border-radius: 9px;
  background: #f8fafc;
}

.dltracker-planner-item-name {
  margin-bottom: 7px;
  overflow: hidden;
  font-size: 12px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dltracker-planner-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.dltracker-planner-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  font-size: 11px;
  color: #4a5568;
}

.dltracker-planner-input {
  width: 100%;
  min-width: 0;
  height: 31px;
  box-sizing: border-box;
  border: 1px solid #cbd5e0;
  border-radius: 5px;
  padding: 4px 7px;
  background: #fff;
  color: #1a202c;
  font-size: 12px;
}

.dltracker-planner-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dltracker-planner-coupon-name {
  flex: 1;
  margin-bottom: 8px;
  font-weight: 650;
}

.dltracker-planner-coupon-name-wrap {
  flex: 1;
  min-width: 0;
}

.dltracker-planner-source-badge {
  display: inline-block;
  margin: 0 0 8px 7px;
  padding: 2px 6px;
  border-radius: 999px;
  background: #bee3f8;
  color: #2c5282;
  font-size: 10px;
  vertical-align: middle;
}

.dltracker-planner-secondary,
.dltracker-planner-danger,
.dltracker-planner-primary {
  border: 0;
  border-radius: 6px;
  padding: 7px 12px;
  color: #fff;
  font-size: 12px;
}

.dltracker-planner-secondary {
  background: #4a5568;
}

.dltracker-planner-danger {
  align-self: flex-start;
  background: #c53030;
}

.dltracker-planner-primary {
  width: 100%;
  margin-top: 5px;
  padding: 10px;
  background: #2f855a;
  font-weight: 700;
}

.dltracker-planner-primary:disabled,
.dltracker-planner-secondary:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.dltracker-planner-link-button {
  margin-top: 6px;
  border: 0;
  padding: 0;
  background: transparent;
  color: #2b6cb0;
  font-size: 11px;
}

.dltracker-planner-eligibility-title {
  margin: 9px 0 5px;
  font-size: 11px;
  font-weight: 650;
}

.dltracker-planner-checkboxes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}

.dltracker-planner-checkboxes label {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  font-size: 11px;
}

.dltracker-planner-checkboxes span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dltracker-planner-result-summary {
  margin-bottom: 10px;
  padding: 10px;
  border-radius: 8px;
  background: #c6f6d5;
  color: #22543d;
  font-size: 14px;
  font-weight: 750;
}

.dltracker-planner-order ul {
  margin: 7px 0;
  padding-left: 20px;
  font-size: 11px;
}

.dltracker-planner-order-total {
  text-align: right;
  font-size: 12px;
  font-weight: 700;
}

.dltracker-planner-warning,
.dltracker-planner-muted {
  margin: 8px 0;
  color: #975a16;
  font-size: 11px;
  line-height: 1.5;
}

@media (max-width: 900px) {
  .dltracker-cart-deal-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: 4px;
    row-gap: 1px;
    padding: 3px 0;
    border-top: 1px solid #edf1f3;
    border-bottom: 1px solid #edf1f3;
  }

  .dltracker-cart-deal-frame {
    width: 100%;
    min-height: 25px;
    justify-content: flex-start;
    gap: 3px;
    padding: 3px 4px;
    border: 0;
    border-radius: 0;
    background: transparent;
    overflow: hidden;
  }

  button.dltracker-cart-reach,
  .dltracker-cart-status {
    border-radius: 5px;
    background: #f5f8f9;
  }

  .dltracker-cart-price-frame.dltracker-best-reach-gold,
  .dltracker-cart-price-frame.dltracker-best-reach-bluegray {
    border: 0;
    background: transparent;
  }

  .dltracker-cart-status.is-needs {
    color: #81500b;
    background: #fff7e8;
  }

  .dltracker-cart-status.is-met,
  .dltracker-cart-status.is-single {
    color: #24623b;
    background: #edf7f0;
  }

  .dltracker-cart-trend {
    justify-content: flex-end;
    padding-inline: 2px;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .dltracker-cart-deal-price {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dltracker-cart-price-frame strong,
  .dltracker-cart-deal-price,
  .dltracker-cart-deal-off {
    font-size: 9px;
  }

  .dltracker-cart-status,
  .dltracker-cart-trend {
    font-size: 10px;
  }
}

@media (max-width: 768px) {
  .${UI_CLASSNAME} {
    margin-top: 6px;
    gap: 5px;
    font-size: 12px;
  }

  .dltracker-mobile-product-host .${UI_CLASSNAME} .dltracker-chip,
  .dltracker-mobile-product-host .${UI_CLASSNAME} .dltracker-btn {
    width: 100%;
    justify-content: center;
  }

  .dltracker-cart-host .${UI_CLASSNAME} .dltracker-chip,
  .dltracker-cart-host .${UI_CLASSNAME} .dltracker-btn {
    width: 100%;
    justify-content: center;
    text-align: center;
    box-sizing: border-box;
  }

  .dltracker-cart-host .${UI_CLASSNAME} .dltracker-chip-current {
    width: 100%;
    align-self: stretch;
  }

  .dltracker-cart-host .${UI_CLASSNAME} .dltracker-chip-text {
    width: auto;
    flex: 0 0 auto;
    text-align: center;
  }

  .dltracker-cart-host .${UI_CLASSNAME} .dltracker-off-badge {
    flex: 0 0 auto;
  }

  .dltracker-import-box {
    margin: 8px 0 10px;
    padding: 8px 10px;
    gap: 8px;
    border-radius: 8px;
  }

  .dltracker-wishlist-host {
    margin-top: 8px;
  }

  .dltracker-cart-host {
    margin-top: 8px;
  }

  .dltracker-mobile-product-host {
    margin: 0 0 8px;
  }

  .dltracker-buy-later-subtitle {
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 6px;
  }

  .dltracker-buy-later-controls {
    width: 100%;
    justify-content: space-between;
    margin-left: 0;
  }

  .dltracker-buy-later-mobile-section > .dltracker-buy-later-controls {
    justify-content: space-between;
  }

  .dltracker-import-box button {
    flex: 1 1 auto;
    min-width: 92px;
    padding: 8px 10px;
    font-size: 14px;
  }

  .dltracker-import-box .dltracker-import-title,
  .dltracker-import-box .dltracker-import-status {
    font-size: 12px;
  }

  .dltracker-deal-planner {
    right: 10px;
    bottom: 70px;
  }

  .dltracker-planner-panel {
    width: calc(100vw - 20px);
    max-height: calc(100vh - 150px);
  }

  .dltracker-planner-grid,
  .dltracker-planner-checkboxes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
`;
    document.head.appendChild(style);
  }

  let lastUrl = location.href;

  function onUrlChange() {
    const currentUrl = location.href;
    if (currentUrl === lastUrl) return;
    lastUrl = currentUrl;
    resetBrowseOriginalOrder();
    waitForElement(currentUrl).then(() => {
      void bootstrap();
    });
  }

  function restoreBrowseStateOnPageShow(event) {
    if (!event?.persisted) return;
    const currentUrl = location.href;
    lastUrl = currentUrl;
    resetBrowseOriginalOrder();
    if (isPurchasedWorksPage(currentUrl)) {
      void bootstrap();
      return;
    }
    waitForElement(currentUrl)
      .then(async () => {
        await bootstrap();
        await applyBrowseSortAndFilter();
      })
      .catch((error) => {
        console.warn(`[${APP_NAME}] restore browse state failed:`, error);
      });
  }

  function mutationIsInsideReachDialog(mutation) {
    const target = mutation?.target;
    const element = target instanceof Element
      ? target
      : target?.parentElement;
    if (element?.closest?.(".dltracker-reach-overlay")) return true;
    if (mutation?.type !== "childList") return false;
    const changedNodes = [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])]
      .filter((node) => node.nodeType === Node.ELEMENT_NODE);
    return changedNodes.length > 0 && changedNodes.every((node) =>
      node.matches?.(".dltracker-reach-overlay") ||
      node.closest?.(".dltracker-reach-overlay"));
  }

  function mutationIsInsideTrackerUi(mutation) {
    const trackerSelector = "[class^='dltracker-'], [class*=' dltracker-']";
    const target = mutation?.target;
    const element = target instanceof Element
      ? target
      : target?.parentElement;
    if (element?.matches?.(trackerSelector) || element?.closest?.(trackerSelector)) {
      return true;
    }
    if (mutation?.type !== "childList") return false;
    // 原站 textContent 重绘会同时移除价签和替换金额文本；不能只看
    // 被移除的助手元素，否则原生价格变化和丢失价签都不会被处理。
    const changedNodes = [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])]
      .filter((node) => node.nodeType === Node.ELEMENT_NODE ||
        node.nodeType === Node.TEXT_NODE && String(node.textContent || "").trim());
    return changedNodes.length > 0 && changedNodes.every((node) =>
      node.matches?.(trackerSelector) || node.closest?.(trackerSelector));
  }

  function installSpaListeners() {
    const originalPushState = history.pushState.bind(history);
    const originalReplaceState = history.replaceState.bind(history);

    history.pushState = function (...args) {
      originalPushState(...args);
      onUrlChange();
    };

    history.replaceState = function (...args) {
      originalReplaceState(...args);
      onUrlChange();
    };

    window.addEventListener("popstate", () => onUrlChange());
    window.addEventListener("pageshow", restoreBrowseStateOnPageShow);
    window.addEventListener("pagehide", () => releaseAccountIndexLock());
    window.addEventListener("storage", (event) => {
      if (event.key === DEAL_CACHE_STORAGE_KEY) {
        refreshSelectedPlanner();
        return;
      }
      if (event.key === ACCOUNT_INDEX_STORAGE_KEY) {
        const index = loadAccountIndex();
        refreshAccountInformationPanels();
        if (!index.indexing) {
          // 另一标签页完成或中断读取后，本页用新缓存重建优惠上下文并重算金额。
          const stamp = [
            index.updatedAt,
            index.loaded,
            index.complete,
            index.active.length,
            index.later.length,
            index.bought.length,
            // 已购页口径也会变（新增作品、页面条数变化），一并进变更戳。
            index.pageAt,
            index.pageIds?.length || 0,
          ].join("|");
          if (stamp !== lastAccountIndexStorageStamp) {
            lastAccountIndexStorageStamp = stamp;
            void recalculateAccountDealInsights()
              .catch((error) => {
                console.warn(`[${APP_NAME}] cross-tab account refresh failed:`, error);
              });
          }
        }
        return;
      }
      if (event.key === ACCOUNT_INDEX_LOCK_STORAGE_KEY) {
        const lock = loadAccountIndexLock();
        const owner = lock?.owner || "";
        if (accountIndexForeignReadActive(lock) &&
          accountLockRecordIsNewer(lock, accountLockClaim) &&
          accountIndexRefreshInFlight) {
          // 另一个页面带着更新的声明抢走了锁：本页立刻硬中断，不等下一个续约点。
          lastAccountLockOwner = owner;
          preemptAccountRead();
          return;
        }
        // 只有「换主人 / 锁被释放」才重绘；对方每次续约（只改 expiresAt）不重绘，避免刷屏。
        if (owner !== lastAccountLockOwner) {
          lastAccountLockOwner = owner;
          refreshAccountInformationPanels();
        }
      }
    });
    setInterval(() => onUrlChange(), 500);

    let domDebounceTimer = null;
    const domObserver = new MutationObserver((mutations) => {
      // 助手自身的弹窗、卡片分析和账号提醒变动不代表 DLsite 页面数据变了。
      // 忽略这些变动，避免反复启动整页增强与异步提醒重算。
      if (mutations.length && mutations.every(mutationIsInsideTrackerUi)) return;
      if (domDebounceTimer) return;
      domDebounceTimer = setTimeout(() => {
        domDebounceTimer = null;
        const currentUrl = location.href;
        if (isPurchasedWorksPage(currentUrl)) {
          // 翻页/筛选会整表替换，重新补一次史低与结算按钮。
          enhancePurchasedWorksPage();
          return;
        }
        maybeConfirmPendingCartAdd();

        if (browseNativeSortPending) {
          browseNativeSortPending = false;
          resetBrowseOriginalOrder();
          void bootstrap();
          return;
        }

        if (isProductPage(currentUrl)) {
          const host = findProductRenderHost();
          const currentMatch = location.pathname.match(/product_id\/([RBV]J\d{6,})/i);
          const id = currentMatch
            ? currentMatch[1].toUpperCase()
            : productIdFromNode(document.body);
          if (host &&
            (!host.querySelector(`.${UI_CLASSNAME}`) ||
              needsDealProcessing(host, id))) {
            void bootstrap();
          }
          return;
        }

        if (maybeBootstrapForWishlistMutation(currentUrl)) return;
        if (maybeBootstrapForCartMutation(currentUrl)) return;

        if (hasCartContainer() || hasWishlistContainer()) {
          scheduleCartBootstrap();
          return;
        }

        const browseCards = collectBrowseCards();
        if (browseCards.length &&
          !document.querySelector(".dltracker-browse-controls")) {
          const hasInsights = browseCards.some(({ id }) =>
            dealInsightById.has(String(id).toUpperCase()));
          injectBrowseControls(hasInsights);
        }
        if (browseCards.some(({ id, node }) => needsDealProcessing(node, id))) {
          void bootstrap();
        }
      }, 300);
    });
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "id", "data-cart-area", "data-area", "style"],
    });
  }

  async function start() {
    try {
      injectStyle();
      showUpdateNoticeIfNeeded();
      // 不 await：自检失败或慢都不该拖住页面。延后几秒，别跟页面渲染抢带宽。
      setTimeout(() => {
        void checkForNewVersion();
      }, 4000);
      await cleanExpiredCache();
      await restoreLanguageDialogAfterReload({ deferRender: true });
      // 委托点击与 SPA 监听必须在 bootstrap 之前装好：初始化中途挂起或失败时，
      // 已渲染的筛选/账号/隐藏按钮仍要可用。
      installDealEventListeners();
      installSpaListeners();
      await bootstrap();
      console.log(`[${APP_NAME}] userscript started (${APP_VERSION})`);
    } catch (error) {
      console.error(`[${APP_NAME}] startup failed:`, error);
    }
  }

  void start();
})();
