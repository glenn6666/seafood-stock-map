import {useEffect,useId,useState} from "react";
import {inventoryFetch} from "../lib/pages-api";
import {errorText} from "../lib/api-config";

type SheetData={tab:string;page:number;total:number;rowNumbers:number[];headers:string[];rows:string[][]};
// 小計固定取 M（索引 12），排在 F 單價後；原 G 欄只作原始資料保留。
const SHEET_COLUMNS=[0,1,2,3,4,5,12,6,7,8,9,10,11,13,14,15];
export function GroupbuySheet({revision}:{revision:number}){
 const [tab,setTab]=useState("arrived"),[page,setPage]=useState(0),[reload,setReload]=useState(0);
 const [data,setData]=useState<SheetData|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError("");
  (async()=>{try{
   const res=await inventoryFetch(`/api/groupbuy/sheet?tab=${tab}&page=${page}`,{signal:controller.signal});
   if(!res.ok)throw new Error(await errorText(res,"試算表讀取失敗"));
   const next:SheetData=await res.json();if(!controller.signal.aborted)setData(next);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"試算表讀取失敗")}
  finally{if(!controller.signal.aborted)setLoading(false)}})();
  return ()=>controller.abort();
 },[tab,page,reload,revision]);
 const current=data?.tab===tab?data:null;
 const columns=tab==="arrived"?SHEET_COLUMNS.filter(c=>c!==6&&c!==7):SHEET_COLUMNS;
 return <aside className="gb-sheet admin-card" aria-label="團購試算表唯讀檢視">
  <div className="gb-sheet-heading"><h2>團購試算表</h2><span className="tag">唯讀</span><button type="button" disabled={loading} onClick={()=>setReload(v=>v+1)}>重新整理試算表</button></div>
  <p className="admin-hint">可捲動查看，手機以逐筆卡片顯示，不能在這裡編輯。新增、取貨及備註請使用查詢區功能。</p>
  <div className="gb-sheet-tabs" aria-label="試算表分頁">{[["arrived","已到貨待取"],["notArrived","未到貨"],["picked","已取貨"]].map(([key,label])=><button type="button" key={key} aria-pressed={tab===key} className={tab===key?"active":""} onClick={()=>{setTab(key);setPage(0);setData(null)}}>{label}</button>)}</div>
  {error&&<p role="alert" className="admin-error">{error}</p>}
  {loading&&<p role="status">正在讀取試算表…</p>}
  <div className="gb-sheet-scroll" role="region" aria-label="可捲動的唯讀試算表" tabIndex={0} aria-busy={loading}>
   {current&&!error&&<table><thead><tr><th scope="col">列</th>{columns.map(c=><th scope="col" key={c} data-sheet-column={String.fromCharCode(65+c)}><small>{String.fromCharCode(65+c)}</small>{c===12?"小計":c===6&&current.headers[c]?.includes("小計")?"原 G 欄":current.headers[c]||"　"}</th>)}</tr></thead>
    <tbody>{current.rows.map((cells,r)=><tr key={r}><th scope="row">{current.rowNumbers?.[r]??current.page*100+r+2}</th>{columns.map(c=><td key={c} data-sheet-column={String.fromCharCode(65+c)} className={[5,8,11,12].includes(c)?"gb-sheet-money":""}>{c===0&&/^(TRUE|FALSE)$/i.test(cells[c]??"")?<span aria-label={cells[c].toUpperCase()==="TRUE"?"已取貨":"未取貨"}>{cells[c].toUpperCase()==="TRUE"?"☑":"☐"}</span>:cells[c]||""}</td>)}</tr>)}</tbody></table>}
   {current&&!error&&<div className="gb-sheet-mobile" aria-label="團購逐筆資料">{current.rows.map((cells,r)=>{
    const row=current.rowNumbers?.[r]??current.page*100+r+2;
    const extra=columns.filter(c=>![0,1,2,3,4,5,12,15].includes(c)&&cells[c]);
    return <article className="gb-sheet-mobile-card" key={row} aria-label={`第 ${row} 列 ${cells[2]||"未填姓名"}`}>
     <div className="gb-sheet-mobile-heading"><span className="tag">第 {row} 列</span><span>{tab==="picked"?"已取貨":tab==="notArrived"?"未到貨":"已到貨待取"}</span></div>
     <dl>
      <div className="gb-sheet-mobile-name"><dt>客戶名稱</dt><dd>{cells[2]||"未填姓名"}</dd></div>
      <div className="gb-sheet-mobile-item"><dt>品項</dt><dd>{cells[3]||"未填品項"}</dd></div>
      <div className="gb-sheet-mobile-amounts"><div><dt>數量</dt><dd>{cells[4]||"—"}</dd></div><div><dt>單價</dt><dd>{cells[5]||"—"}</dd></div><div className="gb-sheet-mobile-total"><dt>小計（M 欄）</dt><dd>{cells[12]||"—"}</dd></div></div>
      {cells[1]&&<div className="gb-sheet-mobile-note"><dt>備註</dt><dd>{cells[1]}</dd></div>}
      {cells[15]&&<div><dt>取貨時間</dt><dd>{cells[15]}</dd></div>}
     </dl>
     {!!extra.length&&<details><summary>其他欄位</summary><dl>{extra.map(c=><div key={c}><dt>{String.fromCharCode(65+c)} · {current.headers[c]||"資料"}</dt><dd>{cells[c]}</dd></div>)}</dl></details>}
    </article>;
   })}</div>}
   {current&&!loading&&!current.rows.length&&<p>這個分頁目前沒有資料。</p>}
  </div>
  <div className="gb-sheet-pages"><button type="button" disabled={loading||!current||current.page===0} onClick={()=>setPage(Math.max(0,(current?.page??0)-1))}>上一頁</button><span>{current?`第 ${current.page+1} / ${Math.max(1,Math.ceil(current.total/100))} 頁 · 共 ${current.total} 列`:"每頁 100 列"}</span><button type="button" disabled={loading||!current||(current.page+1)*100>=current.total} onClick={()=>setPage((current?.page??0)+1)}>下一頁</button></div>
 </aside>;
}

