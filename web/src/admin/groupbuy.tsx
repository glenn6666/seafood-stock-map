import {useMemo,useState} from "react";
import {inventoryFetch} from "../lib/pages-api";
import {errorText} from "../lib/api-config";
import {GroupbuySheet,GroupbuyProductInput} from "./groupbuy-sheet";
import GroupbuyArrival from "./groupbuy-arrival";
import "./groupbuy.css";
/** 團購資料由 Worker 驗證登入後查詢、新增及更新，並同步 Google 試算表。 */
export type GbRow={tab:"arrived"|"notArrived";row:number;fp:string;checked:boolean;canTick:boolean;note:string;name:string;item:string;qty:string;price:string;subtotal:string;photo:string;pickedAt:string};
const TAB_LABEL={arrived:"已到貨",notArrived:"未到貨（預購中）"} as const;
export const rowKey=(r:Pick<GbRow,"tab"|"row"|"fp">)=>`${r.tab}:${r.row}:${r.fp}`;
const money=(s:string)=>parseInt(s.replace(/[^\d-]/g,""),10)||0;
const numeric=(s:string)=>s.trim()?Number(s.replace(/[$,\s]/g,"")):NaN;
type PickupLine={row:GbRow;qty:number;amount:number};
export function groupByCustomer(rows:GbRow[]){
 const m=new Map<string,GbRow[]>();
 for(const r of rows){const k=r.name||"（未填姓名）";(m.get(k)??m.set(k,[]).get(k)!).push(r)}
 return [...m.entries()].sort((a,b)=>a[0].localeCompare(b[0],"zh-Hant")).map(([name,items])=>({name,items:items.sort((a,b)=>a.tab===b.tab?a.row-b.row:a.tab==="arrived"?-1:1)}));
}
async function parse(r:Response){let d:any=null;try{d=await r.json()}catch{}return d}

