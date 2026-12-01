import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
const block = (name) => source.match(new RegExp(`// <${name}>([\\s\\S]*?)// </${name}>`))[1];
const fn = (name) => source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
const sandbox = { Date, rules: new Map(), dealInsightById: new Map(), location: {pathname:"/maniax/"},
  bulkRuleMapForProducts: async () => sandbox.rules,
  getPriceRecord: async () => null,
  compactCouponListLabel: (coupon) => coupon.name || coupon.id,
  compactOff: (rate) => `${rate}OFF`,
};
vm.runInNewContext(`
const DEAL_PLANNER_MAX_ITEMS = 12;
const DEAL_PLANNER_MAX_COUPONS = 8;
${fn("parseNumberish")}
${block("deal-optimizer-core")}
${block("deal-insight-core")}
${fn("normalizedMetadataProduct")}
${fn("bulkRuleKind")}
${fn("bulkRuleBundle")}
${fn("bulkRuleLabel")}
${fn("plannerItemsFromProducts")}
${fn("plannerCouponsFromDeals")}
${fn("pruneDominatedPlannerCoupons")}
${fn("calculateCartPlans")}
${fn("couponIsCurrent")}
${fn("platformSubtotalWithBulkRules")}
${fn("compareRecommendationOrder")}
${fn("recommendationCombinationFinalTotal")}
${fn("recommendationCombinationRate")}
${fn("spendThresholdCombinations")}
${fn("highestRecommendationCoupons")}
${fn("recommendationCouponEligibility")}
${fn("targetRecommendationOffers")}
${fn("recommendationCandidateMatchesOffer")}
${fn("recommendationRuleForProduct")}
${fn("recommendationCouponRateAtPrice")}
${fn("recommendationCandidatePricing")}
${fn("sortRecommendationCandidates")}
${fn("safeNumber")}
${fn("hasEffectiveDiscount")}
${fn("isSameLanguageHistoryRecord")}
${fn("isRecordNewLowest")}
${fn("calculationUsesCoupon")}
${fn("productsWithRecommendationQuote")}
${fn("recommendationFinalPriceMap")}
${fn("buildBundleRecommendations")}
globalThis.api = {calculateBestReach, calculateHypotheticalPrice, isSingleBuyOptimal,
  calculateCartPlans, optimizeDealPlan, groupDealCoupons, buildDealCouponOptions,
  buildBundleRecommendations, normalizeDealCoupon, couponMatchesDealProduct, normalizedMetadataProduct};
`, sandbox);
const api = sandbox.api;
const coupon = (overrides = {}) => ({id:"C", name:"测试券", conditionType:"all",
  discountType:"percent", discount:20, minCount:1, minSpend:0, maxDiscount:0,
  instances:1, ...overrides});
const product = (id, price = 1000, overrides = {}) => ({id, price, officialPrice:price, ...overrides});

test("分单清单保留官方券名称，方便在结算页找到对应优惠券", async () => {
  sandbox.rules = new Map();
  const coupons = api.groupDealCoupons([{ coupon_id: "OFFICIAL-NAME", coupon_name: "指定作品 20%OFF（1回のみ）",
    discount_type: "rate", discount: 20, condition_type: "all", conditions: {} }]);
  const plan = await api.calculateCartPlans([product("RJ100001")], coupons);
  assert.equal(plan.currentPlan.orders[0].couponName, "指定作品 20%OFF（1回のみ）");
  assert.deepEqual(Array.from(plan.plannerCoupons[0].sourceCouponIds), ["OFFICIAL-NAME"]);
});

test("2000日元使用满1200减400精确得1600，25%券确实更低", () => {
  const item = product("RJ100001", 2000);
  const fixed = coupon({discountType:"fixed", discount:400, minSpend:1200});
  const onlyFixed = api.calculateBestReach(item, [fixed], null);
  assert.equal(onlyFixed.price, 1600);
  assert.equal(onlyFixed.singlePrice, 1600);
  const better = api.calculateBestReach(item, [fixed, coupon({id:"P25",discount:25})], null);
  assert.equal(better.singlePrice, 1500);
  assert.equal(better.bestCoupon.id, "P25");
  assert.equal(api.isSingleBuyOptimal(item, [fixed], null, onlyFixed), true);
});

test("未达满减门槛不伪造单件价，缺少金额明确保留", () => {
  const item = product("RJ100001", 385);
  const reach = api.calculateBestReach(item, [coupon({discountType:"fixed",discount:400,minSpend:1200})], null);
  assert.equal(reach.price, 385);
  assert.equal(reach.singlePrice, 385);
  assert.equal(reach.requiresSpend, 815);
});

