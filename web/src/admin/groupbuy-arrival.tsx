import {useState} from 'react';
import {inventoryFetch} from '../lib/pages-api';
import {errorText} from '../lib/api-config';
import {GroupbuyProductInput} from './groupbuy-sheet';

type Preview={item:string;revision:string;count:number;qty:number;total:number;names:string[];rows:{row:number;name:string;qty:number;price:number;subtotal:number;note:string}[]};
export default function GroupbuyArrival({onMoved}:{onMoved:()=>void}){
 const [open,setOpen]=useState(false),[item,setItem]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<Preview|null>(null),[requestId,setRequestId]=useState(''),[done,setDone]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 async function inspect(){
  if(!item.trim())return;setBusy(true);setError('');setMessage('');setPreview(null);setDone(false);
  try{const res=await inventoryFetch('/api/groupbuy/arrival-preview?item='+encodeURIComponent(item.trim()));if(!res.ok)throw Error(await errorText(res,'無法讀取未到貨名單'));setPreview(await res.json());setRequestId(crypto.randomUUID());}
  catch(e){setError(e instanceof Error?e.message:'無法讀取未到貨名單')}finally{setBusy(false)}
 }
 async function move(){
  if(!preview||busy||done)return;setBusy(true);setError('');setMessage('');
  try{const res=await inventoryFetch('/api/groupbuy/arrival',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item:preview.item,revision:preview.revision,requestId})});if(!res.ok)throw Error(await errorText(res,'尚未確認搬移完成，請先核對試算表'));
   const {receipt}=await res.json();setDone(true);setMessage(`已將「${receipt.item}」${receipt.count} 筆、共 ${receipt.qty} 份轉為已到貨待取。`);onMoved();
  }catch(e){setError((e instanceof Error?e.message:'連線中斷')+'；請先核對試算表。重按同次確認會查驗原結果，不會重複搬移。')}finally{setBusy(false)}
 }
 async function copyNames(){if(!preview)return;const names=[...new Set(preview.names.map(n=>'@'+n.replace(/^[@＠\s]+/,'').trim()))];try{await navigator.clipboard.writeText(names.join('\n'));setMessage(`已複製 ${names.length} 位客人的暱稱，可貼到 LINE。`)}catch{setError('無法自動複製，請選取下方暱稱文字複製。')}}
 return <section className="gb-arrival-tool">
  <button type="button" disabled={busy} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>商品到貨・批次搬移</button>
  {open&&<div className="admin-card">
   <h2>將所選商品轉為已到貨</h2><p className="admin-hint">選擇完整商品名稱，只搬移這個商品所有客人的訂單。同列其他商品仍保留未到貨。請先核對名單，再確認搬移。</p>
   {!preview?<form onSubmit={e=>{e.preventDefault();inspect()}}><GroupbuyProductInput pendingOnly value={item} disabled={busy} onChange={setItem}/><button disabled={busy||!item.trim()}>{busy?'正在讀取名單…':'預覽未到貨名單'}</button></form>:<>
    <h3>{preview.item}</h3><p className="gb-arrival-summary"><strong>{preview.count} 筆・{preview.qty} 份</strong><strong>合計 NT$ {preview.total.toLocaleString()}</strong></p>
    {preview.count>0?<><div className="gb-arrival-preview"><table><thead><tr><th>客人暱稱</th><th>數量</th><th>單價</th><th>小計</th></tr></thead><tbody>{preview.rows.map((r,i)=><tr key={r.row+':'+i}><td>{r.name}</td><td>{r.qty}</td><td>${r.price.toLocaleString()}</td><td>${r.subtotal.toLocaleString()}</td></tr>)}</tbody></table></div>
     <div className="actions">{!done&&<button type="button" className="primary" disabled={busy} onClick={move}>{busy?'正在同步搬移…':'確認全部轉為已到貨'}</button>}<button type="button" disabled={busy} onClick={copyNames}>一鍵複製全部暱稱（{preview.names.length} 位）</button></div>
     <details><summary>查看可複製的客人暱稱</summary><pre className="gb-arrival-names">{preview.names.map(n=>'@'+n.replace(/^[@＠\s]+/,'').trim()).join('\n')}</pre></details>
    </>:<p>這個商品目前沒有未到貨訂單，請確認完整名稱或口味。</p>}
    <button type="button" disabled={busy} onClick={()=>{setPreview(null);setDone(false);setError('');setMessage('')}}>{done?'選擇下一個商品':'返回選擇商品'}</button>
   </>}
   {error&&<p className="admin-error" role="alert">{error}</p>}{message&&<p className="admin-msg" role="status">{message}</p>}
  </div>}
 </section>;
}