export function GroupbuyProductInput({value,onChange,disabled,pendingOnly=false}:{value:string;onChange:(v:string)=>void;disabled:boolean;pendingOnly?:boolean}){
 const id=useId(),[open,setOpen]=useState(false),[products,setProducts]=useState<string[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState(""),[more,setMore]=useState(false);
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();setLoading(true);setProducts([]);setError("");
  const timer=setTimeout(async()=>{try{
   const res=await inventoryFetch("/api/groupbuy/products?q="+encodeURIComponent(value.trim())+(pendingOnly?"&tab=notArrived":""),{signal:controller.signal});
   if(!res.ok)throw new Error(await errorText(res,"商品名稱讀取失敗"));
   const d=await res.json();if(!controller.signal.aborted){setProducts(d.products);setMore(!!d.truncated)}
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"商品名稱讀取失敗")}
  finally{if(!controller.signal.aborted)setLoading(false)}},250);
  return ()=>{clearTimeout(timer);controller.abort()};
 },[open,value,pendingOnly]);
 return <div className="gb-product-field" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setOpen(false)}}>
  <label htmlFor={id}>品項</label><input id={id} required maxLength={200} placeholder="輸入關鍵字搜尋商品名稱" value={value} disabled={disabled} autoComplete="off" aria-expanded={open} aria-controls={id+"-results"} aria-describedby={id+"-hint"} onFocus={()=>setOpen(true)} onKeyDown={e=>{if(e.key==="Escape")setOpen(false)}} onChange={e=>{onChange(e.target.value);setOpen(true)}}/>
  <small id={id+"-hint"}>{pendingOnly?"僅搜尋未到貨訂單的商品，請點選完整名稱。":"點選商品名稱填入，也可以自行輸入新品項。"}</small>
  {open&&<div id={id+"-results"} className="gb-product-results" aria-label="商品搜尋結果">
   {loading?<p role="status">搜尋商品中…</p>:error?<p role="alert">{error}，仍可自行輸入名稱。</p>:<>{products.map(name=><button type="button" key={name} onClick={()=>{onChange(name);setOpen(false)}}>{name}</button>)}{!products.length&&<p>{pendingOnly?"沒有符合的未到貨商品，請確認關鍵字。":"沒有符合的商品，可直接使用輸入的名稱。"}</p>}{more&&<p>符合商品超過 50 項，請輸入更完整的關鍵字。</p>}</>}
  </div>}
 </div>;
}
