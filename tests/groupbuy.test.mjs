// 團購查詢：測 Apps Script 的列比對／衝突保護（用假試算表，不連 Google），以及 Worker 路由的驗證與轉送。
// 用法：node tests/groupbuy.test.mjs（不需要任何金鑰，也不會寫入真正的試算表）
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {randomUUID,createHash} from "node:crypto";

// ---------- 假試算表 ----------
class FakeSheet{
 constructor(id,rows,{checkbox=true}={}){this.id=id;this.data=rows;this.checkbox=checkbox}
 getSheetId(){return this.id}
 getMaxRows(){return this.data.length}
 getLastRow(){return this.data.length}
 getMaxColumns(){return 16}
 insertRowsBefore(r,n){this.data.splice(r-1,0,...Array.from({length:n},()=>[]));for(const m of this.metadata??[])if(m.row>=r)m.row+=n}
 insertRowsAfter(r,n){this.insertRowsBefore(r+1,n)}
 createDeveloperMetadataFinder(){let key,value;return {withKey(k){key=k;return this},withValue(v){value=v;return this},find:()=> (this.metadata??[]).filter(m=>m.key===key&&(value===undefined||m.value===value)).map(m=>({getValue:()=>m.value,getLocation:()=>({getRow:()=>({getRow:()=>m.row})})}))}}
 getRange(r,c,nr=1,nc=1){const s=this;
  const cell=(i,j)=>{const row=s.data[r-1+i]??[];const v=row[c-1+j];return typeof v==="string"&&/^=E\d+\*F/.test(v)?Number(row[4])*Number(row[5]):v};
  return {
   getRow:()=>r,
   getValues:()=>Array.from({length:nr},(_,i)=>Array.from({length:nc},(_,j)=>cell(i,j)??"")),
   getDisplayValues:()=>Array.from({length:nr},(_,i)=>Array.from({length:nc},(_,j)=>String(cell(i,j)??""))),
   setValue:v=>{(s.data[r-1]??=[])[c-1]=v;s.writes.push([r,c,v])},
   setValues:vs=>{for(let i=0;i<nr;i++)for(let j=0;j<nc;j++){(s.data[r-1+i]??=[])[c-1+j]=vs[i][j];s.writes.push([r+i,c+j,vs[i][j]])}},
   setRichTextValue:v=>{(s.data[r-1]??=[])[c-1]=v.text;s.writes.push([r,c,v.text])},
   setRichTextValues:vs=>{for(let i=0;i<nr;i++)for(let j=0;j<nc;j++){(s.data[r-1+i]??=[])[c-1+j]=vs[i][j].text;s.writes.push([r+i,c+j,vs[i][j].text])}},
   setNumberFormat(){return this},copyTo(){},clearDataValidations(){},insertCheckboxes(){for(let i=0;i<nr;i++)s.data[r-1+i][c-1]=false;return this},
   addDeveloperMetadata:(key,value)=>{(s.metadata??=[]).push({row:r,key,value})},
   getDeveloperMetadata:()=> (s.metadata??[]).filter(m=>m.row===r).map(m=>({getKey:()=>m.key,getValue:()=>m.value})),
   clearContent:()=>{for(let i=0;i<nr;i++)for(let j=0;j<nc;j++){(s.data[r-1+i]??=[])[c-1+j]="";s.writes.push([r+i,c+j,""])}},
   getDataValidation:()=>s.checkbox&&c===1?{getCriteriaType:()=>"CHECKBOX"}:null,
   getDataValidations:()=>Array.from({length:nr},()=>Array.from({length:nc},()=>s.checkbox&&c===1?{getCriteriaType:()=>"CHECKBOX"}:null)),
   createTextFinder:text=>{let exact=false,cs=true;const f={matchCase:v=>(cs=v,f),matchEntireCell:v=>(exact=v,f),
    findAll:()=>{const out=[];for(let i=0;i<nr;i++){const v=String(cell(i,0)??"");const a=cs?v:v.toLowerCase(),t=cs?text:text.toLowerCase();if(exact?a===t:a.includes(t))out.push({getRow:()=>r+i})}return out}};return f}
  }}
 get writes(){return this._w??=[]}
}
function loadScript(sheets,props={SECRET:"s".repeat(20)}){
 const logs=[],cache=new Map();
 const ss={sheets,getSheets:()=>sheets,getSheetByName:n=>sheets.find(s=>s.name===n)??null,
  insertSheet:n=>{const s=new FakeSheet(999,[]);s.name=n;s.appendRow=r=>s.data.push(r);s.setFrozenRows=()=>{};sheets.push(s);return s}};
 const ctx={console,JSON,Number,String,Boolean,Array,Math,Date,Error,
  SpreadsheetApp:{getActiveSpreadsheet:()=>ss,openById:id=>{assert.equal(id,"1pjTOojFm4-_rGpGGN9Nv31GCdYMPtSDQkfn8vbyBFLQ");return ss},flush(){},DataValidationCriteria:{CHECKBOX:"CHECKBOX"},CopyPasteType:{PASTE_FORMAT:"FORMAT"},newRichTextValue:()=>({setText(text){this.text=text;return this},build(){return this}})},
  ContentService:{MimeType:{JSON:"json"},createTextOutput:t=>({t,setMimeType(){return this}})},
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]??null,setProperty:(k,v)=>{props[k]=v},getProperties:()=>({...props}),deleteProperty:k=>delete props[k]})},
  Logger:{log:message=>logs.push(message)},
  CacheService:{getScriptCache:()=>({get:k=>cache.get(k)??null,put:(k,v)=>cache.set(k,v),remove:k=>cache.delete(k)})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
  Utilities:{formatDate:()=>"2026/12/09 18:30",getUuid:randomUUID,DigestAlgorithm:{SHA_256:"sha256"},computeDigest:(a,v)=>createHash(a).update(v).digest(),base64Encode:v=>Buffer.from(v).toString('base64')}};
 vm.createContext(ctx);vm.runInContext(readFileSync(new URL("../apps-script/groupbuy-sync.gs",import.meta.url),"utf8"),ctx);
 return {ss,cache,setup:()=>ctx.setupSecret(),logs,post:body=>JSON.parse(ctx.doPost({postData:{contents:JSON.stringify({secret:props.SECRET,...body})}}).t),raw:b=>JSON.parse(ctx.doPost({postData:{contents:JSON.stringify(b)}}).t)};
}
const H=["","備註","","品項","數量","金額","小計","照片","","","","","小計","","",""];
const mk=(chk,note,name,item,qty,price,photo="",picked="")=>[chk,note,name,item,qty,price,"","","","","","",price,photo,"",picked];
function fixture(){
 const arrived=new FakeSheet(1505777704,[H,mk(false,"","@測試甲","蝦","1","$95"),mk(false,"","@測試乙","蝦","1","$95"),mk(true,"","@測試甲","魚","2","$100","https://x.test/a.jpg","2026/12/02 15:54"),mk(false,"","@測試甲","蝦","1","$95")]);
 const notArr=new FakeSheet(1460314999,[["狀態","備註"],["","未到貨","@測試甲","蟹","1","$300"]],{checkbox:false});
 return {arrived,notArr,...loadScript([arrived,notArr])};
}
const results=[];async function t(n,fn){try{await fn();results.push(["✅",n])}catch(e){results.push(["❌",n+"："+e.stack])}}