export default function Groupbuy(){
 const [sheetRevision,setSheetRevision]=useState(0);
 const [take,setTake]=useState<Record<string,string>>({}),[checkoutBusy,setCheckoutBusy]=useState(false);
 const [quote,setQuote]=useState<{id:string;lines:PickupLine[];total:number}|null>(null);
 const [cancelPickupKey,setCancelPickupKey]=useState<string|null>(null);
 const [adding,setAdding]=useState(false),[saving,setSaving]=useState(false),[createError,setCreateError]=useState("");
 const emptyDraft=()=>({name:"",item:"",qty:"1",price:"",note:"",tab:"arrived" as GbRow["tab"],requestId:crypto.randomUUID()});
 const [newOrder,setNewOrder]=useState(emptyDraft);
 const [customerNames,setCustomerNames]=useState<string[]>([]),[selectedName,setSelectedName]=useState<string|null>(null),[listQ,setListQ]=useState(""),[listTruncated,setListTruncated]=useState(false);
 const [q,setQ]=useState(""),[rows,setRows]=useState<GbRow[]|null>(null),[loading,setLoading]=useState(false),[msg,setMsg]=useState(""),[err,setErr]=useState(""),
  [truncated,setTruncated]=useState(false),[showPicked,setShowPicked]=useState(false),[busy,setBusy]=useState<Record<string,boolean>>({}),[drafts,setDrafts]=useState<Record<string,string>>({}),[lastQ,setLastQ]=useState("");
 async function search(keyword=q,customer?:string){
  const k=keyword.trim();if(!k){setErr("請輸入客戶名稱");return}
  setLoading(true);setErr("");setMsg("");setRows(null);setSelectedName(customer??null);setCancelPickupKey(null);setTake({});setQuote(null);
  if(!customer){setCustomerNames([]);setListQ(k)}
  try{const r=await inventoryFetch("/api/groupbuy/search?q="+encodeURIComponent(k));
   if(!r.ok)throw new Error(await errorText(r,"查詢失敗，請稍後再試"));
   const d=await r.json();const found:GbRow[]=customer?d.rows.filter((r:GbRow)=>r.name===customer):d.rows;
   setRows(found);setTruncated(!!d.truncated);setDrafts({});setLastQ(k);
   if(!customer){const names=groupByCustomer(found).map(g=>g.name);setCustomerNames(names);setListTruncated(!!d.truncated);setSelectedName(names.length===1?names[0]:null)}}
  catch(e){setErr(e instanceof Error?e.message:"查詢失敗")}finally{setLoading(false)}
 }
 const groups=useMemo(()=>groupByCustomer((rows??[]).filter(r=>r.name===selectedName&&(showPicked||!r.checked))),[rows,showPicked,selectedName]);
 function selectCustomer(name:string){
  if(listTruncated){void search(name.replace(/^@/,""),name);return}
  setSelectedName(name);setLastQ(name.replace(/^@/,""));setCancelPickupKey(null);setDrafts({});setErr("");setMsg("");setTake({});setQuote(null);
 }
 const pickupLines:PickupLine[]=(rows??[]).filter(r=>r.name===selectedName&&r.tab==="arrived"&&!r.checked&&take[rowKey(r)]!==undefined).map(row=>{
  const qty=Number(take[rowKey(row)]),all=numeric(row.qty),price=numeric(row.price),subtotal=numeric(row.subtotal);
  return {row,qty,amount:qty===all?subtotal:qty*price};
 });
 const pickupInvalid=pickupLines.length>30||pickupLines.some(({row,qty,amount})=>!Number.isInteger(qty)||qty<1||qty>numeric(row.qty)||!Number.isSafeInteger(amount)||(qty<numeric(row.qty)&&(numeric(row.price)<0||numeric(row.subtotal)!==numeric(row.qty)*numeric(row.price))));
 function choosePickup(r:GbRow){setTake(v=>{const n={...v},k=rowKey(r);if(n[k]!==undefined)delete n[k];else n[k]=String(numeric(r.qty));return n});setQuote(null);setMsg("")}
 async function checkout(){
  if(!quote||checkoutBusy)return;setCheckoutBusy(true);setErr("");setMsg("");
  try{
   const res=await inventoryFetch("/api/groupbuy/checkout",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({requestId:quote.id,total:quote.total,items:quote.lines.map(({row,qty})=>({row:row.row,fp:row.fp,qty,note:row.note,subtotal:row.subtotal}))})});
   if(!res.ok)throw new Error(await errorText(res,"結算尚未確認完成，請先核對試算表再操作"));
   const {receipt}=await res.json();setTake({});setQuote(null);setSheetRevision(v=>v+1);
   await search(lastQ,selectedName??undefined);
   setMsg(`已確認本次取貨 ${receipt.count} 項，金額 NT$${Number(receipt.total).toLocaleString()}，部分取貨已拆成已取與剩餘待取兩筆。取貨時間：${receipt.pickedAt}`);
  }catch(e){setErr((e instanceof Error?e.message:"連線中斷")+"。請保留本次確認畫面；按相同確認可查驗同次結果，勿另開重複結算。");}
  finally{setCheckoutBusy(false)}
 }
 const hiddenPicked=(rows??[]).filter(r=>r.name===selectedName&&r.checked).length;
 function editNewOrder(change:Partial<typeof newOrder>){setNewOrder(d=>({...d,...change,requestId:crypto.randomUUID()}));setCreateError("")}
 async function create(){
  if(saving)return;
  setSaving(true);setCreateError("");setErr("");setMsg("");
  try{
   const res=await inventoryFetch("/api/groupbuy/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...newOrder,qty:Number(newOrder.qty),price:Number(newOrder.price)})});
   if(!res.ok)throw new Error(await errorText(res,"新增未確認完成，請先查詢客戶確認"));
   const {row}: {row:GbRow}=await res.json();
   const keyword=row.name.replace(/^@/,"");setQ(keyword);setLastQ(keyword);setRows([row]);setTruncated(false);setDrafts({});
   setCustomerNames([row.name]);setSelectedName(row.name);setListQ(keyword);setListTruncated(false);
   setMsg(`已新增並同步：${row.name}／${row.item}，小計 NT$${(Number(newOrder.qty)*Number(newOrder.price)).toLocaleString()}。可按「重新整理」查詢這位客戶的所有品項。`);
   setAdding(false);setNewOrder(emptyDraft());setSheetRevision(v=>v+1);
  }catch(e){setCreateError((e instanceof Error?e.message:"連線中斷，請先查詢客戶確認是否新增成功")+"；重試同一份表單不會重複新增。")}
  finally{setSaving(false)}
 }
 async function update(r:GbRow,set:{checked?:boolean;note?:string}){
  const k=rowKey(r);setBusy(b=>({...b,[k]:true}));setErr("");setMsg("");
  try{
   const res=await inventoryFetch("/api/groupbuy/update",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({tab:r.tab,row:r.row,fp:r.fp,set,expect:{checked:r.checked,note:r.note}})});
   const d=await parse(res);
   if(res.ok){const n:GbRow=d.row;setRows(rs=>(rs??[]).map(x=>rowKey(x)===k?n:x));setDrafts(x=>{const c={...x};delete c[k];return c});if(set.checked===false)setCancelPickupKey(null);setSheetRevision(v=>v+1);setMsg(set.checked!==undefined?(set.checked?`已勾選取貨：${r.item}`:`已改回未取貨，並清除取貨時間：${r.item}`):`已更新備註：${r.item}`)}
   else{
    setErr(d?.error||"儲存失敗，請稍後再試");
    if(res.status===409&&d?.code==="CONFLICT"&&d.row){setRows(rs=>(rs??[]).map(x=>rowKey(x)===k?d.row:x));setDrafts(x=>{const c={...x};delete c[k];return c})} // 換成試算表目前的內容，捨棄未儲存的草稿
    else if(res.status===409&&lastQ)await search(lastQ,selectedName??undefined); // 列已移動：重新查詢這位客戶
   }
  }catch{setErr("連線失敗，請稍後再試（這次沒有寫入）")}finally{setBusy(b=>{const c={...b};delete c[k];return c})}
 }
 function toggle(r:GbRow){
  if(r.checked){setCancelPickupKey(rowKey(r));return;}
  update(r,{checked:!r.checked});
 }
 return <main className="admin-page groupbuy">
  <div className="gb-workspace"><GroupbuySheet revision={sheetRevision}/><div className="gb-controls">
  <h1>團購查詢</h1>
  <p className="admin-hint"><a href={import.meta.env.BASE_URL+"groupbuy-privacy.html"} target="_blank" rel="noopener noreferrer">團購同步資料使用與隱私說明</a></p>
  <p className="admin-hint">查客戶的團購品項，幫客人勾選「已取貨」或修改備註。所有變更會直接同步到團購 Google 試算表（「團購登記表」＝已到貨、「結單未到貨」＝未到貨）。備註含「釋出」或「多」的未取貨品項，會出現在顧客查詢頁的現貨專區，請小心修改。</p>
  <button type="button" className="gb-add-button" disabled={saving} aria-expanded={adding&&newOrder.tab==="arrived"} onClick={()=>{if(adding&&newOrder.tab==="arrived")setAdding(false);else{setAdding(true);setNewOrder(d=>({...d,tab:"arrived",note:d.note==="未到貨"?"":d.note,requestId:crypto.randomUUID()}));}setCreateError("")}}>＋ 新增團購</button>
  <button type="button" className="gb-add-button" disabled={saving} onClick={()=>{setNewOrder(d=>({...d,tab:"notArrived",note:d.note||"未到貨",requestId:crypto.randomUUID()}));setAdding(true);setCreateError("")}}>＋ 新增未到貨團購</button>
  {adding&&<form className="admin-card gb-create" onSubmit={e=>{e.preventDefault();create()}}>
   <h2>{newOrder.tab==="notArrived"?"新增未到貨團購":"新增團購"}</h2>
   <fieldset disabled={saving}>
    <label>客戶名稱<span className="gb-name-input"><span aria-hidden="true">@</span><input aria-label="新增客戶名稱" required maxLength={60} placeholder="群組暱稱" value={newOrder.name} onChange={e=>editNewOrder({name:e.target.value.replace(/^[@＠\s]+/,"")})}/></span><small>名稱前自動加 @，已輸入的 @ 不會重複。</small></label>
    <GroupbuyProductInput value={newOrder.item} disabled={saving} onChange={item=>editNewOrder({item})}/>
    <label>數量<input required type="number" inputMode="numeric" min={1} max={9999} step={1} value={newOrder.qty} onChange={e=>editNewOrder({qty:e.target.value})}/></label>
    <label>單價（元）<input required type="number" inputMode="numeric" min={0} max={1000000} step={1} placeholder="每份價格" value={newOrder.price} onChange={e=>editNewOrder({price:e.target.value})}/></label>
    <label>到貨狀態<select value={newOrder.tab} onChange={e=>editNewOrder({tab:e.target.value as GbRow["tab"]})}><option value="arrived">已到貨</option><option value="notArrived">未到貨（預購中）</option></select></label>
    <label>備註（選填）<input maxLength={200} placeholder={newOrder.tab==="notArrived"?"未到貨":"例如：訂金已付"} value={newOrder.note} onChange={e=>editNewOrder({note:e.target.value})}/></label>
   </fieldset>
   <p className="gb-create-total">小計 <strong>NT$ {(Number(newOrder.qty||0)*Number(newOrder.price||0)).toLocaleString()}</strong></p>
   {createError&&<p className="admin-error" role="alert">{createError}</p>}
   <div className="gb-create-actions"><button disabled={saving}>{saving?"正在同步…":"新增並同步試算表"}</button><button type="button" disabled={saving} onClick={()=>setAdding(false)}>取消</button></div>
  </form>}
  <GroupbuyArrival onMoved={()=>{setSheetRevision(v=>v+1);setRows(null);setCustomerNames([]);setSelectedName(null);setTake({});setQuote(null);setCancelPickupKey(null);setDrafts({});setMsg("到貨名單已同步，可重新查詢客人。");}}/>
  <form className="admin-filter" onSubmit={e=>{e.preventDefault();if(!checkoutBusy&&!quote)search()}}>
   <input aria-label="客戶名稱" placeholder="輸入客戶名稱（可只輸入一部分）" value={q} onChange={e=>setQ(e.target.value)} autoCapitalize="none"/>
   <button disabled={loading||checkoutBusy||!!quote}>{loading?"查詢中…":"查詢"}</button>
   {(rows||customerNames.length>0)&&<button type="button" disabled={loading||checkoutBusy||!!quote} onClick={()=>search(lastQ,selectedName??undefined)}>重新整理</button>}
   <label className="gb-toggle"><input type="checkbox" checked={showPicked} onChange={e=>setShowPicked(e.target.checked)}/>顯示已取貨{hiddenPicked&&!showPicked?`（${hiddenPicked}）`:""}</label>
   {hiddenPicked>0&&!showPicked&&<small className="gb-pickup-help">誤勾取貨？勾選「顯示已取貨」，再按該品項的「改回未取貨」。</small>}
  </form>
  {err&&<p role="alert" className="admin-error">{err}</p>}
  {msg&&<p className="admin-msg" role="status">{msg}</p>}
  {selectedName&&<section className="gb-checkout" aria-label="本次取貨結算">
   <h2>本次取貨結算</h2><p>勾選今天要拿的品項，數量可調整；確認金額後才會記錄取貨。</p>
   {pickupLines.length>0?<><strong>{pickupLines.length} 項・本次金額 NT$ {pickupLines.reduce((s,l)=>s+(Number.isFinite(l.amount)?l.amount:0),0).toLocaleString()}</strong>
    {pickupInvalid&&<p className="admin-error">請確認數量及小計，每次最多 30 項。含特殊金額的品項須整筆取貨。</p>}
    {!quote&&<button disabled={pickupInvalid||checkoutBusy||Object.values(busy).some(Boolean)} onClick={()=>setQuote({id:crypto.randomUUID(),lines:pickupLines,total:pickupLines.reduce((s,l)=>s+l.amount,0)})}>核對本次取貨明細</button>}
   </>:<p>尚未選擇本次取貨品項。</p>}
   {quote&&<div className="gb-checkout-confirm" role="group" aria-label="確認本次取貨">
    <h3>{selectedName} 本次取貨</h3><ul>{quote.lines.map(l=><li key={rowKey(l.row)}><span>{l.row.item} × {l.qty}{l.qty<numeric(l.row.qty)?`（剩餘 ${numeric(l.row.qty)-l.qty}）`:""}</span><strong>NT$ {l.amount.toLocaleString()}</strong></li>)}</ul>
    <p className="gb-checkout-total">本次確認金額 <strong>NT$ {quote.total.toLocaleString()}</strong></p>
    <p>確認後同步試算表；部分取貨會拆成「本次已取貨」與「剩餘待取」兩筆。</p>
    <button disabled={checkoutBusy} onClick={checkout}>{checkoutBusy?"正在同步取貨…":"確認金額並記錄取貨"}</button><button disabled={checkoutBusy} onClick={()=>setQuote(null)}>返回調整</button>
   </div>}
  </section>}
  {truncated&&<p className="admin-msg warn">符合的資料太多，只顯示前一部分，請輸入更完整的名稱。</p>}
  {customerNames.length>1&&!selectedName&&<section className="admin-card gb-customer-picker" aria-label="符合的客戶姓名">
   <h2>找到 {customerNames.length} 位客人</h2><p className="admin-hint">請先點選姓名，再查看這位客人的團購細項。</p>
   <ul>{customerNames.map(name=><li key={name}><button type="button" disabled={loading} onClick={()=>selectCustomer(name)}><strong>{name}</strong><span>查看團購 →</span></button></li>)}</ul>
  </section>}
  {selectedName&&customerNames.length>1&&<div className="gb-selected-customer"><button type="button" disabled={loading||checkoutBusy||!!quote||Object.values(busy).some(Boolean)} onClick={()=>{setTake({});setSelectedName(null);setLastQ(listQ);setTruncated(listTruncated);setErr("");setMsg("")}}>← 返回姓名清單</button><span>{selectedName}</span></div>}
  {rows&&!groups.length&&selectedName&&<p>{rows.length?"這位客戶沒有待取貨品項。可勾選上方「顯示已取貨」查看已取貨的紀錄。":"這位客戶目前沒有符合的團購品項。"}</p>}
  {rows&&!customerNames.length&&!selectedName&&<p>查無符合的客戶。</p>}
  <div className="admin-list">{groups.map(g=>{
   const due=g.items.filter(r=>r.tab==="arrived"&&!r.checked).reduce((s,r)=>s+money(r.subtotal||r.price),0);
   return <section key={g.name} className="admin-card gb-customer">
    <div className="row"><strong>{g.name}</strong><span className="tag">{g.items.length} 項</span>{due>0&&<span className="tag">已到貨待取 NT${due.toLocaleString()}</span>}</div>
    {(["arrived","notArrived"] as const).map(tab=>{const items=g.items.filter(r=>r.tab===tab);if(tab==="notArrived"&&!items.length)return null;return <section key={tab} className={"gb-arrival-group "+tab} aria-label={TAB_LABEL[tab]}>
     <h3>{tab==="arrived"?"✓ 已到貨・可取貨":"未到貨・預購中"}<span>{items.length} 項</span></h3>
     {!items.length&&tab==="arrived"&&<p className="gb-empty-arrived">目前沒有已到貨品項。</p>}
     {items.map(r=>{const k=rowKey(r),b=!!busy[k]||checkoutBusy||!!quote,draft=drafts[k]??r.note,dirty=draft.trim()!==r.note;
     return <div key={k} className={"gb-item"+(r.checked?" picked":"")}>
      <label className="gb-check" title={r.checked?"已取貨":r.canTick?"選擇本次取貨":"預購中，到貨後才能取貨"}>
       <input type="checkbox" checked={r.checked||take[k]!==undefined} disabled={b||!r.canTick} onChange={()=>r.checked?toggle(r):choosePickup(r)} aria-label={`${r.item} ${r.checked?"已取貨":"本次取貨"}`}/>
      </label>
      {r.photo&&<img className="gb-photo" src={r.photo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.display="none"}}/>}
      <div className="gb-body">
       <div className="gb-title"><strong>{r.item}</strong><span className={"tag"+(r.tab==="notArrived"?" warn":"")}>{TAB_LABEL[r.tab]}</span>{r.checked&&<span className="tag">已取貨{r.pickedAt?` ${r.pickedAt}`:""}</span>}</div>
       <div className="gb-meta"><span>數量 <strong>{r.qty||"-"}</strong></span><span>單價 <strong>{r.price||"-"}</strong></span><span className="gb-subtotal">小計 <strong>{r.subtotal||"-"}</strong></span></div>
       {!r.checked&&take[k]!==undefined&&<label className="gb-take-qty">今天取貨數量<input aria-label={`${r.item} 今天取貨數量`} type="number" min={1} max={numeric(r.qty)} step={1} value={take[k]} disabled={b} onChange={e=>{setTake(v=>({...v,[k]:e.target.value}));setQuote(null)}}/>／待取 {r.qty}</label>}
       {r.checked&&<div className="gb-pickup-adjust">
        {cancelPickupKey===k?<div className="gb-pickup-confirm" role="group" aria-label={`確認調整 ${r.item} 取貨狀態`}>
         <p>將「{r.name}」的「{r.item}」改回未取貨？原取貨時間會清除，紀錄會保留在團購查詢紀錄中。</p>
         <div><button type="button" disabled={b} onClick={()=>update(r,{checked:false})}>{b?"正在調整…":"確認改回未取貨"}</button><button type="button" disabled={b} onClick={()=>setCancelPickupKey(null)}>保留已取貨</button></div>
        </div>:<button type="button" disabled={b||!r.canTick} onClick={()=>setCancelPickupKey(k)}>改回未取貨</button>}
       </div>}
       <div className="gb-note">
        <input aria-label="備註" placeholder="備註" maxLength={200} value={draft} disabled={b} onChange={e=>setDrafts(d=>({...d,[k]:e.target.value}))} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&dirty){e.preventDefault();update(r,{note:draft})}}}/>
        <button disabled={b||!dirty} onClick={()=>update(r,{note:draft})}>{b?"儲存中…":"儲存備註"}</button>
       </div>
      </div>
     </div>})}
    </section>})}
   </section>})}</div>
 </div></div></main>;
}
