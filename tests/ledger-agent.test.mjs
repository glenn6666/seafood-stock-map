// 記帳代理人專用 token + clientKey 冪等性測試。需本機 worker（全新本機 D1，已套用 migrations），不連線上。
// 用法：API=http://127.0.0.1:8801 AGENT_TOKEN=<與 worker 的 LEDGER_AGENT_TOKEN 相同> node tests/ledger-agent.test.mjs
// 未設定 AGENT_TOKEN 時改測「功能停用」（worker 不設 LEDGER_AGENT_TOKEN）。測試資料用 2001 年。
import assert from "node:assert/strict";
const BASE=process.env.API??"http://127.0.0.1:8801",LEGACY=process.env.LEGACY_TOKEN??"local-test-token-123",AGENT=process.env.AGENT_TOKEN??"";
async function api(path,{method="GET",token,body}={}){
 const h={};if(token)h.Authorization="Bearer "+token;if(body)h["Content-Type"]="application/json";
 const r=await fetch(BASE+path,{method,headers:h,body:body?JSON.stringify(body):undefined});
 return {status:r.status,data:await r.json().catch(()=>({}))};
}
const results=[];async function t(name,fn){try{await fn();results.push("✅ "+name)}catch(e){results.push("❌ "+name+"："+e.message)}}
await api("/api/auth/bootstrap",{method:"POST",token:LEGACY,body:{username:"boss",password:"boss-pass-123"}});
const admin=(await api("/api/auth/login",{method:"POST",body:{username:"boss",password:"boss-pass-123"}})).data.token;
assert.ok(admin,"需要管理員登入");
const row=(o={})=>({date:"2001-05-05",kind:"支出",category:"店面支出",item:"購置用品",note:"全聯",qty:1,unitPrice:170,...o});
const list=async(tok,q="")=>(await api("/api/ledger/entries?from=2001-05-01&to=2001-05-31"+q,{token:tok})).data;

