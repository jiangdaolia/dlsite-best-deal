import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(
  new URL("../userscript/dl-price-tracker.user.js", import.meta.url),
  "utf8",
);

function functionSource(name) {
  const matched = source.match(new RegExp(
    `  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`,
  ));
  if (!matched) throw new Error(`${name} not found`);
  return matched[0];
}

const sandbox = {
  compactCouponListLabel() {
    return "";
  },
};
vm.runInNewContext(
  `${functionSource("safeNumber")}
  ${functionSource("toYen")}
  ${functionSource("dealNumber")}
  ${functionSource("dealTokens")}
  ${functionSource("dealNormalizedSite")}
  ${functionSource("dealProductIds")}
  ${functionSource("couponMatchesDealProduct")}
  ${functionSource("couponEquivalentRate")}
  ${functionSource("currencyRateFromProducts")}
  ${functionSource("bulkRuleBundle")}
  ${functionSource("bulkRuleKind")}
  ${functionSource("bulkRuleUnitPrice")}
  ${functionSource("bulkRuleGroupTotal")}
  ${functionSource("platformSubtotalWithBulkRules")}
  ${functionSource("buildDealCouponOptions")}
  ${functionSource("cartDealStatus")}
  ${functionSource("cartCouponConditionText")}
  ${functionSource("dealMoney")}
  ${functionSource("compareRecommendationOrder")}
  ${functionSource("recommendationCombinationFinalTotal")}
  ${functionSource("recommendationCombinationRate")}
  ${functionSource("spendThresholdCombinations")}
  ${functionSource("couponIsCurrent")}
  ${functionSource("highestRecommendationCoupons")}
  ${functionSource("recommendationCouponEligibility")}
  ${functionSource("targetRecommendationOffers")}
  ${functionSource("recommendationCandidateMatchesOffer")}
  ${functionSource("sortRecommendationCandidates")}
  ${functionSource("recommendationFinalPriceMap")}
  ${functionSource("recommendationPreCouponPriceMap")}
  ${functionSource("recommendationStrongestDiscountRate")}
  ${functionSource("isSameLanguageHistoryRecord")}
  ${functionSource("isRecordNewLowest")}
  ${functionSource("plannerCouponsFromDeals")}
  globalThis.reachRecommendation = {
    currencyRateFromProducts,
    platformSubtotalWithBulkRules,
    buildDealCouponOptions,
    cartDealStatus,
    cartCouponConditionText,
    dealMoney,
    spendThresholdCombinations,
    recommendationCouponEligibility,
    targetRecommendationOffers,
    recommendationCandidateMatchesOffer,
    sortRecommendationCandidates,
    recommendationFinalPriceMap,
    recommendationPreCouponPriceMap,
    recommendationStrongestDiscountRate,
    isRecordNewLowest,
    plannerCouponsFromDeals,
  };`,
  sandbox,
);

const {
  currencyRateFromProducts,
  platformSubtotalWithBulkRules,
  buildDealCouponOptions,
  cartDealStatus,
  cartCouponConditionText,
  dealMoney,
  spendThresholdCombinations,
  recommendationCouponEligibility,
  targetRecommendationOffers,
  recommendationCandidateMatchesOffer,
  sortRecommendationCandidates,
  recommendationFinalPriceMap,
  recommendationPreCouponPriceMap,
  recommendationStrongestDiscountRate,
  isRecordNewLowest,
  plannerCouponsFromDeals,
} = sandbox.reachRecommendation;

test("三种折扣只把力度最大的数值作为高亮基准", () => {
  assert.equal(recommendationStrongestDiscountRate([33, 30, 30]), 33);
  assert.equal(recommendationStrongestDiscountRate([53.1, 30, 30]), 53.1);
});

test("推荐表现在折扣按最终结算价相对原价计算", () => {
  const currentRate = (1 - 155 / 330) * 100;
  assert.ok(currentRate > 53 && currentRate < 54);
  assert.equal(recommendationStrongestDiscountRate([currentRate, 30, 30]), currentRate);
});