await t("大量命中批次讀取：保留新建列指紋、布林與 M 欄，避免逐列遠端讀取",()=>{
 const arrived=new FakeSheet(1505777704,[H,...Array.from({length:82},(_,i)=>mk(i===0,"","@Pao","商品"+i,"2","$95"))]);
 arrived.metadata=[{row:2,key:"GB_CREATE_ID",value:"new-order-id"}];
 let reads=0;const getRange=arrived.getRange.bind(arrived);arrived.getRange=(...args)=>{reads++;return getRange(...args)};
 const f=loadScript([arrived,new FakeSheet(1460314999,[H],{checkbox:false})]);
 const d=f.post({action:"search",q:"pao"});assert.equal(d.ok,true);assert.equal(d.rows.length,82);
 assert.equal(d.rows[0].checked,true);assert.equal(d.rows[0].canTick,true);assert.equal(d.rows[0].subtotal,"$95");
 assert.equal(d.rows[0].fp.split("\u001f").at(-1),"new-order-id");assert.ok(reads<=4,`range reads: ${reads}`);
 assert.equal(arrived.writes.length,0);
});

// ---------- Apps Script ----------
await t("商品到貨：精確跨 D/G/J 搬所有客人，保留同列其他品項、金額、備註，重送不重複",()=>{
 const arrived=new FakeSheet(1505777704,[H,mk(false,"舊單","@原客","魚",1,90)]);
 const a=mk(false,"未到貨 已付訂金","@甲","蝦",2,100);a[6]="魚";a[7]=3;a[8]=80;a[9]="蝦";a[10]=1;a[11]=100;a[12]=540;
 const notArr=new FakeSheet(1460314999,[H,a,mk(false,"未到貨","@乙","蝦",1,120),mk(false,"未到貨","@丙","蝦B",1,200)],{checkbox:false});
 const f=loadScript([arrived,notArr]),p=f.post({action:"arrivalPreview",item:"蝦"});
 assert.equal(p.ok,true);assert.equal(p.count,3);assert.equal(p.qty,4);assert.equal(p.total,420);assert.deepEqual(p.names,["@甲","@乙"]);assert.equal(arrived.writes.length,0);assert.equal(notArr.writes.length,0);
 const b={action:"arrival",item:"蝦",revision:p.revision,requestId:randomUUID(),actor:"店員"};const d=f.post(b);assert.equal(d.ok,true,JSON.stringify(d));assert.equal(d.receipt.count,3);assert.equal(arrived.data.length,5);
 const now=f.post({action:"search",q:"甲"});assert.equal(now.rows.filter(r=>r.tab==="arrived").length,2);assert.ok(now.rows.filter(r=>r.tab==="arrived").every(r=>!r.checked&&r.canTick&&r.note==="已付訂金"));
 assert.notEqual(now.rows[0].fp,now.rows[1].fp);assert.equal(notArr.data[1][2],"@甲");assert.equal(notArr.data[1][3],"魚");assert.equal(notArr.data[1][4],3);assert.equal(notArr.data[1][12],240);assert.equal(notArr.data[2][2],"");assert.equal(notArr.data[3][3],"蝦B");
 assert.equal(f.post(b).ok,true);assert.equal(arrived.data.length,5);assert.equal(f.post({action:"arrivalPreview",item:"蝦"}).count,0);
});
await t("商品到貨：預覽後資料變動、空名單、錯誤數量及同列其他商品異常不搬移",()=>{
 for(const bad of ['stale','quantity','other']){
  const f=fixture(),p=f.post({action:"arrivalPreview",item:"蟹"});assert.equal(p.count,1);
  if(bad==='stale')f.notArr.data[1][1]='改過備註';if(bad==='quantity')f.notArr.data[1][4]=0;if(bad==='other'){f.notArr.data[1][6]='其他品項';f.notArr.data[1][7]='待確認';}
  const d=f.post({action:"arrival",item:"蟹",revision:p.revision,requestId:randomUUID()});assert.equal(d.ok,false);assert.equal(f.arrived.writes.length,0);assert.equal(f.notArr.writes.length,0);
 }
 const f=fixture(),p=f.post({action:"arrivalPreview",item:"不存在"});assert.equal(p.ok,true);assert.equal(p.count,0);assert.equal(f.post({action:"arrival",item:"不存在",revision:p.revision,requestId:randomUUID()}).ok,false);
});
await t("商品到貨：中斷後同次與另開請求均擋下，不重複插入目的列",()=>{
 const f=fixture(),p=f.post({action:"arrivalPreview",item:"蟹"}),b={action:"arrival",item:"蟹",revision:p.revision,requestId:randomUUID()};
 const range=f.arrived.getRange.bind(f.arrived);f.arrived.getRange=(...a)=>{const r=range(...a);if(a[1]===1&&a[3]===16)r.setValues=()=>{throw Error('interrupted')};return r};
 assert.equal(f.post(b).ok,false);const n=f.arrived.data.length;assert.equal(f.post(b).code,"REVIEW_ARRIVAL");assert.equal(f.post({...b,requestId:randomUUID()}).code,"REVIEW_ARRIVAL");assert.equal(f.arrived.data.length,n);assert.equal(f.notArr.writes.length,0);
});
await t("部分取貨：拆出已取列、保留剩餘數量／金額與備註，重送不重複拆單",()=>{
 const arrived=new FakeSheet(1505777704,[H,mk(false,"已付訂金","@甲","蝦",5,100)]);arrived.data[1][12]=500;
 const f=loadScript([arrived,new FakeSheet(1460314999,[H],{checkbox:false})]);
 const cur=f.post({action:"search",q:"甲"}).rows[0];
 const b={action:"checkout",requestId:randomUUID(),items:[{row:cur.row,fp:cur.fp,qty:2,note:cur.note,subtotal:cur.subtotal}],total:200,actor:"店員"};
 const result=f.post(b);assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.receipt.total,200);
 assert.equal(arrived.data[1][0],false);assert.equal(arrived.data[1][4],3);assert.equal(arrived.data[1][12],300);
 assert.equal(arrived.data[2][0],true);assert.equal(arrived.data[2][4],2);assert.equal(arrived.data[2][12],200);assert.equal(arrived.data[2][1],"已付訂金");assert.equal(arrived.data[2][15],"2026/12/09 18:30");
 assert.equal(f.post(b).ok,true);assert.equal(arrived.data.length,3);
 const undo=f.post({action:"update",tab:"arrived",row:3,fp:f.post({action:"search",q:"甲"}).rows[1].fp,expect:{checked:true},set:{checked:false}});assert.equal(undo.ok,true);assert.equal(arrived.data[2][15],"");
});
await t("結算：全取沿用 M 欄、負數儲值金保留；其中一筆異常整批不寫入",()=>{
 const make=()=>{const s=new FakeSheet(1505777704,[H,mk(false,"","@甲","蝦",2,100),mk(false,"","@甲","儲值金",1,-50)]);s.data[1][12]=200;return {s,...loadScript([s,new FakeSheet(1460314999,[H],{checkbox:false})])}};
 const f=make(),rows=f.post({action:"search",q:"甲"}).rows;
 const b={action:"checkout",requestId:randomUUID(),items:rows.map(r=>({row:r.row,fp:r.fp,qty:Number(r.qty),note:r.note,subtotal:r.subtotal})),total:150};
 const bad={...b,items:b.items.map((r,i)=>({...r,qty:i?2:r.qty}))};assert.equal(f.post(bad).ok,false);assert.equal(f.s.writes.length,0);
 const result=f.post(b);assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.receipt.total,150);assert.equal(f.s.data[1][0],true);assert.equal(f.s.data[2][0],true);assert.equal(f.s.data.length,3);
});
await t("結算：金額變動、重複列、超量、預購、已取貨及寫入中斷重送均拒絕",()=>{
 const f=fixture(),r=f.post({action:"search",q:"測試甲"}).rows[0];
 const b={action:"checkout",requestId:randomUUID(),items:[{row:r.row,fp:r.fp,qty:1,note:r.note,subtotal:r.subtotal}],total:95};
 for(const change of [{total:96},{items:[{...b.items[0],qty:2}]},{items:[...b.items,...b.items]},{items:[{...b.items[0],subtotal:"96"}]}])assert.equal(f.post({...b,...change}).ok,false);
 assert.equal(f.arrived.writes.length,0);
 const write=f.arrived.getRange.bind(f.arrived);f.arrived.getRange=(...args)=>{const rg=write(...args);if(args[1]===1)rg.setValue=()=>{throw Error("interrupted")};return rg};
 assert.equal(f.post(b).ok,false);assert.equal(f.post(b).code,"REVIEW_CHECKOUT");assert.equal(f.arrived.writes.length,0);
});
await t("初次建立密鑰不洩漏到記錄，重跑保留既有密鑰",()=>{
 const props={},f=loadScript([],props);f.setup();assert.match(props.SECRET,/^[0-9a-f]{64}$/);const first=props.SECRET;
 assert.equal(f.logs.some(line=>line.includes(first)),false);f.setup();assert.equal(props.SECRET,first);assert.match(f.logs.at(-1),/保留原值/);
});
await t("密鑰不對或沒設定就拒絕",()=>{const f=fixture();assert.equal(f.raw({action:"search",q:"測試",secret:"wrong"}).code,"FORBIDDEN");assert.equal(f.raw({action:"search",q:"測試"}).code,"FORBIDDEN");
 const g=loadScript([],{});assert.equal(g.raw({action:"ping",secret:"x"}).code,"NOT_CONFIGURED")});
