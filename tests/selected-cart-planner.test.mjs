import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
const core = source.match(/\/\/ <selected-cart-planner>([\s\S]*?)\/\/ <\/selected-cart-planner>/)[1];

function harness(overrides = {}) {
  const values = new Map();
  const result = {
    textContent: "", childNodes: [],
    replaceChildren() { this.textContent = ""; this.childNodes = []; },
    appendChild(node) { this.childNodes.push(node); this.textContent += node.textContent; },
  };
  const root = { dataset: {}, querySelector: () => result };
  const products = [
    { id: "RJ01248673", title: "简中译者商品", price: 1000, officialPrice: 1000, onSale: true },
    { id: "RJ01248674", title: "繁中商品", price: 800, officialPrice: 800, onSale: true },
  ];
  const state = { quoteCalls: [], couponReads: [], rendered: null, refreshes: 0 };
  const fetchedAt = Date.now() - 120000;
  const sandbox = {
    console, Date, Map, Set, URL,
    location: { origin: "https://www.dlsite.com" },
    dealPlainText: (value) => String(value || "").trim(),
    languageDetailUrl: (id, child) => `https://www.dlsite.com/maniax/work/=/product_id/${id}.html${child ? `?translation=${child}` : ""}`,
    languageDisplayName: (value) => value,
    getPriceRecord: async () => null,
    isSameLanguageHistoryRecord: () => true,
    currentAccountKey: () => "account-example",
    quickHash: (value) => value,
    sessionStorage: { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) },
    document: { createElement: () => ({ textContent: "" }) },
    cartSnapshotFromRoot: () => ({ active: [products[0]], later: [products[1]] }),
    ensureProductMetadataBatches: async () => new Map(products.map((product) => [product.id, product])),
    loadDealCache: () => ({ coupons: { loaded: true, fetchedAt } }),
    ensureDealCoupons: async (force) => { state.couponReads.push(force); return [{ coupon_id: "official" }]; },
    groupDealCoupons: (raw) => raw.map((coupon) => ({ id: coupon.coupon_id })),
    calculateCartPlans: async (items, coupons) => {
      state.quoteCalls.push({ items, coupons });
      return { currentBestTotal: 1700 };
    },
    ...overrides,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${core}
    refreshSelectedPlanner = () => { globalThis.refreshCount = (globalThis.refreshCount || 0) + 1; };
    renderSelectedPlanResults = (container, plan, products) => { globalThis.rendered = { plan, products }; };
    globalThis.api = { normalizeSelectedPlanIds, selectedPlannerProducts, selectedPlanFingerprint,
      loadSelectedPlanIds, saveSelectedPlanIds, calculateSelectedCartPlan };`, sandbox);
  return { api: sandbox.api, sandbox, root, result, products, state, values };
}

test("多选按实际商品编号去重，保留不同语言和译者，不把父编号替换成已选商品", () => {
  const { api, products } = harness();
  const picked = api.selectedPlannerProducts(
    { active: [products[0], products[0]], later: [products[1]] },
    ["rj01248674", "RJ01248673", "RJ01248673"],
  );
  assert.deepEqual(Array.from(picked, (item) => item.id), ["RJ01248674", "RJ01248673"]);
  assert.throws(() => api.selectedPlannerProducts({ active: products }, ["RJ01248672"]), /暂未读到/);
});

test("刷新、重排后恢复勾选；存储不可用时仍保留当页勾选", () => {
  const h = harness();
  h.api.saveSelectedPlanIds(["RJ01248673"]);
  assert.deepEqual(Array.from(h.api.loadSelectedPlanIds()), ["RJ01248673"]);
  h.api.loadSelectedPlanIds.ids = null;
  assert.deepEqual(Array.from(h.api.loadSelectedPlanIds()), ["RJ01248673"]);
  h.sandbox.sessionStorage.setItem = () => { throw new Error("storage denied"); };
  h.api.saveSelectedPlanIds(["RJ01248674"]);
  assert.deepEqual(Array.from(h.api.loadSelectedPlanIds()), ["RJ01248674"]);
});

test("只计算勾选作品并读取官方券，超过一分钟的券缓存会刷新", async () => {
  const h = harness();
  h.api.saveSelectedPlanIds(["RJ01248674"]);
  await h.api.calculateSelectedCartPlan(h.root);
  assert.deepEqual(h.state.couponReads, [true]);
  assert.deepEqual(Array.from(h.state.quoteCalls[0].items, (item) => item.id), ["RJ01248674"]);
  assert.deepEqual(Array.from(h.state.quoteCalls[0].coupons, (coupon) => coupon.id), ["official"]);
  assert.equal(h.sandbox.rendered.plan.currentBestTotal, 1700);
  assert.equal(h.root.dataset.calculating, "false");
});

test("官方券读取失败不会退回无券报价并假报最优", async () => {
  const h = harness({ ensureDealCoupons: async () => { throw new Error("HTTP 403"); } });
  h.api.saveSelectedPlanIds(["RJ01248673"]);
  await h.api.calculateSelectedCartPlan(h.root);
  assert.match(h.result.textContent, /HTTP 403/);
  assert.equal(h.state.quoteCalls.length, 0);
  assert.equal(h.sandbox.rendered, undefined);
});

test("计算期间取消作品时旧结果作废，不重新展示已经过时的分单", async () => {
  const h = harness();
  h.api.saveSelectedPlanIds(["RJ01248673"]);
  h.sandbox.calculateCartPlans = async () => {
    h.api.saveSelectedPlanIds([]);
    return { currentBestTotal: 800 };
  };
  await h.api.calculateSelectedCartPlan(h.root);
  assert.match(h.result.textContent, /发生变化/);
  assert.equal(h.sandbox.rendered, undefined);
});

test("计算期间账号券发生变化时旧方案作废", async () => {
  const h = harness();
  h.api.saveSelectedPlanIds(["RJ01248673"]);
  h.sandbox.calculateCartPlans = async () => {
    h.sandbox.loadDealCache = () => ({ coupons: { loaded: true, fetchedAt: Date.now(), raw: [] } });
    return { currentBestTotal: 800 };
  };
  await h.api.calculateSelectedCartPlan(h.root);
  assert.match(h.result.textContent, /发生变化/);
  assert.equal(h.sandbox.rendered, undefined);
});

test("活动规则未知阻止生成整份购买清单", async () => {
  const h = harness({ calculateCartPlans: async () => ({ blocked: true, limitations: ["组合活动条件未读到"] }) });
  h.api.saveSelectedPlanIds(["RJ01248673"]);
  await h.api.calculateSelectedCartPlan(h.root);
  assert.match(h.result.textContent, /组合活动条件未读到/);
  assert.equal(h.sandbox.rendered, undefined);
});

test("缺少商品价格或已停售时整份建议停止，不静默遗漏选中作品", async () => {
  for (const bad of [{ price: NaN }, { onSale: false }]) {
    const h = harness();
    h.api.saveSelectedPlanIds(["RJ01248673", "RJ01248674"]);
    h.sandbox.ensureProductMetadataBatches = async () => new Map([
      [h.products[0].id, h.products[0]],
      [h.products[1].id, { ...h.products[1], ...bad }],
    ]);
    await h.api.calculateSelectedCartPlan(h.root);
    assert.equal(h.state.quoteCalls.length, 0);
    assert.match(h.result.textContent, /尚未读全|暂不可购买/);
  }
});

test("没有勾选作品时不读取账号，也不计算", async () => {
  const h = harness();
  await h.api.calculateSelectedCartPlan(h.root);
  assert.equal(h.state.couponReads.length, 0);
  assert.equal(h.state.quoteCalls.length, 0);
});

test("购物车原顺序改变不使相同的选品价格指纹改变", () => {
  const { api, products } = harness();
  assert.equal(api.selectedPlanFingerprint(products), api.selectedPlanFingerprint([...products].reverse()));
  assert.notEqual(api.selectedPlanFingerprint(products), api.selectedPlanFingerprint([{ ...products[0], price: 500 }, products[1]]));
});
