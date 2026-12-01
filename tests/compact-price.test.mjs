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
  const functions = ["safeNumber", "dealNumber", "toYen", "hasEffectiveDiscount", "isSameLanguageHistoryRecord", ...names];
  vm.runInNewContext(`${[...new Set(functions)].map(fn).join("\n")}\nglobalThis.api = { ${names.join(",")} };`, sandbox);
  return sandbox.api;
}

class Element {
  constructor(tag = "div", className = "") {
    this.tagName = tag.toUpperCase();
    this.className = className;
    this.children = [];
    this.dataset = {};
    this.listeners = new Map();
    this.ownText = "";
    this.classList = {
      contains: value => this.className.split(/\s+/).includes(value),
      remove: value => { this.className = this.className.split(/\s+/).filter(x => x !== value).join(" "); },
    };
  }
  get textContent() { return this.ownText + this.children.map(x => x.textContent).join(" "); }
  set textContent(value) { this.ownText = String(value); this.replaceChildren(); }
  get nextSibling() {
    return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null;
  }
  get firstChild() { return this.children[0] || null; }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  appendChild(node) {
    node.remove();
    this.children.push(node);
    node.parentElement = this;
    return node;
  }
  prepend(node) { this.insertBefore(node, this.firstChild); }
  insertBefore(node, before) {
    node.remove();
    const index = before ? this.children.indexOf(before) : -1;
    if (index < 0) this.children.push(node); else this.children.splice(index, 0, node);
    node.parentElement = this;
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
    this.parentElement = null;
  }
  replaceChildren(...nodes) {
    for (const node of this.children) node.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  cloneNode(deep) {
    const copy = new Element(this.tagName, this.className);
    copy.ownText = this.ownText;
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  matches(selector) {
    return selector.split(",").some(part => {
      const classPattern = part.trim().match(/^\[class(\^|\*)='([^']+)'\]$/);
      if (classPattern) return classPattern[1] === "^"
        ? this.className.startsWith(classPattern[2]) : this.className.includes(classPattern[2]);
      const simple = part.trim().split(/\s+/).at(-1);
      if (simple.startsWith(".")) return this.classList.contains(simple.slice(1));
      return simple.toUpperCase() === this.tagName;
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap(node => [node, ...node.querySelectorAll("*")])
      .filter(node => selector === "*" || node.matches(selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  addEventListener(type, action) { this.listeners.set(type, action); }
  fire(type) { this.listeners.get(type)?.({ preventDefault() {}, stopPropagation() {} }); }
}

test("详情价格独立标记，读取与重绘保留原生宿主和语言按钮顺序", () => {
  const location = { href: "detail" };
  const globals = {
    document: { createElement: tag => new Element(tag) },
    UI_CLASSNAME: "dltracker", location,
    isCartPage: () => false, isProductPage: href => href === "detail",
    browseRecordById: new Map(), dealInsightById: new Map(),
  };
  const api = load([
    "historyPricePresentation", "createCompactPriceTags", "renderPriceCard", "renderLoadingCard",
  ], globals);
  const host = new Element("div", "work_buy_container");
  const native = new Element("strong", "native-price");
  native.textContent = "1,540 JPY";
  const languageEntry = new Element("div", "dltracker-language-entry-detail");
  languageEntry.appendChild(new Element("button", "dltracker-language-entry-button"));
  host.append(native, languageEntry);
  api.renderLoadingCard(host);
  assert.equal(host.children[1].classList.contains("dltracker-detail-prices"), true);
  assert.equal(host.children[2], languageEntry);
  const record = { rjCode: "RJ100001", currentPrice: 1540, lowestPrice: 1408, regularPrice: 1760, discountRate: 20 };
  for (let repeat = 0; repeat < 2; repeat += 1) {
    api.renderPriceCard(record, host);
    assert.equal(host.children.length, 3);
    assert.equal(host.children[0], native);
    assert.equal(host.children[1].classList.contains("dltracker-detail-prices"), true);
    assert.equal(host.children[2], languageEntry);
    assert.equal(host.className, "work_buy_container", "不要把原生购买栏标成助手UI");
  }
  assert.equal(api.createCompactPriceTags(record).classList.contains("dltracker-detail-prices"), false);
  location.href = "browse";
  api.renderPriceCard(record, host);
  assert.equal(host.children[1].classList.contains("dltracker-detail-prices"), false);
});

test("现价读取隔离注入的日元与史低，保留原生折后价及真实零元", () => {
  const document = new Element("body");
  const price = new Element("div", "work_price");
  document.append(price);
  const native = new Element("span");
  const injected = new Element("div", "dltracker-browse-price-host");
  injected.textContent = "当前 891円 史低 198円";
  const legacy = new Element("span", "other dlcr-price");
  legacy.textContent = "88円";
  const injectedJpy = new Element("span", "dltracker-jpy-price");
  injectedJpy.textContent = "891円";
  price.append(native, injected, legacy, injectedJpy);
  const api = load([
    "nativePriceText", "lastYenPriceFromText", "parseCurrentPrice", "parseYenFromCartText", "cartCurrentPriceFromNode",
  ], {
    document, UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight",
    findProductPriceHost: () => price, firstElementBySelectors: () => price,
  });
  document.getAttribute = () => null;
  native.textContent = "RMB 39.60";
  assert.equal(api.nativePriceText(price), "RMB 39.60");
  assert.equal(api.parseCurrentPrice(), undefined);
  assert.equal(api.parseYenFromCartText(document), 0);
  assert.equal(api.cartCurrentPriceFromNode(document), null);
  assert.equal(api.nativePriceText(injected), "");
  assert.match(price.textContent, /史低 198円/); // 原 DOM 没有被净化操作改动。
  native.textContent = "1,980円 55%OFF 891円";
  assert.equal(api.parseCurrentPrice(), 891);
  assert.equal(api.parseYenFromCartText(document), 891);
  assert.equal(api.cartCurrentPriceFromNode(document), 891);
  native.textContent = "0円";
  assert.equal(api.parseCurrentPrice(), 0);
  assert.equal(api.cartCurrentPriceFromNode(document), 0);
});

test("浏览元数据失败时，原生人民币加注入史低不成为已知日元现价", async () => {
  const node = new Element("li");
  const price = new Element("div", "work_price");
  const native = new Element("span");
  const history = new Element("div", "dltracker-browse-price-host");
  history.textContent = "史低 198円";
  price.append(native, history);
  node.append(price);
  const captured = [];
  const api = load(["nativePriceText", "lastYenPriceFromText", "enhanceGenericBrowseCards"], {
    UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight",
    location: { href: "https://www.dlsite.com/maniax/", pathname: "/maniax/" },
    isCartPage: () => false,
    collectBrowseCards: () => [{ id: "RJ100001", node, cartItem: false }],
    needsDealProcessing: () => true, injectBrowseControls() {},
    ensureProductMetadataBatches: async () => new Map(), findBrowsePriceHost: () => price,
    appendJpyPrice() {}, ensureBrowseAnalysisHost: () => null, renderBrowseVoiceActors() {},
    preloadBrowseBulkRules: async () => new Map(),
    buildInsight: async product => { captured.push(product); return { product }; },
    applyBrowseSortAndFilter: async () => {}, refreshAllAccountReminders: async () => {},
    mapWithConcurrency: async () => {}, BROWSE_RENDER_CONCURRENCY: 2,
  });
  native.textContent = "RMB 39.60";
  await api.enhanceGenericBrowseCards([], []);
  assert.equal(captured.at(-1).priceKnown, false);
  assert.equal(captured.at(-1).price, 0);
  native.textContent = "1,980円 891円";
  await api.enhanceGenericBrowseCards([], []);
  assert.equal(captured.at(-1).priceKnown, true);
  assert.equal(captured.at(-1).price, 891);
  native.textContent = "0円";
  await api.enhanceGenericBrowseCards([], []);
  assert.equal(captured.at(-1).priceKnown, true);
  assert.equal(captured.at(-1).price, 0);
});

test("史低优先严格分为真实史低、曾经打折、无历史或从未打折三档", () => {
  const { historySortRank: rank, compareDealSortEntries: compare } = load([
    "historySortRank", "isRecordNewLowest", "compareDealSortEntries",
  ]);
  const entries = [
    { id: "no-record", record: {}, current: 10, order: 0, reachRank: 99 },
    { id: "never-discounted", record: { lowestPrice: 100, regularPrice: 100, discountRate: 0 }, current: 100, order: 1, reachRank: 95 },
    { id: "discounted-before", record: { lowestPrice: 100, regularPrice: 200 }, current: 180, order: 2, reachRank: 90 },
    { id: "at-low", record: { lowestPrice: 100, regularPrice: 200 }, current: 100, order: 3, reachRank: 20 },
    { id: "new-low", record: { lowestPrice: 100, regularPrice: 200 }, current: 90, order: 4, reachRank: 30 },
    { id: "history-with-unknown-current", record: { lowestPrice: 100, regularPrice: 200 }, order: 5, reachRank: 70 },
  ].map(entry => ({ ...entry, historyRank: rank(entry.record, entry.current) }));
  assert.deepEqual(entries.map(x => x.historyRank), [2, 2, 1, 0, 0, 1]);
  assert.deepEqual(entries.toSorted((a, b) => compare(a, b, "reach", true)).map(x => x.id), [
    "new-low", "at-low", "discounted-before", "history-with-unknown-current", "no-record", "never-discounted",
  ]);
  assert.deepEqual(entries.toSorted((a, b) => compare(a, b, "native", false)).map(x => x.id), entries.map(x => x.id));
});

test("优惠券显示默认关闭、跨页面记忆，切换时同步控件并原位重绘", () => {
  const stored = new Map();
  const document = new Element("body");
  document.createElement = tag => new Element(tag);
  let renders = 0;
  const globals = {
    document, couponDetailsRuntime: null, COUPON_DETAILS_STORAGE_KEY: "show-coupons",
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    rerenderAccountDealLayouts: () => { renders += 1; },
  };
  const names = ["isCouponDetailsEnabled", "setCouponDetailsEnabled", "createCouponDetailsToggle"];
  const api = load(names, globals);
  assert.equal(api.isCouponDetailsEnabled(), false);
  const first = api.createCouponDetailsToggle();
  const second = api.createCouponDetailsToggle();
  document.append(first, second);
  first.querySelector("input").checked = true;
  first.querySelector("input").fire("change");
  assert.equal(second.querySelector("input").checked, true);
  assert.equal(renders, 1);
  assert.equal(load(names, globals).isCouponDetailsEnabled(), true);
  second.querySelector("input").checked = false;
  second.querySelector("input").fire("change");
  assert.equal(first.querySelector("input").checked, false);
  assert.equal(load(names, globals).isCouponDetailsEnabled(), false);
});

test("价格标签放回原生价格列，优惠券与活动位于独立下方且不碰选品复选框", () => {
  const doc = { createElement: tag => new Element(tag) };
  let showCoupons = false;
  const api = load([
    "historyPricePresentation", "createCompactPriceTags", "ensureCartPriceRenderHost",
    "ensureBrowsePriceRenderHost", "renderCartDealLayout", "renderBrowseCardAnalysis",
  ], {
    document: doc, UI_CLASSNAME: "dltracker", isCouponDetailsEnabled: () => showCoupons,
    findCartPriceHost: item => item.nativePrice,
    findBrowsePriceHost: item => item.nativePrice,
    getCartOwnerItem: item => item,
    browseAnalysisSignature: () => "fixture",
    appendCartCouponTable: parent => parent.appendChild(new Element("table", "coupon-table")),
    appendCartActivityTable: parent => parent.appendChild(new Element("table", "activity-table")),
  });
  for (const render of [api.renderCartDealLayout, api.renderBrowseCardAnalysis]) {
    const owner = new Element("li");
    owner.nativePrice = new Element("div", "work_price");
    const originalPrice = new Element("span");
    originalPrice.textContent = "891 JPY";
    const originalAction = new Element("button");
    originalAction.textContent = "放回购物车";
    owner.nativePrice.append(originalPrice);
    const lower = new Element("div", "dltracker-cart-host");
    lower.dltrackerPriceOwner = owner;
    const selection = new Element("label", "dltracker-plan-selection");
    owner.append(owner.nativePrice, originalAction, lower, selection);
    const record = { rjCode: "RJ100001", lowestPrice: 198, regularPrice: 1980, discountRate: 90, dlwatcherUrl: "https://dlwatcher.com/work/RJ100001" };
    const insight = { product: { id: "RJ100001", price: 891 }, couponOptions: [] };
    showCoupons = false;
    render(lower, record, insight);
    assert.equal(owner.nativePrice.children[0], originalPrice);
    assert.equal(originalAction.parentElement, owner);
    assert.equal(selection.parentElement, owner);
    assert.match(owner.nativePrice.textContent, /当前 891円/);
    assert.match(owner.nativePrice.textContent, /史低 198円/);
    assert.match(owner.nativePrice.textContent, /90OFF/);
    assert.match(owner.nativePrice.textContent, /查看价格趋势/);
    assert.equal(owner.nativePrice.querySelector(".coupon-table"), null);
    assert.equal(lower.querySelector(".coupon-table"), null);
    assert.ok(lower.querySelector(".activity-table"));
    showCoupons = true;
    render(lower, record, insight);
    assert.ok(lower.querySelector(".coupon-table"));
    assert.equal(owner.nativePrice.querySelector(".coupon-table"), null);
    assert.equal(owner.nativePrice.querySelectorAll(".dltracker-compact-prices").length, 1);
  }
});