await t("查詢：兩個分頁、不分大小寫、含列號與勾選方塊資訊",()=>{const f=fixture();const r=f.post({action:"search",q:"測試甲"});assert.equal(r.ok,true);
 assert.equal(r.rows.length,4);assert.deepEqual(r.rows.map(x=>[x.tab,x.row]),[["arrived",2],["arrived",4],["arrived",5],["notArrived",2]]);
 assert.equal(r.rows[1].checked,true);assert.equal(r.rows[1].pickedAt,"2026/12/02 15:54");assert.equal(r.rows[1].photo,"https://x.test/a.jpg");
 assert.equal(r.rows[0].canTick,true);assert.equal(r.rows[3].canTick,false);assert.equal(f.post({action:"search",q:"   "}).ok,false)});
await t("唯讀表格：限制固定分頁、分頁邊界與完整 A:P 顯示值，不寫入",()=>{
 const f=fixture();for(let i=0;i<105;i++)f.arrived.data.push(mk(false,"","@客戶"+i,"魚",1,100));
 const a=f.post({action:"sheet",tab:"arrived",page:0});assert.equal(a.ok,true);assert.equal(a.rows.length,100);assert.equal(a.headers.length,16);assert.equal(a.total,108);assert.ok(a.rows.every(r=>r[0]==="false"));assert.equal(a.rowNumbers[1],3);assert.equal(a.rowNumbers[2],5);
 const b=f.post({action:"sheet",tab:"arrived",page:999});assert.equal(b.page,1);assert.equal(b.rows.length,8);assert.equal(b.rows[0][2],"@客戶97");
 assert.equal(f.post({action:"sheet",tab:"other"}).code,"BAD_TAB");assert.equal(f.post({action:"sheet",tab:"arrived",page:-1}).code,"BAD_ROW");assert.equal(f.arrived.writes.length,0);
});
await t("已取貨獨立分頁：排除待取列、保留原列號、空資料安全回應",()=>{
 const f=fixture(),r=f.post({action:"sheet",tab:"picked",page:0});assert.equal(r.ok,true);assert.equal(r.total,1);assert.deepEqual(r.rowNumbers,[4]);assert.equal(r.rows[0][0],"true");assert.equal(r.rows[0][3],"魚");
 f.arrived.data[3][0]=false;const empty=f.post({action:"sheet",tab:"picked",page:99});assert.equal(empty.total,0);assert.equal(empty.page,0);assert.deepEqual(empty.rows,[]);assert.equal(f.arrived.writes.length,0);
});
await t("商品關鍵字：跨兩分頁與 D/G/J 欄搜尋、去重、限制數量且不回傳姓名",()=>{
 const f=fixture();f.arrived.data[1][6]="白蝦";f.arrived.data[1][9]="蝦仁";
 const r=f.post({action:"products",q:"蝦"});assert.deepEqual(r.products,["蝦","白蝦","蝦仁"]);assert.equal(JSON.stringify(r).includes("測試甲"),false);
 assert.ok(f.post({action:"products",q:""}).products.includes("蟹"));
 for(let i=0;i<60;i++)f.arrived.data.push(mk(false,"","@客戶","蝦"+i,1,1));
 f.cache.clear();
 const limited=f.post({action:"products",q:"蝦"});assert.equal(limited.products.length,50);assert.equal(limited.truncated,true);assert.equal(f.arrived.writes.length,0);
});
await t("到貨搬移選單僅列未到貨商品，跨 D/G/J 且與一般商品快取隔離",()=>{
 const f=fixture();f.notArr.data.push(mk(false,"未到貨","@客戶","待到芒果",1,100));
 const row=f.notArr.data.at(-1);row[6]="待到蝦";row[9]="待到魚";
 f.notArr.data.push(mk(false,"公告","@公告","公告品",1,1),mk(false,"未到貨","","空白客戶品",1,1));
 f.post({action:"products",q:""});
 const r=f.post({action:"products",q:"",tab:"notArrived"});
 assert.ok(r.products.includes("待到芒果"));assert.ok(r.products.includes("待到蝦"));assert.ok(r.products.includes("待到魚"));
 assert.equal(r.products.includes("公告品"),false);assert.equal(r.products.includes("空白客戶品"),false);assert.equal(r.products.includes("魚"),false);
 assert.equal(f.post({action:"products",q:"",tab:"arrived"}).code,"BAD_TAB");
 const moved=f.post({action:"create",tab:"notArrived",name:"新客戶",item:"新待到",qty:1,price:100,note:"",requestId:randomUUID()});assert.equal(moved.ok,true);assert.equal(f.cache.size,0);
 assert.deepEqual(f.post({action:"products",q:"新待到",tab:"notArrived"}).products,["新待到"]);
});
await t("商品名稱快取不保存客戶資料，新增後立即失效並可找到新品項",()=>{
 const f=fixture();f.post({action:"products",q:""});assert.equal(f.cache.size,1);assert.equal([...f.cache.values()].join("").includes("測試甲"),false);
 const result=f.post({action:"create",tab:"arrived",name:"新客戶",item:"新品鱸魚",qty:1,price:100,note:"",requestId:randomUUID()});assert.equal(result.ok,true);assert.equal(f.cache.size,0);
 assert.deepEqual(f.post({action:"products",q:"新品"}).products,["新品鱸魚"]);
});
await t("勾選：只改 A 欄與 P 欄（取貨時間），其他不動",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];
 const r=f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{checked:false,note:""},set:{checked:true},actor:"小王"});
 assert.equal(r.ok,true);assert.equal(r.row.checked,true);assert.equal(r.row.pickedAt,"2026/12/09 18:30");
 assert.deepEqual(f.arrived.writes.map(w=>[w[0],w[1]]),[[3,1],[3,16]]);
 const u=f.post({action:"update",tab:"arrived",row:3,fp:row.fp,expect:{checked:true,note:""},set:{checked:false}});assert.equal(u.ok,true);assert.equal(f.arrived.data[2][15],"")});
