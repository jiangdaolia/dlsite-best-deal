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
  const functions = ["safeNumber", "dealNumber", "toYen", "hasEffectiveDiscount", "isSameLanguageHistoryRecord", "isRecordNewLowest", ...names];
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
    this.attributes = new Map();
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
    copy.attributes = new Map(this.attributes);
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector) {
    return selector.split(",").some(part => {
      const classPattern = part.trim().match(/^\[class(\^|\*)='([^']+)'\]$/);
      if (classPattern) return classPattern[1] === "^"
        ? this.className.startsWith(classPattern[2]) : this.className.includes(classPattern[2]);
      const simple = part.trim().split(/\s+/).at(-1);
      if (simple.startsWith(".")) return simple.slice(1).split(".").every(name => this.classList.contains(name));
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

test("请求失败与未收录明确区分，有旧史低时保留金额并标缓存", () => {
  const opened = [];
  const api = load(["historyPricePresentation", "createCompactPriceTags"], {
    document: { createElement: tag => new Element(tag) }, UI_CLASSNAME: "dltracker",
    openSaleHistoryDialog: id => opened.push(id),
  });
  const failed = { rjCode: "RJ01472977", lowestPrice: null, historyStatus: "error", historyError: "Userscripts 请求接口不可用" };
  const card = api.createCompactPriceTags(failed);
  assert.match(card.textContent, /史低读取失败/);
  assert.doesNotMatch(card.textContent, /暂无史低|无折扣记录/);
  assert.match(card.querySelector(".dltracker-history-chip").title, /Userscripts/);
  card.querySelector(".dltracker-history-chip").fire("click");
  assert.deepEqual(opened, [failed.rjCode]);
  assert.equal(api.historyPricePresentation(failed, 800).status, "史低读取失败");
  assert.match(api.createCompactPriceTags({ ...failed, historyStatus: "not-found", historyError: undefined }).textContent, /暂未收录/);
  const cached = api.createCompactPriceTags({ ...failed, lowestPrice: 198, regularPrice: 1980,
    discountRate: 90, historyStale: true, lastChecked: "2026-12-01T00:00:00Z" });
  assert.match(cached.textContent, /史低 198円/);
  assert.match(cached.textContent, /90OFF · 缓存/);
  assert.match(cached.querySelector(".dltracker-history-chip").title, /2026-12-01/);
});

test("官网现价在前原价在后仍读折后价，原价独立解析且排除注入价签", () => {
  const item = new Element("li");
  const wrap = new Element("div", "n_work_price_wrap");
  const current = new Element("span", "work_price discount");
  current.textContent = "924 JPY";
  const original = new Element("del");
  original.textContent = "1,540 JPY";
  const off = new Element("span");
  off.textContent = "40%OFF";
  const injected = new Element("div", "dltracker-cart-price-host");
  const injectedOriginal = new Element("del");
  injectedOriginal.textContent = "9,999円";
  injected.textContent = "当前 777円 史低 123円";
  injected.append(injectedOriginal);
  wrap.append(current, original, off, injected);
  item.append(wrap);
  const api = load([
    "firstElementBySelectors", "nativePriceText", "lastYenPriceFromText", "cartCurrentPriceFromNode", "cartRegularPriceFromNode",
  ], { UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight" });
  assert.equal(api.cartCurrentPriceFromNode(item), 924);
  assert.equal(api.cartRegularPriceFromNode(item), 1540);
  item.setAttribute("data-official_price", "1980");
  assert.equal(api.cartRegularPriceFromNode(item), 1540, "旧data属性不覆盖新划线原价");
  item.attributes.delete("data-official_price");
  wrap.prepend(original);
  assert.equal(api.cartCurrentPriceFromNode(item), 924);
  assert.equal(api.cartRegularPriceFromNode(item), 1540);
  original.remove();
  assert.equal(api.cartRegularPriceFromNode(item), null, "单一现价不能推断0OFF");
  current.textContent = "2,420 JPY";
  assert.equal(api.cartCurrentPriceFromNode(item), 2420);
  current.textContent = "0円";
  assert.equal(api.cartCurrentPriceFromNode(item), 0);
  current.textContent = "RMB 39.60";
  assert.equal(api.cartCurrentPriceFromNode(item), null, "只剩人民币时不能拿注入价签当日元");
  item.setAttribute("data-sale-price", "924");
  item.setAttribute("data-price", "1540");
  item.setAttribute("data-official_price", "1540");
  assert.equal(api.cartCurrentPriceFromNode(item), 924);
  assert.equal(api.cartRegularPriceFromNode(item), 1540);
});

test("官网多价格节点和样式删除线原价不会覆盖现价", () => {
  const item = new Element("li");
  const original = new Element("span", "work_price site-prior");
  original.textContent = "1,540 JPY";
  original.isConnected = true;
  const current = new Element("span", "work_price");
  current.textContent = "924 JPY";
  item.append(original, current);
  const api = load([
    "firstElementBySelectors", "nativePriceText", "lastYenPriceFromText", "cartCurrentPriceFromNode", "cartRegularPriceFromNode",
  ], {
    UI_CLASSNAME: "dltracker", DEAL_INSIGHT_CLASSNAME: "insight",
    getComputedStyle: node => ({ textDecorationLine: node === original ? "line-through" : "none" }),
  });
  assert.equal(api.cartCurrentPriceFromNode(item), 924);
  assert.equal(api.cartRegularPriceFromNode(item), 1540);
  original.isConnected = false;
  original.setAttribute("style", "color:#888; text-decoration: line-through;");
  assert.equal(api.cartCurrentPriceFromNode(item), 924);
  assert.equal(api.cartRegularPriceFromNode(item), 1540);
});

test("详情价格独立标记，读取与重绘保留原生宿主和语言按钮顺序", () => {
  const location = { href: "detail" };
  let officialCurrent = 1540;
  const globals = {
    document: { createElement: tag => new Element(tag) },
    UI_CLASSNAME: "dltracker", location,
    isCartPage: () => false, isProductPage: href => href === "detail",
    parseCurrentPrice: () => officialCurrent,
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
  for (const [price, expectedClass] of [[1408, "dltracker-chip-hot"], [1399, "dltracker-chip-hot"], [1540, "dltracker-chip-normal"]]) {
    officialCurrent = price;
    api.renderPriceCard(record, host);
    assert.equal(host.querySelector(".dltracker-history-chip").classList.contains(expectedClass), true);
    assert.match(host.querySelector(".dltracker-compact-prices").textContent, /当前 1,540円/, "颜色读取官网价，来源标签仍允许延迟");
  }
  const staleOnly = api.createCompactPriceTags({ ...record, currentPrice: 1408 });
  assert.equal(staleOnly.querySelector(".dltracker-history-chip").classList.contains("dltracker-chip-hot"), false, "只有历史来源旧现价时不标橙");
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
    { id: "no-record", record: {}, current: 10, order: 0, platformDiscountRate: 99 },
    { id: "never-discounted", record: { lowestPrice: 100, regularPrice: 100, discountRate: 0 }, current: 100, order: 1, platformDiscountRate: 95 },
    { id: "discounted-before", record: { lowestPrice: 100, regularPrice: 200 }, current: 180, order: 2, platformDiscountRate: 90 },
    { id: "at-low", record: { lowestPrice: 100, regularPrice: 200 }, current: 100, order: 3, platformDiscountRate: 20 },
    { id: "new-low", record: { lowestPrice: 100, regularPrice: 200 }, current: 90, order: 4, platformDiscountRate: 30 },
    { id: "history-with-unknown-current", record: { lowestPrice: 100, regularPrice: 200 }, order: 5, platformDiscountRate: 70 },
  ].map(entry => ({ ...entry, historyRank: rank(entry.record, entry.current) }));
  assert.deepEqual(entries.map(x => x.historyRank), [2, 2, 1, 0, 0, 1]);
  assert.deepEqual(entries.toSorted((a, b) => compare(a, b, "discount", true)).map(x => x.id), [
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
    "ensureBrowsePriceRenderHost", "renderCartDealLayout", "renderBrowseCardAnalysis", "officialSortProduct",
  ], {
    document: doc, UI_CLASSNAME: "dltracker", isCouponDetailsEnabled: () => showCoupons,
    findCartPriceHost: item => item.nativePrice,
    findBrowsePriceHost: item => item.nativePrice,
    getCartOwnerItem: item => item,
    cartCurrentPriceFromNode: () => 891,
    cartRegularPriceFromNode: () => 1980,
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
