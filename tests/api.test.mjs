// 本機 API 測試：需先 `npm run worker:dev`（本機 D1），並已套用 tests/seed-legacy-inventory.sql 與 migrations。
import assert from "node:assert/strict";
const BASE=process.env.API??"http://127.0.0.1:8787",LEGACY=process.env.LEGACY_TOKEN??"local-test-token-123";
const key=()=>crypto.randomUUID().replace(/-/g,"");
let ipSeq=0;const freshIp=()=>`203.0.113.${++ipSeq}`;
async function api(path,{method="GET",token,body,ip="198.51.100.1"}={}){
 const h={"CF-Connecting-IP":ip};if(token)h.Authorization=`Bearer ${token}`;if(body)h["Content-Type"]="application/json";
 const r=await fetch(BASE+path,{method,headers:h,body:body?JSON.stringify(body):undefined});
 return {status:r.status,data:await r.json()};
}
const results=[];async function t(name,fn){if(process.env.TEST_FILTER&&!new RegExp(process.env.TEST_FILTER).test(name))return;try{await fn();results.push(["✅",name])}catch(e){results.push(["❌",name+"："+e.message]);}}
const qty=async(tok,id)=>(await api("/api/inventory",{token:tok})).data.items.find(i=>i.id===id).quantity;
const A="A-肉類-1",B="A-肉類-2",C="D-乾貨區-1";
let admin,staff,staffId,staff2Token;const staff2=()=>staff2Token;
await t("首位管理員建立前，舊管理密碼可讀庫存；建立首位管理員",async()=>{
 assert.equal((await api("/api/inventory",{token:LEGACY})).status,200);
 assert.equal((await api("/api/users",{method:"POST",token:LEGACY,body:{username:"x",password:"12345678"}})).status,403);
 const r=await api("/api/auth/bootstrap",{method:"POST",token:LEGACY,body:{username:"boss",password:"boss-pass-123"}});
 assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal((await api("/api/auth/bootstrap",{method:"POST",token:LEGACY,body:{username:"boss2",password:"boss-pass-123"}})).status,409,"已有管理員時不能再用原密碼建立");
 assert.equal((await api("/api/inventory",{token:LEGACY})).status,200,"建立管理員後舊密碼仍可用（直到停用）");
 assert.equal((await api("/api/me",{token:LEGACY})).data.needsBootstrap,false);
 admin=(await api("/api/auth/login",{method:"POST",body:{username:"boss",password:"boss-pass-123"}})).data.token;assert.ok(admin);
 assert.equal((await api("/api/auth/login",{method:"POST",body:{username:"boss",password:"wrong-pass"}})).status,401);
});
await t("既有庫存、儲位、照片、冰箱資料保留",async()=>{
 const it=(await api("/api/inventory",{token:admin})).data.items;
 const a=it.find(i=>i.id===A),b=it.find(i=>i.id===B);
 assert.deepEqual([a.zone,a.quantity,a.photoId,a.fridgeId],["01",10,"photo-1","01-left"]);
 assert.deepEqual([b.zone,b.photoId,b.fridgeId,b.positionNote],["04","photo-2","04-right","03右側"]);
});
await t("新增店員帳號並登入",async()=>{
 const r=await api("/api/users",{method:"POST",token:admin,body:{username:"clerk",password:"clerk-pass-1",role:"staff"}});
 assert.equal(r.status,200,JSON.stringify(r.data));staffId=r.data.user.id;
 staff=(await api("/api/auth/login",{method:"POST",body:{username:"clerk",password:"clerk-pass-1"}})).data.token;assert.ok(staff);
});
await t("橫式菜單：權限、草稿隔離、正式發布、原圖備份與版本衝突",async()=>{
 const path="/api/dine-catalog",publicPath="/api/public/dine-catalog";
 const before=(await api(publicPath)).data.catalog;
 assert.equal(before.pages.length,1);
 assert.equal(before.pages[0].id,"merged-menu");
 assert.equal(before.pages[0].mode,"layers");
 assert.equal((await api(path)).status,401);
 const loaded=await api(path,{token:staff});
 assert.equal(loaded.status,200);
 const {draft,revision}=loaded.data;
 assert.deepEqual(draft.pages.slice(0,2).map(p=>p.original.split("/").at(-1)),["menu-1.webp","menu-2.webp"]);
 const merged=draft.pages.find(p=>p.id==="merged-menu");
 const television=draft.pages[2];
 assert.equal(television.title,"電視菜單");
 assert.equal(television.layers.filter(l=>l.id.endsWith("-image")).length,36);
 television.mode="layers";
 television.layers.find(l=>l.id==="tv-dish-1-price").text="$510";
 draft.pages[0].mode="layers";
 const layer=merged.layers.find(l=>l.type==="text");
 Object.assign(layer,{text:"測試發布",x:120,y:110,width:300,height:60,color:"#123abc",fontSize:30});
 draft.pages[0].layers.push(draft.pages[0].layers.shift());
 const invalid=structuredClone(draft);
 invalid.pages[1].layers.push(null);
 const put=(catalog,rev,action)=>api(path,{method:"PUT",token:staff,body:{catalog,revision:rev,action}});
 assert.equal((await put(invalid,revision,"draft")).status,400);
 const saved=await put(draft,revision,"draft");
 assert.equal(saved.status,200,JSON.stringify(saved.data));
 assert.deepEqual((await api(path,{token:staff})).data.draft,draft);
 assert.deepEqual((await api(publicPath)).data,{catalog:before});
 assert.equal((await put(draft,revision,"publish")).status,409);
 assert.equal((await put(draft,saved.data.revision,"publish")).status,200);
 assert.deepEqual((await api(publicPath)).data,{catalog:{...draft,pages:[merged]}});
 const published=await api(path,{token:staff});
 assert.deepEqual(published.data.published.pages[2],television);
 const legacy=await put({...draft,pages:draft.pages.slice(0,2)},published.data.revision,"draft");
 assert.equal(legacy.status,200);
 assert.deepEqual((await api(path,{token:staff})).data.draft.pages[2],television);
 assert.deepEqual((await api(path,{token:staff})).data.draft.pages.find(p=>p.id==="merged-menu"),merged);
});
await t("商品販售：員工可改價／照片／限量／展示與批次上下架，成本與帳號仍受保護",async()=>{
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{cost:"180",onSale:true,dailyLimit:0,perOrderMax:5}})).status,200);
 const sp=(await api("/api/products",{token:staff})).data.items;assert.ok(sp.every(p=>!("cost" in p)),"店員回應不可含成本");
 assert.equal((await api("/api/products",{token:admin})).data.items.find(p=>p.id===A).cost,"180");
 assert.equal((await api("/api/users",{token:staff})).status,403);
 assert.equal((await api("/api/users",{method:"POST",token:staff,body:{username:"evil",password:"12345678"}})).status,403);
 const path=`/api/products/${encodeURIComponent(A)}`;
 const display=(await api("/api/products",{token:staff})).data.units.find(u=>u.active).id;
 assert.equal((await api(path,{method:"PATCH",token:staff,body:{price:"299",dailyLimit:20,perOrderMax:3,onSale:true,displayZone:display,imageUrl:"https://example.com/product.webp"}})).status,200);
 const saved=(await api("/api/products",{token:staff})).data.items.find(p=>p.id===A);
 assert.equal(saved.price,"299");assert.equal(saved.dailyLimit,20);assert.equal(saved.perOrderMax,3);assert.equal(saved.displayZone,display);assert.equal(saved.imageUrl,"https://example.com/product.webp");
 for(const body of [{cost:"1"},{costNum:1},{costNum:null,price:"1"}])assert.equal((await api(path,{method:"PATCH",token:staff,body})).status,403);
 assert.equal((await api(path,{method:"PATCH",body:{price:"1"}})).status,401);
 assert.equal((await api(path,{method:"PATCH",token:staff,body:{dailyLimit:-1}})).status,400);
 assert.equal((await api("/api/products/bulk-on-sale",{method:"POST",token:staff,body:{ids:[A,B],onSale:true}})).status,200);
 assert.equal((await api("/api/products/bulk-on-sale",{method:"POST",token:staff,body:{ids:[B],onSale:false}})).status,200);
 const {readFile}=await import("node:fs/promises");const photo=await readFile(new URL("../products/20261124/mullet-roe.webp",import.meta.url));
 const uploaded=await fetch(BASE+"/api/products/photos",{method:"POST",headers:{Authorization:`Bearer ${staff}`,"Content-Type":"image/webp"},body:photo});
 assert.equal(uploaded.status,200);const uploadedPhoto=await uploaded.json();assert.match(uploadedPhoto.imageUrl,/^\/api\/public\/dine-photos\//);
 assert.equal((await api(path,{method:"PATCH",token:staff,body:{imageUrl:uploadedPhoto.imageUrl}})).status,200);
 assert.equal((await api(path,{method:"PATCH",token:staff,body:{price:"269",dailyLimit:0,perOrderMax:5,displayZone:"",imageUrl:""}})).status,200);
 const inv=(await api("/api/inventory",{token:staff})).data.items.find(i=>i.id===A);
 assert.equal((await api("/api/inventory",{method:"POST",token:staff,body:{...inv,price:"1"}})).status,403,"店員改價應被拒");
 const ok=await api("/api/inventory",{method:"POST",token:staff,body:{...inv,quantity:inv.quantity+2,expectedQuantity:inv.quantity}});
 assert.equal(ok.status,200,"店員可調整數量");
 const cf=await api("/api/inventory",{method:"POST",token:staff,body:{...inv,quantity:99,expectedQuantity:inv.quantity}});
 assert.equal(cf.status,409,"過期數量應被拒（避免覆蓋）");
 assert.equal(cf.data.conflict,true);assert.equal(cf.data.latest.quantity,inv.quantity+2,"409 需回傳最新數量");
 assert.equal(await qty(admin,A),inv.quantity+2,"衝突時不得覆蓋");
 await api("/api/inventory",{method:"POST",token:admin,body:{...inv,quantity:10,expectedQuantity:inv.quantity+2}});
 assert.equal(await qty(admin,A),10);
});
await t("建立訂單扣庫存；重複送出不重複扣",async()=>{
 const k=key(),body={idempotencyKey:k,customerName:"王小明",phone:"0912345678",items:[{id:A,qty:3}]};
 const r1=await api("/api/orders",{method:"POST",token:staff,body});assert.equal(r1.status,200,JSON.stringify(r1.data));
 assert.equal(await qty(admin,A),7);
 const r2=await api("/api/orders",{method:"POST",token:staff,body});assert.equal(r2.data.duplicate,true);assert.equal(r2.data.order.id,r1.data.order.id);
 assert.equal(await qty(admin,A),7,"重複送出不得再扣");
 globalThis.o1=r1.data.order;
});
await t("取消補回庫存，重複取消只補一次",async()=>{
 const c1=await api(`/api/orders/${o1.id}/cancel`,{method:"POST",token:staff});assert.equal(c1.status,200);
 assert.equal(await qty(admin,A),10);
 const c2=await api(`/api/orders/${o1.id}/cancel`,{method:"POST",token:staff});assert.equal(c2.data.alreadyCancelled,true);
 await Promise.all([1,2,3].map(()=>api(`/api/orders/${o1.id}/cancel`,{method:"POST",token:admin})));
 assert.equal(await qty(admin,A),10,"多次取消不得多補");
});
await t("庫存不足拒絕",async()=>{
 const r=await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"A",items:[{id:C,qty:4}]}});
 assert.equal(r.status,409);assert.equal(await qty(admin,C),3);
});
await t("超過每日限量拒絕",async()=>{
 await api(`/api/products/${encodeURIComponent(B)}`,{method:"PATCH",token:admin,body:{dailyLimit:2,onSale:true}});
 assert.equal((await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"A",items:[{id:B,qty:2}]}})).status,200);
 const r=await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"A",items:[{id:B,qty:1}]}});
 assert.equal(r.status,409);assert.match(r.data.error,/今日限量/);
 assert.equal(await qty(admin,B),3,"失敗訂單不得扣庫存");
});
await t("同時多台裝置下單不會超賣",async()=>{
 // C 庫存 3，同時送 10 筆各 1 件
 const rs=await Promise.all(Array.from({length:10},()=>api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"併發",items:[{id:C,qty:1}]}})));
 assert.equal(rs.filter(r=>r.status===200).length,3,"只能成立 3 筆");
 assert.equal(await qty(admin,C),0);
});
await t("訂單狀態流程",async()=>{
 const o=(await api("/api/orders",{token:staff})).data.orders.find(x=>x.status==="待處理");
 for(const s of ["備貨中","可取貨","已完成"])assert.equal((await api(`/api/orders/${o.id}/status`,{method:"POST",token:staff,body:{status:s}})).status,200);
 assert.equal((await api(`/api/orders/${o.id}/cancel`,{method:"POST",token:staff})).status,409,"已完成不可取消");
});
let lookup;
await t("顧客頁：只顯示上架商品與可訂數量，不含成本／儲位",async()=>{
 const m=(await api("/api/public/menu")).data.items;
 assert.ok(m.length>=1&&m.every(i=>["A-肉類-1","A-肉類-2"].includes(i.id)),"只顯示上架商品");
 const s=JSON.stringify(m);for(const f of ["cost","zone","photoId","fridgeId","positionNote","quantity","batch","180"])assert.ok(!s.includes(`"${f}"`)&&!s.includes(':"180"'),`不可含 ${f}`);
 const a=m.find(i=>i.id===A);assert.equal(a.available,5,"可訂數量受每筆上限限制");
 assert.equal((await api("/api/public/menu")).data.items.find(i=>i.id===C),undefined);
});
await t("顧客下單（免密碼）、未上架/超過上限拒絕、重複送出不重扣",async()=>{
 assert.equal((await api("/api/public/orders",{method:"POST",body:{idempotencyKey:key(),customerName:"林",phone:"0911222333",items:[{id:C,qty:1}]}})).status,400);
 assert.equal((await api("/api/public/orders",{method:"POST",body:{idempotencyKey:key(),customerName:"林",phone:"0911222333",items:[{id:A,qty:6}]}})).status,409);
 const k=key(),body={idempotencyKey:k,customerName:"林小姐",phone:"0911222333",items:[{id:A,qty:2}]};
 const r=await api("/api/public/orders",{method:"POST",body});assert.equal(r.status,200,JSON.stringify(r.data));
 const r2=await api("/api/public/orders",{method:"POST",body});assert.equal(r2.data.lookupToken,r.data.lookupToken);
 assert.equal(await qty(admin,A),8);lookup=r.data.lookupToken;assert.ok(lookup.length>=32);
});
await t("訂單查詢連結：可看狀態，不含電話/成本/儲位；錯誤代碼查不到",async()=>{
 let r=await api(`/api/public/orders/${lookup}`);assert.equal(r.status,200);assert.equal(r.data.order.status,"待處理");
 const s=JSON.stringify(r.data);for(const f of ["phone","0911222333","zone","cost","lookupToken","id\""])assert.ok(!s.includes(f),`不可含 ${f}`);
 const o=(await api("/api/orders",{token:staff})).data.orders.find(x=>x.lookupToken===lookup);
 await api(`/api/orders/${o.id}/status`,{method:"POST",token:staff,body:{status:"可取貨"}});
 r=await api(`/api/public/orders/${lookup}`);assert.equal(r.data.order.status,"可取貨");
 assert.equal((await api(`/api/public/orders/${"x".repeat(32)}`)).status,404);
 assert.equal((await api("/api/orders")).status,401,"未登入不能看訂單列表");
});
await t("停用帳號、重設密碼後登入立即失效",async()=>{
 assert.equal((await api("/api/inventory",{token:staff})).status,200);
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:admin,body:{password:"new-clerk-pass"}})).status,200);
 assert.equal((await api("/api/inventory",{token:staff})).status,401,"重設密碼後舊登入失效");
 assert.equal((await api("/api/auth/login",{method:"POST",body:{username:"clerk",password:"clerk-pass-1"}})).status,401);
 staff=(await api("/api/auth/login",{method:"POST",body:{username:"clerk",password:"new-clerk-pass"}})).data.token;
 assert.equal((await api("/api/inventory",{token:staff})).status,200);
 await api(`/api/users/${staffId}`,{method:"PATCH",token:admin,body:{active:false}});
 assert.equal((await api("/api/inventory",{token:staff})).status,401,"停用後失效");
 assert.equal((await api("/api/auth/login",{method:"POST",body:{username:"clerk",password:"new-clerk-pass"}})).status,401);
});
await t("不能停用最後一位管理員",async()=>{
 const u=(await api("/api/users",{token:admin})).data.users.find(x=>x.username==="boss");
 assert.equal((await api(`/api/users/${u.id}`,{method:"PATCH",token:admin,body:{active:false}})).status,409);
});
await t("店員新增商品不能設定售價（後端改用目錄售價／空白）",async()=>{
 assert.equal((await api("/api/users",{method:"POST",token:admin,body:{username:"clerk2",password:"clerk2-pass-1",role:"staff"}})).status,200);
 const st=staff2Token=(await api("/api/auth/login",{method:"POST",body:{username:"clerk2",password:"clerk2-pass-1"}})).data.token;assert.ok(st);
 const base={zone:"01",spec:"350g",quantity:4,unit:"件",minimum:0,batch:"",category:"肉類",tracked:true,photoId:"",fridgeId:"",positionNote:""};
 let r=await api("/api/inventory",{method:"POST",token:st,body:{...base,id:"A-肉類-3",name:"美國安格斯霜降比臉大牛排",price:"1"}});
 assert.equal(r.status,200);assert.equal(r.data.item.price,"269");
 assert.equal((await api("/api/inventory",{token:admin})).data.items.find(i=>i.id==="A-肉類-3").price,"269","店員送的售價不得寫入");
 r=await api("/api/inventory",{method:"POST",token:st,body:{...base,id:"custom-new-1",name:"新品",price:"999"}});
 assert.equal(r.status,200);assert.equal((await api("/api/inventory",{token:admin})).data.items.find(i=>i.id==="custom-new-1").price,"");
 r=await api("/api/inventory",{method:"POST",token:admin,body:{...base,id:"custom-new-2",name:"新品2",price:"150"}});
 assert.equal((await api("/api/inventory",{token:admin})).data.items.find(i=>i.id==="custom-new-2").price,"150","管理員可設售價");
});
await t("批次上架／下架：管理員與店員均可；預設不上架",async()=>{
 const ids=["A-肉類-3","custom-new-1","custom-new-2"];
 let m=(await api("/api/public/menu")).data.items;assert.ok(ids.every(id=>!m.some(i=>i.id===id)),"新商品預設不上架");
 assert.equal((await api("/api/products/bulk-on-sale",{method:"POST",token:staff2(),body:{ids,onSale:true}})).status,200);
 let r=await api("/api/products/bulk-on-sale",{method:"POST",token:admin,body:{ids,onSale:true}});assert.equal(r.data.changed,3);
 m=(await api("/api/public/menu")).data.items;assert.ok(ids.every(id=>m.some(i=>i.id===id)));
 r=await api("/api/products/bulk-on-sale",{method:"POST",token:admin,body:{ids,onSale:false}});assert.equal(r.data.changed,3);
 m=(await api("/api/public/menu")).data.items;assert.ok(ids.every(id=>!m.some(i=>i.id===id)));
});
await t("顧客端展示櫃：管理員與店員可指定商品位置，店員不能改櫃名，公開 API 不含儲位／成本",async()=>{
 let m=(await api("/api/public/menu")).data;
 assert.ok(Array.isArray(m.units)&&m.units.some(u=>u.type==="tank")&&m.units.some(u=>u.type==="freezer"),"預設展示櫃");
 const a=m.items.find(i=>i.id===A);assert.deepEqual(Object.keys(a.displayUnit).sort(),["area","id","kind","name","type"]);
 assert.equal(a.displayUnit.id,"f1","肉類自動分到 01 牛肉冷藏櫃");
 assert.deepEqual(m.units.map(u=>u.id),["f1","f2","f3","c1","c2","c3","t1","t4","t7","s7"],"新配置 10 個展示櫃，舊櫃停用");
 const s=JSON.stringify(m);for(const f of ["zone","cost","photoId","fridgeId","positionNote","quantity","displayZone","01-left","photo-1"])assert.ok(!s.includes(`"${f}"`)&&!s.includes(f==="01-left"||f==="photo-1"?f:"\u0000"),`公開 API 不可含 ${f}`);
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:staff2(),body:{displayZone:"t1"}})).status,200,"店員可指定商品展示櫃");
 assert.equal((await api("/api/display-units/t1",{method:"PATCH",token:staff2(),body:{name:"x"}})).status,403,"店員不能改展示櫃名稱");
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{displayZone:"no-such"}})).status,400);
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{displayZone:"t1"}})).status,200);
 m=(await api("/api/public/menu")).data;assert.equal(m.items.find(i=>i.id===A).displayUnit.type,"tank");
 assert.equal((await api("/api/display-units/t1",{method:"PATCH",token:admin,body:{name:"活體魚缸"}})).status,200);
 m=(await api("/api/public/menu")).data;assert.equal(m.items.find(i=>i.id===A).displayUnit.name,"活體魚缸");
 const sp=(await api("/api/products",{token:staff2()})).data;assert.equal(sp.items.find(i=>i.id===A).displayZone,"t1");assert.ok(sp.items.every(i=>!("cost" in i)));
 await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{displayZone:""}});
 m=(await api("/api/public/menu")).data;assert.equal(m.items.find(i=>i.id===A).displayUnit.id,"f1","清空後回到自動分配");
});
await t("展示櫃自動分配：活泰國蝦→t4、常溫活魚→t7、乾貨→s7、冰鮮貝類→c2、火鍋料→f3",async()=>{
 const base={zone:"unassigned",spec:"",quantity:5,unit:"份",minimum:0,batch:"",price:"100",tracked:true,photoId:"",fridgeId:"",positionNote:""};
 const cases=[["auto-1","活泰國蝦","活海鮮","t4"],["auto-2","活吳郭魚","活魚 常溫","t7"],["auto-3","蝦米","乾貨","s7"],["auto-4","海瓜子","冰鮮","c2"],["auto-5","蛋餃","火鍋料","f3"],["auto-6","鮭魚","冷凍海鮮","f2"],["auto-7","活龍蝦","活海鮮","t1"]];
 for(const [id,name,category] of cases)assert.equal((await api("/api/inventory",{method:"POST",token:admin,body:{...base,id,name,category}})).status,200);
 const p=(await api("/api/products",{token:admin})).data.items;
 for(const [id,,,u] of cases)assert.equal(p.find(i=>i.id===id).displayUnitId,u,id);
});
const COUPON_ID="coupon-test-1";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let coupon;
await t("釣蝦遊戲：目標／工具驗證、太快／未達標不發券；正常完成發券，同一局不能領第二次",async()=>{
 await api("/api/inventory",{method:"POST",token:admin,body:{id:COUPON_ID,zone:"unassigned",name:"帝王蟹腳",spec:"1kg",quantity:20,unit:"盒",minimum:0,batch:"",category:"冷凍海鮮",price:"600",tracked:true,photoId:"",fridgeId:"",positionNote:""}});
 await api(`/api/products/${COUPON_ID}`,{method:"PATCH",token:admin,body:{onSale:true}});
 const ip=freshIp();
 let g=(await api("/api/public/game/start",{method:"POST",ip})).data;assert.ok(g.gameId&&g.seconds===30&&g.target===1500&&g.kind==="shrimp"&&g.tool==="rod","預設：蝦＋釣竿");
 assert.equal((await api("/api/public/game/start",{method:"POST",ip,body:{target:"whale",tool:"rod"}})).status,400,"未知目標");
 assert.equal((await api("/api/public/game/start",{method:"POST",ip,body:{target:"crab",tool:"bomb"}})).status,400,"未知工具");
 const gl=(await api("/api/public/game/start",{method:"POST",ip,body:{target:"lobster",tool:"net"}})).data;assert.ok(gl.seconds===30&&gl.target===1500,"龍蝦固定 30 秒，1500 分領券");
 assert.equal((await api("/api/public/game/finish",{method:"POST",ip,body:{gameId:g.gameId,caught:4}})).status,400,"12 秒內完成視為作弊");
 assert.equal((await api("/api/public/game/finish",{method:"POST",ip:freshIp(),body:{gameId:g.gameId,caught:4}})).status,404,"其他 IP 不能代領");
 const g2=(await api("/api/public/game/start",{method:"POST",ip,body:{target:"crab",tool:"rod"}})).data;assert.ok(g2.seconds===30&&g2.target===1500,"螃蟹固定 30 秒，1500 分領券");
 assert.equal(new URL(BASE).hostname,"127.0.0.1","Time fixtures are local only");
 const {execFileSync}=await import("node:child_process");
 execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","DB","--local","--persist-to",process.env.PERSIST??".wrangler/state","--command","UPDATE game_sessions SET started_at=CAST(strftime('%s','now') AS INTEGER)-30 WHERE finished=0"],{stdio:"ignore"});
 assert.equal((await api("/api/public/game/finish",{method:"POST",ip,body:{gameId:g.gameId,caught:5}})).data.won,false,"5 隻不發券");
 assert.equal((await api("/api/public/game/finish",{method:"POST",ip,body:{gameId:gl.gameId,caught:5}})).data.won,true,"5 隻龍蝦 1550 分也可取得資格");
 const rs=await Promise.all([1,2,3].map(()=>api("/api/public/game/finish",{method:"POST",ip,body:{gameId:g2.gameId,caught:6}})));
 const wins=rs.filter(r=>r.status===200&&r.data.won);assert.equal(wins.length,1,"同一局同時送出只發一張");
 assert.equal(wins[0].data.eligible,true);assert.equal(wins[0].data.coupon,undefined,"遊戲結束不能自動發券");
 // Legacy cart redemption is checked with an isolated fixture, not a game reward.
 const {createHash}=await import("node:crypto");
 const expDate=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
 const exp=new Date(Date.parse(expDate+'T00:00:00+08:00')+86400e3).toISOString();
 coupon={code:"SHRIMP-"+key(),discount:5,minTotal:1000,expiresAt:exp};
 const couponHash=createHash("sha256").update(coupon.code).digest("base64url");
 execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","DB","--local","--persist-to",process.env.PERSIST??".wrangler/state","--command",`INSERT INTO coupons (code_hash,kind,discount,min_total,ip_hash,created_at,expires_at) VALUES ('${couponHash}','fixture',5,1000,'test','${new Date().toISOString()}','${exp}')`],{stdio:"ignore"});
 assert.equal((await api("/api/public/game/finish",{method:"POST",ip,body:{gameId:g2.gameId,caught:4}})).status,409);
});
await t("優惠券：驗證、未滿 1000 拒絕（不消耗）、滿 1000 折 5、重複使用拒絕、後台看得到折抵",async()=>{
 let r=await api("/api/public/coupons/check",{method:"POST",body:{code:coupon.code}});assert.equal(r.status,200);assert.equal(r.data.discount,5);
 assert.equal((await api("/api/public/coupons/check",{method:"POST",body:{code:"SHRIMP-"+"x".repeat(24)}})).status,404);
 const ip=freshIp(),before=await qty(admin,COUPON_ID);
 r=await api("/api/public/orders",{method:"POST",ip,body:{idempotencyKey:key(),customerName:"券",phone:"0911000111",couponCode:coupon.code,items:[{id:COUPON_ID,qty:1}]}});
 assert.equal(r.status,400);assert.match(r.data.error,/未滿/);assert.equal(await qty(admin,COUPON_ID),before,"門檻失敗不扣庫存");
 assert.equal((await api("/api/public/coupons/check",{method:"POST",body:{code:coupon.code}})).status,200,"門檻失敗不消耗券");
 r=await api("/api/public/orders",{method:"POST",ip,body:{idempotencyKey:key(),customerName:"券",phone:"0911000111",couponCode:coupon.code,items:[{id:COUPON_ID,qty:2}]}});
 assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.total,1195);assert.equal(r.data.discount,5);
 const lk=(await api(`/api/public/orders/${r.data.lookupToken}`)).data.order;assert.deepEqual([lk.subtotal,lk.discount,lk.total],[1200,5,1195]);
 const ao=(await api("/api/orders",{token:admin})).data.orders.find(o=>o.lookupToken===r.data.lookupToken);assert.deepEqual([ao.subtotal,ao.discount,ao.total],[1200,5,1195]);
 const again=await Promise.all([1,2].map(()=>api("/api/public/orders",{method:"POST",ip:freshIp(),body:{idempotencyKey:key(),customerName:"券",phone:"0911000111",couponCode:coupon.code,items:[{id:COUPON_ID,qty:2}]}})));
 assert.ok(again.every(x=>x.status===409&&/已使用/.test(x.data.error)),"同一張券不能再用");
 assert.equal(await qty(admin,COUPON_ID),before-2,"重複使用失敗不扣庫存");
 assert.equal((await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"x",couponCode:coupon.code,items:[{id:COUPON_ID,qty:2}]}})).status,400,"後台訂單不收顧客券");
});
await t("優惠券：過期拒絕",async()=>{
 const {execFileSync}=await import("node:child_process");const {createHash}=await import("node:crypto");
 const code="SHRIMP-expiredexpiredexpired01",h=createHash("sha256").update(code).digest("base64url");
 execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","DB","--local","--persist-to",process.env.PERSIST??".wrangler/state","--command",`INSERT OR REPLACE INTO coupons (code_hash,kind,discount,min_total,ip_hash,created_at,expires_at) VALUES ('${h}','shrimp5',5,1000,'t','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z')`],{stdio:"ignore"});
 assert.equal((await api("/api/public/coupons/check",{method:"POST",body:{code}})).status,409);
 const r=await api("/api/public/orders",{method:"POST",ip:freshIp(),body:{idempotencyKey:key(),customerName:"券",phone:"0911000111",couponCode:code,items:[{id:COUPON_ID,qty:2}]}});
 assert.equal(r.status,409);assert.match(r.data.error,/過期/);
});
await t("顧客端頻率限制：下單每 IP 10 分鐘 5 次、查詢 60 次，超過回 429 中文訊息",async()=>{
 const ip=freshIp();
 for(let k=0;k<5;k++)assert.equal((await api("/api/public/orders",{method:"POST",ip,body:{idempotencyKey:key(),customerName:"",items:[]}})).status,400);
 const r=await api("/api/public/orders",{method:"POST",ip,body:{idempotencyKey:key(),customerName:"x",phone:"0911000000",items:[{id:A,qty:1}]}});
 assert.equal(r.status,429);assert.match(r.data.error,/太頻繁/);
 assert.equal((await api("/api/public/orders",{method:"POST",ip:freshIp(),body:{idempotencyKey:key(),customerName:"",items:[]}})).status,400,"其他 IP 不受影響");
 const ip2=freshIp();
 for(let k=0;k<60;k++)assert.equal((await api(`/api/public/orders/${lookup}`,{ip:ip2})).status,200);
 const l=await api(`/api/public/orders/${lookup}`,{ip:ip2});assert.equal(l.status,429);assert.match(l.data.error,/太頻繁/);
});

