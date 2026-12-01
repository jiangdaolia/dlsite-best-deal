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

const helpers = ["safeNumber", "dealNumber", "lastYenPriceFromText", "nativePriceText",
  "cartCurrentPriceFromNode", "cartRegularPriceFromNode", "officialSortProduct", "currentPlatformDiscountRate",
  "isSameLanguageHistoryRecord", "hasEffectiveDiscount", "isRecordNewLowest", "historySortRank", "compareDealSortEntries"];

function productNode(id, current, regular, order = 0) {
  const attributes = new Map();
  if (current !== undefined) attributes.set("data-price", String(current));
  if (regular !== undefined) attributes.set("data-official_price", String(regular));
  return {
    id, dataset: { dltrackerBrowseOrder: String(order), dltrackerBuyLaterOrder: String(order) },
    classList: { toggle() {} }, getAttribute: name => attributes.get(name) ?? null,
    querySelector: () => null, querySelectorAll: () => [],
  };
}

function runtime(kind, fixtures, { records = [], delayed = false } = {}) {
  const nodes = fixtures.map((item, order) => productNode(item.id, item.domPrice, item.domRegular, order));
  const state = { mode: "discount", lowestFirst: false, enabled: true, pending: [], moves: 0 };
  const parent = { children: [...nodes], appendChild(node) {
    this.children = this.children.filter(item => item !== node);
    this.children.push(node);
    state.moves += 1;
  } };
  nodes.forEach(node => { node.parentElement = parent; });
  const sandbox = {
    console, location: { href: kind }, APP_NAME: "fixture", accountReadStopRequested: false,
    BROWSE_SORT_MODE_NATIVE: "native", UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight",
    firstElementBySelectors: () => null,
    isCartPage: () => kind === "cart", isProductPage: () => false,
    collectBrowseCards: () => nodes.map(node => ({ id: node.id, node })),
    stampBrowseOriginalOrder() {}, stampBuyLaterOriginalOrder() {},
    getBrowseSortMode: () => state.mode, getBuyLaterSortMode: () => state.mode,
    isLowestFirstEnabled: () => state.lowestFirst, isBuyLaterSortEnabled: () => state.enabled,
    getBrowseOfferFilters: () => ({}), browseCardMatchesOfferFilters: () => true,
    syncBrowseCardVisibility() {}, applyBuyLaterBundleFilter() {},
    getBuyLaterOwnerItems: () => nodes, extractRjCodeFromCartItem: node => node.id,
    restoreBuyLaterOriginalOrder: () => { parent.children = [...nodes]; },
    browseRecordById: new Map(),
    dealInsightById: new Map(fixtures.map(item => [item.id, {
      product: item.metadata ? { id: item.id, ...item.metadata } : undefined,
      bestReach: { price: item.couponPrice ?? 1, totalRate: item.couponRate ?? 90 },
    }])),
    listPriceRecords: () => delayed ? new Promise(resolve => state.pending.push(resolve)) : Promise.resolve(records),
    platformDiscountExpiryMillis: () => Infinity,
    getRecordCompareCurrentPrice() { throw new Error("History cannot supply platform current prices"); },
    calculateHypotheticalPrice() { throw new Error("Coupon prices cannot supply platform sorting"); },
  };
  vm.runInNewContext([...helpers, "applyBrowseSortAndFilter", "sortBuyLaterItems"].map(fn).join("\n") +
    "\nglobalThis.api = { officialSortProduct, currentPlatformDiscountRate, applyBrowseSortAndFilter, sortBuyLaterItems };", sandbox);
  return { ...sandbox.api, state, nodes, parent, sandbox,
    run: kind === "cart" ? sandbox.api.sortBuyLaterItems : sandbox.api.applyBrowseSortAndFilter,
    ids: () => parent.children.map(node => node.id) };
}

