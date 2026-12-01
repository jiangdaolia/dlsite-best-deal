# DLsite 优惠助手：史低、语言比较与分单购买

这是 [jiangdaolia/dlsite-best-deal](https://github.com/jiangdaolia/dlsite-best-deal) 的改进 fork，保留 [syoius/dlTracker4TamperMonkey](https://github.com/syoius/dlTracker4TamperMonkey) 和 [Cassandra-fox/dlTracker](https://github.com/Cassandra-fox/dlTracker) 的署名与 MIT 许可证。历史价格来源为 [DLwatcher](https://dlwatcher.com/)。

## v0.7.0 开发版

本次变更尚未发布 Release。测试安装请使用当前分支的 [主脚本](userscript/dl-price-tracker.user.js)（Raw / 下载后交给 Tampermonkey、Violentmonkey 或兼容用户脚本的浏览器安装）。

更新源指向 `Reyanna0o0/dlsite-best-deal` 的最新 Release 附件，发布前不会收到这个 fork 的自动更新。为便于覆盖已有安装，保留原脚本的名称和 namespace；不要同时启用两份脚本。诊断脚本 `dlsite-coupon-reader.user.js` 不需要日常安装。

## 本次改进

- **准确价格**：固定满减按实际金额扣减；单买可用价与需要凑单的条件价分开。史低折扣使用历史原价，人民币折算明确标为约数。
- **史低优先**：浏览、收藏和稍后再买提供独立的“优先显示史低作品”开关；当前平台价达到或低于同语言史低的作品优先，组内保留低价、优惠与到期时间等排序。
- **多选分单**：在购物车和稍后再买勾选具体作品，点击“分单建议”。根据当前账号的官方优惠券和作品、活动信息，列出每单作品、活动、券及应付金额，并提供合法的单笔备选。
- **整单适用**：一单使用某张券时，全部作品都必须适用；不适用作品不能混入或用于凑门槛。券的剩余次数和活动组合条件参与计算。
- **语言识别**：兼容新版语言链接结构，区分原作品、语言版本与具体译者商品。按实际译者商品计算单买价，同语言父编号用于史低；无法读取时允许重试，不再假报“无其他语言”。

## 使用方式

1. 在 DLsite 正常登录，打开购物车。
2. 在“立即购买”或“稍后再买”作品下方勾选“加入分单计算”。
3. 打开右下方、账号按钮上方的“分单建议”，点击“计算所选作品怎么买更省”。计算只涉及已选作品，不额外加购。
4. 核对每单的作品和优惠券，在官网分别结算。脚本不会移动作品、自动套券或提交订单。

计算时会刷新超过一分钟的官方券和所选作品元数据缓存；也可主动“刷新官方优惠券”。取消选择、购物车价格变化或优惠券更新会使旧结果失效。勾选按实际商品编号保存在当前标签页会话内，排序和刷新不会把选择换成其他语言或译者。

## 计算范围

- 优惠券来自当前账号的官方接口。未知适用条件会排除并说明，不能把未识别限制视为无限制。
- 多件活动与券只有明确可叠加的证据才组合；否则给出保守方案并说明限制。
- 精确分单目前最多支持 12 件、8 种参与规划的券。更大组合只提供合法单笔报价，并明确不保证全局最优。
- 凑单建议显示不加购与加购后的总付款及净增加支出；候选搜索有上限，不保证穷尽所有加购组合。
- 史低是公开平台价格历史，不包含私人优惠券；没有历史数据不代表从未降价。最终付款以官网结算为准。

## 验证与文档

需要 Node.js 20 或更新版本：

```bash
node --check userscript/dl-price-tracker.user.js
node --check userscript/dlsite-coupon-reader.user.js
node --test tests/*.test.mjs
git diff --check
```

- [完整功能与规则](docs/FEATURES.md)
- [开发与发布约定](docs/DEVELOPMENT.md)
- [性能说明](docs/PERFORMANCE.md)

公开仓库和测试仅包含合成数据及公开语言关系，不保存账号清单、Cookie 或登录凭据。