await t("排序後列號改變：指紋唯一時改寫到新的那一列；不會寫到舊列號",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];
 const [h,a,b,...rest]=f.arrived.data;f.arrived.data=[h,b,a,...rest]; // 甲乙對調
 const r=f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{checked:false,note:""},set:{checked:true}});
 assert.equal(r.ok,true);assert.equal(r.row.row,2);assert.equal(f.arrived.data[1][2],"@測試乙");assert.equal(f.arrived.data[1][0],true);assert.equal(f.arrived.data[2][0],false)});
await t("指紋重複（同客戶同品項同數量同金額有兩列）且列移動：拒絕，不亂寫",()=>{const f=fixture();const rows=f.post({action:"search",q:"測試甲"}).rows;const dup=rows[0]; // 第 2 列與第 5 列相同
 f.arrived.data.splice(1,0,["", "", "", "", "", ""]); // 插入一列，原列號全部錯位
 const r=f.post({action:"update",tab:"arrived",row:dup.row,fp:dup.fp,expect:{checked:false,note:""},set:{checked:true}});
 assert.equal(r.ok,false);assert.equal(r.code,"ROW_MOVED");assert.equal(f.arrived.writes.length,0)});
await t("原列號指紋相符就直接寫（即使有同樣內容的列）",()=>{const f=fixture();const dup=f.post({action:"search",q:"測試甲"}).rows[2]; // 第 5 列
 const r=f.post({action:"update",tab:"arrived",row:dup.row,fp:dup.fp,expect:{checked:false,note:""},set:{note:"已付"}});assert.equal(r.ok,true);assert.equal(f.arrived.data[4][1],"已付");assert.equal(f.arrived.data[1][1],"")});
