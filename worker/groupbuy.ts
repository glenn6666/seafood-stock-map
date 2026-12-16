// 後台「團購查詢」：查詢、新增、勾選取貨及修改備註；寫入由 Google Apps Script 完成（見 apps-script/）。
// Worker 只做三件事：驗證登入（管理員／店員）、檢查輸入、帶著共用密鑰呼叫 Apps Script。密鑰只存在 Worker secret。
import {HttpError,type Env,type Actor} from "./index";

const SCRIPT_URL=/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,200}\/exec$/;
const TABS=new Set(["arrived","notArrived"]);
const MAX_Q=60,MAX_NOTE=200,MAX_KEY=600;

export type GroupbuyEnv=Env&{GROUPBUY_SCRIPT_URL?:string;GROUPBUY_SECRET?:string};
type Fetcher=(url:string,init:RequestInit)=>Promise<Response>;

const text=(v:unknown,max:number,what:string)=>{if(typeof v!=="string")throw new HttpError(400,`${what}格式不正確`);const t=v.trim();if(t.length>max)throw new HttpError(400,`${what}過長`);return t};

async function callScript(env:GroupbuyEnv,payload:Record<string,unknown>,doFetch:Fetcher=(u,i)=>fetch(u,i)):Promise<any>{
 const url=env.GROUPBUY_SCRIPT_URL??"",secret=env.GROUPBUY_SECRET??"";
 if(!url||secret.length<16)throw new HttpError(503,"團購試算表連線尚未設定，請店主完成「團購查詢」設定");
 if(!SCRIPT_URL.test(url))throw new HttpError(503,"團購試算表連線網址不正確");
 let r:Response;
 try{r=await doFetch(url,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({...payload,secret}),redirect:"follow",signal:AbortSignal.timeout(25000)})}
 catch{throw new HttpError(504,"連不上團購試算表，請稍後再試")}
 let d:any;try{d=await r.json()}catch{throw new HttpError(502,"團購試算表回應格式不正確（腳本可能尚未正確部署）")}
 if(!d||typeof d!=="object")throw new HttpError(502,"團購試算表回應格式不正確");
 if(d.ok===true)return d;
 const code=String(d.code??"");
 // 腳本回報的錯誤：衝突／列移動 → 409，輸入問題 → 400，其餘 → 502
 if(code==="CONFLICT"||code==="ROW_MOVED")throw new HttpError(409,String(d.error??"資料已變動，請重新查詢"),{code,row:d.row});
 if(code==="BAD_QUERY"||code==="BAD_NOTE"||code==="BAD_ROW"||code==="BAD_TAB"||code==="BAD_CREATE"||code==="BAD_CHECKOUT"||code==="BAD_ARRIVAL"||code==="NOTHING"||code==="NO_CHECKBOX")throw new HttpError(400,String(d.error??"輸入不正確"),{code,row:d.row});
 if(code==="REVIEW_ARRIVAL")throw new HttpError(409,String(d.error??"請先核對本次到貨搬移結果"),{code});
 if(code==="REVIEW_CHECKOUT")throw new HttpError(409,String(d.error??"請先核對這次結算的取貨紀錄"),{code});
 if(code==="BUSY")throw new HttpError(503,String(d.error??"試算表忙碌中，請稍後再試"));
 if(code==="FORBIDDEN"||code==="NOT_CONFIGURED")throw new HttpError(503,"團購試算表的密鑰設定不一致，請店主重新設定");
 if(code==="BAD_ACTION"&&payload.action==="create")throw new HttpError(503,"團購同步腳本尚未更新，請店主先發布新版，再新增訂單");
 throw new HttpError(502,"團購試算表操作失敗");
}

