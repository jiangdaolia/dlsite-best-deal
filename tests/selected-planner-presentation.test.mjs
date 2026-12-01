import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source=readFileSync(new URL("../userscript/dl-price-tracker.user.js",import.meta.url),"utf8");
const core=source.match(/\/\/ <selected-cart-planner>([\s\S]*?)\/\/ <\/selected-cart-planner>/)[1];
const fn=(name)=>source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.attributes={};this.events={};this.text="";this.className="";}
  set textContent(value){this.text=String(value);this.children=[];}
  get textContent(){return this.text+this.children.map((node)=>node.textContent).join("");}
  get childNodes(){return this.children;}
  append(...nodes){this.children.push(...nodes);}
  appendChild(node){this.children.push(node);return node;}
  replaceChildren(...nodes){this.text="";this.children=[...nodes];}
  setAttribute(key,value){this.attributes[key]=value;}
  getAttribute(key){return this.attributes[key]??null;}
  addEventListener(name,callback){this.events[name]=callback;}
}
const find=(node,className)=>[...(node.className?.split(" ").includes(className)?[node]:[]),...node.children.flatMap((child)=>find(child,className))];
const visible=(node)=>node.text+(node.tagName==="details"&&!node.open?node.children.slice(0,1):node.children).map(visible).join(" ");
function runtime(overrides={}) {
  const state={saved:null,quotes:0,valid:true,history:new Map()};
  const sandbox={URL,Date,Map,Set,console,location:{origin:"https://www.dlsite.com"},
    document:{createElement:(tag)=>new Element(tag)},
    dealPlainText:(value)=>String(value||"").trim(),
    languageDisplayName:(value)=>({CHI_HANS:"简体中文",JPN:"日语"}[value]||value),
    languageDetailUrl:(parent,child,site)=>`https://www.dlsite.com/${site||"maniax"}/work/=/product_id/${parent}.html${child?`?translation=${child}`:""}`,
    getCartItems:()=>[],extractRjCodeFromCartItem:(item)=>item.id,
    getPriceRecord:async(id)=>state.history.get(id)||null,
    currencyRateFromProducts:()=>null,cartLocalizedMoney:(amount)=>`${amount}円`,
    ...overrides,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${["safeNumber","dealNumber","hasEffectiveDiscount","isSameLanguageHistoryRecord","recommendationFinalPriceMap","toYen"].map(fn).join("\n")}
    ${core}
    globalThis.api={selectedPlannerProductDisplay,selectedPlannerSafeUrl,prepareSelectedPlannerProducts,
      appendSelectedPlannerProduct,renderSelectedPlanResults,appendSelectedPlannerExtras,calculateSelectedPlannerExtras};`,sandbox);
  return {api:sandbox.api,sandbox,state};
}
const product=(id,title,price=1000,extra={})=>({id,title,price,officialPrice:price,onSale:true,...extra});
function planFor(products,discount=0){
  const subtotal=products.reduce((sum,item)=>sum+item.price,0);
  const order={couponId:discount?"FIXED":null,couponName:discount?"满额减免券":null,
    subtotal,discount,total:subtotal-discount,
    lines:products.map((item)=>({id:item.id,title:item.title,price:item.price,couponTarget:discount>0}))};
  const plan={total:order.total,orders:[order]};
  return {exact:true,currentBestTotal:order.total,singleQuote:order,currentPlan:plan,orderPlans:[plan],limitations:[],rules:new Map()};
}

test("分单使用原购物车名称和真实懒加载封面，子SKU链接保留译者选择",()=>{
  const row={id:"RJ200003",querySelector:(selector)=>selector.includes("work_name")
    ?{textContent:"原购物车里的作品名称",href:"https://www.dlsite.com/maniax/work/=/product_id/RJ200002.html"}
    :selector.includes("work_thumb")?{currentSrc:"data:image/gif;base64,placeholder",getAttribute:(key)=>key==="data-src"?"https://img.dlsite.jp/actual-cover.jpg":null}
    :selector.includes("work_language")?{textContent:"简体中文"}:null};
  const {api}=runtime();
  const display=api.selectedPlannerProductDisplay(product("RJ200003","RJ200003",1000,{
    makerName:"译者甲",translationInfo:{is_child:true,parent_workno:"RJ200002",lang:"CHI_HANS"},
  }),[row]);
  assert.equal(display.title,"原购物车里的作品名称");
  assert.equal(display.image,"https://img.dlsite.jp/actual-cover.jpg");
  assert.equal(new URL(display.href).searchParams.get("translation"),"RJ200003");
  assert.match(display.href,/product_id\/RJ200002\.html/);
  assert.equal(display.language,"简体中文");
  assert.equal(display.translator,"译者甲");
});

test("没有可靠封面时用占位，不根据编号拼接地址；危险链接不接受",()=>{
  const {api}=runtime();
  const item=product("RJ100001","没有封面的作品");
  const display=api.selectedPlannerProductDisplay(item);
  assert.equal(display.image,"");
  assert.equal(api.selectedPlannerSafeUrl("javascript:alert(1)",{image:true}),"");
  assert.equal(api.selectedPlannerSafeUrl("https://example.com/product_id/RJ100001.html",{productId:item.id}),"");
  const list=new Element("ul");
  api.appendSelectedPlannerProduct(list,item,{price:1000},1000,(value)=>`${value}円`);
  assert.equal(find(list,"dltracker-selected-cover-placeholder").length,1);
  assert.equal(find(list,"dltracker-selected-product-title")[0].textContent,item.title);
  assert.doesNotMatch(visible(list),/RJ100001/);
});

test("固定满减逐件整数分摊相加等于订单应付，清楚标记非单买价",async()=>{
  const {api}=runtime();
  const products=await api.prepareSelectedPlannerProducts([
    product("RJ100001","作品甲",333),product("RJ100002","作品乙",667),
  ]);
  const calculation=planFor(products,401);
  const result=new Element("div");
  api.renderSelectedPlanResults(result,calculation,products);
  const amounts=find(result,"dltracker-selected-product-price").map((node)=>Number(node.textContent.match(/(\d+)円/)[1]));
  assert.deepEqual(amounts,[199,400]);
  assert.equal(amounts.reduce((sum,value)=>sum+value,0),calculation.currentBestTotal);
  assert.match(visible(result),/本单券后分摊/);
  assert.match(visible(result),/不能视作独立单买价/);
  assert.doesNotMatch(visible(result),/RJ100001|RJ100002/);
});

test("三件各1円减2円时尾差不超过任何一件，所有分摊精确合计",()=>{
  const {sandbox}=runtime();
  for (const prices of [[1,1,1],[0,1,0],[5,1,1],[3,7,11],[200,900,0,5]]) {
    const subtotal=prices.reduce((sum,value)=>sum+value,0);
    for (const discount of [...new Set([0,1,Math.max(0,subtotal-1),subtotal])]) {
      const order={discount,lines:prices.map((price,index)=>({id:`P${index}`,price,couponTarget:true}))};
      const shares=sandbox.recommendationFinalPriceMap({currentPlan:{orders:[order]}});
      const amounts=Array.from(shares.values());
      assert.equal(amounts.reduce((sum,value)=>sum+value,0),subtotal-discount);
      assert.ok(amounts.every((amount,index)=>Number.isInteger(amount)&&amount>=0&&amount<=prices[index]));
    }
  }
  const shares=sandbox.recommendationFinalPriceMap({currentPlan:{orders:[{discount:2,
    lines:["A","B","C"].map((id)=>({id,price:1,couponTarget:true}))}]}});
  assert.deepEqual(Array.from(shares.values()),[0,0,1]);
});

test("已选方案超过一分钟后凑单比较不再读取新候选配旧报价",async()=>{
  let requests=0;
  const {api}=runtime({ensureProductMetadataBatches:async()=>{requests++;return new Map()}});
  const box=new Element("div");
  await api.calculateSelectedPlannerExtras({createdAt:Date.now()-60001},box,new Element("button"));
  assert.equal(requests,0);
  assert.match(box.textContent,/超过一分钟/);
});

test("没有实际折扣记录时不把原价相等宣传为持平史低",()=>{
  const {api}=runtime();
  const list=new Element("ul");
  api.appendSelectedPlannerProduct(list,product("RJ100001","普通作品",1000,{
    historyRecord:{rjCode:"RJ100001",lowestPrice:1000,regularPrice:1000,discountRate:0},
  }),{price:1000},1000,(value)=>`${value}円`);
  assert.match(visible(list),/历史记录价 1,000円 · 无折扣记录/);
  assert.doesNotMatch(visible(list),/持平史低|低于记录/);
});

test("分单保留主价人民币估算，平台与历史事实使用简短日元",()=>{
  const {api}=runtime();
  const list=new Element("ul");
  api.appendSelectedPlannerProduct(list,product("RJ100001","折扣作品",1000,{
    historyRecord:{rjCode:"RJ100001",lowestPrice:800,regularPrice:1000,discountRate:20},
  }),{price:1000,couponTarget:true},750,(value)=>`${value}円（约人民币）`);
  assert.match(find(list,"dltracker-selected-product-price")[0].textContent,/约人民币/);
  assert.equal(find(list,"dltracker-selected-product-facts")[0].textContent,"平台 1,000円 · 史低 800円 · 高于史低 200円");
});

test("准备作品只查同语言父商品缓存，不借用日语原作历史",async()=>{
  const lookups=[];
  const {api}=runtime({getPriceRecord:async(id)=>{lookups.push(id);return {rjCode:id,lowestPrice:800,regularPrice:1000};}});
  const products=await api.prepareSelectedPlannerProducts([product("RJ200003","译者作品",1000,{
    translationInfo:{is_child:true,parent_workno:"RJ200002",original_workno:"RJ100001",lang:"CHI_HANS"},
  })]);
  assert.deepEqual(lookups,["RJ200002"]);
  assert.equal(products[0].historyRecord.rjCode,"RJ200002");
});

test("凑单先展示净支出，只有明确点击才加入本地选择且保持实际SKU",async()=>{
  const chosen=product("RJ100001","已选作品",1000);
  const extra=product("RJ200003","额外译者作品",200,{
    translationInfo:{is_child:true,parent_workno:"RJ200002",lang:"CHI_HANS"},makerName:"译者甲",
  });
  const combined=planFor([chosen,extra],400);
  const {api,sandbox,state}=runtime({
    ensureProductMetadataBatches:async()=>new Map([[extra.id,extra]]),
    buildBundleRecommendations:async(_active,candidates)=>{
      state.quotes++;
      return [{kind:"spend",alternatives:[{added:candidates,calculation:combined,total:800,baselineTotal:1000,netAdditionalSpend:-200}]}];
    },
  });
  sandbox.state=state;
  vm.runInContext(`selectedPlannerContextIsCurrent=()=>state.valid;
    saveSelectedPlanIds=(ids)=>{state.saved=Array.from(ids)};
    invalidateSelectedPlan=()=>{};refreshSelectedPlanner=()=>{};`,sandbox);
  const context={root:{},ids:[chosen.id],products:[chosen],later:[extra],coupons:[],calculation:planFor([chosen])};
  const initial=new Element("div");
  api.appendSelectedPlannerExtras(initial,context);
  assert.equal(state.quotes,0);
  assert.equal(state.saved,null);
  const results=new Element("div");
  await api.calculateSelectedPlannerExtras(context,results,new Element("button"));
  assert.match(visible(results),/整单少付 200円/);
  assert.match(visible(results),/不加选 1000円 → 包含额外作品 800円/);
  assert.equal(state.saved,null);
  const action=find(results,"dltracker-planner-secondary").find((node)=>node.textContent.includes("加入本次选择"));
  action.events.click();
  assert.deepEqual(Array.from(state.saved),["RJ100001","RJ200003"]);
});

test("凑单计算期间方案失效时不展示可点击的旧候选",async()=>{
  const {api,sandbox,state}=runtime({ensureProductMetadataBatches:async()=>new Map(),
    buildBundleRecommendations:async()=>{state.valid=false;return []}});
  sandbox.state=state;
  vm.runInContext("selectedPlannerContextIsCurrent=()=>state.valid",sandbox);
  const box=new Element("div");
  await api.calculateSelectedPlannerExtras({products:[product("RJ100001","作品")],later:[],coupons:[],calculation:{rules:new Map()}},box,new Element("button"));
  assert.match(box.textContent,/已变化/);
  assert.equal(find(box,"dltracker-selected-extra-plan").length,0);
});
