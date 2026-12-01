import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
function fn(name) {
  const match = source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`));
  if (!match) throw new Error(`Missing ${name}`);
  return match[0];
}
function load(names, globals = {}) {
  const sandbox = { ...globals };
  vm.runInNewContext(`${[...new Set(["safeNumber", "dealNumber", "toYen", "hasEffectiveDiscount", "isSameLanguageHistoryRecord", "isRecordNewLowest", ...names])].map(fn).join("\n")}
    globalThis.api = { ${names.join(",")} };`, sandbox);
  return sandbox.api;
}

test("历史折扣保留当时原价，持平与新低分别显示，未知现价不误判", () => {
  const { historyPricePresentation: show } = load(["historyPricePresentation"]);
  const record = { lowestPrice: 500, regularPrice: 1000 };
  assert.equal(show(record, 600).rate, 50);
  assert.equal(show(record, 600).status, "距史低 +100円");
  assert.equal(show(record, 500).status, "持平史低");
  assert.equal(show(record, 400).status, "新史低 · 比历史记录低 100円");
  assert.equal(show(record, undefined).atLowest, false);
  assert.equal(show({ ...record, discountRate: 49 }, 500).rate, 49);
  assert.equal(show({}, 500).status, "暂无史低数据");
  const translated = { id: "RJ300000", translationInfo: {
    parent_workno: "RJ200000", original_workno: "RJ100000",
  } };
  assert.equal(show({ ...record, sourceRjCode: "RJ100000" }, 500, translated).atLowest, false);
  assert.equal(show({ ...record, sourceRjCode: "RJ100000" }, 500, translated).rate, null);
  assert.equal(show({ ...record, sourceRjCode: "RJ200000" }, 500, translated).atLowest, true);
});

test("单买与凑单显示只消费报价结果，未满固定券不虚构单件价", () => {
  const { purchasePricePresentation: show } = load(["purchasePricePresentation"]);
  const product = { price: 1000, officialPrice: 2000 };
  const conditional = show({ product, bestReach: {
    singlePrice: 800, price: 400, conditional: true, requiresSpend: 0,
  } });
  assert.equal(conditional.current, 1000);
  assert.equal(conditional.single, 800);
  assert.equal(conditional.conditional, 400);
  const unmet = show({ product, bestReach: {
    singlePrice: 1000, price: 1000, conditional: false, requiresSpend: 1200,
  } });
  assert.equal(unmet.single, 1000);
  assert.equal(unmet.conditional, null);
  assert.equal(unmet.requiresSpend, 1200);
  assert.equal(show({ product, bestReach: { totalRate: 90 } }).single, 1000);
  assert.equal(show({ product: { price: 0, priceKnown: false }, bestReach: { singlePrice: 0 } }).single, undefined);
});

test("史低优先以平台价判断，与排序方式正交且关闭可恢复原站顺序", () => {
  const { compareDealSortEntries: compare, isRecordNewLowest: atLow } = load([
    "compareDealSortEntries", "isRecordNewLowest",
  ]);
  assert.equal(atLow({ lowestPrice: 500, dlwatcherCurrentPrice: 500 }, 700), false);
  assert.equal(atLow({ lowestPrice: 500, regularPrice: 1000 }, 500), true);
  assert.equal(atLow({ lowestPrice: 500, regularPrice: 1000 }, 400), true);
  assert.equal(atLow({ lowestPrice: 500, regularPrice: 500, discountRate: 0 }, 500), false);
  assert.equal(atLow({ lowestPrice: 500, dlwatcherCurrentPrice: 500 }), false);
  assert.equal(atLow({}, 500), false);
  assert.equal(atLow({ lowestPrice: 500 }, 0, { priceKnown: false }), false);
  const entries = [
    { id: "A", order: 0, isNewLowest: false, currentPrice: 1, platformDiscountRate: 99, platformDiscountExpiry: 1 },
    { id: "B", order: 1, isNewLowest: true, currentPrice: 300, platformDiscountRate: 30, platformDiscountExpiry: 30 },
    { id: "C", order: 2, isNewLowest: true, currentPrice: 200, platformDiscountRate: 40, platformDiscountExpiry: 20 },
    { id: "D", order: 3, isNewLowest: false, currentPrice: Infinity, platformDiscountRate: -1, platformDiscountExpiry: Infinity },
  ];
  const sorted = (mode, priority) => entries.toSorted((a, b) => compare(a, b, mode, priority)).map(x => x.id);
  for (const mode of ["price", "discount", "platform-expiry"]) {
    assert.deepEqual(sorted(mode, true), ["C", "B", "A", "D"]);
    assert.deepEqual(sorted(mode, false), ["A", "C", "B", "D"]);
  }
  assert.deepEqual(sorted("native", true), ["B", "C", "A", "D"]);
  assert.deepEqual(sorted("native", false), ["A", "B", "C", "D"]);
});

test("史低优先在普通列表收藏与稍后再买各自持久化", () => {
  const values = new Map();
  const globals = {
    location: { href: "browse" },
    isCartPage: url => url === "cart",
    isFavoritePage: url => url === "favorite",
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    lowestFirstRuntime: new Map(),
    LOWEST_FIRST_STORAGE_KEY: "priority",
  };
  const api = load(["lowestFirstContext", "isLowestFirstEnabled", "setLowestFirstEnabled"], globals);
  assert.equal(api.isLowestFirstEnabled(), false);
  api.setLowestFirstEnabled(true);
  assert.equal(values.get("priority-browse"), "1");
  globals.location.href = "favorite";
  assert.equal(api.isLowestFirstEnabled(), false);
  api.setLowestFirstEnabled(true);
  globals.location.href = "cart";
  assert.equal(api.isLowestFirstEnabled(), false);
  api.setLowestFirstEnabled(false);
  globals.lowestFirstRuntime.clear();
  globals.location.href = "browse";
  assert.equal(api.isLowestFirstEnabled(), true);
  globals.location.href = "favorite";
  assert.equal(api.isLowestFirstEnabled(), true);
  globals.location.href = "cart";
  assert.equal(api.isLowestFirstEnabled(), false);
});

test("DOM现价变化时人民币仍使用同次接口价格对，中位数抵抗单个异常样本", () => {
  const { enrichCartSnapshotItem: enrich, currencyRateFromProducts: rate } = load([
    "enrichCartSnapshotItem", "currencyRateFromProducts",
  ]);
  const product = enrich({ id: "RJ123456", price: 500, cnyPrice: 99 }, new Map([
    ["RJ123456", { price: 1000, cnyPrice: 42, officialPrice: 1000 }],
  ]));
  assert.equal(product.price, 500);
  assert.equal(product.currencyJpyPrice, 1000);
  assert.equal(rate([product]), 0.042);
  assert.equal(rate([
    product,
    { price: 1000, cnyPrice: 41 },
    { price: 1000, cnyPrice: 100 },
    { price: 10, cnyPrice: 100 },
  ]), 0.042);
  assert.equal(rate([{ price: 0, cnyPrice: 10 }]), null);
  assert.equal(enrich({ id: "RJ123456", price: 0, priceKnown: true }, new Map([
    ["RJ123456", { price: 1000, priceKnown: true }],
  ])).price, 0);
  assert.equal(enrich({ id: "RJ123456", price: 0, priceKnown: false }, new Map()).priceKnown, false);
});

test("购物车DOM缺少日元价格与真实0円明确区分", () => {
  const { cartCurrentPriceFromNode: read } = load(["cartCurrentPriceFromNode", "lastYenPriceFromText", "nativePriceText"], {
    firstElementBySelectors: (_, node) => node.priceHost,
    UI_CLASSNAME: "tracker", DEAL_INSIGHT_CLASSNAME: "insight",
  });
  const empty = { querySelector: () => null, getAttribute: () => null };
  assert.equal(read(empty), null);
  assert.equal(read({ ...empty, getAttribute: () => " " }), null);
  assert.equal(read({ ...empty, getAttribute: name => name === "data-price" ? "0" : null }), 0);
  assert.equal(read({ ...empty, priceHost: {
    cloneNode: () => ({ textContent: "0円", querySelectorAll: () => [] }),
  } }), 0);
});

test("详情页缺价回退不会伪造免费价格", () => {
  const globals = {
    document: { querySelector: () => null },
    location: { pathname: "/maniax/work/" },
    parseCurrentPrice: () => undefined,
  };
  const { detailProductFromDom: read } = load(["detailProductFromDom"], globals);
  assert.equal(read("RJ123456").priceKnown, false);
  globals.document.querySelector = selector => selector.includes("ga4")
    ? { getAttribute: name => name === "data-price" ? "0" : null } : null;
  assert.equal(read("RJ123456").priceKnown, true);
  assert.equal(read("RJ123456").price, 0);
});

test("浏览卡和购物车只显示紧凑现价史低与趋势", () => {
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.textContent = "";
      this.classList = { contains: () => false };
    }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); return node; }
    replaceChildren(...nodes) { this.children = nodes; }
    querySelector() { return null; }
    addEventListener() {}
    setAttribute() {}
  }
  const globals = {
    document: { createElement: tag => new Element(tag) },
    UI_CLASSNAME: "dltracker",
    shouldStackBrowseAnalysis: () => false,
    browseAnalysisSignature: () => "fixture",
    compactCouponListLabel: () => "",
    getCartOwnerItem: host => host,
    isCouponDetailsEnabled: () => false,
    latestDealContext: { cartSnapshot: { active: [], later: [] } },
    appendCartCouponTable: () => {},
    appendCartActivityTable: () => {},
  };
  const api = load([
    "historyPricePresentation", "purchasePricePresentation", "currencyRateFromProducts", "createCompactPriceTags",
    "cartLocalizedMoney", "cartFrameLocalizedMoney", "compactOff",
    "createBrowseAnalysisFrame", "createCartDealPriceFrame", "cartDealStatus", "cartDealStatusLabel",
    "renderBrowseCardAnalysis", "renderCartDealLayout",
  ], globals);
  const insight = {
    product: { id: "RJ123456", price: 1000, officialPrice: 2000 },
    bestReach: { price: 600, singlePrice: 800, conditional: true, saleRate: 50 },
    couponOptions: [], cartProducts: [],
  };
  const record = { rjCode: "RJ123456", lowestPrice: 900, regularPrice: 1800, dlwatcherUrl: "https://dlwatcher.com/work/RJ123456" };
  const text = node => [node.textContent, ...node.children.map(text)].join(" ");
  for (const render of [api.renderBrowseCardAnalysis, api.renderCartDealLayout]) {
    const host = new Element("div");
    render(host, record, insight);
    const result = text(host);
    assert.match(result, /当前\s+1,000円/);
    assert.match(result, /史低\s+900円/);
    assert.match(result, /50OFF/);
    assert.match(result, /查看价格趋势/);
    assert.doesNotMatch(result, /单买|凑单|距史低|购买建议|本次/);
  }
});
