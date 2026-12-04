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

test("购物车诊断元素只导出白名单属性", () => {
  const sandbox = {};
  vm.runInNewContext(
    `${functionSource("cartDiagnosticElementSummary")}
    globalThis.summary = cartDiagnosticElementSummary;`,
    sandbox,
  );
  const attributes = {
    "data-workno": "RJ123456",
    "data-price": "385",
    "data-account-id": "SECRET-ACCOUNT",
    "data-email": "person@example.com",
  };
  const result = sandbox.summary({
    tagName: "LI",
    id: "buy_later_RJ123456",
    className: "cart_list_item buy_later",
    getAttribute(name) {
      return attributes[name] ?? null;
    },
  });
  assert.equal(result.attributes["data-workno"], "RJ123456");
  assert.equal(result.attributes["data-price"], "385");
  assert.equal(result.attributes["data-account-id"], undefined);
  assert.equal(result.attributes["data-email"], undefined);
  assert.doesNotMatch(JSON.stringify(result), /SECRET-ACCOUNT|person@example\.com/);
});

test("购物车诊断作品不导出标题或账号字段", () => {
  const sandbox = {
    dealNumber(value, fallback = 0) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    },
  };
  vm.runInNewContext(
    `${functionSource("cartDiagnosticProduct")}
    globalThis.product = cartDiagnosticProduct;`,
    sandbox,
  );
  const result = sandbox.product({
    id: "RJ123456",
    price: 385,
    officialPrice: 770,
    bulkbuyKey: "set-key",
    title: "PRIVATE TITLE",
    accountId: "SECRET-ACCOUNT",
  });
  assert.deepEqual(Object.keys(result), [
    "id",
    "price",
    "officialPrice",
    "bulkbuyKey",
  ]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE TITLE|SECRET-ACCOUNT/);
});

test("购物车隐藏副本不会被当成可见作品", () => {
  const sandbox = {};
  vm.runInNewContext(
    `${functionSource("isHiddenOrRemovedCartItem")}
    globalThis.isHidden = isHiddenOrRemovedCartItem;`,
    sandbox,
  );
  const item = ({ hidden = false, removed = false, style = "", ariaHidden = "" } = {}) => ({
    hidden,
    closest() {
      return this;
    },
    classList: {
      contains(name) {
        return name === "_removed" && removed;
      },
    },
    getAttribute(name) {
      if (name === "style") return style;
      if (name === "aria-hidden") return ariaHidden;
      return null;
    },
  });

  assert.equal(sandbox.isHidden(item()), false);
  assert.equal(sandbox.isHidden(item({ hidden: true })), true);
  assert.equal(sandbox.isHidden(item({ removed: true })), true);
  assert.equal(sandbox.isHidden(item({ style: "display : none" })), true);
  assert.equal(sandbox.isHidden(item({ ariaHidden: "true" })), true);
});

test("购物车快照在分区前排除隐藏副本", () => {
  const snapshotSource = functionSource("cartProductsFromRoot");
  assert.match(snapshotSource, /isHiddenOrRemovedCartItem\(node\)/);
  assert.ok(
    snapshotSource.indexOf("isHiddenOrRemovedCartItem(node)") <
      snapshotSource.indexOf("cartProductArea(node)"),
  );
});