// ---------- 記帳匯出 ----------
const today=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
await t("記帳匯出：僅管理員；店員與未登入被拒；日期格式檢查",async()=>{
 assert.equal((await api(`/api/export/bookkeeping?from=${today}&to=${today}`)).status,401);
 assert.equal((await api(`/api/export/bookkeeping?from=${today}&to=${today}`,{token:staff2()})).status,403);
 assert.equal((await api("/api/export/bookkeeping/mark",{method:"POST",token:staff2(),body:{from:today,to:today}})).status,403);
 assert.equal((await api(`/api/export/bookkeeping?from=2026/09/01&to=${today}`,{token:admin})).status,400);
 assert.equal((await api(`/api/export/bookkeeping?from=${today}&to=2020-01-01`,{token:admin})).status,400);
});
await t("成本改為數字：管理員以整數設定、店員看不到、文字無法判讀時標示",async()=>{
 assert.equal((await api(`/api/products/${encodeURIComponent(B)}`,{method:"PATCH",token:admin,body:{cost:"約150/斤"}})).status,200);
 let ps=(await api("/api/products",{token:admin})).data.items;const b=ps.find(p=>p.id===B);
 assert.equal(b.costNum,null);assert.equal(b.costUnparsed,true,"無法判讀的舊成本要標示");
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{costNum:-1}})).status,400);
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{costNum:1.5}})).status,400);
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:staff2(),body:{costNum:1}})).status,403);
 assert.equal((await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{costNum:120}})).status,200);
 const a=(await api("/api/products",{token:admin})).data.items.find(p=>p.id===A);assert.equal(a.costNum,120);assert.equal(a.cost,"120","舊文字欄同步");assert.equal(a.costUnparsed,false);
 assert.equal((await api(`/api/products/${encodeURIComponent(C)}`,{method:"PATCH",token:admin,body:{cost:"NT$1,250"}})).status,200);
 assert.equal((await api("/api/products",{token:admin})).data.items.find(p=>p.id===C).costNum,1250,"舊版只送文字成本時，明確的金額會轉數字");
 await api(`/api/products/${encodeURIComponent(C)}`,{method:"PATCH",token:admin,body:{costNum:null}});
 assert.ok((await api("/api/products",{token:staff2()})).data.items.every(p=>!("costNum" in p)&&!("cost" in p)));
});
await t("記帳匯出：每日一列收入（扣優惠券）＋一列成本；排除已取消；欄位順序；優惠券寫在備註；成本以下單當時為準",async()=>{
 const c0=(await api(`/api/export/bookkeeping?from=${today}&to=${today}`,{token:admin})).data.days.find(x=>x.date===today)?.cost??0;
 const o1=await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"匯出測試",items:[{id:A,qty:2}]}});assert.equal(o1.status,200,JSON.stringify(o1.data));
 const o2=await api("/api/orders",{method:"POST",token:admin,body:{idempotencyKey:key(),customerName:"匯出取消",items:[{id:A,qty:3}]}});
 assert.equal((await api(`/api/orders/${o2.data.order.id}/cancel`,{method:"POST",token:admin})).status,200);
 // 下單後改成本，不影響已成立訂單的成本
 await api(`/api/products/${encodeURIComponent(A)}`,{method:"PATCH",token:admin,body:{costNum:999}});
 const all=(await api("/api/orders",{token:admin})).data.orders.filter(o=>o.createdAt&&o.status!=="已取消");
 const r=await api(`/api/export/bookkeeping?from=${today}&to=${today}`,{token:admin});assert.equal(r.status,200,JSON.stringify(r.data));
 const d=r.data;assert.equal(d.columns.length,28);assert.equal(d.columns[0],"項次");assert.equal(d.columns[4],"會計項目");assert.equal(d.columns[15],"記錄人");
 const day=d.days.find(x=>x.date===today);assert.ok(day);
 assert.equal(day.orders,all.length,"筆數不含已取消");
 assert.equal(day.total,all.reduce((s,o)=>s+o.total,0),"實收＝未取消訂單總額（已扣優惠券）");
 assert.ok(day.discount>=5&&day.couponOrders>=1,"前面測試的優惠券訂單有計入");
 const inc=d.rows.find(x=>x[4]==="網站收入"&&x[2]===today.replace(/-/g,""));assert.ok(inc);
 assert.equal(inc.length,28);assert.equal(inc[1],"網站收入 網站訂單");assert.equal(inc[5],"網站訂單");assert.equal(inc[7],"1");assert.equal(inc[8],String(day.total));assert.equal(inc[15],"boss");
 assert.match(inc[6],/優惠券 \d+ 筆折 NT\$\d+/);assert.match(inc[6],new RegExp(`網站匯出 ${today}~${today}`));
 for(const i of [0,3,10,11,12,13,21,22,26,27])assert.equal(inc[i],"",`公式欄 ${d.columns[i]} 應留空`);
 const cost=d.rows.find(x=>x[4]==="進貨支出"&&x[2]===today.replace(/-/g,""));assert.ok(cost,"有成本列");assert.deepEqual([cost[1],cost[5],cost[14],cost[7]],["進貨支出 網站訂單成本","網站訂單成本","網站訂單成本","1"]);assert.match(cost[6],/網站訂單商品成本/);assert.ok(!d.rows.some(x=>x[4]==="銷貨成本"));
 assert.equal(day.cost-c0,2*120,"新訂單以下單當時成本 120 計；之後改成本 999、已取消訂單都不影響");
 assert.ok(day.costMissingLines>0&&/缺成本未計/.test(cost[6]),"沒有數字成本的商品要標示");
 const inv=(await api("/api/inventory",{token:admin})).data.items.find(i=>i.id===A);
 await api("/api/inventory",{method:"POST",token:admin,body:{...inv,quantity:inv.quantity+2}}); // 補回測試用掉的庫存，讓後續測試的數量不變
});
await t("記帳匯出：標記已匯出後，再次預覽會列出重複日期",async()=>{
 let d=(await api(`/api/export/bookkeeping?from=${today}&to=${today}`,{token:admin})).data;assert.deepEqual(d.alreadyExportedDays,[]);
 assert.equal((await api("/api/export/bookkeeping/mark",{method:"POST",token:admin,body:{from:today,to:today,days:[today]}})).status,200);
 d=(await api(`/api/export/bookkeeping?from=${today}&to=${today}`,{token:admin})).data;
 assert.deepEqual(d.alreadyExportedDays,[today]);assert.equal(d.previousExports[0].by,"boss");
 const e=(await api("/api/export/bookkeeping?from=2001-01-01&to=2001-01-31",{token:admin})).data;assert.deepEqual([e.rows.length,e.alreadyExportedDays.length],[0,0]);
});
await t("原管理密碼：管理員停用後完全不能使用，且無法自行重新啟用",async()=>{
 assert.equal((await api("/api/users",{token:LEGACY})).status,200,"停用前具管理員權限");
 assert.equal((await api("/api/settings/legacy-token",{method:"POST",token:staff2(),body:{enabled:false}})).status,403,"店員不能停用");
 assert.equal((await api("/api/settings/legacy-token",{method:"POST",token:admin,body:{enabled:false}})).data.enabled,false);
 for(const [path,opt] of [["/api/inventory",{}],["/api/me",{}],["/api/orders",{}],["/api/users",{}],["/api/products",{}],
  ["/api/orders",{method:"POST",body:{idempotencyKey:key(),customerName:"x",items:[{id:A,qty:1}]}}],
  ["/api/inventory",{method:"POST",body:{id:A,zone:"01",name:"x",spec:"",quantity:0,unit:"",minimum:0,batch:"",category:"",price:"0",tracked:true}}],
  ["/api/settings/legacy-token",{method:"POST",body:{enabled:true}}],["/api/auth/bootstrap",{method:"POST",body:{username:"hack",password:"12345678"}}],
  ["/api/products/bulk-on-sale",{method:"POST",body:{ids:[A],onSale:false}}]])
  assert.ok([401,403].includes((await api(path,{...opt,token:LEGACY})).status),`停用後 ${path} 應被拒`);
 assert.equal(await qty(admin,A),8,"停用後的嘗試不得改動庫存");
 assert.equal((await api("/api/settings/legacy-token",{token:admin})).data.enabled,false);
 assert.equal((await api("/api/settings/legacy-token",{method:"POST",token:admin,body:{enabled:true}})).data.enabled,true,"管理員帳號可重新啟用");
 assert.equal((await api("/api/inventory",{token:LEGACY})).status,200);
 await api("/api/settings/legacy-token",{method:"POST",token:admin,body:{enabled:false}});
 assert.equal((await api("/api/inventory",{token:LEGACY})).status,401);
});