test("未知范围及未知条件不会静默按全作品适用", () => {
  for (const raw of [
    {condition_type:""},
    {condition_type:"future_rule"},
    {condition_type:"all", conditions:{requires_membership:1}},
    {condition_type:"all", conditions:{post_condition:{count:"unknown"}}},
    {condition_type:"payment", conditions:{price_sum:[1000,2000]}},
  ]) {
    const normalized = api.normalizeDealCoupon({coupon_id:"UNKNOWN",discount_type:"rate",discount:99,...raw});
    assert.ok(normalized.ruleIssues.length > 0);
    assert.equal(api.couponMatchesDealProduct(normalized, product("RJ100001")), false);
  }
});

test("日语原作限定券不能自动用于中文译者SKU，同语言父商品可以", () => {
  const item = product("RJ200003",1000,{alternateIds:["RJ100001","RJ200002"],
    translationInfo:{original_workno:"RJ100001",parent_workno:"RJ200002"}});
  const onlyOriginal = coupon({conditionType:"id_all",productIds:["RJ100001"]});
  assert.equal(api.couponMatchesDealProduct(onlyOriginal,item),false);
  assert.equal(api.couponMatchesDealProduct({...onlyOriginal,productIds:["RJ200002"]},item),true);
});

test("官方有限使用次数按剩余量规划，耗尽券不进入组", () => {
  const raw = {coupon_id:"LIMIT",coupon_name:"有限次数",condition_type:"all",
    discount_type:"price",discount:100,is_multiple_use:true,
    limited_usage_limit:3,limited_usage_count:2};
  const groups = api.groupDealCoupons([raw]);
  assert.equal(groups[0].remainingUses,1);
  assert.equal(api.groupDealCoupons([{...raw,limited_usage_count:3}]).length,0);
});

test("多投放券保留社团和站点配对，不把范围不同的券使用次数合并", async () => {
  sandbox.rules = new Map();
  const raw = (id, maker, site) => ({coupon_id:id,coupon_name:id,
    discount_type:"price",discount:500,condition_type:"common",
    conditions:{maker_id:[maker],site_ids:[site]}});
  const coupons = api.groupDealCoupons([
    raw("X","1","girls"),raw("X","2","maniax"),
    raw("Y","1","maniax"),raw("Y","2","girls"),
  ]);
  assert.equal(coupons.length,2);
  const items = ["RJ100001","RJ100002"].map((id)=>
    product(id,1000,{makerId:"1",siteId:"girls"}));
  const result = await api.calculateCartPlans(items,coupons);
  assert.equal(result.currentBestTotal,1500);
  assert.equal(result.currentPlan.orders.filter((order)=>order.couponId).length,1);
});

test("相同复合范围的投放顺序和重复记录不影响语义归组", async () => {
  sandbox.rules = new Map();
  const raw = (id, maker, site) => ({coupon_id:id,coupon_name:id,
    discount_type:"price",discount:500,condition_type:"common",
    conditions:{maker_id:[maker],site_ids:[site]}});
  const coupons = api.groupDealCoupons([
    raw("X","1","girls"),raw("X","2","maniax"),
    raw("Y","2","maniax"),raw("Y","1","girls"),raw("Y","1","girls"),
  ]);
  assert.equal(coupons.length,1);
  assert.equal(coupons[0].remainingUses,2);
  const items = ["RJ100001","RJ100002"].map((id)=>
    product(id,1000,{makerId:"1",siteId:"girls"}));
  assert.equal((await api.calculateCartPlans(items,coupons)).currentBestTotal,1000);
});

test("不适用作品不得凑门槛，整单显示就绪也须全员适用", async () => {
  sandbox.rules = new Map();
  const items = [product("RJ100001"),product("RJ100002")];
  const restricted = coupon({conditionType:"id_all",productIds:["RJ100001"],minSpend:1500});
  const result = await api.calculateCartPlans(items,[restricted]);
  assert.equal(result.currentBestTotal,2000);
  assert.equal(result.currentPlan.orders[0].couponId,null);
  const options = api.buildDealCouponOptions([restricted],items[0],items);
  assert.equal(options[0].ready,false);
  assert.equal(options[0].incompatibleCount,1);
});

test("全员范围合法地分为活动单、20%券单和15%券单，每件恰好一次", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:60}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,1000,{bulkbuyKey:"SET"}));
  items.push(product("RJ100004"),product("RJ100005"));
  const coupons = [coupon({id:"C20",conditionType:"id_all",productIds:["RJ100004"]}),
    coupon({id:"C15",discount:15,conditionType:"id_all",productIds:["RJ100005"]})];
  const result = await api.calculateCartPlans(items,coupons);
  assert.equal(result.currentBestTotal,2850);
  assert.equal(result.currentPlan.orders.length,3);
  assert.deepEqual(Array.from(result.currentPlan.orders.flatMap((o)=>o.lines.map((l)=>l.id))).sort(),items.map((p)=>p.id).sort());
  for (const order of result.currentPlan.orders.filter((o)=>o.couponId)) {
    assert.ok(order.lines.every((l)=>l.couponTarget));
  }
  assert.equal(result.orderPlans[1].orders.length,1);
  assert.equal(result.orderPlans[1].total,3200);
});

