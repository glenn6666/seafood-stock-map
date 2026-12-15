// 團購查詢 UI 煙霧測試（選用）：不連真正的後端／試算表，所有 API 都在瀏覽器端攔截、用假資料。
// 需要：npm run build 後的 vite preview（127.0.0.1:4173）、playwright-core（NODE_PATH 指向其安裝位置）、google-chrome。SHOTS 指定截圖資料夾。
import {chromium} from "playwright-core";
const B="http://127.0.0.1:4173/seafood-stock-map/",S=process.env.SHOTS??"/tmp/gb/shots/";
import {mkdirSync} from "node:fs";mkdirSync(S,{recursive:true});
const out=[];const ok=(c,m)=>out.push((c?"✅ ":"❌ ")+m);
const mk=(tab,row,name,item,o={})=>({tab,row,fp:`${name}|${item}|1|$100`,checked:false,canTick:tab==="arrived",note:"",name,item,qty:"1",price:"$100",subtotal:"$100",photo:"",pickedAt:"",...o});
let DB=[mk("arrived",2,"@測試甲","假蝦"),mk("arrived",4,"@測試甲","假魚",{checked:true,pickedAt:"2026/12/02 15:54"}),mk("notArrived",2,"@測試甲","假蟹",{note:"未到貨"}),mk("arrived",9,"@測試乙","假干貝")];
const calls=[];let conflictNext=false;
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
const ctx=await b.newContext({viewport:{width:390,height:844}});const pg=await ctx.newPage();const errs=[];pg.on("pageerror",e=>errs.push(e.message));
let confirms=0;pg.on("dialog",d=>{confirms++;d.accept()});
await pg.route("**/backend-config.json",r=>r.fulfill({json:{apiOrigin:"https://api.test"}}));
await pg.route("https://api.test/**",async r=>{const u=new URL(r.request().url()),m=r.request().method();
 const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*","Access-Control-Allow-Methods":"*"};
 if(m==="OPTIONS")return r.fulfill({status:204,headers:cors});
 const j=(o,s=200)=>r.fulfill({status:s,headers:cors,contentType:"application/json",body:JSON.stringify(o)});
 if(u.pathname==="/api/auth/login")return j({token:"t"});
 if(u.pathname==="/api/me")return j({role:"staff",legacy:false,username:"clerk"});
 if(u.pathname==="/api/groupbuy/search"){const q=u.searchParams.get("q");calls.push(["search",q]);return j({rows:DB.filter(x=>x.name.includes(q)),truncated:false})}
 if(u.pathname==="/api/groupbuy/update"){const b=JSON.parse(r.request().postData());calls.push(["update",b]);const row=DB.find(x=>x.row===b.row&&x.tab===b.tab);
  if(conflictNext){conflictNext=false;row.note="別人改的";return j({error:"這筆的備註剛被別人改過，已更新為最新狀態",code:"CONFLICT",row},409)}
  if(b.set.checked!==undefined){row.checked=b.set.checked;row.pickedAt=b.set.checked?"2026/12/09 18:30":""}if(b.set.note!==undefined)row.note=b.set.note;return j({row})}
 return j({},404)});
await pg.goto(B);await pg.fill("#user","clerk");await pg.fill("#key","pw-123456");await pg.click("text=開啟庫存");await pg.waitForSelector(".admin-nav");
ok(await pg.locator(".admin-tabs button:has-text('團購查詢')").count()===1,"店員看得到「團購查詢」分頁");
await pg.click(".admin-tabs button:has-text('團購查詢')");
await pg.fill('[aria-label="客戶名稱"]',"測試");await pg.keyboard.press("Enter");await pg.waitForSelector(".gb-customer");
ok(await pg.locator(".gb-customer").count()===2,"依客戶分組（2 位）");
ok(await pg.locator(".gb-item").count()===3,"預設不顯示已取貨（甲 2 筆＋乙 1 筆）");
await pg.screenshot({path:S+"01-search.png",fullPage:true});
await pg.check("text=顯示已取貨");ok(await pg.locator(".gb-item").count()===4,"勾選「顯示已取貨」後出現已取貨品項");
ok(await pg.locator(".gb-item.picked .tag:has-text('2026/12/02 15:54')").count()===1,"已取貨顯示取貨時間");
ok(await pg.locator(".gb-item:has-text('假蟹') input[type=checkbox]").isDisabled(),"預購中品項的勾選方塊停用");
await pg.uncheck("text=顯示已取貨");
await pg.locator(".gb-item:has-text('假蝦') .gb-check input").click();await pg.waitForSelector(".admin-msg:has-text('已勾選取貨')");
const up=calls.find(c=>c[0]==="update")[1];ok(up.set.checked===true&&up.expect.checked===false&&up.row===2&&up.tab==="arrived"&&up.fp.includes("假蝦"),"勾選送出：列號、指紋、原值、新值都帶上");
ok(await pg.locator(".gb-item:has-text('假蝦')").count()===0,"勾選後該品項從待取清單消失");
const inp=pg.locator(".gb-item:has-text('假蟹') .gb-note input");await inp.fill("訂金已付");
ok(await pg.locator(".gb-item:has-text('假蟹') .gb-note button").isEnabled(),"改備註後「儲存備註」可按");
await pg.locator(".gb-item:has-text('假蟹') .gb-note button").click();await pg.waitForSelector(".admin-msg:has-text('已更新備註')");
ok(calls.filter(c=>c[0]==="update").pop()[1].expect.note==="未到貨","備註儲存帶上原備註供衝突檢查");
conflictNext=true;await inp.fill("我的備註");await inp.press("Enter");await pg.waitForSelector(".admin-error:has-text('別人改過')");
ok(await inp.inputValue()==="別人改的","衝突時畫面換成試算表目前的備註");
await pg.screenshot({path:S+"02-after.png",fullPage:true});
await pg.check("text=顯示已取貨");await pg.locator(".gb-item:has-text('假魚') .gb-check input").click();await pg.waitForSelector(".gb-pickup-confirm");
await pg.getByRole("button",{name:"保留已取貨",exact:true}).click();ok(await pg.locator(".gb-item:has-text('假魚') .gb-check input").isChecked(),"保留已取貨不會改變狀態");
await pg.locator(".gb-item:has-text('假魚')").getByRole("button",{name:"改回未取貨",exact:true}).click();await pg.getByRole("button",{name:"確認改回未取貨",exact:true}).click();await pg.waitForSelector(".admin-msg:has-text('已改回未取貨')");
ok(confirms===0,"取消取貨使用頁面內確認，不彈出瀏覽器對話框");
ok(errs.length===0,"沒有頁面錯誤"+(errs.length?"："+errs.join("|"):""));
console.log(out.join("\n"));await b.close();process.exit(out.some(x=>x.startsWith("❌"))?1:0);
