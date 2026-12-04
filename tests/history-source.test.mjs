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

const child = "RJ300001";
const parent = "RJ200001";
const original = "RJ100001";
function harness(existing, { cached = new Map(), remote = new Map() } = {}) {
  const records = new Map(existing ? [[existing.rjCode, existing]] : []);
  const requests = [];
  const box = {
    STORE_PRICES: "prices", nowIso: () => "2026-12-01T12:00:00Z",
    dealInsightById: new Map(), loadDealCache: () => ({ metadata: {} }),
    getPriceRecord: async id => records.get(id),
    storePut: async (_store, record) => records.set(record.rjCode, record),
    getReusablePriceRecord: async id => cached.get(id),
    hasDlwatcherCreatorData: () => true,
    isValidRjCode: id => /^[RB]J\d{6,}$/i.test(id || ""),
    buildDlwatcherPageUrl: id => `https://dlwatcher.com/product/${id}/`,
    fetchPriceFromDlwatcher: async id => {
      requests.push(id);
      return remote.get(id) || { rjCode: id, lowestPrice: null };
    },
    listFavoriteCodes: async () => [],
  };
  vm.runInNewContext([
    "priceRecordSourceCode", "upsertPriceRecord", "fetchRemoteAndPersist",
  ].map(fn).join("\n") + "\nglobalThis.api = { upsertPriceRecord, fetchRemoteAndPersist };", box);
  return { ...box.api, records, requests };
}

test("历史来源切换时丢弃旧低价，返回值与真实持久化结果一致", async () => {
  const existing = {
    rjCode: parent, sourceRjCode: original, lowestPrice: 100,
    regularPrice: 1000, discountRate: 90, dlwatcherCurrentPrice: 200,
    saleHistory: { productId: original }, isFavorite: true, tags: ["收藏"],
  };
  const fresh = { rjCode: parent, lowestPrice: 400, regularPrice: 800, discountRate: 50 };
  // 查询目标编号的旧缓存实际上来自另一语言，必须越过它读取真实来源。
  const api = harness(existing, {
    cached: new Map([[parent, existing]]), remote: new Map([[parent, fresh]]),
  });
  const result = await api.fetchRemoteAndPersist(parent, "标题", 700, existing, false);
  assert.deepEqual(api.requests, [parent]);
  for (const value of [result, api.records.get(parent)]) {
    assert.equal(value.sourceRjCode, parent);
    assert.equal(value.lowestPrice, 400);
    assert.equal(value.regularPrice, 800);
    assert.equal(value.discountRate, 50);
    assert.equal(value.dlwatcherCurrentPrice, undefined);
    assert.equal(value.saleHistory, undefined);
    assert.equal(value.isFavorite, true);
    assert.deepEqual(Array.from(value.tags), ["收藏"]);
  }
});

test("异步解析父编号的回退路径同样拒绝重标旧来源缓存", async () => {
  const existing = { rjCode: child, sourceRjCode: original, lowestPrice: 100 };
  const api = harness(existing, {
    cached: new Map([[parent, { rjCode: parent, sourceRjCode: original, lowestPrice: 100 }]]),
    remote: new Map([[parent, { rjCode: parent, lowestPrice: 400 }]]),
  });
  const result = await api.fetchRemoteAndPersist(child, "标题", 700, existing, false, [], async () => parent);
  assert.deepEqual(api.requests, [child, parent]);
  assert.equal(result.sourceRjCode, parent);
  assert.equal(result.lowestPrice, 400);
  assert.equal(api.records.get(child).lowestPrice, 400);
});

test("同一历史来源保留较低记录及当时原价OFF，新低整体替换", async () => {
  const existing = {
    rjCode: child, sourceRjCode: parent.toLowerCase(), lowestPrice: 198,
    regularPrice: 1980, discountRate: 90, saleHistory: { productId: parent },
  };
  const remote = new Map([[parent, {
    rjCode: parent, lowestPrice: 396, regularPrice: 1320, discountRate: 70,
    dlwatcherCurrentPrice: 700,
  }]]);
  const api = harness(existing, { remote });
  const result = await api.fetchRemoteAndPersist(child, "标题", 700, existing, false, [parent]);
  for (const value of [result, api.records.get(child)]) {
    assert.equal(value.lowestPrice, 198);
    assert.equal(value.regularPrice, 1980);
    assert.equal(value.discountRate, 90);
    assert.equal(value.dlwatcherCurrentPrice, 700);
    assert.equal(value.saleHistory.productId, parent);
  }
  remote.set(parent, { rjCode: parent, lowestPrice: 99, regularPrice: 990, discountRate: 90 });
  const lower = await api.fetchRemoteAndPersist(child, "标题", 700, result, false, [parent]);
  assert.equal(lower.lowestPrice, 99);
  assert.equal(api.records.get(child).regularPrice, 990);
});

test("直接写入也按来源隔离，同源部分更新与无source字段旧记录仍可复用", async () => {
  const existing = {
    rjCode: parent, lowestPrice: 0, regularPrice: 1980, discountRate: 100,
    dlwatcherCurrentPrice: 1980, saleHistory: { productId: parent },
  };
  const api = harness(existing);
  await api.upsertPriceRecord({ rjCode: parent, lowestPrice: 198, regularPrice: 1980, discountRate: 90 });
  assert.equal(api.records.get(parent).lowestPrice, 0);
  assert.equal(api.records.get(parent).discountRate, 100);
  await api.upsertPriceRecord({ rjCode: parent, isFavorite: true });
  assert.equal(api.records.get(parent).lowestPrice, 0);
  await api.upsertPriceRecord({ rjCode: parent, sourceRjCode: original, lowestPrice: 500 });
  const switched = api.records.get(parent);
  assert.equal(switched.lowestPrice, 500);
  assert.equal(switched.regularPrice, undefined);
  assert.equal(switched.discountRate, undefined);
  assert.equal(switched.dlwatcherCurrentPrice, undefined);
  assert.equal(switched.saleHistory, undefined);
  assert.equal(switched.isFavorite, true);
});
