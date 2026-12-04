import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
const fn = (name) => source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
const now = Date.parse("2026-12-04T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(now - days * day).toISOString();
const id = "RJ300001";
const parent = "RJ200001";
const original = "RJ100001";
const record = (overrides = {}) => ({
  rjCode: id, title: "有效旧记录", lowestPrice: 400, regularPrice: 1000, discountRate: 60,
  lastChecked: ago(3), updatedAt: ago(3), voiceActors: [], ...overrides,
});

function harness(initial = [], remote = new Map(), metadata = {}) {
  const records = new Map(initial.map((item) => [item.rjCode, item]));
  const writes = [], deleted = [], requests = [];
  const sandbox = {
    Date: class extends Date { static now() { return now; } },
    STORE_PRICES: "prices", CACHE_TTL_MS: day, MAX_FAVORITES: 500,
    recordInFlight: new Map(), nowIso: () => new Date(now).toISOString(),
    dealInsightById: new Map(), loadDealCache: () => ({ metadata }), parseTranslationInfo: JSON.parse,
    getPriceRecord: async (code) => records.get(code),
    storePut: async (_store, item) => { writes.push(item); records.set(item.rjCode, item); },
    listFavoriteCodes: async () => [...records.values()].filter((item) => item.isFavorite).map((item) => item.rjCode),
    listNonFavoriteRecords: async () => [...records.values()].filter((item) => !item.isFavorite),
    deletePriceRecord: async (code) => { deleted.push(code); records.delete(code); },
    buildDlwatcherPageUrl: (code) => `https://dlwatcher.com/product/${code}/`,
    fetchPriceFromDlwatcher: async (code) => {
      requests.push(code);
      return remote.get(code) || { rjCode: code, lowestPrice: null, historyStatus: "error", historyError: "网络读取失败" };
    },
    batchFetchPrices: async () => remote,
    markFavorites: async () => {}, clearFavoriteFlagForMissing: async () => {},
  };
  vm.runInNewContext([
    "isValidRjCode", "isCacheFresh", "hasUsableLowestPrice", "getReusablePriceRecord",
    "hasDlwatcherCreatorData", "priceRecordSourceCode", "upsertPriceRecord",
    "fetchRemoteAndPersist", "buildOrUpdateRecord", "cleanExpiredCache", "handleImportFavorites",
  ].map(fn).join("\n") + "\nglobalThis.api = {fetchRemoteAndPersist,buildOrUpdateRecord,cleanExpiredCache,handleImportFavorites};", sandbox);
  return { ...sandbox.api, records, writes, deleted, requests };
}

test("刷新失败保留同来源旧史低与原同步时间，仅返回缓存提示副本且不写库", async () => {
  for (const lowestPrice of [400, 0]) {
    const old = record({ lowestPrice });
    const api = harness([old]);
    const result = await api.fetchRemoteAndPersist(id, "作品", 700, old, false);
    assert.notEqual(result, old);
    assert.equal(result.lowestPrice, lowestPrice);
    assert.equal(result.currentPrice, 700);
    assert.equal(result.lastChecked, old.lastChecked);
    assert.equal(result.updatedAt, old.updatedAt);
    assert.equal(result.historyStatus, "error");
    assert.equal(result.historyError, "网络读取失败");
    assert.equal(result.historyStale, true);
    assert.equal(api.writes.length, 0);
    assert.equal(api.records.get(id), old);
    assert.equal(old.historyStatus, undefined);
  }
});

test("没有缓存时返回临时失败记录，404与请求错误明确区分且均不保存空史低", async () => {
  for (const status of ["not-found", "error"]) {
    const api = harness([], new Map([[id, { lowestPrice: null, historyStatus: status, historyError: status }]]));
    const result = await api.fetchRemoteAndPersist(id, "作品标题", 700, undefined, false);
    assert.equal(result.rjCode, id);
    assert.equal(result.title, "作品标题");
    assert.equal(result.currentPrice, 700);
    assert.equal(result.lowestPrice, null);
    assert.equal(result.historyStatus, status);
    assert.equal(result.historyError, status);
    assert.equal(result.historyStale, false);
    assert.equal(result.dlwatcherUrl, `https://dlwatcher.com/product/${id}/`);
    assert.equal(api.records.size, 0);
    assert.equal(api.writes.length, 0);
  }
});

test("多个同语言查询中请求错误优先于404，两个顺序都不会误称未收录", async () => {
  for (const statuses of [["error", "not-found"], ["not-found", "error"]]) {
    const remote = new Map([id, parent].map((code, index) => [code, {
      lowestPrice: null, historyStatus: statuses[index], historyError: statuses[index] === "error" ? "读取超时" : "未收录",
    }]));
    const api = harness([], remote);
    const result = await api.fetchRemoteAndPersist(id, "作品", 700, undefined, false, [parent]);
    assert.equal(result.historyStatus, "error");
    assert.equal(result.historyError, "读取超时");
    assert.deepEqual(api.requests, [id, parent]);
  }
});

test("失败回退不借其他语言旧来源，但已确认的同语言父编号旧价可回退", async () => {
  const wrong = record({ sourceRjCode: original, lowestPrice: 100 });
  const denied = harness([wrong]);
  const result = await denied.fetchRemoteAndPersist(id, "作品", 700, wrong, false, [parent]);
  assert.equal(result.lowestPrice, null);
  assert.equal(result.regularPrice, undefined);
  assert.equal(result.discountRate, undefined);
  assert.equal(result.historyStale, false);
  assert.equal(denied.records.get(id), wrong);

  const sameLanguage = record({ sourceRjCode: parent.toLowerCase() });
  const allowed = harness([sameLanguage]);
  const fallback = await allowed.fetchRemoteAndPersist(id, "作品", 700, sameLanguage, false, [], async () => parent.toLowerCase());
  assert.equal(fallback.lowestPrice, 400);
  assert.equal(fallback.historyStale, true);
  assert.equal(fallback.lastChecked, sameLanguage.lastChecked);
  assert.equal(allowed.writes.length, 0);
});

test("解析回退编号失败也保留本SKU缓存，不把异常传播成整张卡片丢失", async () => {
  const old = record();
  const api = harness([old], new Map([[id, { lowestPrice: null, historyStatus: "not-found" }]]));
  const result = await api.fetchRemoteAndPersist(id, "作品", 700, old, false, [], async () => { throw new Error("详情读取失败"); });
  assert.equal(result.lowestPrice, 400);
  assert.equal(result.historyStatus, "error");
  assert.match(result.historyError, /详情读取失败/);
  assert.equal(api.writes.length, 0);
});

test("普通列表未传fallback时，官方缓存明确的译者父编号仍可回退，原作编号不可借用", async () => {
  const metadata = { [id]: { raw: { translation_info: JSON.stringify({
    is_child: true, parent_workno: parent, original_workno: original, lang: "CHI_HANS",
  }) } } };
  for (const sourceRjCode of [parent, original]) {
    const old = record({ sourceRjCode });
    const api = harness([old], new Map(), metadata);
    const result = await api.buildOrUpdateRecord({ rjCode: id, currentPrice: 700 });
    assert.equal(result.lowestPrice, sourceRjCode === parent ? 400 : null);
    assert.equal(result.historyStale, sourceRjCode === parent);
    assert.deepEqual(api.requests, [id]);
    assert.equal(api.writes.length, 0);
  }
});

test("成功刷新清除旧错误状态并持久化成功时间，首次历史失败不阻止后续恢复", async () => {
  const old = record({ historyStatus: "error", historyError: "旧错误", historyStale: true });
  const api = harness([old], new Map([[id, {
    rjCode: id, lowestPrice: 300, regularPrice: 1000, discountRate: 70, historyStatus: "ok", voiceActors: [],
  }]]));
  const result = await api.fetchRemoteAndPersist(id, "作品", 700, old, false);
  for (const value of [result, api.records.get(id)]) {
    assert.equal(value.lowestPrice, 300);
    assert.equal(value.historyStatus, "ok");
    assert.equal(value.historyError, undefined);
    assert.equal(value.historyStale, false);
    assert.equal(value.lastChecked, new Date(now).toISOString());
  }
  assert.equal(api.writes.length, 1);
});

test("非法最低价不能当成功保存，真实零价仍可保存", async () => {
  for (const price of [undefined, NaN, -1, 0]) {
    const api = harness([], new Map([[id, { rjCode: id, lowestPrice: price, historyStatus: "ok" }]]));
    const result = await api.fetchRemoteAndPersist(id, "作品", 700, undefined, false);
    assert.equal(result.lowestPrice, price === 0 ? 0 : null);
    assert.equal(result.historyStatus, price === 0 ? "ok" : "error");
    assert.equal(api.writes.length, price === 0 ? 1 : 0);
  }
});

test("清理保留30天内有效史低，删除更久或过期无效记录，收藏规则不变", async () => {
  const input = [
    record({ rjCode: "RJ000001", lastChecked: ago(2) }),
    record({ rjCode: "RJ000002", lastChecked: ago(30) }),
    record({ rjCode: "RJ000003", lastChecked: ago(31) }),
    record({ rjCode: "RJ000004", lowestPrice: null, lastChecked: ago(2) }),
    record({ rjCode: "RJ000005", lowestPrice: null, lastChecked: ago(0.5) }),
    record({ rjCode: "RJ000006", lowestPrice: 0, lastChecked: ago(2) }),
    record({ rjCode: "RJ000007", lowestPrice: NaN, lastChecked: ago(2) }),
    record({ rjCode: "RJ000008", lastChecked: "日期损坏" }),
    record({ rjCode: "RJ000009", lastChecked: ago(90), isFavorite: true }),
  ];
  const api = harness(input);
  await api.cleanExpiredCache();
  assert.deepEqual(api.deleted, ["RJ000003", "RJ000004", "RJ000007", "RJ000008"]);
  assert.deepEqual([...api.records.keys()], ["RJ000001", "RJ000002", "RJ000005", "RJ000006", "RJ000009"]);
});

test("保留的三天缓存仍遵守24小时刷新TTL，刷新失败后不再被清理删掉", async () => {
  const old = record();
  const api = harness([old]);
  await api.cleanExpiredCache();
  const result = await api.buildOrUpdateRecord({ rjCode: id, currentPrice: 700 });
  assert.deepEqual(api.requests, [id]);
  assert.equal(result.lowestPrice, 400);
  assert.equal(result.historyStale, true);
  assert.equal(api.records.get(id).lastChecked, ago(3));
  assert.equal(api.writes.length, 0);
});

test("收藏导入失败不推进lastChecked、不写错误，成功数量不虚增", async () => {
  const old = record({ isFavorite: true });
  const api = harness([old], new Map([[id, { lowestPrice: null, historyStatus: "error", historyError: "断网" }]]));
  const result = await api.handleImportFavorites([id], true);
  assert.equal(result.imported, 0);
  assert.equal(api.records.get(id), old);
  assert.equal(api.records.get(id).lastChecked, ago(3));
  assert.equal(api.writes.length, 0);
});
