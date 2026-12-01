import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js",import.meta.url),"utf8");
const fn = (name) => source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
function runtime() {
  const cache = {bulkRules:{}};
  const state = {response:"unknown",failed:false,parsed:null,requests:0};
  const sandbox = {Date,URL,console:{warn(){}},location:{origin:"https://www.dlsite.com"},
    dealInsightById:new Map(),loadDealCache:()=>cache,saveDealCache:()=>{},
    requestSessionStopped:()=>false,mapWithConcurrency:async(items,_limit,callback)=>Promise.all(items.map(callback)),
    fetchSameOriginText:async()=>{state.requests++;if(state.failed)throw new Error("request failed");return state.response;},
    dealCampaignPath:()=>"/maniax/campaign/bulkbuy/=/key/SET/",
    campaignPageIsClosed:(html)=>html==="ended",bulkRuleFromHtml:()=>state.parsed,
  };
  vm.runInNewContext(`const APP_NAME="test";const BULK_RULE_REFRESH_INTERVAL_MS=86400000;
    const BULK_RULE_RETRY_INTERVAL_MS=600000;const BULK_RULE_FETCH_CONCURRENCY=2;
    ${["bulkRuleIsActive","bulkRuleRefreshAfter","cachedBulkRuleDecision","ensureBulkRule","bulkRuleMapForProducts"].map(fn).join("\n")}
    globalThis.read=bulkRuleMapForProducts;`,sandbox);
  return {cache,state,sandbox};
}
const product = {id:"RJ100001",bulkbuyKey:"SET"};

test("官方结束页与解析失败的负缓存有不同状态", async()=>{
  const ended = runtime();ended.state.response="ended";
  const endedRules = await ended.sandbox.read([product]);
  assert.equal(endedRules.inactiveKeys.has("SET"),true);
  assert.equal(ended.cache.bulkRules.SET.inactiveReason,"ended");
  const unknown = runtime();
  const unknownRules = await unknown.sandbox.read([product]);
  assert.equal(unknownRules.inactiveKeys.has("SET"),false);
  assert.ok(unknownRules.unknownReasons.has("SET"));
  assert.equal(unknown.cache.bulkRules.SET.inactiveReason,"unrecognized");
});

test("请求失败保留未知原因，短期负缓存避免反复请求", async()=>{
  const {state,cache,sandbox}=runtime();state.failed=true;
  const first=await sandbox.read([product]);
  assert.equal(first.inactiveKeys.has("SET"),false);
  assert.equal(first.unknownReasons.get("SET"),"活动请求未成功");
  assert.equal(cache.bulkRules.SET.inactiveReason,"request-failed");
  await sandbox.read([product]);
  assert.equal(state.requests,1);
});

test("老版本无原因负缓存不能被当作已结束", async()=>{
  const {cache,sandbox}=runtime();
  cache.bulkRules.SET={unavailable:true,fetchedAt:Date.now(),ttlMs:600000};
  const rules=await sandbox.read([product]);
  assert.equal(rules.inactiveKeys.has("SET"),false);
  assert.ok(rules.unknownReasons.has("SET"));
});

test("明确过期且新鲜的缓存活动按结束处理，旧insight过期规则不继续用", async()=>{
  const {cache,sandbox}=runtime();
  const expired={key:"SET",expiresAt:Date.now()-1000,fetchedAt:Date.now(),discountRate:50,minCount:3};
  cache.bulkRules.SET=expired;sandbox.dealInsightById.set(product.id,{bulkRule:expired});
  const rules=await sandbox.read([product]);
  assert.equal(rules.has("SET"),false);
  assert.equal(rules.inactiveKeys.has("SET"),true);
});