await t("別人剛改過（勾選／備註與畫面不一致）→ CONFLICT 並回傳最新列，不寫入",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];
 f.arrived.data[2][1]="別人寫的";
 const r=f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{checked:false,note:""},set:{note:"我寫的"}});
 assert.equal(r.code,"CONFLICT");assert.equal(r.row.note,"別人寫的");assert.equal(f.arrived.writes.length,0);
 f.arrived.data[2][0]=true;const r2=f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{checked:false,note:"別人寫的"},set:{checked:true}});assert.equal(r2.code,"CONFLICT")});
await t("內容被改掉（品項不同）→ ROW_MOVED",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];f.arrived.data[2][3]="別的品項";
 assert.equal(f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{checked:false,note:""},set:{checked:true}}).code,"ROW_MOVED")});
await t("未到貨分頁沒有勾選方塊：不能勾，但可以改備註（不寫 P 欄）",()=>{const f=fixture();const row=f.post({action:"search",q:"測試甲"}).rows[3];
 const bad=f.post({action:"update",tab:"notArrived",row:row.row,fp:row.fp,expect:{checked:false,note:"未到貨"},set:{checked:true}});assert.equal(bad.code,"NO_CHECKBOX");assert.equal(f.notArr.writes.length,0);
 const ok=f.post({action:"update",tab:"notArrived",row:row.row,fp:row.fp,expect:{checked:false,note:"未到貨"},set:{note:"訂金已付"}});assert.equal(ok.ok,true);assert.deepEqual(f.notArr.writes.map(w=>[w[0],w[1]]),[[2,2]])});
