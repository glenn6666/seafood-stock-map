import {useEffect,useRef,useState} from 'react';
import {groupOf} from '../customer/shop-groups';
import {productImageSrc} from '../lib/product-photos';
import {dedupeProductsByDisplayName} from '../lib/product-display';
import {frozenProductDetails as details} from '../lib/frozen-product-details';
import {errorText,newKey} from '../lib/api-config';
import {buildLineOrderShare,closeLineWindow,fillLineWindow,isMobileLineClient,LINE_OA_PAGE,type LineOrderShare} from '../dine/line-order';
import './frozen-shop.css';

type Item={id:string;name:string;spec:string;unit:string;category:string;price:string;available:number;displayUnit:{id:string;type:string;kind?:string}|null;imageUrl?:string};
const price=(item:Item)=>parseInt(item.price.replace(/[^\d]/g,''))||0;
const money=(n:number)=>'NT$ '+n.toLocaleString('zh-TW');
type Receipt={orderNo:string;lookupToken:string;total:number;share?:LineOrderShare};
export default function FrozenShop({origin}:{origin:string}){
 const [items,setItems]=useState<Item[]>([]),[status,setStatus]=useState('loading'),[query,setQuery]=useState(''),[category,setCategory]=useState('全部');
 const [cart,setCart]=useState<Record<string,number>>({}),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null);
 const [form,setForm]=useState({customerName:'',phone:'',note:''});
 const dialog=useRef<HTMLDialogElement>(null),request=useRef<{customerName:string;phone:string;note:string;idempotencyKey:string;items:{id:string;qty:number}[]}|null>(null);
 async function load(){setStatus('loading');try{const r=await fetch(origin+'/api/public/menu',{cache:'no-store',credentials:'omit'});if(!r.ok)throw Error();const d=await r.json();const next:Item[]=dedupeProductsByDisplayName(d.items.filter((i:Item)=>groupOf(i)==='chilled'));setItems(next);setCart(c=>Object.fromEntries(next.map(i=>[i.id,Math.min(c[i.id]||0,i.available)])));setStatus('ready')}catch{setStatus('error')}}
 useEffect(()=>{load()},[origin]);
 useEffect(()=>{if(!open)return;const el=dialog.current!;el.showModal();const old=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{el.close();document.body.style.overflow=old}},[open]);
 const lines=items.filter(i=>cart[i.id]>0),count=lines.reduce((n,i)=>n+cart[i.id],0),total=lines.reduce((n,i)=>n+price(i)*cart[i.id],0),locked=busy||uncertain;
 const categories=['全部',...new Set(items.map(i=>i.category))],shown=items.filter(i=>(category==='全部'||i.category===category)&&(!query||[i.name,details(i).spec,details(i).description,i.category].join(' ').includes(query.trim())));
 const setQty=(item:Item,qty:number)=>{if(locked)return;setReceipt(null);setMessage('');setCart(c=>({...c,[item.id]:Math.max(0,Math.min(item.available,qty))}))};
 const stepper=(item:Item)=><div className="frozen-stepper" aria-label={item.name+'數量'}><button type="button" aria-label={'減少'+item.name} disabled={locked||!cart[item.id]} onClick={()=>setQty(item,(cart[item.id]||0)-1)}>−</button><output aria-live="polite">{cart[item.id]||0}</output><button type="button" aria-label={'增加'+item.name} disabled={locked||(cart[item.id]||0)>=item.available||!price(item)} onClick={()=>setQty(item,(cart[item.id]||0)+1)}>＋</button></div>;
 async function submit(e:React.FormEvent){e.preventDefault();if(busy||!lines.length)return;setBusy(true);setMessage('');
  const lineWin=isMobileLineClient()?window.open('about:blank','_blank'):null;
  if(!request.current)request.current={...form,customerName:form.customerName.trim(),phone:form.phone.trim(),idempotencyKey:newKey(),items:lines.map(i=>({id:i.id,qty:cart[i.id]}))};
  try{const r=await fetch(origin+'/api/public/orders',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',body:JSON.stringify(request.current)});
   if(!r.ok){closeLineWindow(lineWin);const text=await errorText(r,'暫時無法送出，請重試。');if(r.status>=500){setUncertain(true);setMessage(text+' 請重試確認訂單，重試不會重複下單。');return}request.current=null;setUncertain(false);setMessage(text);await load();return}
   const value:Receipt=await r.json();
   const lookupUrl=new URL(import.meta.env.BASE_URL+'order.html#/o/'+value.lookupToken,location.origin).href;
   // 用已成立訂單的實際商品售價組訊息；查詢暫時失敗仍可憑訂單連結向店家確認。
   let orderItems=[];try{const detail=await fetch(origin+'/api/public/orders/'+value.lookupToken,{credentials:'omit',cache:'no-store'});if(detail.ok)orderItems=(await detail.json()).order.items}catch{}
   const share=buildLineOrderShare({kind:'frozen',orderNo:value.orderNo,customerName:request.current.customerName,phone:request.current.phone,note:request.current.note,total:value.total,items:orderItems},lookupUrl);
   setReceipt({...value,share});fillLineWindow(lineWin,share.url);setCart({});setForm({customerName:'',phone:'',note:''});request.current=null;setUncertain(false);await load();
  }catch{closeLineWindow(lineWin);setUncertain(true);setMessage('連線中斷，請按「重試確認訂單」。系統會使用同一筆資料確認，不會重複下單。')}finally{setBusy(false)}
 }
 async function copyLine(){if(!receipt?.share)return;try{await navigator.clipboard.writeText(receipt.share.text);setMessage('已複製訂單，請開啟官方 LINE 貼上並按傳送。')}catch{setMessage('無法自動複製，請選取下方訂單訊息後複製到官方 LINE。')}}
 return <div className="frozen-shop"><div className="frozen-summary"><span>今日有貨 {items.filter(i=>i.available>0).length} 項</span><span>免登入下單</span><span>{items.filter(i=>!i.available).length} 項已售完</span><button type="button" onClick={()=>{setOpen(true);setMessage('')}}>🛒 購物車（{count}）</button></div>
  <div className="portal-stock-tools"><label>搜尋商品<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜尋品名、規格…"/></label><button disabled={status==='loading'||locked} onClick={load}>重新整理</button></div>
  <div className="portal-filters" aria-label="商品分類">{categories.map(c=><button key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</button>)}</div>
  {status==='loading'?<p role="status">正在更新商品…</p>:status==='error'?<p role="alert">目前無法讀取商品，請重新整理後再試。</p>:<><p className="portal-count">{shown.length} 項商品</p><div className="portal-products">{shown.map(i=><article key={i.id} className={'has-photo'+(!i.available?' frozen-soldout':'')}>
   {productImageSrc(i.imageUrl,origin)?<a className="portal-product-photo" href={productImageSrc(i.imageUrl,origin)} target="_blank" rel="noopener noreferrer" aria-label={i.name+' 看大圖'}><img src={productImageSrc(i.imageUrl,origin)} alt={i.name} loading="lazy" decoding="async"/></a>:<div className="portal-product-photo empty">🧊 照片準備中</div>}
   <div className="portal-product-top"><span>{i.category}</span><small>{i.available?'● 今日有貨':'● 已售完'}</small></div><h2>{i.name}</h2><div className="portal-product-spec"><b>{details(i).spec||'規格請洽店家'}</b></div><p className="portal-product-description">{details(i).description}</p><p className="frozen-stock">現場庫存 {i.available} {i.unit}</p><strong className="portal-product-price">{price(i)?money(price(i)):'價格請洽店家'} <small>／{i.unit}</small></strong><div className="frozen-buy">{i.available&&price(i)?stepper(i):<span>{i.available?'請聯繫店家確認價格':'今日售完'}</span>}</div>
  </article>)}</div>{!shown.length&&<p>沒有符合條件的商品。</p>}</>}
  {!!count&&<button className="frozen-cart-bar" onClick={()=>setOpen(true)}><span>已選 {count} 件冷凍現貨<strong>{money(total)}</strong></span><b>🛒 查看購物車 →</b></button>}
  <dialog ref={dialog} className="frozen-drawer" aria-labelledby="frozen-cart-title" onCancel={e=>{e.preventDefault();if(!busy)setOpen(false)}} onClick={e=>{if(e.target===e.currentTarget&&!busy)setOpen(false)}}>
   <form onSubmit={submit}><header><h2 id="frozen-cart-title">冷凍現貨購物車</h2><button type="button" aria-label="關閉購物車" disabled={busy} onClick={()=>setOpen(false)}>×</button><p>填寫暱稱與電話即可送出，現場庫存售完為止</p></header>
   <div className="frozen-drawer-body">{receipt?<section className="frozen-success" role="status"><h3>請傳送訂單到官方 LINE</h3><p>訂單編號：{receipt.orderNo}</p><p>訂單金額：{money(receipt.total)}</p><p><strong>請在 LINE 聊天室按「傳送」，店家回覆確認現貨與取貨時間後，訂單才正式成立。</strong></p>{receipt.share&&<><pre className="frozen-line-preview">{receipt.share.text}</pre><div className="frozen-line-actions"><a className="frozen-line-send" href={receipt.share.url} target="_blank" rel="noopener noreferrer">用 LINE 傳送訂單給店家</a><button type="button" onClick={copyLine}>複製訂單訊息</button><a href={LINE_OA_PAGE} target="_blank" rel="noopener noreferrer">開啟官方 LINE</a></div></>}<a href={import.meta.env.BASE_URL+'order.html#/o/'+receipt.lookupToken}>查看訂單與取貨狀態 →</a></section>:<>
    {!count?<p>購物車還沒有商品，先挑選喜歡的冷凍現貨吧。</p>:<>{lines.map(i=><section className="frozen-cart-line" key={i.id}>{productImageSrc(i.imageUrl,origin)&&<img src={productImageSrc(i.imageUrl,origin)} alt=""/>}<div><b>{i.name}</b><small>{details(i).spec}</small><small>{money(price(i))} × {cart[i.id]}</small>{stepper(i)}</div><div><button type="button" aria-label={'移除'+i.name} disabled={locked} onClick={()=>setQty(i,0)}>刪除</button><strong>{money(price(i)*cart[i.id])}</strong></div></section>)}
    <div className="frozen-subtotal">商品小計（{count} 件）<strong>{money(total)}</strong></div>
    <fieldset disabled={locked}><label>客人暱稱 <em>*</em><input required maxLength={40} value={form.customerName} onChange={e=>setForm({...form,customerName:e.target.value})} placeholder="例如：陳先生" autoComplete="name"/></label><label>聯絡電話 <em>*</em><input required type="tel" inputMode="tel" autoComplete="tel" maxLength={20} pattern="[0-9+\-\s]{6,20}" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})} placeholder="0912345678"/></label><label>備註（選填）<textarea maxLength={300} value={form.note} onChange={e=>setForm({...form,note:e.target.value})} placeholder="例如：下午 5 點後取貨、請協助分裝"/><small>{form.note.length}/300</small></label></fieldset>
    <div className="frozen-confirm"><b>確認訂單內容</b><p>確認商品、數量及聯絡資料後，請將訂單傳送到官方 LINE。需在 LINE 聊天室按「傳送」，並等店家回覆確認現貨及取貨時間。</p></div></>}
   </>}{message&&<p className="frozen-error" role="alert">{message}</p>}</div>
   {!receipt&&!!count&&<footer><div>訂單總金額<strong>{money(total)}</strong></div><button className="frozen-submit" type="submit" disabled={busy||status!=='ready'} formNoValidate={uncertain}>{busy?'正在準備 LINE 訂單…':uncertain?'重試確認訂單':'用 LINE 傳送訂單'}</button><small>店家回覆確認現貨與取貨時間後，訂單才正式成立。</small></footer>}
   </form>
  </dialog>
 </div>;
}