if(!AGENT){
 await t("未設定 LEDGER_AGENT_TOKEN：任何猜測的代理人憑證都無效（401）",async()=>{
  for(const tok of ["x".repeat(40),"","short"])assert.equal((await api("/api/ledger/entries?from=2001-05-01&to=2001-05-31",{token:tok||undefined})).status,401);
  assert.equal((await api("/api/ledger/entries",{method:"POST",token:"x".repeat(40),body:row()})).status,401);
 });
}else{
 let first;
 await t("代理人 POST：recorder 強制為「團購助理」、source 維持 manual（忽略請求裡的 recorder）",async()=>{
  const r=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({recorder:"偽造的人",clientKey:"gb:2001-05-05:全聯:170:1"})});
  assert.equal(r.status,200,JSON.stringify(r.data));first=r.data.entry;
  assert.equal(first.recorder,"團購助理");assert.equal(first.source,"manual");assert.equal(first.amount,170);assert.equal(first.signed,-170);assert.equal(r.data.duplicate,false);assert.equal(first.clientKey,"gb:2001-05-05:全聯:170:1");
 });
 await t("代理人 GET：看得到剛新增的明細，可用條件篩選",async()=>{
  const l=await list(AGENT);assert.equal(l.total.count,1);assert.equal(l.entries[0].id,first.id);
  assert.equal((await list(AGENT,"&item="+encodeURIComponent("購置用品"))).total.count,1);assert.equal((await list(AGENT,"&item=nope")).total.count,0);
 });
 await t("代理人只能 GET／POST /api/ledger/entries：其他記帳路徑與其他 API 一律拒絕",async()=>{
  for(const [m,p] of [["GET","/api/ledger/meta"],["GET","/api/ledger/report/monthly?year=2001"],["GET","/api/ledger/payroll"],["POST","/api/ledger/import"],["POST","/api/ledger/sync-web"],["POST","/api/ledger/access"],["PATCH","/api/ledger/entries/"+first.id],["POST","/api/ledger/entries/"+first.id+"/delete"],["DELETE","/api/ledger/entries"],["PATCH","/api/ledger/entries"]]){
   const r=await api(p,{method:m,token:AGENT,body:m==="GET"?undefined:{}});assert.equal(r.status,403,m+" "+p+" → "+r.status);}
  for(const [m,p] of [["GET","/api/orders"],["GET","/api/users"],["GET","/api/export/bookkeeping?from=2001-01-01&to=2001-01-02"],["GET","/api/groupbuy/search"]]){
   const r=await api(p,{method:m,token:AGENT});assert.ok([401,403].includes(r.status),m+" "+p+" → "+r.status);}
  assert.equal((await list(AGENT)).total.count,1,"被拒絕的請求不能有副作用");
 });
 await t("錯誤或缺少憑證：401；代理人憑證不能當登入 session（403）",async()=>{
  assert.equal((await api("/api/ledger/entries?from=2001-05-01&to=2001-05-31",{token:AGENT+"x"})).status,401);
  assert.equal((await api("/api/ledger/entries?from=2001-05-01&to=2001-05-31")).status,401);
  assert.equal((await api("/api/auth/me",{token:AGENT})).status,403,"代理人憑證不能當登入 session 使用");
 });
 await t("clientKey 冪等：同 key 重送回傳原本那筆（duplicate:true），不新增；不同 key 才新增",async()=>{
  const r=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:"gb:2001-05-05:全聯:170:1",unitPrice:999,note:"內容不同也不重寫"})});
  assert.equal(r.status,200);assert.equal(r.data.duplicate,true);assert.equal(r.data.entry.id,first.id);assert.equal(r.data.entry.amount,170,"保留第一次寫入的內容");
  assert.equal((await list(AGENT)).total.count,1);
  const r2=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:"gb:2001-05-05:全聯:170:2"})});
  assert.equal(r2.data.duplicate,false);assert.notEqual(r2.data.entry.id,first.id);assert.equal((await list(AGENT)).total.count,2);
 });
 await t("clientKey 並行重送：同時 5 次只會新增 1 筆",async()=>{
  const rs=await Promise.all([1,2,3,4,5].map(()=>api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({date:"2001-05-06",clientKey:"gb:race"})})));
  assert.ok(rs.every(r=>r.status===200),JSON.stringify(rs.map(r=>r.status)));assert.equal(new Set(rs.map(r=>r.data.entry.id)).size,1);assert.equal(rs.filter(r=>!r.data.duplicate).length,1);
 });
 await t("clientKey 驗證：過長或含控制字元 400；沒帶 key 的呼叫照舊（不去重）",async()=>{
  assert.equal((await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:"k".repeat(101)})})).status,400);
  assert.equal((await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:"a\nb"})})).status,400);
  assert.equal((await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:123})})).status,400);
  const before=(await list(AGENT)).total.count;
  for(let i=0;i<2;i++){const r=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({date:"2001-05-07"})});assert.equal(r.status,200);assert.equal(r.data.duplicate,undefined);assert.equal(r.data.entry.clientKey,undefined)}
  assert.equal((await list(AGENT)).total.count,before+2);
 });
 await t("已刪除的 clientKey 重送：409，不會復活也不會新增",async()=>{
  assert.equal((await api("/api/ledger/entries/"+first.id+"/delete",{method:"POST",token:admin,body:{}})).status,200);
  const r=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({clientKey:"gb:2001-05-05:全聯:170:1"})});assert.equal(r.status,409,JSON.stringify(r.data));
  assert.ok(!(await list(admin)).entries.some(e=>e.id===first.id));
 });
 await t("管理員 POST 也可帶 clientKey（recorder 用登入帳號），不帶 key 照舊",async()=>{
  const a=await api("/api/ledger/entries",{method:"POST",token:admin,body:row({date:"2001-05-08",clientKey:"adm:1"})});const b=await api("/api/ledger/entries",{method:"POST",token:admin,body:row({date:"2001-05-08",clientKey:"adm:1"})});
  assert.equal(a.data.entry.recorder,"boss");assert.equal(b.data.duplicate,true);assert.equal(b.data.entry.id,a.data.entry.id);
  const c=await api("/api/ledger/entries",{method:"POST",token:admin,body:row({date:"2001-05-09"})});assert.equal(c.status,200);assert.equal(c.data.entry.recorder,"boss");assert.equal(c.data.duplicate,undefined);
 });
 await t("「只限負責人」鎖定時：代理人仍可 GET／POST，共用管理密碼與其他管理員被擋",async()=>{
  assert.equal((await api("/api/ledger/access",{method:"POST",token:admin,body:{lock:true}})).status,200);
  try{
   assert.ok([401,403].includes((await api("/api/ledger/meta",{token:LEGACY})).status),"鎖定時共用管理密碼不能用");
   const r=await api("/api/ledger/entries",{method:"POST",token:AGENT,body:row({date:"2001-05-10",clientKey:"gb:locked"})});assert.equal(r.status,200,JSON.stringify(r.data));
   assert.equal((await list(AGENT)).total.count>=1,true);
   assert.equal((await api("/api/ledger/meta",{token:AGENT})).status,403,"鎖定時代理人仍不能看其他記帳資料");
  }finally{await api("/api/ledger/access",{method:"POST",token:admin,body:{lock:false}})}
 });
 await t("既有行為不變：舊式匯入與網站訂單鍵不受 client_key 影響",async()=>{
  const r=await api("/api/ledger/import",{method:"POST",token:admin,body:{kind:"entries",rows:[{...row({date:"2001-05-11",item:"匯入測試",unitPrice:55}),occ:1}]}});assert.equal(r.status,200);assert.equal(r.data.inserted,1);
  const r2=await api("/api/ledger/import",{method:"POST",token:admin,body:{kind:"entries",rows:[{...row({date:"2001-05-11",item:"匯入測試",unitPrice:55}),occ:1}]}});assert.equal(r2.data.skipped,1);
 });
}
for(const r of results)console.log(r);const pass=results.filter(r=>r.startsWith("✅")).length;console.log("\n"+pass+"/"+results.length+" 通過");process.exit(pass===results.length?0:1);