await t("備註：公式字元不會變公式、不能設成「公告」、過長拒絕；換行變空白",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];
 const go=note=>f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{},set:{note}});
 assert.equal(go("公告").code,"BAD_NOTE");assert.equal(go("x".repeat(201)).code,"BAD_NOTE");
 assert.equal(go("=HYPERLINK(\"x\")").ok,true);assert.ok(f.arrived.data[2][1].startsWith(" ="));
 assert.equal(go("a\nb").ok,true);assert.equal(f.arrived.data[2][1],"a b")});
await t("每次修改都寫入「團購查詢紀錄」",()=>{const f=fixture();const row=f.post({action:"search",q:"測試乙"}).rows[0];
 f.post({action:"update",tab:"arrived",row:row.row,fp:row.fp,expect:{},set:{checked:true},actor:"小王（店員）"});
 const log=f.ss.getSheetByName("團購查詢紀錄");assert.ok(log);assert.equal(log.data.length,2);assert.equal(log.data[1][1],"小王（店員）");assert.match(log.data[1][6],/false → true/)});

const createBody={action:"create",tab:"arrived",name:"  @@測試新增  ",item:"=不應執行的公式",qty:3,price:169,note:"已付訂金",requestId:"12345678-1234-4234-8234-123456789abc",actor:"小王（店員）"};
await t("新增：姓名只加一個 @、數字與小計正確、純文字品項、既有資料完整保留",()=>{
 const f=fixture(),old=structuredClone(f.arrived.data),r=f.post(createBody);
 assert.equal(r.ok,true);assert.equal(r.row.name,"@測試新增");assert.equal(r.row.item,"=不應執行的公式");assert.equal(r.row.qty,"3");assert.equal(r.row.price,"169");assert.equal(r.row.subtotal,"507");assert.equal(r.row.checked,false);assert.equal(r.row.canTick,true);
 assert.equal(f.arrived.data[1][12],"=E2*F2+H2*I2+K2*L2");assert.deepEqual(f.arrived.data.slice(2),old.slice(1));assert.deepEqual(f.arrived.data[0],old[0]);
 const log=f.ss.getSheetByName("團購查詢紀錄");assert.equal(log.data[1][1],"小王（店員）");assert.match(log.data[1][6],/新增/);
 assert.equal(log.data[1][5],"'=不應執行的公式");
});
await t("新增：同一請求重試或原列移動都不會重複登記",()=>{
 const f=fixture(),a=f.post(createBody),count=f.arrived.data.length;
 assert.equal(f.post(createBody).row.row,a.row.row);assert.equal(f.arrived.data.length,count);
 f.arrived.insertRowsBefore(2,1);assert.equal(f.post(createBody).row.row,3);assert.equal(f.arrived.data.length,count+1);
});
await t("新增相同品項後，舊畫面勾選仍定位原訂單，不會寫到新增列",()=>{
 const f=fixture();f.arrived.data.splice(4,1);const old=f.post({action:"search",q:"測試甲"}).rows[0];
 const created=f.post({...createBody,name:"測試甲",item:"蝦",qty:1,price:95,note:""});assert.equal(created.ok,true);assert.notEqual(created.row.fp,old.fp);
 const changed=f.post({action:"update",tab:old.tab,row:old.row,fp:old.fp,expect:{checked:false,note:""},set:{checked:true}});
 assert.equal(changed.ok,true);assert.equal(changed.row.row,3);assert.equal(f.arrived.data[1][0],false);assert.equal(f.arrived.data[2][0],true);
});
await t("新增未到貨：補上未到貨備註、不建立可勾選取貨狀態",()=>{
 const f=fixture(),r=f.post({...createBody,tab:"notArrived",note:"",price:0});assert.equal(r.ok,true);assert.equal(r.row.tab,"notArrived");assert.equal(r.row.note,"未到貨");assert.equal(r.row.canTick,false);assert.equal(r.row.subtotal,"0");assert.equal(f.notArr.data[1][0],"");
});
await t("新增：非法數量、金額、名稱、品項或識別一律不寫入",()=>{
 for(const change of [{qty:0},{qty:1.5},{qty:"2"},{price:-1},{price:1.5},{price:"169"},{name:"@"},{item:""},{note:"公告"},{item:"蝦\n蟹"},{requestId:"bad"},{tab:"other"}]){
  const f=fixture(),before=structuredClone(f.arrived.data);assert.equal(f.post({...createBody,...change}).ok,false,JSON.stringify(change));assert.deepEqual(f.arrived.data,before);
 }
});