for (const kind of ["browse", "cart"]) {
  test(`${kind}：当前40OFF排在0OFF前，过往90OFF与90%券不能改变平台排序`, async () => {
    const h = runtime(kind, [
      { id: "RJ100001", domPrice: 1000, domRegular: 1000, metadata: { price: 100, officialPrice: 1000 }, couponRate: 90 },
      { id: "RJ100002", domPrice: 600, domRegular: 1000, metadata: { price: 1000, officialPrice: 1000 }, couponRate: 0 },
      { id: "RJ100003", domPrice: 600, domRegular: 1000, metadata: { price: 600, officialPrice: 1000 } },
    ], { records: [{ rjCode: "RJ100001", lowestPrice: 100, regularPrice: 1000, discountRate: 90, dlwatcherCurrentPrice: 100 }] });
    await h.run();
    assert.deepEqual(h.ids(), ["RJ100002", "RJ100003", "RJ100001"]);
    assert.equal(h.currentPlatformDiscountRate(h.officialSortProduct(h.nodes[0], { price: 100, officialPrice: 1000 })), 0);
    assert.equal(h.currentPlatformDiscountRate(h.officialSortProduct(h.nodes[1], { price: 1000, officialPrice: 1000 })), 40);
  });

  test(`${kind}：缺DOM时只用官方API，历史记录不能补当前价或当前原价`, async () => {
    const h = runtime(kind, [
      { id: "RJ100001", metadata: { price: 1000, officialPrice: 1000 } },
      { id: "RJ100002", metadata: { price: 600, officialPrice: 1000 } },
      { id: "RJ100003" },
    ], { records: [
      { rjCode: "RJ100001", currentPrice: 1, dlwatcherCurrentPrice: 1, regularPrice: 10000, lowestPrice: 1 },
      { rjCode: "RJ100003", currentPrice: 1, dlwatcherCurrentPrice: 1, regularPrice: 10000, lowestPrice: 1 },
    ] });
    await h.run();
    assert.deepEqual(h.ids(), ["RJ100002", "RJ100001", "RJ100003"]);
    h.state.mode = "price";
    await h.run();
    assert.deepEqual(h.ids(), ["RJ100002", "RJ100001", "RJ100003"]);
    assert.equal(h.officialSortProduct(h.nodes[2]).priceKnown, false);
  });

  test(`${kind}：现价排序使用真实0与平台价，未知最后，不使用更低的券后价`, async () => {
    const h = runtime(kind, [
      { id: "RJ100001", domPrice: 1000, domRegular: 1000, couponPrice: 1 },
      { id: "RJ100002", domPrice: 100, domRegular: 100, couponPrice: 100 },
      { id: "RJ100003", domPrice: 0, domRegular: 100, metadata: { price: 900, officialPrice: 1000 } },
      { id: "RJ100004", metadata: { price: 0, priceKnown: false, officialPrice: 100 } },
    ]);
    h.state.mode = "price";
    await h.run();
    assert.deepEqual(h.ids(), ["RJ100003", "RJ100002", "RJ100001", "RJ100004"]);
    const zero = h.officialSortProduct(h.nodes[2], { price: 900, officialPrice: 1000 });
    assert.equal(zero.priceKnown, true);
    assert.equal(h.currentPlatformDiscountRate(zero), 100);
    const unknown = h.officialSortProduct(h.nodes[3], { price: 0, priceKnown: false, officialPrice: 100 });
    assert.equal(h.currentPlatformDiscountRate(unknown), -1);
    const noRegular = h.officialSortProduct(productNode("RJ100005", 900));
    assert.equal(noRegular.officialPrice, undefined);
    assert.equal(h.currentPlatformDiscountRate(noRegular), -1, "missing original price must not be presented as confirmed 0OFF");
  });

  test(`${kind}：较早史低开关计算最后返回，也不能覆盖较新的关闭选择`, async () => {
    const history = [{ rjCode: "RJ100001", lowestPrice: 100, regularPrice: 200 }];
    const h = runtime(kind, [
      { id: "RJ100001", domPrice: 100, domRegular: 100 },
      { id: "RJ100002", domPrice: 50, domRegular: 100 },
    ], { delayed: true });
    h.state.mode = "price";
    h.state.lowestFirst = true;
    const older = h.run();
    h.state.lowestFirst = false;
    const newer = h.run();
    assert.equal(h.state.pending.length, 2);
    h.state.pending[1](history);
    await newer;
    assert.deepEqual(h.ids(), ["RJ100002", "RJ100001"]);
    const moves = h.state.moves;
    h.state.pending[0](history);
    await older;
    assert.deepEqual(h.ids(), ["RJ100002", "RJ100001"]);
    assert.equal(h.state.moves, moves, "stale completion must not rearrange the already-current list");
  });
}

test("稍后再买关闭排序后，仍在等待的旧排序不得重新排列", async () => {
  const h = runtime("cart", [
    { id: "RJ100001", domPrice: 1000, domRegular: 1000 },
    { id: "RJ100002", domPrice: 600, domRegular: 1000 },
  ], { delayed: true });
  h.parent.children.reverse();
  const pending = h.run();
  h.state.enabled = false;
  await h.run();
  assert.deepEqual(h.ids(), ["RJ100001", "RJ100002"]);
  h.state.pending[0]([]);
  await pending;
  assert.deepEqual(h.ids(), ["RJ100001", "RJ100002"]);
});

test("旧reach/lowest设置迁移到平台折扣，收藏夹未设置时仍为原站顺序", () => {
  const values = new Map();
  const sandbox = {
    location: { href: "browse" }, browseSortModeRuntime: null,
    isFavoritePage: () => sandbox.location.href === "favorite",
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    BROWSE_SORT_MODE_NATIVE: "native", BUY_LATER_SORT_MODE_DISCOUNT: "discount",
    BUY_LATER_SORT_MODE_PRICE: "price", BUY_LATER_SORT_MODE_PLATFORM_EXPIRY: "platform-expiry",
    BROWSE_SORT_MODE_STORAGE_KEY: "browse", BROWSE_SORT_MODE_FAVORITE_STORAGE_KEY: "favorite",
    BUY_LATER_SORT_MODE_STORAGE_KEY: "later",
  };
  vm.runInNewContext(["normalizeBrowseSortMode", "getBrowseSortMode", "getBuyLaterSortMode", "setBuyLaterSortMode"].map(fn).join("\n") +
    "\nglobalThis.api = { getBrowseSortMode, getBuyLaterSortMode, setBuyLaterSortMode };", sandbox);
  for (const old of ["reach", "lowest"]) {
    values.set("browse", old);
    values.set("later", old);
    assert.equal(sandbox.api.getBrowseSortMode(), "discount");
    assert.equal(sandbox.api.getBuyLaterSortMode(), "discount");
    sandbox.api.setBuyLaterSortMode(old);
    assert.equal(values.get("later"), "discount");
  }
  sandbox.location.href = "favorite";
  assert.equal(sandbox.api.getBrowseSortMode(), "native", "other pages' legacy settings do not change a new favorite list");
  values.set("favorite", "reach");
  assert.equal(sandbox.api.getBrowseSortMode(), "discount");
  values.set("favorite", "price");
  assert.equal(sandbox.api.getBrowseSortMode(), "price");
});