test("未经确认活动不能叠券，明确允许后才报价叠加", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:60}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,1000,{bulkbuyKey:"SET"}));
  const unknown = await api.calculateCartPlans(items,[coupon({discount:50})]);
  assert.equal(unknown.currentBestTotal,1200);
  assert.ok(unknown.limitations.some((text)=>text.includes("叠加未经确认")));
  const confirmed = await api.calculateCartPlans(items,[coupon({discount:50,bulkStackable:true})]);
  assert.equal(confirmed.currentBestTotal,600);
});

test("达到活动条件会更贵时，无券作品也会拆单避免涨价", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:50}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,100,{officialPrice:1000,bulkbuyKey:"SET"}));
  const result = await api.calculateCartPlans(items,[]);
  assert.equal(result.singleQuote.total,1500);
  assert.equal(result.currentBestTotal,300);
  assert.equal(result.currentPlan.orders.length,2);
});

test("同价优先少订单，有限券不重复使用", async () => {
  sandbox.rules = new Map();
  const result = await api.calculateCartPlans([product("A"),product("B")],
    [coupon({discountType:"fixed",discount:400,remainingUses:1,repeatable:true})]);
  assert.equal(result.currentBestTotal,1600);
  assert.equal(result.currentPlan.orders.length,1);
});

test("大规模诚实返回单笔方案；缺失价格阻止漏件计划", async () => {
  sandbox.rules = new Map();
  const large = await api.calculateCartPlans(Array.from({length:13},(_,i)=>product(`A${i}`)),[coupon()]);
  assert.equal(large.optimality,"single-order-only");
  assert.equal(large.currentBestTotal,10400);
  assert.equal(large.orderPlans[0].orders[0].lines.length,13);
  const missing = await api.calculateCartPlans([{id:"A"}],[]);
  assert.equal(missing.blocked,true);
  assert.equal(missing.orderPlans.length,0);
});

test("作品带活动标记但规则未知时阻止虚构可行分单", async () => {
  sandbox.rules = new Map();
  sandbox.rules.unknownReasons = new Map([["UNKNOWN","活动请求未成功"]]);
  const result = await api.calculateCartPlans([product("RJ100001",1000,{bulkbuyKey:"UNKNOWN"})],[coupon()]);
  assert.equal(result.blocked,true);
  assert.equal(result.orderPlans.length,0);
  assert.equal(result.currentBestTotal,null);
  assert.ok(result.limitations[0].includes("RJ100001"));
  assert.ok(result.limitations[0].includes("活动请求未成功"));
});

test("已确认结束的活动可按普通平台现价规划", async () => {
  sandbox.rules = new Map();
  sandbox.rules.inactiveKeys = new Set(["ENDED"]);
  const result = await api.calculateCartPlans([product("RJ100001",1000,{bulkbuyKey:"ENDED"})],[coupon()]);
  assert.equal(result.blocked,undefined);
  assert.equal(result.currentBestTotal,800);
});

test("元数据缺价不能冒充免费；明确JPY零价仍合法", async () => {
  for (const raw of [{}, {price:null}, {price:""}, {price:"  "}, {currency_price:{JPY:{}}}]) {
    const item = api.normalizedMetadataProduct("RJ100001",raw);
    assert.equal(item.priceKnown,false);
    assert.equal((await api.calculateCartPlans([item],[])).blocked,true);
    assert.equal(Number.isFinite(api.calculateBestReach(item,[],null).singlePrice),false);
  }
  const free = api.normalizedMetadataProduct("RJ100001",{price:0});
  assert.equal(free.priceKnown,true);
  assert.equal((await api.calculateCartPlans([free],[])).currentBestTotal,0);
});

test("拼单比较相对于不加购最优总额的净支出，不要求有历史记录", async () => {
  sandbox.rules = new Map();
  const active = [product("RJ100001",1000)];
  const later = [product("RJ100002",200),product("RJ100003",300)];
  const recommendations = await api.buildBundleRecommendations(active,later,
    [coupon({discountType:"fixed",discount:400,minSpend:1200})],new Map(),active[0]);
  assert.ok(recommendations.length>0);
  const best = recommendations[0].alternatives[0];
  assert.equal(best.baselineTotal,1000);
  assert.equal(best.total,800);
  assert.equal(best.netAdditionalSpend,-200);
  assert.equal(best.added[0].id,"RJ100002");
  assert.equal(best.searchLimited,true);
});