test("真实快照沿用实际译者 SKU，助手筛选不丢选品，原站移除仍排除", () => {
  const item = ({ child = "RJ01248673", filtered = false, hidden = false, removed = false, style = "", ariaHidden = "" } = {}) => {
    const detail = {
      textContent: "测试作品",
      getAttribute: () => `/girls/work/=/product_id/RJ01248672.html?translation=${child}`,
      closest: () => null,
    };
    return {
      hidden,
      area: "later",
      closest() { return this; },
      classList: { contains: (name) => name === "_removed" ? removed
        : name === "dltracker-buy-later-filtered-out" && filtered },
      getAttribute(name) {
        return { "data-workno": "RJ01248672", style, "aria-hidden": ariaHidden }[name] || null;
      },
      querySelector(selector) {
        if (selector.includes("link_delete")) return null;
        if (selector.includes("product_id/") || selector.includes("work_name")) return detail;
        return null;
      },
      querySelectorAll: () => [detail],
    };
  };
  const nodes = [
    item({ child: "RJ01248673", filtered: true }),
    item({ child: "RJ01252880", filtered: true, hidden: true }),
    item({ child: "RJ01248675", removed: true, filtered: true }),
    item({ child: "RJ01248676", style: "display:none", filtered: true }),
    item({ child: "RJ01248677", ariaHidden: "true", filtered: true }),
    item({ child: "RJ01248678", hidden: true }),
  ];
  const scope = {
    URL,
    isValidProductCode: (id) => /^[RBV]J\d{6,}$/.test(id || ""),
    cartProductArea: (node) => node.area,
    cartCurrentPriceFromNode: () => 600,
    cartRegularPriceFromNode: () => null,
    lastCnyPriceFromText: () => NaN,
    dealPlainText: (value) => String(value || ""),
    dealNumber: (value, fallback = 0) => value == null ? fallback : Number(value),
  };
  vm.runInNewContext([
    "cartSkuFromSignals", "concreteCartProductId", "extractRjCodeFromCartItem",
    "isHiddenOrRemovedCartItem", "nativePriceText", "cartProductsFromRoot", "cartSnapshotFromRoot",
    "normalizeSelectedPlanIds", "selectedPlannerProducts",
  ].map(functionSource).join("\n") + `
    globalThis.snapshot = cartSnapshotFromRoot;
    globalThis.selected = selectedPlannerProducts;
  `, scope);
  const snapshot = scope.snapshot({ querySelectorAll: () => nodes });
  assert.deepEqual(Array.from(snapshot.later, (product) => product.id), ["RJ01248673", "RJ01252880"]);
  const chosen = scope.selected(snapshot, ["RJ01252880", "RJ01248673"]);
  assert.deepEqual(Array.from(chosen, (product) => product.id), ["RJ01252880", "RJ01248673"]);
  assert.equal(snapshot.active.length, 0);
});

test("诊断构建器不读取整页 HTML、Cookie 或请求头", () => {
  const diagnosticSource = functionSource("buildCartDiagnostic");
  assert.doesNotMatch(diagnosticSource, /outerHTML|innerHTML|document\.cookie/i);
  assert.doesNotMatch(diagnosticSource, /fetch\s*\(|GM_xmlhttpRequest/i);
});

test("微信分享使用系统文件分享面板", () => {
  const shareSource = functionSource("shareCartDiagnosticPayload");
  assert.match(shareSource, /new File\s*\(/);
  assert.match(shareSource, /files:\s*\[file\]/);
  assert.match(shareSource, /navigator\.canShare/);
  assert.match(shareSource, /navigator\.share\s*\(/);
});

test("购物车诊断面板固定悬浮在 body 右下角", () => {
  const panelSource = functionSource("injectCartDiagnosticPanel");
  assert.match(panelSource, /document\.body\s*\|\|\s*document\.documentElement/);
  assert.match(panelSource, /\.appendChild\(panel\)/);
  assert.doesNotMatch(panelSource, /insertBefore\(panel/);
  assert.match(
    source,
    /\.dltracker-cart-diagnostic\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?right:[\s\S]*?bottom:/,
  );
});

test("主脚本默认隐藏购物车诊断按钮", () => {
  assert.match(source, /const ENABLE_CART_DIAGNOSTIC_PANEL = false;/);
  const bootstrapSource = functionSource("bootstrap");
  assert.match(
    bootstrapSource,
    /document\.querySelector\("\.dltracker-cart-diagnostic"\)\?\.remove\(\)/,
  );
  assert.match(
    bootstrapSource,
    /if \(ENABLE_CART_DIAGNOSTIC_PANEL\) injectCartDiagnosticPanel\(\)/,
  );
});