test("满额券优惠前总计使用平台折扣或活动后的行价格", () => {
  const prices = recommendationPreCouponPriceMap({
    currentPlan: {
      orders: [{
        lines: [
          { id: "SALE", price: 231, dealApplied: false },
          { id: "BULK", price: 132, dealApplied: true },
        ],
      }],
    },
  });
  assert.equal(prices.get("SALE") + prices.get("BULK"), 363);

  const products = ["A", "B", "C"].map((id) => ({
    id,
    price: 700,
    officialPrice: 1000,
    bulkbuyKey: "BULK",
  }));
  const subtotal = platformSubtotalWithBulkRules(products, new Map([
    ["BULK", { minCount: 3, discountRate: 60 }],
  ]));
  assert.equal(subtotal, 1200);
  const options = buildDealCouponOptions([
    coupon({
      discountType: "fixed",
      discount: 400,
      minSpend: 1200,
      minCount: 1,
    }),
  ], products[0], products, subtotal);
  assert.equal(options[0].cartSubtotal, 1200);
  assert.equal(options[0].ready, true);
});

function coupon(overrides = {}) {
  return {
    id: "C33",
    groupKey: "C33",
    conditionType: "all",
    discountType: "percent",
    discount: 33,
    maxDiscount: 0,
    minSpend: 0,
    minCount: 2,
    maxPrice: 0,
    productIds: [],
    makerIds: [],
    siteIds: [],
    customGenres: [],
    workTypes: [],
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

test("人民币换算使用有效同源样本的中位数", () => {
  const rate = currencyRateFromProducts([{
    price: 385,
    cnyPrice: 16.23,
  }, {
    price: 990,
    cnyPrice: 41.83,
  }]);

  assert.ok(Math.abs(rate - (16.23 / 385 + 41.83 / 990) / 2) < 1e-12);
  assert.equal(dealMoney(385, rate), `385円 ≈${(385 * rate).toFixed(2)}元`);
});

test("人民币换算跳过缺失和异常样本", () => {
  const current = { price: 385, cnyPrice: 16.23 };
  const cart = { price: 990, cnyPrice: 41.83 };
  assert.equal(currencyRateFromProducts([current, cart]), (16.23 / 385 + 41.83 / 990) / 2);
  assert.equal(currencyRateFromProducts([{ price: 385, cnyPrice: 0 }, cart]), 41.83 / 990);
});

test("购物车固定满减显示完整条件并合并进度", () => {
  assert.equal(cartCouponConditionText({
    discountType: "fixed",
    discount: 400,
    minSpend: 1200,
    minCount: 1,
    spendShortfall: 300,
  }), "满1200-400·还差300円");
  assert.equal(cartCouponConditionText({
    discountType: "fixed",
    discount: 400,
    minSpend: 1200,
    minCount: 1,
    spendShortfall: 0,
  }), "满1200-400·可用");
});

test("购物车状态按单买、已满足和需凑单三态判定", () => {
  assert.equal(cartDealStatus({ singleBuyOptimal: true }), "single");
  const base = {
    singleBuyOptimal: false,
    product: { bulkbuyKey: "BULK" },
    bulkRule: { minCount: 3 },
    bestReach: {
      saleRate: 30,
      bulkRate: 60,
      bestCoupon: { ready: true },
    },
  };
  assert.equal(cartDealStatus({
    ...base,
    cartProducts: [
      { bulkbuyKey: "BULK" },
      { bulkbuyKey: "BULK" },
    ],
  }), "needs");
  assert.equal(cartDealStatus({
    ...base,
    cartProducts: [
      { bulkbuyKey: "BULK" },
      { bulkbuyKey: "BULK" },
      { bulkbuyKey: "BULK" },
    ],
  }), "met");
});

test("购物车结构化人民币价优先于可能含划线原价的DOM文本", () => {
  const enrichSource = functionSource("enrichCartSnapshotItem");
  const sandbox = {};
  vm.runInNewContext(`${enrichSource}\nglobalThis.enrich = enrichCartSnapshotItem;`, sandbox);
  const item = { id: "RJ123456", price: 500, cnyPrice: 21 };
  const metadata = new Map([[item.id, { price: 1000, cnyPrice: 42 }]]);
  assert.equal(sandbox.enrich(item, metadata).cnyPrice, 42);
  assert.equal(sandbox.enrich(item, metadata).currencyJpyPrice, 1000);
  metadata.set(item.id, { cnyPrice: 42 });
  assert.equal(sandbox.enrich(item, metadata).cnyPrice, 21);
  assert.equal(sandbox.enrich(item, metadata).currencyJpyPrice, 500);
  assert.match(
    enrichSource,
    /officialPrice: metadata\.officialPrice \|\|\s*item\.officialPrice/,
  );
  assert.match(
    functionSource("enhanceDealInsights"),
    /enrichCartSnapshotItem\(item, cartMetadata\)/,
  );
});

test("候选预筛同超额时优先更少作品，最终方案另按净增支出比较", () => {
  const combinations = spendThresholdCombinations([
    { id: "A", price: 700, recommendationPrice: 460, order: 0 },
    { id: "B", price: 200, recommendationPrice: 132, order: 1 },
    { id: "C", price: 200, recommendationPrice: 132, order: 2 },
    { id: "D", price: 400, recommendationPrice: 264, order: 3 },
  ], 400);

  assert.deepEqual(Array.from(combinations[0], (item) => item.id), ["D"]);
  assert.deepEqual(Array.from(combinations[1], (item) => item.id).sort(), ["B", "C"]);
});

test("没有单部能补满时才推荐最少数量的组合", () => {
  const combinations = spendThresholdCombinations([
    { id: "A", price: 500, order: 0 },
    { id: "B", price: 400, order: 1 },
    { id: "C", price: 300, order: 2 },
    { id: "D", price: 250, order: 3 },
  ], 815);

  assert.equal(combinations[0].length, 2);
  assert.deepEqual(Array.from(combinations[0], (item) => item.id).sort(), ["A", "B"]);
});

test("同时有件数和金额门槛时可用多部作品合计补齐", () => {
  const combinations = spendThresholdCombinations([
    { id: "A", price: 900, order: 0 },
    { id: "B", price: 500, order: 1 },
    { id: "C", price: 350, order: 2 },
  ], 800, 30, 2);

  assert.ok(combinations.length > 0);
  assert.ok(combinations.every((combination) => combination.length >= 2));
  assert.ok(combinations.every((combination) =>
    combination.reduce((sum, item) => sum + item.price, 0) >= 800));
  assert.match(
    functionSource("buildBundleRecommendations"),
    /calculationUsesCoupon\(calculation, offer\.key\)/,
  );
});

test("同超额同件数时按结算价、综合OFF和原顺序排序", () => {
  const combinations = spendThresholdCombinations([
    { id: "A", price: 200, officialPrice: 400, recommendationPrice: 100, order: 0 },
    { id: "B", price: 200, officialPrice: 400, recommendationPrice: 120, order: 1 },
    { id: "C", price: 200, officialPrice: 300, recommendationPrice: 100, order: 2 },
  ], 200);

  assert.equal(combinations[0][0].id, "A");
});

test("推荐明细按优惠对象分摊券额且总计不画表格", () => {
  const prices = recommendationFinalPriceMap({
    currentPlan: {
      orders: [{
        discount: 400,
        lines: [
          { id: "A", price: 500, couponTarget: true },
          { id: "B", price: 700, couponTarget: true },
          { id: "C", price: 300, couponTarget: false },
        ],
      }],
    },
  });

  assert.equal(prices.get("A") + prices.get("B") + prices.get("C"), 1100);
  assert.equal(prices.get("C"), 300);
  assert.match(functionSource("appendRecommendationTable"), /日元 \/ 约人民币/);
  assert.match(functionSource("appendRecommendationTable"), /现在\/平台\/史低/);
  assert.match(functionSource("appendRecommendationTable"), /备注/);
  assert.match(functionSource("appendRecommendationTable"), /看详情/);
  assert.match(functionSource("appendRecommendationTable"), /加购物车/);
  assert.doesNotMatch(functionSource("appendRecommendationTable"), /本单适用优惠券/);
  assert.doesNotMatch(functionSource("appendRecommendationTable"), /本单适用平台活动/);
  assert.match(functionSource("appendRecommendationTable"), /product\.id \|\| product\.title/);
  assert.match(functionSource("appendRecommendationTable"), /recommendationMoneyLines/);
  assert.match(functionSource("appendRecommendationTable"), /appendRecommendationDiscounts/);
  assert.match(functionSource("recommendationMoneyLines"), /\$\{yen\} ≈/);
  assert.match(functionSource("appendRecommendationTable"), /recommendationRemarkLines/);
  assert.match(functionSource("appendRecommendationTable"), /appendRecommendationActions/);
  assert.doesNotMatch(functionSource("appendRecommendationTable"), /`现在 /);
  assert.match(functionSource("appendRecommendationDiscounts"), /is-strongest/);
  assert.match(source, /\.dltracker-reach-recommendation-table-wrap \{[\s\S]*?overflow-x: auto/);
  assert.match(source, /\.dltracker-reach-recommendation-table \{[\s\S]*?width: max-content/);
  assert.match(source, /\.dltracker-reach-recommendation-table \{[\s\S]*?min-width: 100%/);
  assert.match(source, /table-layout: auto/);
  assert.doesNotMatch(source, /\.dltracker-reach-recommendation-table th:nth-child/);
  assert.match(
    source,
    /\.dltracker-reach-recommendation-table th,\s*\.dltracker-reach-recommendation-table td \{[\s\S]*?text-align: left;[\s\S]*?vertical-align: middle/,
  );
  assert.match(
    source,
    /\.dltracker-reach-recommendation-action-cell \{\s*text-align: left !important;\s*vertical-align: middle !important/,
  );
  assert.match(functionSource("appendRecommendationTable"), /优惠前/);
  assert.match(functionSource("appendRecommendationTable"), /优惠后/);
  assert.match(
    functionSource("appendRecommendationTable"),
    /recommendationPreCouponPriceMap/,
  );
  assert.doesNotMatch(
    functionSource("appendRecommendationTable"),
    /dltracker-reach-recommendation-totals/,
  );
  assert.match(
    functionSource("appendRecommendationTable"),
    /dltracker-reach-recommendation-summary/,
  );
});

test("拼单表仅代理原生单件放回并把替代优惠写入备注", () => {
  const restoreSource = functionSource("restoreRecommendationToCart");
  const nativeSource = functionSource("nativeRestoreCartAction");
  const actionSource = functionSource("appendRecommendationActions");
  const pricingSource = functionSource("recommendationCandidatePricing");
  const dialogSource = functionSource("renderReachDialog");
  assert.match(
    functionSource("buyLaterOwnerForRecommendation"),
    /getBuyLaterOwnerItems/,
  );
  assert.match(nativeSource, /a\.link_move_cart, button\.link_move_cart/);
  assert.match(nativeSource, /if \(nativeClassAction\) return nativeClassAction/);
  assert.match(nativeSource, /放回购物车\|カート/);
  assert.match(restoreSource, /pendingRecommendationRestoreIds\.add\(id\)/);
  assert.match(restoreSource, /action\.click\(\)/);
  assert.doesNotMatch(restoreSource, /fetch\(|GM_xmlhttpRequest/);
  assert.match(actionSource, /target = "_blank"/);
  assert.match(actionSource, /restoreRecommendationToCart\(product\.id, add\)/);
  assert.match(pricingSource, /同档券：/);
  assert.match(functionSource("recommendationRemarkLines"), /适用活动：/);
  assert.match(dialogSource, /本组目标优惠券：/);
  assert.match(dialogSource, /本组目标平台活动：/);
});

test("史低作为推荐信息保留，不硬排除券后才划算或无历史作品", () => {
  const recommendationSource = functionSource("buildBundleRecommendations");
  assert.doesNotMatch(recommendationSource, /if \(!isRecordNewLowest\(record, product\.price\)\) return null/);
  assert.match(recommendationSource, /netAdditionalSpend: calculation\.currentBestTotal - baseline\.currentBestTotal/);
});

test("缺少史低或当前价高于史低都不合格", () => {
  assert.equal(isRecordNewLowest(null, 100), false);
  assert.equal(isRecordNewLowest({ lowestPrice: null }, 100), false);
  assert.equal(isRecordNewLowest({ lowestPrice: 99 }, 100), false);
  assert.equal(isRecordNewLowest({ lowestPrice: 100 }, 100), true);
});

test("存在名义更强券也保留合法候选，交给整单金额决定", () => {
  const target = coupon();
  const same = coupon({ id: "SAME", groupKey: "SAME" });
  const higher = coupon({ id: "HIGH", groupKey: "HIGH", discount: 50 });
  const product = { id: "RJ123456", price: 600 };

  assert.equal(
    recommendationCouponEligibility(target, [target, same], product).eligible,
    true,
  );
  assert.equal(
    recommendationCouponEligibility(target, [target, higher], product).eligible,
    true,
  );
});

test("当前作品所有适用券都可生成推荐组，不能仅按OFF预先淘汰", () => {
  const first = coupon({ id: "FIRST", groupKey: "FIRST" });
  const second = coupon({ id: "SECOND", groupKey: "SECOND" });
  const lower = coupon({ id: "LOW", groupKey: "LOW", discount: 20 });
  const offers = targetRecommendationOffers(
    [],
    [first, second, lower],
    new Map(),
    { id: "RJ123456", price: 600, officialPrice: 600 },
  );

  assert.deepEqual(Array.from(offers, (offer) => offer.key), ["FIRST", "SECOND", "LOW"]);
});

test("平台活动候选不因存在更高优惠券而排除", () => {
  const higher = coupon({ discount: 50 });
  const offer = {
    coupon: null,
    needsActivity: true,
    activityKey: "BULK-1",
  };
  assert.equal(recommendationCandidateMatchesOffer(
    { id: "RJ123456", price: 500, bulkbuyKey: "BULK-1" },
    offer,
    [higher],
  ), true);
});

test("限定范围券只推荐范围内作品", () => {
  const target = coupon({
    conditionType: "id_all",
    productIds: ["RJ111111"],
  });
  assert.equal(recommendationCouponEligibility(
    target,
    [target],
    { id: "RJ111111", price: 500 },
  ).eligible, true);
  assert.equal(recommendationCouponEligibility(
    target,
    [target],
    { id: "RJ222222", price: 500 },
  ).eligible, false);
});

test("双条件推荐要求每部候选同时命中活动和目标券", () => {
  const target = coupon({
    conditionType: "id_all",
    productIds: ["RJ111111"],
  });
  const offer = {
    coupon: target,
    needsActivity: true,
    activityKey: "BULK-1",
  };
  assert.equal(recommendationCandidateMatchesOffer(
    { id: "RJ111111", price: 500, bulkbuyKey: "BULK-1" }, offer, [target],
  ), true);
  assert.equal(recommendationCandidateMatchesOffer(
    { id: "RJ111111", price: 500, bulkbuyKey: "OTHER" }, offer, [target],
  ), false);
  assert.equal(recommendationCandidateMatchesOffer(
    { id: "RJ222222", price: 500, bulkbuyKey: "BULK-1" }, offer, [target],
  ), false);
});

test("件数候选按综合OFF、结算价和原顺序排列", () => {
  const sorted = sortRecommendationCandidates([
    { id: "A", totalRate: 70, recommendationPrice: 300, order: 0 },
    { id: "B", totalRate: 80, recommendationPrice: 400, order: 1 },
    { id: "C", totalRate: 80, recommendationPrice: 200, order: 2 },
  ]);
  assert.deepEqual(Array.from(sorted, (item) => item.id), ["C", "B", "A"]);
});

test("候选超过10部时保留全量并提供展开按钮", () => {
  const tableSource = functionSource("appendRecommendationTable");
  assert.match(tableSource, /index >= options\.collapseAfter/);
  assert.match(tableSource, /查看全部 \$\{products\.length\} 部/);
  assert.match(tableSource, /收起到前 10 部/);
});

test("即使请求理论适配，固定满减仍保留真实金额和门槛", () => {
  const coupons = plannerCouponsFromDeals([coupon({
    id: "C400",
    groupKey: "C400",
    discountType: "fixed",
    discount: 400,
    minSpend: 1200,
    minCount: 1,
    maxDiscount: 0,
    repeatable: false,
    instances: 1,
  })], [{ id: "RJ123456", price: 385 }], true);

  assert.equal(coupons[0].type, "fixed");
  assert.equal(coupons[0].minSpend, 1200);
  assert.equal(coupons[0].value, 400);
  assert.equal(coupons[0].requireAllEligible, true);
});

test("当前作品弹窗过滤不适用券并锁定背景滚动", () => {
  const dialogSource = functionSource("renderReachDialog");
  assert.match(
    dialogSource,
    /couponMatchesDealProduct\(offer\.coupon, insight\.product\)/,
  );
  assert.match(dialogSource, /比史低便宜 \$\{cartLocalizedMoney\(-historyDifference, cnyRate\)\}/);
  assert.match(dialogSource, /比史低贵 \$\{cartLocalizedMoney\(historyDifference, cnyRate\)\}/);
  assert.match(dialogSource, /与史低相同/);
  assert.match(dialogSource, /"单买比平台现价节省"/);
  assert.match(
    dialogSource,
    /cartLocalizedMoney\(Math\.max\(0, currentPrice - targetPrice\), cnyRate\)/,
  );
  assert.match(functionSource("openReachDialog"), /lockReachDialogScroll\(\)/);
  assert.match(functionSource("closeReachDialog"), /unlockReachDialogScroll\(\)/);
  assert.match(functionSource("lockReachDialogScroll"), /body\.style\.position = "fixed"/);
});

test("本次可到弹窗原子更新并忽略自身 DOM 变动", () => {
  const renderSource = functionSource("renderReachDialog");
  const observerSource = functionSource("installSpaListeners");
  assert.match(renderSource, /reachDialogDataSignature\(insight, lowestPrice, mode\)/);
  assert.match(renderSource, /dltrackerReachPending === signature/);
  assert.match(renderSource, /const renderRoot = document\.createElement\("div"\)/);
  assert.match(renderSource, /body\.replaceChildren\(\.\.\.renderRoot\.childNodes\)/);
  assert.doesNotMatch(renderSource, /body\.replaceChildren\(\)/);
  assert.match(
    observerSource,
    /mutations\.length && mutations\.every\(mutationIsInsideTrackerUi\)/,
  );
});

test("购物车突出当前价与史低，条件价单列且保留券表和活动表", () => {
  const layoutSource = functionSource("renderCartDealLayout");
  const dialogSource = functionSource("renderReachDialog");
  assert.match(layoutSource, /label: "现价"/);
  assert.match(layoutSource, /label: "单买可用"/);
  assert.match(layoutSource, /label: "凑单条件"/);
  assert.match(layoutSource, /label: "史低"/);
  assert.ok(
    layoutSource.indexOf('label: "现价"') <
      layoutSource.indexOf('label: "史低"'),
  );
  assert.match(
    layoutSource,
    /history\.atLowest[\s\S]*?\? "dltracker-best-reach-gold"/,
  );
  assert.match(layoutSource, /openReachDialog\(insight, record\.lowestPrice, "price"\)/);
  assert.match(layoutSource, /openReachDialog\(insight, record\.lowestPrice, "status"\)/);
  assert.match(functionSource("appendCartCouponTable"),
    /\["折扣", "使用条件", "可用次数", "到期（中国时间）"\]/);
  assert.match(functionSource("appendCartCouponTable"), /if \(index >= 2\)/);
  assert.match(functionSource("appendCartCouponTable"), /dltracker-cart-coupon-extra/);
  assert.match(functionSource("appendCartCouponTable"), /展开其余 \$\{insight\.couponOptions\.length - 2\} 种优惠券/);
  assert.match(functionSource("appendCartCouponTable"), /收起到前 2 种/);
  assert.match(functionSource("appendCartActivityTable"),
    /\["活动条件", "到期（中国时间）"\]/);
  assert.doesNotMatch(dialogSource, /appendOrderDetails/);
  assert.doesNotMatch(dialogSource, /自动拆单/);
  assert.match(source, /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 150px\), 1fr\)\)/);
  assert.match(
    source,
    /@media \(max-width: 900px\)[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/,
  );
  assert.match(layoutSource, /dltracker-cart-reach/);
  assert.match(layoutSource, /dltracker-cart-history/);
  assert.match(layoutSource, /dltracker-cart-platform/);
  assert.match(layoutSource, /cartFrameLocalizedMoney\(history\.lowest, cnyRate\)/);
  assert.match(
    source,
    /@media \(max-width: 900px\)[\s\S]*?\.dltracker-cart-deal-frame \{[\s\S]*?border: 0;[\s\S]*?background: transparent/,
  );
  assert.match(
    functionSource("enhanceGenericBrowseCards"),
    /if \(cartPage\) \{\s*priceHost\.querySelector\("\.dltracker-jpy-price"\)\?\.remove\(\)/,
  );
});

test("购物车价格框明确人民币为估算", () => {
  const moneySandbox = {};
  vm.runInNewContext(
    `${functionSource("toYen")}
    ${functionSource("dealNumber")}
    ${functionSource("cartFrameLocalizedMoney")}
    globalThis.format = cartFrameLocalizedMoney;`,
    moneySandbox,
  );
  assert.equal(moneySandbox.format(1078, 45.43 / 1078), "1,078円 ≈45.43元");
  assert.equal(moneySandbox.format(1078), "1,078円");
});

test("购物车优惠信息挂在完整原生作品行后且不改变原生布局", () => {
  const anchorSource = functionSource("findCartOperationAnchor");
  const hostSource = functionSource("ensureCartRenderHost");
  assert.match(
    anchorSource,
    /return \{ parent: inner\.parentElement, before: inner\.nextSibling \}/,
  );
  assert.doesNotMatch(anchorSource, /放回购物车|あとで買う/);
  assert.doesNotMatch(anchorSource, /cart_list_item_control/);
  assert.match(
    hostSource,
    /oldParent\?\.classList\.remove\("dltracker-cart-layout-parent"\)/,
  );
  assert.match(hostSource, /placement\.before !== existed/);
  assert.doesNotMatch(hostSource, /classList\.add\("dltracker-cart-layout-parent"\)/);
  assert.doesNotMatch(source, /\.dltracker-cart-layout-parent\s*\{/);
});

class ReachTestNode {
  constructor(tag = "div") {
    this.tag = tag;
    this.childNodes = [];
    this.dataset = {};
    this.isConnected = true;
    this.classList = { add() {} };
    this.ownText = "";
  }
  get textContent() { return this.ownText + this.childNodes.map((node) => node.textContent).join("\n"); }
  set textContent(value) { this.ownText = String(value); this.childNodes = []; }
  appendChild(node) { this.childNodes.push(node); return node; }
  append(...nodes) { nodes.forEach((node) => this.appendChild(node)); }
  replaceChildren(...nodes) { this.ownText = ""; this.childNodes = [...nodes]; }
  addEventListener() {}
}

function reachUiHarness({ calculation = {}, later = [] } = {}) {
  const body = new ReachTestNode();
  const captured = { shortfalls: [], discounts: [] };
  const context = {
    document: {
      querySelector: () => ({ querySelector: () => body }),
      createElement: (tag) => new ReachTestNode(tag),
      createTextNode: (text) => Object.assign(new ReachTestNode("text"), { textContent: text }),
    },
    latestDealContext: { cartSnapshot: { loaded: true, active: [{ id: "RJ123456", price: 1000 }], later }, coupons: [] },
    openReachRenderToken: 0,
    reachDialogDataSignature: () => "test",
    currencyRateFromProducts: () => null,
    contextPartialExtraReasons: () => [],
    partialReasonLabels: () => "",
    partialReasonTitle: () => "",
    cartLocalizedMoney: (value) => `${Math.round(value)}円`,
    compactCouponListLabel: (coupon) => coupon.discountType === "fixed"
      ? `满${coupon.minSpend}减${coupon.discount}` : `${coupon.discount}%OFF`,
    compactCouponCondition: (coupon) => `${coupon.minCount || 1}件起用`,
    bulkRuleLabel: (rule) => `${rule.minCount}件活动`,
    compactOff: (value) => `${Math.round(value)}OFF`,
    cartDealStatus: () => "needs",
    cartDealStatusLabel: () => "需凑单",
    calculateCartPlans: async () => calculation,
    unmetBundleOffers: () => [],
    couponMatchesDealProduct: () => true,
    cartCouponConditionText: (value) => { captured.shortfalls.push(value); return `还差${value.countShortfall}部/${value.spendShortfall}円`; },
    appendRecommendationActions() {},
    appendRecommendationDiscounts: (cell, values) => { captured.discounts.push(values); cell.textContent = values.map((value) => value.text).join("/"); },
  };
  vm.runInNewContext([
    "safeNumber", "dealNumber", "toYen", "dealMoney", "appendReachRow",
    "bestReachFormulaLines", "appendReachDisclaimer", "renderReachDialog",
    "appendRecommendationTable", "recommendationFinalPriceMap", "recommendationPreCouponPriceMap",
    "recommendationMoneyLines", "appendRecommendationCellLines", "recommendationRemarkLines",
  ].map(functionSource).join("\n") + `
    globalThis.render = renderReachDialog;
    globalThis.formula = bestReachFormulaLines;
    globalThis.table = appendRecommendationTable;
  `, context);
  return { context, body, captured };
}

test("单买公式使用真实满减金额，有条件价与单买节省/史低对比分开", async () => {
  const h = reachUiHarness();
  const insight = {
    product: { id: "RJ123456", price: 1200, officialPrice: 2000 },
    bestReach: { currentPrice: 1200, singlePrice: 800, price: 600, conditional: true,
      singleCoupon: { discountType: "fixed", minSpend: 1200, discount: 400 },
      bestCoupon: { discountType: "percent", discount: 50, minCount: 3 } },
  };
  await h.context.render(insight, 750, "price");
  assert.match(h.body.textContent, /满1200减400，实际减 400円/);
  assert.match(h.body.textContent, /单买到手价 800円/);
  assert.match(h.body.textContent, /凑单条件价 600円.*3件起用/);
  assert.match(h.body.textContent, /单买比平台现价节省\n400円/);
  assert.match(h.body.textContent, /比史低贵 50円/);
  assert.doesNotMatch(h.body.textContent, /比史低便宜|33OFF|理论最优/);
  const lines = h.context.formula({ product: { price: 800 }, bestReach: {
    currentPrice: 800, singlePrice: 800, price: 800, requiresSpend: 400,
  } });
  assert.match(lines.join("\n"), /还差 400円/);
  assert.doesNotMatch(lines.join("\n"), /凑单条件价|满 400/);
  assert.match(h.context.formula({ product: {}, bestReach: {} }).join("\n"), /暂不能报价/);
});

test("整车报价受阻只显示原因，不把缺失总价格式化成零", async () => {
  const h = reachUiHarness({ calculation: { blocked: true, currentBestTotal: null, limitations: ["活动叠加规则未确认"] } });
  await h.context.render({ product: { id: "RJ123456", price: 1000 }, bestReach: { singlePrice: 1000 } }, null, "status");
  assert.match(h.body.textContent, /暂不能报价\n活动叠加规则未确认/);
  assert.doesNotMatch(h.body.textContent, /最低总额|当前平台价合计|理论最低|距离理论/);
});

test("非穷尽方案不称全局最低，coupon类型同时显示件数与金额缺口", async () => {
  const h = reachUiHarness({ calculation: { exact: false, platformTotal: 1000, currentBestTotal: 800,
    theoreticalTotal: 800, rules: new Map(), limitations: ["候选搜索有数量上限"] } });
  h.context.unmetBundleOffers = () => [{ type: "coupon", missing: 2, missingSpend: 300,
    coupon: { discountType: "fixed", minSpend: 1200, discount: 400, minCount: 3 } }];
  await h.context.render({ product: { id: "RJ123456", price: 1000 }, bestReach: { singlePrice: 1000 } }, null, "status");
  assert.match(h.body.textContent, /不加购可行方案总额\n800円/);
  assert.match(h.body.textContent, /不保证全部组合最低/);
  assert.match(h.body.textContent, /还差2部\/300円/);
  assert.equal(h.captured.shortfalls[0].countShortfall, 2);
  assert.doesNotMatch(h.body.textContent, /理论最低|距离理论|可结算最低/);
});

test("推荐表展示不加购与加后支出，史低折扣只用历史原价", () => {
  const h = reachUiHarness();
  const parent = new ReachTestNode();
  const recommendation = {
    added: [{ id: "RJ123456", price: 1000, officialPrice: 2000, lowestPrice: 500, historyRegularPrice: 1000 }],
    total: 1500, baselineTotal: 1000, netAdditionalSpend: 500, searchLimited: true,
    calculation: { exact: true, products: [{ id: "RJ123456", price: 1000 }],
      currentPlan: { orders: [{ total: 1500, discount: 0, couponName: "实际使用券", lines: [{ id: "RJ123456", price: 1000 }] }] } },
  };
  h.context.table(parent, recommendation, null);
  assert.match(parent.textContent, /不加购总额\n1,000円/);
  assert.match(parent.textContent, /加入推荐后总额\n1,500円/);
  assert.match(parent.textContent, /多付 500円（多买 1 件）/);
  assert.match(parent.textContent, /方案实际用券\n实际使用券/);
  assert.match(parent.textContent, /不保证全部组合最低/);
  assert.equal(h.captured.discounts[0][2].rate, 50, "current regular price must not inflate historical discount to 75% off");
  recommendation.added[0].lowestPrice = null;
  h.context.table(new ReachTestNode(), recommendation, null);
  assert.equal(h.captured.discounts[1][2].text, "暂无记录");
  recommendation.total = 900;
  recommendation.netAdditionalSpend = -100;
  const saving = new ReachTestNode();
  h.context.table(saving, recommendation, null);
  assert.match(saving.textContent, /少付 100円（多买 1 件）/);
});