function nextDinePickup(){
 const now=new Date();
 for(let i=1;i<=3*24*4;i++){
  const t=new Date(now.getTime()+i*15*60e3);
  const tp=new Date(t.getTime()+8*3600e3);
  const dow=tp.getUTCDay(),h=tp.getUTCHours(),mi=tp.getUTCMinutes();
  if(dow===1)continue;
  const open=dow===0||dow===6?13:14;
  if(h<open||h>20||(h===20&&mi>30))continue;
  const date=tp.toISOString().slice(0,10);
  const snapped=mi<15?0:mi<30?15:mi<45?30:45;
  return `${date}T${String(h).padStart(2,"0")}:${String(snapped).padStart(2,"0")}`;
 }
 throw new Error("找不到可用的取餐時段");
}
await t("線上點餐菜單：公開列表含固定價與時價，不含已下架",async()=>{
 const r=await api("/api/public/dine-menu");
 assert.equal(r.status,200,JSON.stringify(r.data));
 const crab=r.data.items.find(i=>i.id==="dine-porridge-crab");
 assert.equal(crab.price,499);assert.equal(crab.market,false);
 const wine=r.data.items.find(i=>i.id==="dine-soup-wine");
 assert.equal(wine.price,null);assert.equal(wine.market,true);
 assert.ok(r.data.items.every(i=>i.active!==false));
 assert.ok(r.data.items.length>=30);
});
await t("線上點餐下單：時價不計入合計，不扣庫存；重複送出不重複成立",async()=>{
 const before=await qty(admin,A);
 const pickup=nextDinePickup();
 const ip=freshIp();
 const body={channel:"dine",idempotencyKey:key(),customerName:"點餐客",phone:"0911111222",pickupAt:pickup,items:[{id:"dine-porridge-crab",qty:1},{id:"dine-soup-wine",qty:2}]};
 const r=await api("/api/public/orders",{method:"POST",ip,body});
 assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal(r.data.total,499);assert.equal(r.data.channel,"dine");assert.equal(r.data.pickupAt,pickup);
 const r2=await api("/api/public/orders",{method:"POST",ip,body});
 assert.equal(r2.status,200,JSON.stringify(r2.data));
 assert.equal(r2.data.lookupToken,r.data.lookupToken);
 const lk=(await api(`/api/public/orders/${r.data.lookupToken}`,{ip:freshIp()})).data.order;
 assert.equal(lk.total,499);assert.equal(lk.channel,"dine");assert.equal(lk.pickupAt,pickup);
 assert.ok(lk.items.some(i=>i.name.includes("酒煮蛤蜊")&&(i.market||i.unitPrice===0)));
 assert.equal(await qty(admin,A),before,"餐點訂單不得扣庫存");
});
await t("線上點餐拒絕周一與缺少取餐時間",async()=>{
 const ip=freshIp();
 const r1=await api("/api/public/orders",{method:"POST",ip,body:{channel:"dine",idempotencyKey:key(),customerName:"客",phone:"0911111222",items:[{id:"dine-porridge-crab",qty:1}]}});
 assert.equal(r1.status,400,JSON.stringify(r1.data));
 const now=new Date();let monday=null;
 for(let i=1;i<=10;i++){const tp=new Date(now.getTime()+i*86400e3+8*3600e3);if(tp.getUTCDay()===1){monday=`${tp.toISOString().slice(0,10)}T13:00`;break}}
 const r2=await api("/api/public/orders",{method:"POST",ip,body:{channel:"dine",idempotencyKey:key(),customerName:"客",phone:"0911111222",pickupAt:monday,items:[{id:"dine-porridge-crab",qty:1}]}});
 assert.equal(r2.status,400);assert.match(r2.data.error,/公休/);
});
await t("線上點餐不能混入庫存商品，購物訂單也不能點餐點",async()=>{
 const ip=freshIp();
 assert.equal((await api("/api/public/orders",{method:"POST",ip,body:{channel:"dine",idempotencyKey:key(),customerName:"客",phone:"0911111222",pickupAt:nextDinePickup(),items:[{id:A,qty:1}]}})).status,400);
 assert.equal((await api("/api/public/orders",{method:"POST",ip,body:{idempotencyKey:key(),customerName:"客",phone:"0911111222",items:[{id:"dine-porridge-crab",qty:1}]}})).status,400);
});
const webp=()=>{const b=new Uint8Array(64);b.set([...Buffer.from("RIFF")],0);b.set([...Buffer.from("WEBP")],8);return b};
async function raw(path,{method="POST",token,type,body}={}){const h={};if(token)h.Authorization=`Bearer ${token}`;if(type)h["Content-Type"]=type;const r=await fetch(BASE+path,{method,headers:h,body});return r}
let clerkTok;
await t("餐點菜單：未登入不能讀寫；店員和管理員都能改照片網址",async()=>{
 const url="/seafood-stock-map/dine/congee-scallop.webp";
 clerkTok=(await api("/api/auth/login",{method:"POST",body:{username:"clerk2",password:"clerk2-pass-1"}})).data.token;
 assert.ok(clerkTok,"店員應仍可登入");
 assert.equal((await api("/api/dine-menu")).status,401);
 assert.equal((await api("/api/dine-menu",{method:"POST",body:{name:"x",category:"fish",price:1}})).status,401);
 assert.equal((await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",body:{price:1}})).status,401);
 assert.equal((await raw("/api/dine-menu/photos",{type:"image/webp",body:webp()})).status,401);
 assert.equal((await api("/api/dine-menu/log")).status,401);
 const r=await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",token:clerkTok,body:{imageUrl:url}});
 assert.equal(r.status,200,JSON.stringify(r.data));
 const list=(await api("/api/dine-menu",{token:admin})).data.items.find(i=>i.id==="dine-porridge-crab");
 assert.equal(list.imageUrl,url);assert.equal(list.updatedBy,"clerk2");
 assert.equal((await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",token:admin,body:{imageUrl:"javascript:alert(1)"}})).status,400);
 assert.equal((await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",token:admin,body:{imageUrl:"/api/users"}})).status,400);
});
await t("餐點菜單：店員可改品名／分類／價格／時價／排序／上下架，並即時反映到公開菜單",async()=>{
 const cur=(await api("/api/dine-menu",{token:clerkTok})).data.items.find(i=>i.id==="dine-fish-baby");
 const r=await api("/api/dine-menu/dine-fish-baby",{method:"PATCH",token:clerkTok,body:{name:"鹽烤午仔魚（大）",category:"grill",price:260,description:"現烤",sort:5,badges:["hot"],expectedUpdatedAt:cur.updatedAt}});
 assert.equal(r.status,200,JSON.stringify(r.data));
 let pub=(await api("/api/public/dine-menu")).data.items.find(i=>i.id==="dine-fish-baby");
 assert.deepEqual([pub.name,pub.category,pub.price,pub.description,pub.sort,pub.badges],["鹽烤午仔魚（大）","grill",260,"現烤",5,["hot"]]);
 assert.equal((await api("/api/dine-menu/dine-fish-baby",{method:"PATCH",token:clerkTok,body:{price:null,priceNote:"依當日報價"}})).status,200);
 pub=(await api("/api/public/dine-menu")).data.items.find(i=>i.id==="dine-fish-baby");assert.equal(pub.market,true);assert.equal(pub.priceNote,"依當日報價");
 assert.equal((await api("/api/dine-menu/dine-fish-baby",{method:"PATCH",token:clerkTok,body:{active:false}})).status,200);
 assert.ok(!(await api("/api/public/dine-menu")).data.items.some(i=>i.id==="dine-fish-baby"),"下架後公開菜單看不到");
 assert.equal((await api("/api/dine-menu/dine-fish-baby",{method:"PATCH",token:clerkTok,body:{active:true,price:230,name:"鹽烤大隻午仔魚",category:"fish",sort:50,badges:[]}})).status,200);
 // 驗證
 for(const body of [{price:-1},{price:1.5},{price:"100"},{category:"nope"},{name:""},{name:"x".repeat(41)},{sort:-1},{badges:["evil"]},{active:"yes"},{description:"a\u0001b"},{}])
  assert.equal((await api("/api/dine-menu/dine-fish-baby",{method:"PATCH",token:clerkTok,body})).status,400,JSON.stringify(body));
 assert.equal((await api("/api/dine-menu/dine-nope",{method:"PATCH",token:clerkTok,body:{price:1}})).status,404);
});
await t("餐點菜單：兩人同時編輯時，晚存的會被擋下（409）不覆蓋",async()=>{
 const cur=(await api("/api/dine-menu",{token:admin})).data.items.find(i=>i.id==="dine-fish-hairtail");
 assert.equal((await api("/api/dine-menu/dine-fish-hairtail",{method:"PATCH",token:admin,body:{price:210,expectedUpdatedAt:cur.updatedAt}})).status,200);
 const late=await api("/api/dine-menu/dine-fish-hairtail",{method:"PATCH",token:clerkTok,body:{price:999,expectedUpdatedAt:cur.updatedAt}});
 assert.equal(late.status,409);assert.equal(late.data.latest.price,210);
 assert.equal((await api("/api/public/dine-menu")).data.items.find(i=>i.id==="dine-fish-hairtail").price,210);
 assert.equal((await api("/api/dine-menu/dine-fish-hairtail",{method:"PATCH",token:admin,body:{price:209}})).status,200);
});
let newId;
await t("餐點菜單：店員可新增、刪除（隱藏）與還原；刪除後顧客不能點",async()=>{
 const r=await api("/api/dine-menu",{method:"POST",token:clerkTok,body:{name:"測試蒜蓉蝦",category:"steam",price:288,description:"測試用"}});
 assert.equal(r.status,200,JSON.stringify(r.data));newId=r.data.item.id;assert.match(newId,/^dine-steam-[0-9a-f]{8}$/);
 assert.ok((await api("/api/public/dine-menu")).data.items.some(i=>i.id===newId&&i.price===288));
 const m=await api("/api/dine-menu",{method:"POST",token:clerkTok,body:{name:"時價測試",category:"live"}});
 assert.equal(m.status,200);assert.equal(m.data.item.market,true);
 assert.equal((await api("/api/dine-menu",{method:"POST",token:clerkTok,body:{name:"x",category:"bad",price:1}})).status,400);
 assert.equal((await api(`/api/dine-menu/${newId}`,{method:"PATCH",token:clerkTok,body:{deleted:true}})).status,200);
 assert.ok(!(await api("/api/public/dine-menu")).data.items.some(i=>i.id===newId),"刪除後公開菜單看不到");
 const row=(await api("/api/dine-menu",{token:admin})).data.items.find(i=>i.id===newId);assert.equal(row.deleted,true);assert.equal(row.active,false);
 const o=await api("/api/public/orders",{method:"POST",ip:freshIp(),body:{channel:"dine",idempotencyKey:key(),customerName:"客",phone:"0911111222",pickupAt:nextDinePickup(),items:[{id:newId,qty:1}]}});
 assert.equal(o.status,400,"已刪除的餐點不能下單");
 // 只還原、不自動上架
 assert.equal((await api(`/api/dine-menu/${newId}`,{method:"PATCH",token:admin,body:{deleted:false}})).status,200);
 assert.ok(!(await api("/api/public/dine-menu")).data.items.some(i=>i.id===newId));
 assert.equal((await api(`/api/dine-menu/${newId}`,{method:"PATCH",token:admin,body:{deleted:true}})).status,200);
 assert.equal((await api(`/api/dine-menu/${m.data.item.id}`,{method:"PATCH",token:admin,body:{deleted:true}})).status,200);
});
await t("餐點照片：店員可上傳（WebP/JPEG、≤300KB），公開網址可讀；格式或大小不對會拒絕",async()=>{
 assert.equal((await raw("/api/dine-menu/photos",{token:clerkTok,type:"image/png",body:new Uint8Array(10)})).status,415);
 assert.equal((await raw("/api/dine-menu/photos",{token:clerkTok,type:"image/webp",body:new Uint8Array(64)})).status,415,"不是真的 WebP");
 assert.equal((await raw("/api/dine-menu/photos",{token:clerkTok,type:"image/jpeg",body:new Uint8Array(301*1024).fill(0xff)})).status,413);
 const up=await raw("/api/dine-menu/photos",{token:clerkTok,type:"image/webp",body:webp()});assert.equal(up.status,200);
 const {imageUrl}=await up.json();assert.match(imageUrl,/^\/api\/public\/dine-photos\/[0-9a-f-]{36}$/);
 const g=await fetch(BASE+imageUrl);assert.equal(g.status,200);assert.equal(g.headers.get("content-type"),"image/webp");
 assert.match(g.headers.get("cache-control"),/immutable/);assert.equal((await g.arrayBuffer()).byteLength,64);
 assert.equal((await fetch(BASE+"/api/public/dine-photos/00000000-0000-0000-0000-000000000000")).status,404);
 assert.equal((await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",token:clerkTok,body:{imageUrl}})).status,200);
 assert.equal((await api("/api/public/dine-menu")).data.items.find(i=>i.id==="dine-porridge-crab").imageUrl,imageUrl);
 assert.equal((await api("/api/dine-menu/dine-porridge-crab",{method:"PATCH",token:admin,body:{imageUrl:"/seafood-stock-map/dine/congee-crab.webp"}})).status,200);
});
await t("餐點菜單修改紀錄：記下誰、何時、改了什麼",async()=>{
 const r=await api("/api/dine-menu/log",{token:clerkTok});assert.equal(r.status,200);
 const rows=r.data.rows;assert.ok(rows.length>=5);
 const c=rows.find(x=>x.itemId==="dine-fish-baby"&&x.changes.price&&x.changes.price[1]===260);
 assert.ok(c,"應有改價紀錄");assert.equal(c.actor,"clerk2");assert.equal(c.action,"update");assert.equal(c.changes.price[0],230);
 assert.ok(rows.some(x=>x.itemId===newId&&x.action==="delete"));assert.ok(rows.some(x=>x.itemId===newId&&x.action==="restore"));
 assert.ok(rows.some(x=>x.itemId===newId&&x.action==="create"&&x.actor==="clerk2"));
 const one=await api(`/api/dine-menu/log?item=${newId}`,{token:admin});assert.ok(one.data.rows.every(x=>x.itemId===newId));
});

for(const [s,n] of results)console.log(s,n);
const failed=results.filter(r=>r[0]==="❌").length;console.log(`\n${results.length-failed}/${results.length} 通過`);process.exit(failed?1:0);
