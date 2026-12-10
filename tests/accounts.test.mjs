// 帳號管理：改顯示名稱／改帳號、軟刪除。需本機 worker（全新本機 D1，已套用 migrations），不連線上。
// 用法：API=http://127.0.0.1:8799 node tests/accounts.test.mjs
import assert from "node:assert/strict";
const BASE=process.env.API??"http://127.0.0.1:8799",LEGACY=process.env.LEGACY_TOKEN??"local-test-token-123";
async function api(path,{method="GET",token,body}={}){
 const h={};if(token)h.Authorization=`Bearer ${token}`;if(body)h["Content-Type"]="application/json";
 const r=await fetch(BASE+path,{method,headers:h,body:body?JSON.stringify(body):undefined});
 return {status:r.status,data:await r.json().catch(()=>({}))};
}
const login=async(username,password)=>(await api("/api/auth/login",{method:"POST",body:{username,password}}));
const results=[];async function t(name,fn){try{await fn();results.push(`✅ ${name}`)}catch(e){results.push(`❌ ${name}：${e.message}`)}}
const list=async tok=>(await api("/api/users",{token:tok})).data.users;

let boss,bossId,staff,staffId,dup,dupId;
await t("準備：建立管理員 boss 與店員 a002、a003",async()=>{
 assert.equal((await api("/api/auth/bootstrap",{method:"POST",token:LEGACY,body:{username:"boss",password:"boss-pass-123"}})).status,200);
 boss=(await login("boss","boss-pass-123")).data.token;assert.ok(boss);
 for(const n of ["a002","a003"]){const r=await api("/api/users",{method:"POST",token:boss,body:{username:n,displayName:"阿辰",password:"staff-pass-1",role:"staff"}});assert.equal(r.status,200,JSON.stringify(r.data));if(n==="a002")staffId=r.data.user.id;else dupId=r.data.user.id}
 bossId=(await list(boss)).find(u=>u.username==="boss").id;
 staff=(await login("a002","staff-pass-1")).data.token;assert.ok(staff);
});
await t("改顯示名稱：去頭尾空白後儲存",async()=>{
 const r=await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{displayName:"  小辰  "}});assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal((await list(boss)).find(u=>u.id===staffId).displayName,"小辰");
});
await t("改顯示名稱：空白或超過 40 字 → 400",async()=>{
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{displayName:"   "}})).status,400);
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{displayName:"字".repeat(41)}})).status,400);
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{displayName:123}})).status,400);
 assert.equal((await list(boss)).find(u=>u.id===staffId).displayName,"小辰");
});
await t("改帳號：舊帳號不能登入、新帳號可登入，原登入仍有效；重複帳號 → 409；格式錯 → 400",async()=>{
 const r=await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{username:"Chen02"}});assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal((await login("a002","staff-pass-1")).status,401);
 assert.equal((await login("chen02","staff-pass-1")).status,200);
 assert.equal((await api("/api/me",{token:staff})).data.username,"chen02");
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{username:"a003"}})).status,409);
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{username:"a b"}})).status,400);
});
await t("店員不能改名或刪除帳號 → 403；未登入 → 401",async()=>{
 assert.equal((await api(`/api/users/${dupId}`,{method:"PATCH",token:staff,body:{displayName:"x"}})).status,403);
 assert.equal((await api(`/api/users/${dupId}/delete`,{method:"POST",token:staff})).status,403);
 assert.equal((await api(`/api/users/${dupId}/delete`,{method:"POST"})).status,401);
});
await t("不能刪除自己的帳號 → 409",async()=>{
 const r=await api(`/api/users/${bossId}/delete`,{method:"POST",token:boss});assert.equal(r.status,409);assert.match(r.data.error,/自己/);
});
await t("刪除帳號（軟刪除）：從清單消失、不能登入、原登入立即失效、資料列保留",async()=>{
 dup=(await login("a003","staff-pass-1")).data.token;assert.ok(dup);
 const r=await api(`/api/users/${dupId}/delete`,{method:"POST",token:boss});assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal((await list(boss)).some(u=>u.id===dupId),false);
 assert.equal((await login("a003","staff-pass-1")).status,401);
 assert.equal((await api("/api/me",{token:dup})).status,401);
 assert.equal((await api(`/api/users/${dupId}/delete`,{method:"POST",token:boss})).status,404,"重複刪除 → 404");
 assert.equal((await api(`/api/users/${dupId}`,{method:"PATCH",token:boss,body:{active:true}})).status,404,"不能用啟用把已刪除帳號救回");
});
await t("已刪除帳號的帳號名稱不能再被使用 → 409",async()=>{
 assert.equal((await api("/api/users",{method:"POST",token:boss,body:{username:"a003",password:"staff-pass-1"}})).status,409);
 assert.equal((await api(`/api/users/${staffId}`,{method:"PATCH",token:boss,body:{username:"a003"}})).status,409);
});
await t("不能刪除最後一位啟用中的管理員（原管理密碼操作）→ 409，且該管理員仍可登入",async()=>{
 const r=await api(`/api/users/${bossId}/delete`,{method:"POST",token:LEGACY});assert.equal(r.status,409,JSON.stringify(r.data));assert.match(r.data.error,/管理員/);
 assert.equal((await login("boss","boss-pass-123")).status,200);
});
await t("有兩位啟用中管理員時，可用原管理密碼刪除其中一位",async()=>{
 const r=await api("/api/users",{method:"POST",token:boss,body:{username:"boss2",password:"boss2-pass-1",role:"admin"}});assert.equal(r.status,200);
 assert.equal((await api(`/api/users/${r.data.user.id}/delete`,{method:"POST",token:LEGACY})).status,200);
 assert.deepEqual((await list(boss)).map(u=>u.username).sort(),["boss","chen02"]);
});
console.log(results.join("\n"));console.log(`${results.filter(r=>r.startsWith("✅")).length}/${results.length} 通過`);
