# DL Price Tracker + DLsite 优惠助手

本项目直接基于 [syoius/dlTracker4TamperMonkey](https://github.com/syoius/dlTracker4TamperMonkey) 修改和扩展；该项目又基于 [Cassandra-fox/dlTracker](https://github.com/Cassandra-fox/dlTracker) 改写。史低和公开价格走势数据来自 [DLwatcher](https://dlwatcher.com/)。项目继续采用 MIT 许可证并保留原作者署名。

价格、语言比较与分单购买优化由 [Reyanna0o0](https://github.com/Reyanna0o0) 贡献；提交记录保留贡献者署名。

## 正式版安装

**[安装 DLsite 优惠助手 + 史低 v0.6.106](https://cdn.jsdelivr.net/gh/jiangdaolia/dlsite-best-deal@8fff2201e154dd902dea501bef47821ad5e61925/userscript/dl-price-tracker.user.js)**

安装链接固定到已发布 v0.6.106 的代码提交，避免缓存返回旧版。桌面端可使用 Tampermonkey、Violentmonkey；Via 等支持 `.user.js` 的手机浏览器可直接打开安装链接。也可从 [正式 Releases](https://github.com/jiangdaolia/dlsite-best-deal/releases) 下载 `dl-price-tracker.user.js` 附件。

自动更新与版本检查仍指向 `jiangdaolia/dlsite-best-deal`。不要同时启用两份主脚本；诊断脚本 `dlsite-coupon-reader.user.js` 不需要日常安装。

## 本 PR 待合并改进

以下新功能属于本 PR 的待合并内容，尚未包含在上面的正式版中。是否合并及后续发布版本由项目维护者决定。测试本 PR 请使用当前分支的 [主脚本](userscript/dl-price-tracker.user.js)（Raw / 下载后交给用户脚本管理器安装）。

- **紧凑价格**：沿用当前价、绿色史低与 OFF、蓝色趋势按钮的布局。主价格区只显示平台价格，优惠券表由“显示可用优惠券”开关控制，默认收起。
- **按钮适配**：详情购买栏的价格和趋势按钮等宽对齐，史低与 OFF 优先同行；手机端扩大可点区域，列表与购物车保持紧凑布局。
- **史低优先**：浏览、收藏和稍后再买提供独立的“优先显示史低作品”开关；确有降价记录且当前达到同语言史低的作品在前，曾有折扣但当前未达史低的作品随后，没有可用历史或折扣记录的作品放在最后。
- **多选分单**：在购物车和稍后再买勾选具体作品，点击“分单建议”。根据当前账号的官方优惠券和作品、活动信息，列出每单作品、活动、券及应付金额，并提供合法的单笔备选。作品列表仿照购物车显示封面与名称，购买判断与券后金额统一在这里查看。
- **整单适用**：一单使用某张券时，全部作品都必须适用；不适用作品不能混入或用于凑门槛。券的剩余次数和活动组合条件参与计算。
- **语言比较**：兼容新版语言链接结构，区分原作品、语言版本与具体译者商品。按实际译者商品的平台现价与折扣比较，不叠加优惠券；同语言父编号用于史低。无法读取时允许重试，不再假报“无其他语言”。

## 使用方式

以下使用方式适用于本 PR 的测试代码。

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