// ---------- Worker 路由 ----------
const src=readFileSync(new URL("../worker/groupbuy.ts",import.meta.url),"utf8").replace(/import \{HttpError,type Env,type Actor\} from "\.\/index";/,
 'class HttpError extends Error{constructor(status,message,extra={}){super(message);this.status=status;this.extra=extra}}');
const js=ts.transpileModule(src.replace("type GroupbuyEnv=Env&","type GroupbuyEnv=any&").replace(/:Actor/g,":any").replace(/:Env/g,":any"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {groupbuyRoute}=await import("data:text/javascript;charset=utf-8,"+encodeURIComponent(js));
const env={GROUPBUY_SCRIPT_URL:"https://script.google.com/macros/s/"+"A".repeat(40)+"/exec",GROUPBUY_SECRET:"k".repeat(24)};
const staff={kind:"user",role:"staff",username:"clerk",id:"1"};
const call=async(method,path,body,e=env,fetcher)=>{const calls=[];const doFetch=fetcher??(async(u,i)=>{calls.push([u,JSON.parse(i.body)]);return new Response(JSON.stringify({ok:true,rows:[{tab:"arrived",row:3,fp:"a",checked:false,canTick:true,note:"",name:"甲",item:"蝦",qty:"1",price:"$1",subtotal:"$1",photo:"javascript:alert(1)",pickedAt:"",secret:"leak"}],row:{tab:"arrived",row:3,fp:"a"}}))});
 const req=new Request("https://w.test"+path,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
 try{return {out:await groupbuyRoute(req,e,new URL(req.url),staff,async r=>r.json(),doFetch),calls}}catch(x){return {err:x,calls}}};
await t("search：帶密鑰轉送、只回傳白名單欄位、拒絕非 https 圖片網址",async()=>{const r=await call("GET","/api/groupbuy/search?q="+encodeURIComponent("甲"));
 assert.equal(r.calls[0][1].secret,env.GROUPBUY_SECRET);assert.equal(r.calls[0][1].action,"search");assert.equal(r.out.rows[0].photo,"");assert.equal("secret" in r.out.rows[0],false);assert.equal(JSON.stringify(r.out).includes(env.GROUPBUY_SECRET),false)});
await t("唯讀與商品路由：驗證分頁、限制欄位與回傳大小，不洩漏額外資料",async()=>{
 const response=async()=>new Response(JSON.stringify({ok:true,page:0,total:1,headers:["名稱"],rows:[["資料",...Array(20).fill("值")]],products:["蝦",12],secret:"private"}));
 const a=await call("GET","/api/groupbuy/sheet?tab=arrived&page=0",undefined,env,response);assert.equal(a.out.rows[0].length,16);assert.equal("secret" in a.out,false);
 const b=await call("GET","/api/groupbuy/products?q=蝦",undefined,env,response);assert.deepEqual(b.out.products,["蝦"]);
 const pending=await call("GET","/api/groupbuy/products?q=蝦&tab=notArrived");assert.equal(pending.calls[0][1].tab,"notArrived");
 assert.equal((await call("GET","/api/groupbuy/products?q=蝦&tab=arrived")).err.status,400);
 const picked=await call("GET","/api/groupbuy/sheet?tab=picked");assert.equal(picked.calls[0][1].tab,"picked");
 for(const path of ["/api/groupbuy/sheet?tab=other","/api/groupbuy/sheet?page=-1","/api/groupbuy/sheet?page=1.5","/api/groupbuy/products?q="+"a".repeat(201)])assert.equal((await call("GET",path)).err.status,400);
});
await t("沒設定密鑰／網址不是 script.google.com → 503，且不會對外送出",async()=>{let r=await call("GET","/api/groupbuy/search?q=a",undefined,{});assert.equal(r.err.status,503);
 r=await call("GET","/api/groupbuy/search?q=a",undefined,{...env,GROUPBUY_SCRIPT_URL:"https://evil.test/macros/s/"+"A".repeat(40)+"/exec"});assert.equal(r.err.status,503);assert.equal(r.calls.length,0)});
await t("search：空關鍵字、過長關鍵字 → 400",async()=>{assert.equal((await call("GET","/api/groupbuy/search?q=")).err.status,400);assert.equal((await call("GET","/api/groupbuy/search?q="+"a".repeat(61))).err.status,400)});
await t("update：欄位驗證",async()=>{const ok={tab:"arrived",row:3,fp:"a",set:{checked:true},expect:{checked:false}};
 for(const bad of [{...ok,tab:"other"},{...ok,row:1},{...ok,row:"3; drop"},{...ok,fp:""},{...ok,set:{}},{...ok,set:{checked:"yes"}},{...ok,set:{note:"x".repeat(201)}}]){const r=await call("POST","/api/groupbuy/update",bad);assert.equal(r.err?.status,400,JSON.stringify(bad));assert.equal(r.calls.length,0)}
 const r=await call("POST","/api/groupbuy/update",ok);assert.deepEqual(r.calls[0][1].set,{checked:true});assert.equal(r.calls[0][1].actor,"clerk（店員）");assert.equal(r.calls[0][1].row,3)});
await t("create：員工可新增，名稱正規化、單價與數量分開轉送、拒絕無效欄位",async()=>{
 const ok={...createBody,name:"@@測試新增"};const r=await call("POST","/api/groupbuy/create",ok);
 assert.equal(r.calls[0][1].name,"@測試新增");assert.equal(r.calls[0][1].qty,3);assert.equal(r.calls[0][1].price,169);assert.equal(r.calls[0][1].action,"create");assert.equal(r.calls[0][1].actor,"clerk（店員）");
 for(const change of [{qty:0},{qty:1.5},{qty:"3"},{price:-1},{price:1000001},{name:"@"},{item:""},{note:"公告"},{requestId:"bad"},{tab:"other"}]){const bad=await call("POST","/api/groupbuy/create",{...ok,...change});assert.equal(bad.err?.status,400,JSON.stringify(change));assert.equal(bad.calls.length,0)}
 const bad=await call("POST","/api/groupbuy/create",ok,env,async()=>new Response(JSON.stringify({ok:false,code:"BAD_CREATE",error:"欄位錯誤"})));assert.equal(bad.err.status,400);
 const old=await call("POST","/api/groupbuy/create",ok,env,async()=>new Response(JSON.stringify({ok:false,code:"BAD_ACTION"})));assert.equal(old.err.status,503);assert.match(old.err.message,/腳本尚未更新/);
});
await t("update：腳本回 CONFLICT／ROW_MOVED → 409（含最新列）；其他錯誤不洩漏細節",async()=>{
 const f=code=>async()=>new Response(JSON.stringify({ok:false,code,error:"訊息",row:{tab:"arrived",row:3,fp:"a"}}));
 const b={tab:"arrived",row:3,fp:"a",set:{note:"x"}};
 let r=await call("POST","/api/groupbuy/update",b,env,f("CONFLICT"));assert.equal(r.err.status,409);assert.equal(r.err.extra.code,"CONFLICT");assert.equal(r.err.extra.row.row,3);
 r=await call("POST","/api/groupbuy/update",b,env,f("ROW_MOVED"));assert.equal(r.err.status,409);
 r=await call("POST","/api/groupbuy/update",b,env,f("ERROR"));assert.equal(r.err.status,502);
 r=await call("POST","/api/groupbuy/update",b,env,async()=>new Response("<html>login</html>"));assert.equal(r.err.status,502);
 r=await call("POST","/api/groupbuy/update",b,env,async()=>{throw new Error("net")});assert.equal(r.err.status,504)});

await t("checkout：員工批次取貨只轉送允許欄位，非法數量、重複列與總額拒絕",async()=>{
 const b={requestId:randomUUID(),items:[{row:2,fp:"@甲\u001f蝦\u001f5\u001f100",qty:2,note:"",subtotal:"500",extra:"private"}],total:200};
 let payload;const r=await call("POST","/api/groupbuy/checkout",b,env,async(u,i)=>{payload=JSON.parse(i.body);return new Response(JSON.stringify({ok:true,receipt:{name:"@甲",total:200,count:1,pickedAt:"2026/12/15 18:00"}}))});
 assert.equal(r.err,undefined);assert.equal(payload.action,"checkout");assert.equal(payload.actor,"clerk（店員）");assert.equal(payload.items[0].extra,undefined);assert.equal(r.out.receipt.total,200);
 for(const patch of [{total:1.5},{items:[]},{items:[...b.items,...b.items]},{items:[{...b.items[0],qty:0}]},{requestId:"bad"}]){
  const bad=await call("POST","/api/groupbuy/checkout",{...b,...patch});assert.equal(bad.err.status,400);assert.equal(bad.calls.length,0);
 }
});
await t("到貨路由：僅允許商品、預覽識別與請求識別，轉送員工身分與拒絕無效輸入",async()=>{
 let payload;const response=async(u,i)=>{payload=JSON.parse(i.body);return new Response(JSON.stringify({ok:true,receipt:{count:2,qty:3,total:300},rows:[],names:[],revision:'rev'}))};
 const p=await call('GET','/api/groupbuy/arrival-preview?item=蝦',undefined,env,response);assert.equal(p.err,undefined);assert.equal(payload.action,'arrivalPreview');
 const d=await call('POST','/api/groupbuy/arrival',{item:'蝦',revision:'rev',requestId:randomUUID(),sourceSheet:'evil'},env,response);assert.equal(d.err,undefined);assert.equal(d.out.receipt.count,2);assert.equal(payload.action,'arrival');assert.equal(payload.actor,'clerk（店員）');assert.equal(payload.sourceSheet,undefined);
 assert.equal((await call('POST','/api/groupbuy/arrival',{item:'蝦',revision:'',requestId:'bad'})).err.status,400);
 assert.equal((await call('GET','/api/groupbuy/arrival-preview?item=')).err.status,400);
});
for(const [m,n] of results)console.log(m,n);
if(results.some(r=>r[0]==="❌"))process.exit(1);
console.log(`\n${results.length} 項全部通過`);
