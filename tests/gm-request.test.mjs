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
const id = "RJ100001";
const url = `https://dlwatcher.com/product/${id}.json`;
const payload = { productId: id, productName: "fixture", lowestPrice: { priceInfo: { price: 198, regularPrice: 1980, discountRate: 90 } } };
const response = (body = payload, status = 200) => ({ status, responseText: JSON.stringify(body) });
function harness(extra = {}) {
  const box = {
    APP_NAME: "fixture", RETRYABLE_FETCH_ATTEMPTS: 1, RETRY_BASE_DELAY_MS: 1, REQUEST_TIMEOUT_MS: 10000,
    buildApiUrl: () => url, buildDlwatcherPageUrl: () => url.replace(/\.json$/, "/"),
    extractDlwatcherCurrentPrice: () => 924, extractVoiceActorNames: () => [], extractSaleHistory: () => null,
    sleep: async () => {}, console: { warn() {} },
    fetch: () => { throw new Error("page fetch must not be used"); },
    ...extra,
  };
  vm.runInNewContext(["safeNumber", "isRetryableFetchError", "gmRequestJson", "fetchPriceFromDlwatcher"].map(fn).join("\n") +
    "\nglobalThis.api = {gmRequestJson, fetchPriceFromDlwatcher, isRetryableFetchError};", box);
  return box.api;
}

test("元数据同时声明传统与现代请求授权，使用Userscripts可提供GM的content上下文", () => {
  const metadata = source.slice(0, source.indexOf("// ==/UserScript=="));
  assert.match(metadata, /^\/\/ @grant\s+GM_xmlhttpRequest$/m);
  assert.match(metadata, /^\/\/ @grant\s+GM\.xmlHttpRequest$/m);
  assert.match(metadata, /^\/\/ @inject-into\s+content$/m);
});

test("传统GM回调+abort句柄保持兼容，匿名和超时选项不变", async () => {
  let options;
  const api = harness({ GM_xmlhttpRequest(value) { options = value; value.onload(response()); return { abort() {} }; } });
  const result = await api.gmRequestJson(url, 2468);
  assert.equal(result.lowestPrice.priceInfo.price, 198);
  assert.equal(options.url, url);
  assert.equal(options.method, "GET");
  assert.equal(options.anonymous, true);
  assert.equal(options.timeout, 2468);
  assert.equal(options.responseType, "text");
});

test("仅有现代GM接口时绑定this并消费Promise-only响应", async () => {
  const modern = { token: "bound", xmlHttpRequest(options) {
    assert.equal(this, modern);
    assert.equal(this.token, "bound");
    assert.equal(options.responseType, "text");
    return Promise.resolve(response());
  } };
  const result = await harness({ GM: modern }).fetchPriceFromDlwatcher(id);
  assert.equal(result.historyStatus, "ok");
  assert.equal(result.lowestPrice, 198);
  assert.equal(result.discountRate, 90);
});

test("两个API并存时只发一次传统请求", async () => {
  let calls = 0;
  const result = await harness({
    GM_xmlhttpRequest(options) { calls++; options.onload(response()); },
    GM: { xmlHttpRequest() { throw new Error("duplicate modern request"); } },
  }).gmRequestJson(url, 1000);
  assert.equal(calls, 1);
  assert.equal(result.productId, id);
});

test("现代回调与Promise重复完成只采用首次结果，后续Promise拒绝被处理", async () => {
  const result = await harness({ GM: { xmlHttpRequest(options) {
    options.onload(response());
    options.ontimeout();
    return Promise.reject(new Error("late rejection"));
  } } }).gmRequestJson(url, 1000);
  assert.equal(result.lowestPrice.priceInfo.price, 198);
  await new Promise(resolve => setImmediate(resolve));
});

