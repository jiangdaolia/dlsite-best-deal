import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
function fn(name) {
  const result = source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`));
  if (!result) throw new Error(`Missing ${name}`);
  return result[0];
}

const text = (value) => ({ nodeType: 3, textContent: value, parentElement: null });
class Element {
  constructor(className = "") {
    this.nodeType = 1;
    this.className = className;
    this.children = [];
    this.parentElement = null;
  }
  matches(selector) {
    if (selector.includes("[class^='dltracker-']")) return this.className.split(/\s+/).some((name) => name.startsWith("dltracker-"));
    return selector.startsWith(".") && this.className.split(/\s+/).includes(selector.slice(1));
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches?.(selector)) return node;
    return null;
  }
  append(...nodes) {
    for (const node of nodes) { node.parentElement = this; this.children.push(node); }
  }
  get textContent() { return this.children.map((node) => node.textContent).join(""); }
  set textContent(value) {
    const removedNodes = [...this.children];
    for (const node of removedNodes) node.parentElement = null;
    this.children = [];
    if (value) this.append(text(value));
    this.lastMutation = { type: "childList", target: this, removedNodes, addedNodes: [...this.children] };
  }
  querySelector(selector) {
    const parts = selector.split(" ");
    for (const child of this.children) {
      if (!(child instanceof Element)) continue;
      if (child.matches(parts.at(-1)) && (parts.length === 1 || child.parentElement?.closest(parts[0]))) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

function runtime() {
  const item = new Element("cart_list_item");
  const nativePrice = new Element("work_price");
  nativePrice.append(text("1000円"));
  const lowerHost = new Element("dltracker-cart-host");
  const analysis = new Element("dltracker dltracker-cart-layout");
  lowerHost.append(analysis);
  item.append(nativePrice, lowerHost);
  const state = { scheduled: 0, historyReads: 0, renders: 0, saves: [], price: 1000 };
  const renderPrice = () => {
    const priceHost = new Element("dltracker-cart-price-host");
    const compact = new Element("dltracker dltracker-compact-prices");
    compact.append(text("史低 200円"));
    priceHost.append(compact);
    nativePrice.append(priceHost);
    return priceHost;
  };
  const originalPriceHost = renderPrice();
  const no = () => {};
  const sandbox = {
    Element, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 }, console, document: {},
    UI_CLASSNAME: "dltracker", APP_NAME: "fixture", CART_RENDER_CONCURRENCY: 1,
    lastCartSnapshotFingerprint: "1000", browseRecordById: new Map(),
    isCartPage: () => true, removeStaleCartEnhancements: no, ensureAccountReadFab: no,
    injectSelectedPlannerChoices: no, injectBuyLaterSortToggle: no, injectDealPlanner: no,
    injectCartLanguageEntries: no, sortBuyLaterItems: async () => {},
    cartSnapshotFromRoot: () => ({ active: [{ id: "RJ100001", price: state.price }], later: [] }),
    cartSnapshotFingerprint: (snapshot) => String(snapshot.active[0].price),
    saveCartSnapshot: (snapshot) => state.saves.push(snapshot), updateAccountIndexCart: no,
    getCartItems: () => [item], isRenderableCartItem: () => true,
    needsDealProcessing: () => false, collectBrowseCards: () => [],
    scheduleCartBootstrap: () => { state.scheduled += 1; },
    ensureCartRenderHost: () => lowerHost, extractRjCodeFromCartItem: () => "RJ100001",
    isValidRjCode: () => true, extractFallbackRjCodesFromCartItem: () => [], renderLoadingCard: no,
    buildOrUpdateRecord: async () => { state.historyReads += 1; return { rjCode: "RJ100001", lowestPrice: 200 }; },
    renderPriceCard: () => { state.renders += 1; renderPrice(); },
    mapWithConcurrency: async (values, _limit, callback) => Promise.all(values.map(callback)),
  };
  vm.runInNewContext(["mutationIsInsideTrackerUi", "maybeBootstrapForCartMutation", "enhanceCartItems"].map(fn).join("\n") +
    "\nglobalThis.api = {mutationIsInsideTrackerUi, maybeBootstrapForCartMutation, enhanceCartItems};", sandbox);
  return { ...sandbox.api, state, nativePrice, lowerHost, analysis, originalPriceHost };
}

test("原生价格 textContent 替换同时删除助手价签时仍更新快照并调度重算", () => {
  const h = runtime();
  h.nativePrice.textContent = "1200円";
  h.state.price = 1200;
  assert.equal(h.mutationIsInsideTrackerUi(h.nativePrice.lastMutation), false);
  h.maybeBootstrapForCartMutation("cart");
  assert.equal(h.state.scheduled, 1);
  assert.equal(h.state.saves[0].active[0].price, 1200);
});

test("原生等价重绘后下方分析卡仍在也恢复独立价签，恢复完成不重复增强", async () => {
  const h = runtime();
  h.nativePrice.textContent = "1000円";
  assert.equal(h.mutationIsInsideTrackerUi(h.nativePrice.lastMutation), false);
  assert.equal(h.lowerHost.querySelector(".dltracker"), h.analysis);
  h.maybeBootstrapForCartMutation("cart");
  assert.equal(h.state.scheduled, 1, "unchanged price still repairs a missing independent price host");
  assert.equal(h.state.saves.length, 0, "equivalent redraw does not pretend the cart amount changed");
  await h.enhanceCartItems();
  assert.equal(h.state.renders, 1, "existing lower analysis does not skip missing price tags");
  assert.ok(h.nativePrice.querySelector(".dltracker-cart-price-host .dltracker-compact-prices"));
  h.maybeBootstrapForCartMutation("cart");
  await h.enhanceCartItems();
  assert.equal(h.state.scheduled, 1);
  assert.equal(h.state.renders, 1);
  assert.equal(h.state.historyReads, 1);
});

test("助手宿主插入替换、内部文字更新和弹窗变化仍被忽略，避免自身重算循环", () => {
  const h = runtime();
  const nextHost = new Element("dltracker-cart-price-host");
  assert.equal(h.mutationIsInsideTrackerUi({ type: "childList", target: h.nativePrice,
    addedNodes: [nextHost], removedNodes: [] }), true);
  assert.equal(h.mutationIsInsideTrackerUi({ type: "childList", target: h.nativePrice,
    addedNodes: [nextHost, text(" \n")], removedNodes: [h.originalPriceHost] }), true);
  h.originalPriceHost.textContent = "史低 300円";
  assert.equal(h.mutationIsInsideTrackerUi(h.originalPriceHost.lastMutation), true);
  const overlay = new Element("dltracker-reach-overlay");
  assert.equal(h.mutationIsInsideTrackerUi({ type: "childList", target: new Element(),
    addedNodes: [], removedNodes: [overlay] }), true);
  assert.equal(h.mutationIsInsideTrackerUi({ type: "childList", target: h.nativePrice,
    addedNodes: [text("1200円")], removedNodes: [overlay, text("1000円")] }), false);
});

test("购物车重算本行与整车使用同一原生价，保留汇率价格对并区别零价和未知", async () => {
  const cached = { id: "RJ100001", price: 1000, priceKnown: true, officialPrice: 2000,
    cnyPrice: 45, title: "fixture", siteId: "girls" };
  let nativeText = "900円";
  let cartItem = true;
  let currentInsight;
  const captures = [];
  const renders = [];
  const priceHost = {
    querySelector: () => null,
    cloneNode: () => ({ textContent: nativeText, matches: () => false, querySelectorAll: () => [] }),
  };
  const host = {};
  const card = { querySelector: (selector) => selector === ".dltracker-cart-host" ? host : null,
    getAttribute: () => null };
  const no = () => {};
  const sandbox = {
    console, location: { href: "cart", pathname: "/girls/cart" },
    UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight", APP_NAME: "fixture",
    BROWSE_RENDER_CONCURRENCY: 1, browseRecordById: new Map(),
    isCartPage: () => cartItem, needsDealProcessing: () => true,
    collectBrowseCards: () => [{ id: cached.id, node: card, cartItem }],
    injectBrowseControls: no, ensureProductMetadataBatches: async () => new Map([[cached.id, cached]]),
    findBrowsePriceHost: () => priceHost, firstElementBySelectors: () => priceHost,
    appendJpyPrice: no, ensureBrowseAnalysisHost: () => null, renderBrowseVoiceActors: no,
    preloadBrowseBulkRules: async () => new Map(),
    buildInsight: async (product, _coupons, products) => {
      captures.push({ product, products });
      currentInsight = { product };
      return currentInsight;
    },
    renderCartDealLayout: (_host, _record, insight) => renders.push(insight.product.price),
    renderPriceCard: () => renders.push(currentInsight.product.price),
    applyBrowseSortAndFilter: async () => {}, refreshAllAccountReminders: async () => {},
    mapWithConcurrency: async (values, _limit, callback) => Promise.all(values.map(callback)),
    buildOrUpdateRecord: async () => ({ rjCode: cached.id, lowestPrice: 200 }), markDealProcessed: no,
  };
  vm.runInNewContext(["dealNumber", "enrichCartSnapshotItem", "currencyRateFromProducts", "nativePriceText",
    "lastYenPriceFromText", "cartCurrentPriceFromNode", "enhanceGenericBrowseCards"].map(fn).join("\n") +
    "\nglobalThis.run = enhanceGenericBrowseCards; globalThis.rate = currencyRateFromProducts;", sandbox);
  await sandbox.run([], [{ id: cached.id, price: 900, priceKnown: true }]);
  assert.equal(captures.at(-1).product.price, 900);
  assert.equal(captures.at(-1).products[0].price, 900);
  assert.deepEqual(renders, [900, 900], "both local analysis and later history rendering retain the new quote");
  assert.equal(captures.at(-1).product.currencyJpyPrice, 1000);
  assert.equal(sandbox.rate([captures.at(-1).product]), 0.045);
  assert.equal(cached.price, 1000, "a DOM update does not mutate the metadata response or its currency pair");

  nativeText = "0円";
  await sandbox.run([], [{ id: cached.id, price: 0, priceKnown: true }]);
  assert.equal(captures.at(-1).product.price, 0);
  assert.equal(captures.at(-1).products[0].price, 0);

  nativeText = "RMB 45.00";
  await sandbox.run([], [{ id: cached.id, price: 0, priceKnown: false }]);
  assert.equal(captures.at(-1).product.price, 1000, "CNY-only native price needs the metadata JPY quote");
  assert.equal(captures.at(-1).products[0].price, 1000);

  cartItem = false;
  nativeText = "900円";
  await sandbox.run([], []);
  assert.equal(captures.at(-1).product.price, 1000, "non-cart browse cards keep metadata priority");
});