/** 只回傳畫面需要的欄位，並限制型別／長度，避免腳本回傳意外內容 */
function cleanRow(r:any){
 const s=(v:unknown,n=300)=>typeof v==="string"?v.slice(0,n):"";
 const photo=s(r?.photo,500);
 return {tab:r?.tab==="notArrived"?"notArrived":"arrived",row:Number(r?.row)|0,fp:s(r?.fp,MAX_KEY),checked:r?.checked===true,canTick:r?.canTick===true,
  note:s(r?.note,MAX_NOTE+5),name:s(r?.name,120),item:s(r?.item,200),qty:s(r?.qty,20),price:s(r?.price,20),subtotal:s(r?.subtotal,20),
  photo:/^https:\/\//i.test(photo)?photo:"",pickedAt:s(r?.pickedAt,40)};
}

export async function groupbuyRoute(request:Request,env:GroupbuyEnv,url:URL,actor:Actor,readJson:(r:Request)=>Promise<any>,doFetch?:Fetcher):Promise<unknown>{
 const p=url.pathname,m=request.method;
 if(p==="/api/groupbuy/arrival-preview"&&m==="GET"){
  const item=text(url.searchParams.get("item")??"",200,"商品名稱");if(!item)throw new HttpError(400,"請選擇完整商品名稱");
  const d=await callScript(env,{action:"arrivalPreview",item},doFetch);
  return {item,revision:String(d.revision??"").slice(0,100),rows:(Array.isArray(d.rows)?d.rows:[]).slice(0,300).map((r:any)=>({row:Number(r.row)|0,name:String(r.name??"").slice(0,120),qty:Number(r.qty),price:Number(r.price),subtotal:Number(r.subtotal),note:String(r.note??"").slice(0,MAX_NOTE+5)})),names:(Array.isArray(d.names)?d.names:[]).slice(0,300).filter((n:unknown)=>typeof n==="string").map((n:string)=>n.slice(0,120)),count:Number(d.count)|0,qty:Number(d.qty),total:Number(d.total)};
 }
 if(p==="/api/groupbuy/arrival"&&m==="POST"){
  const b=await readJson(request),item=text(b.item,200,"商品名稱"),revision=text(b.revision,100,"預覽識別");
  if(!item||!revision||typeof b.requestId!=="string"||! /^[a-f0-9-]{36}$/i.test(b.requestId))throw new HttpError(400,"請先預覽到貨名單");
  const who=actor.kind==="user"?`${actor.username}（${actor.role==="admin"?"管理員":"店員"}）`:"管理密碼";
  const d=await callScript(env,{action:"arrival",item,revision,requestId:b.requestId,actor:who},doFetch);
  return {receipt:{id:b.requestId,item,count:Number(d.receipt?.count)|0,qty:Number(d.receipt?.qty),total:Number(d.receipt?.total)}};
 }
 if(p==="/api/groupbuy/checkout"&&m==="POST"){
  const b=await readJson(request);
  if(typeof b?.requestId!=="string"||! /^[a-f0-9-]{36}$/i.test(b.requestId)||!Array.isArray(b.items)||!b.items.length||b.items.length>30||!Number.isSafeInteger(b.total))throw new HttpError(400,"結算資料不正確（每次最多 30 項）");
  const seen=new Set<number>();
  const items=b.items.map((i:any)=>{
   if(!Number.isInteger(i?.row)||i.row<2||i.row>1000000||seen.has(i.row)||!Number.isInteger(i.qty)||i.qty<1||i.qty>9999)throw new HttpError(400,"取貨品項或數量不正確");
   seen.add(i.row);const fp=text(i.fp,MAX_KEY,"列識別");if(!fp)throw new HttpError(400,"缺少列識別");
   return {row:i.row,fp,qty:i.qty,note:text(i.note,MAX_NOTE+5,"原備註"),subtotal:text(i.subtotal,20,"小計")};
  });
  const who=actor.kind==="user"?`${actor.username}（${actor.role==="admin"?"管理員":"店員"}）`:"管理密碼";
  const d=await callScript(env,{action:"checkout",requestId:b.requestId,items,total:b.total,actor:who},doFetch);
  return {receipt:{id:b.requestId,name:String(d.receipt?.name??"").slice(0,120),total:Number(d.receipt?.total),count:Number(d.receipt?.count),pickedAt:String(d.receipt?.pickedAt??"").slice(0,40)}};
 }
 if(p==="/api/groupbuy/sheet"&&m==="GET"){
  const tab=url.searchParams.get("tab")??"arrived",page=Number(url.searchParams.get("page")??"0");
  if((!TABS.has(tab)&&tab!=="picked")||!Number.isInteger(page)||page<0||page>10000)throw new HttpError(400,"分頁不正確");
  const d=await callScript(env,{action:"sheet",tab,page},doFetch);
  const cells=(r:unknown)=>Array.isArray(r)?r.slice(0,16).map(v=>typeof v==="string"?v.slice(0,2000):""):[];
  return {tab,page:Math.max(0,Number(d.page)|0),total:Math.max(0,Number(d.total)|0),rowNumbers:(Array.isArray(d.rowNumbers)?d.rowNumbers:[]).slice(0,100).map((v:unknown)=>Math.max(2,Number(v)|0)),headers:cells(d.headers),rows:(Array.isArray(d.rows)?d.rows:[]).slice(0,100).map(cells)};
 }
 if(p==="/api/groupbuy/products"&&m==="GET"){
  const q=text(url.searchParams.get("q")??"",200,"商品關鍵字");
  const tab=url.searchParams.get("tab")??"";
  if(tab&&tab!=="notArrived")throw new HttpError(400,"商品搜尋分頁不正確");
  const d=await callScript(env,{action:"products",q,...(tab?{tab}:{})},doFetch);
  return {products:(Array.isArray(d.products)?d.products:[]).filter((v:unknown)=>typeof v==="string").slice(0,50).map((v:string)=>v.slice(0,200)),truncated:d.truncated===true};
 }
 if(p==="/api/groupbuy/create"&&m==="POST"){
  const b=await readJson(request);
  if(!TABS.has(b?.tab))throw new HttpError(400,"分頁不正確");
  const name="@"+text(b.name,60,"客戶名稱").replace(/^[@＠\s]+/,"");
  const item=text(b.item,200,"品項"),note=text(b.note??"",MAX_NOTE,"備註");
  if(name==="@"||!item)throw new HttpError(400,"請填寫客戶名稱及品項");
  if(/[\r\n\t\u001f]/.test(name+item+note)||note==="公告")throw new HttpError(400,"名稱、品項或備註格式不正確");
  if(typeof b.qty!=="number"||!Number.isInteger(b.qty)||b.qty<1||b.qty>9999)throw new HttpError(400,"數量須為 1～9999 的整數");
  if(typeof b.price!=="number"||!Number.isInteger(b.price)||b.price<0||b.price>1000000)throw new HttpError(400,"單價須為 0～1,000,000 的整數");
  if(typeof b.requestId!=="string"||! /^[a-f0-9-]{36}$/i.test(b.requestId))throw new HttpError(400,"新增識別不正確，請重新開啟表單");
  const who=actor.kind==="user"?`${actor.username}（${actor.role==="admin"?"管理員":"店員"}）`:"管理密碼";
  const d=await callScript(env,{action:"create",tab:b.tab,name,item,qty:b.qty,price:b.price,note,requestId:b.requestId,actor:who},doFetch);
  return {row:cleanRow(d.row)};
 }
 if(p==="/api/groupbuy/search"&&m==="GET"){
  const q=text(url.searchParams.get("q")??"",MAX_Q,"關鍵字");if(!q)throw new HttpError(400,"請輸入客戶名稱");
  const d=await callScript(env,{action:"search",q},doFetch);
  return {rows:(Array.isArray(d.rows)?d.rows:[]).map(cleanRow),truncated:d.truncated===true};
 }
 if(p==="/api/groupbuy/update"&&m==="POST"){
  const b=await readJson(request);
  if(!TABS.has(b.tab))throw new HttpError(400,"分頁不正確");
  const row=Number(b.row);if(!Number.isInteger(row)||row<2||row>1000000)throw new HttpError(400,"列號不正確");
  const fp=text(b.fp,MAX_KEY,"列識別");if(!fp)throw new HttpError(400,"缺少列識別，請重新查詢");
  const set:Record<string,unknown>={},expect:Record<string,unknown>={};
  if(b.set?.checked!==undefined){if(typeof b.set.checked!=="boolean")throw new HttpError(400,"勾選格式不正確");set.checked=b.set.checked;if(typeof b.expect?.checked==="boolean")expect.checked=b.expect.checked}
  if(b.set?.note!==undefined){set.note=text(b.set.note,MAX_NOTE,"備註");if(typeof b.expect?.note==="string")expect.note=text(b.expect.note,MAX_NOTE+5,"原備註")}
  if(!Object.keys(set).length)throw new HttpError(400,"沒有要修改的內容");
  const who=actor.kind==="user"?`${actor.username}（${actor.role==="admin"?"管理員":"店員"}）`:"管理密碼";
  const d=await callScript(env,{action:"update",tab:b.tab,row,fp,set,expect,actor:who},doFetch);
  return {row:cleanRow(d.row)};
 }
 throw new HttpError(404,"Not found");
}