test("现代Promise拒绝和同步抛错均传递给调用方", async () => {
  await assert.rejects(harness({ GM: { xmlHttpRequest: () => Promise.reject(new Error("network unavailable")) } }).gmRequestJson(url, 1000), /network unavailable/);
  await assert.rejects(harness({ GM_xmlhttpRequest() { throw new Error("extension unavailable"); } }).gmRequestJson(url, 1000), /extension unavailable/);
});

test("缺少API返回可操作Userscripts指导，不调用页面fetch", async () => {
  const api = harness();
  await assert.rejects(api.gmRequestJson(url, 1000), error => {
    assert.equal(error.code, "GM_API_UNAVAILABLE");
    assert.match(error.message, /Userscripts/);
    assert.match(error.message, /重新保存脚本并打开扩展面板/);
    assert.match(error.message, /刷新/);
    return true;
  });
  const result = await api.fetchPriceFromDlwatcher(id);
  assert.equal(result.historyStatus, "error");
  assert.match(result.historyError, /Userscripts/);
});

test("允许缺responseText时合理的response文本或JSON对象后备", async () => {
  for (const fallback of [JSON.stringify(payload), payload]) {
    const api = harness({ GM: { xmlHttpRequest: () => Promise.resolve({ status: 200, response: fallback }) } });
    assert.equal((await api.gmRequestJson(url, 1000)).lowestPrice.priceInfo.price, 198);
  }
  const api = harness({ GM: { xmlHttpRequest: () => Promise.resolve({ status: 200, responseText: "<html>blocked</html>", response: payload }) } });
  await assert.rejects(api.gmRequestJson(url, 1000), error => error.code === "INVALID_RESPONSE");
});

test("网络、超时与取消回调均结束等待且保持可识别错误", async () => {
  for (const [callback, code] of [["onerror", "REQUEST_FAILED"], ["ontimeout", "REQUEST_TIMEOUT"], ["onabort", "REQUEST_ABORTED"]]) {
    const api = harness({ GM_xmlhttpRequest(options) { options[callback](); return { abort() {} }; } });
    await assert.rejects(api.gmRequestJson(url, 1000), error => error.code === code);
  }
});

test("404未收录与403/429失败区分，均不自动重试", async () => {
  for (const status of [404, 403, 429]) {
    let calls = 0;
    const result = await harness({ GM: { xmlHttpRequest() { calls++; return Promise.resolve(response({}, status)); } } }).fetchPriceFromDlwatcher(id);
    assert.equal(calls, 1);
    assert.equal(result.lowestPrice, null);
    assert.equal(result.historyStatus, status === 404 ? "not-found" : "error");
    if (status === 404) assert.equal(result.historyError, undefined);
    else assert.match(result.historyError, new RegExp(String(status)));
  }
});

test("成功HTTP但格式或作品编号异常标记失败且不重试", async () => {
  for (const body of [{}, { ...payload, productId: "RJ999999" }, { lowestPrice: { priceInfo: { price: -1 } } }, "<html>challenge</html>", null]) {
    let calls = 0;
    const result = await harness({ GM_xmlhttpRequest(options) { calls++; options.onload(response(body)); } }).fetchPriceFromDlwatcher(id);
    assert.equal(result.historyStatus, "error");
    assert.equal(result.lowestPrice, null);
    assert.equal(calls, 1);
    assert.match(result.historyError, /格式异常|有效价格/);
  }
});

test("真正0元是成功记录；临时503只保留原有一次有限重试", async () => {
  const free = { ...payload, lowestPrice: { priceInfo: { price: 0, regularPrice: 1980, discountRate: 100 } } };
  let calls = 0;
  const api = harness({ GM: { xmlHttpRequest() { calls++; return Promise.resolve(calls === 1 ? response({}, 503) : response(free)); } } });
  const result = await api.fetchPriceFromDlwatcher(id);
  assert.equal(calls, 2);
  assert.equal(result.historyStatus, "ok");
  assert.equal(result.lowestPrice, 0);
});
