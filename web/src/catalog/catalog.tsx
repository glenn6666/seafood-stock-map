import {useEffect,useRef,useState} from 'react';
import {defaultCatalog,menuSize,TV_MENU_ID,MERGED_MENU_ID,imageUrl,type Catalog,type CatalogPage,type Layer} from '../lib/dine-catalog';
import {mergedMenuPage,publicCatalog} from '../lib/merged-catalog';
import {inventoryFetch,getApiOrigin} from '../lib/pages-api';
import {errorText} from '../lib/api-config';
import {DINE_STORE} from '../lib/dine-menu';
import {downloadCatalogJpg} from './export-jpg';
import './catalog.css';
export function PageArt({page,origin,selected,onSelect,onDrag}:{page:CatalogPage;origin:string;selected?:string;onSelect?:(id:string)=>void;onDrag?:(e:React.PointerEvent<SVGGElement>,id:string)=>void}){
 const {width,height}=menuSize(page);
 const extraInfo=page.id!==TV_MENU_ID&&page.id!==MERGED_MENU_ID;
 const fitWidth=(l:Layer)=>{const estimate=Math.max(...(l.text??'').split('\n').map(line=>Array.from(line).reduce((w,c)=>w+(/[\x00-\xff]/.test(c)?.57:1)*(l.fontSize??20),0)));return l.fitText&&estimate>l.width?l.width:undefined};
 return <svg viewBox={`0 0 ${width} ${height+(extraInfo?230:0)}`} className="catalog-art" aria-label={page.title} style={{background:page.background}}>
 <svg width={width} height={height} overflow="hidden">
 {page.mode==='original'?<image href={imageUrl(page.original,origin)} width={width} height={height}/>:page.layers.filter(l=>!l.hidden).map(l=><g key={l.id} onClick={()=>onSelect?.(l.id)} onPointerDown={e=>onDrag?.(e,l.id)} opacity={l.opacity} transform={`rotate(${l.rotation} ${l.x+l.width/2} ${l.y+l.height/2})`} style={{cursor:onSelect?'move':undefined}}>
 {l.type==='rect'?<rect x={l.x} y={l.y} width={l.width} height={l.height} fill={l.color}/>:l.type==='image'?<svg x={l.x} y={l.y} width={l.width} height={l.height} viewBox={l.crop?.join(' ')} preserveAspectRatio="xMidYMid meet" overflow="hidden"><image href={imageUrl(l.src??'',origin)} width={l.crop?l.imageWidth:l.width} height={l.crop?l.imageHeight:l.height} preserveAspectRatio="xMidYMid meet"/></svg>:<text x={l.x} y={l.y+(l.fontSize??20)} fill={l.color} fontFamily={l.fontFamily==='serif'?'Noto Serif TC,serif':'Noto Sans TC,sans-serif'} fontSize={l.fontSize} fontWeight={l.bold?700:400}>{(l.text??'').split('\n').map((t,j)=><tspan key={j} x={l.x} dy={j?(l.fontSize??20)*1.3:0} textLength={fitWidth({...l,text:t})} lengthAdjust="spacingAndGlyphs">{t}</tspan>)}</text>}
 {selected===l.id&&<rect data-editor-outline="" x={l.x} y={l.y} width={l.width} height={l.height} fill="none" stroke="#1785ff" strokeWidth="3" pointerEvents="none"/>}
 </g>)}
 </svg>
 {extraInfo&&<MenuStoreInfo/>}
 </svg>;
}
function MenuStoreInfo(){
 const codes=[
  {label:'LINE 入群',file:'line-group.png',x:623,url:'https://line.me/ti/g2/Mqdxett8EoFm13lvc2gUlTqiIVn1mF8Tc-BLAA?utm_source=invitation&utm_medium=QR_code&utm_campaign=default'},
  {label:'LINE 官方帳號',file:'line-official.png',x:881,url:'https://page.line.me/348vbpnv'},
 ];
 const hours=[DINE_STORE.hoursWeekday,DINE_STORE.hoursWeekend].map(line=>{
  const split=line.lastIndexOf(' ');
  return {days:line.slice(0,split),time:line.slice(split+1)};
 });
 return <g transform="translate(0 1491)" fontFamily="Noto Sans TC, sans-serif" fill="#fff8ed">
  <rect width="1055" height="230" fill="#082d47"/>
  <rect width="1055" height="4" fill="#c7a264"/>
  <path d="M44 67H446M477 24V206" fill="none" stroke="#b89561" strokeOpacity=".52"/>
  <text x="44" y="52" fontSize="34" fontWeight="700" letterSpacing="3" fill="#f2d498">營業時間</text>
  {hours.map(({days,time},i)=><text key={days} y={108+i*40} fontSize="31">
   <tspan x="44">{days}</tspan>
   <tspan x="225" style={{fontVariantNumeric:"tabular-nums"}}>{time}</tspan>
  </text>)}
  <rect x="44" y="166" width="184" height="42" rx="21" fill="#f3d7a3"/>
  <text x="136" y="196" fontSize="25" fontWeight="700" textAnchor="middle" fill="#082d47">{DINE_STORE.closed}</text>
  {codes.map(({label,file,x,url})=><a key={file} href={url} target="_blank" rel="noopener noreferrer" aria-label={label}>
   <rect x={x-109} y="17" width="218" height="198" rx="14" fill="#103a54" stroke="#ad8f5b"/>
   <rect x={x-72} y="26" width="144" height="144" rx="7" fill="#fff"/>
   <image x={x-69} y="29" width="138" height="138" href={import.meta.env.BASE_URL+'catalog/'+file}/>
   <text x={x} y="200" textAnchor="middle" fontSize="25" fontWeight="600" fill="#fff8ed" textDecoration="underline">{label}</text>
  </a>)}
 </g>;
}
export function CatalogViewer({origin}:{origin:string}){
 const [open,setOpen]=useState(false),[data,setData]=useState(()=>publicCatalog(defaultCatalog())),[page,setPage]=useState(0),[zoom,setZoom]=useState(1);
 const dlg=useRef<HTMLDialogElement>(null);
 useEffect(()=>{if(!open)return;dlg.current?.showModal();const old=document.body.style.overflow;document.body.style.overflow='hidden';
 const controller=new AbortController();
 fetch(origin+'/api/public/dine-catalog',{cache:'no-store',signal:controller.signal}).then(async r=>{if(r.ok){const d=await r.json();if(d.catalog?.version===1&&d.catalog.pages?.length){const catalog=d.catalog as Catalog;if(!catalog.pages.some(p=>p.id===MERGED_MENU_ID))catalog.pages.push(mergedMenuPage(catalog.pages));setData(publicCatalog(catalog));setPage(0)}}}).catch(()=>{});
 return()=>{controller.abort();document.body.style.overflow=old};},[open,origin]);
 return <><button className="catalog-open" onClick={()=>{setZoom(1);setOpen(true)}}>▤ 查看完整菜單</button>{open&&<dialog className="catalog-viewer" ref={dlg} onCancel={()=>setOpen(false)} aria-label="完整菜單"><header><strong>完整菜單</strong><button aria-label="關閉菜單" onClick={()=>setOpen(false)}>✕</button></header><nav aria-label="菜單檢視"><span>橫式完整菜單</span><button disabled={zoom<=1} onClick={()=>setZoom(z=>Math.max(1,z-.5))}>縮小</button><button disabled={zoom>=5} onClick={()=>setZoom(z=>Math.min(5,z+.5))}>放大</button><button onClick={()=>setZoom(1)}>完整顯示</button><span aria-live="polite">{Math.round(zoom*100)}%</span>{data.pages.length>1&&data.pages.map((p,i)=><button key={p.id} aria-pressed={page===i} onClick={()=>setPage(i)}>{p.title}</button>)}</nav><div className="catalog-scroll"><div className="catalog-canvas" style={{width:zoom===1?'min(100%, 105dvh)':`${zoom*100}%`}}><PageArt page={data.pages[page]} origin={origin}/></div></div><p>可放大並左右滑動查看。實際售價與供應狀況以點餐品項為準。</p></dialog>}</>;
}
export default function CatalogEditor({onClose}:{onClose:()=>void}){
 const [data,setData]=useState<Catalog>(defaultCatalog),[revision,setRevision]=useState(''),[ready,setReady]=useState(false),[page,setPage]=useState(3),[selected,setSelected]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[dirty,setDirty]=useState(false),[preview,setPreview]=useState(false);
 const [undo,setUndo]=useState<Catalog[]>([]);const board=useRef<HTMLDivElement>(null);const drag=useRef<{x:number;y:number;lx:number;ly:number;id:string}|null>(null);
 const p=data.pages[page]??data.pages[0],layer=p.layers.find(l=>l.id===selected),origin=getApiOrigin();
 const dishes=p.layers.filter(l=>l.id.startsWith('merged-dish-')&&l.id.endsWith('-name'));
 const chosenDish=dishes.find(l=>['name','price','image'].some(part=>selected===l.id.replace(/name$/,part)))?.id.replace(/-name$/,'')??'';
 async function load(){setBusy(true);try{const r=await inventoryFetch('/api/dine-catalog');if(!r.ok)throw new Error(await errorText(r,'菜單編輯服務尚未啟用'));const d=await r.json();if(!d.draft.pages.some((p:CatalogPage)=>p.id===MERGED_MENU_ID))d.draft.pages.push(mergedMenuPage(d.draft.pages));setData(d.draft);setPage(d.draft.pages.findIndex((p:CatalogPage)=>p.id===MERGED_MENU_ID));setSelected('');setRevision(d.revision);setReady(true);setDirty(false);setUndo([]);setError('')}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 useEffect(()=>{load()},[]);
 useEffect(()=>{const f=(e:BeforeUnloadEvent)=>{if(dirty)e.preventDefault()};addEventListener('beforeunload',f);return()=>removeEventListener('beforeunload',f)},[dirty]);
 function change(fn:(d:Catalog)=>void,history=true){if(history)setUndo(u=>[...u.slice(-29),data]);setData(old=>{const next=structuredClone(old);fn(next);return next});setDirty(true);setMessage('')}
 const updatePage=(v:Partial<CatalogPage>)=>change(d=>Object.assign(d.pages[page],v));
 const update=(v:Partial<Layer>)=>change(d=>{const l=d.pages[page].layers.find(x=>x.id===selected);if(l)Object.assign(l,v);d.pages[page].mode='layers'});
 async function save(action:'draft'|'publish'){setBusy(true);setError('');try{const r=await inventoryFetch('/api/dine-catalog',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({catalog:data,revision,action})});if(!r.ok)throw new Error(await errorText(r));const d=await r.json();setRevision(d.revision);setDirty(false);setMessage(action==='publish'?'菜單已發布':'草稿已儲存，顧客端尚未變更')}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function download(){
  const art=board.current?.querySelector('svg');
  if(!art)return;
  setBusy(true);setError('');setMessage('');
  try{
   await downloadCatalogJpg(art,p.title);
   setMessage('已開始下載 JPG');
  }catch(error){
   setError(error instanceof Error?error.message:'無法下載 JPG');
  }finally{
   setBusy(false);
  }
 }
 function add(type:Layer['type']){const id=crypto.randomUUID();change(d=>{d.pages[page].mode='layers';d.pages[page].layers.push({id,type,x:100,y:150,width:300,height:70,rotation:0,opacity:1,hidden:false,...(type==='text'?{text:'新增文字',fontSize:28,color:'#082d47',fontFamily:'serif',bold:true}:type==='rect'?{color:'#ffffff'}:{src:p.original})})});setSelected(id)}
 async function upload(file:File,target:'layer'|'original'){
 setBusy(true);setError('');try{const bitmap=await createImageBitmap(file);let blob:Blob|null=null;
 for(const edge of [1800,1400,1000,700]){const c=document.createElement('canvas'),s=Math.min(1,edge/Math.max(bitmap.width,bitmap.height));c.width=Math.round(bitmap.width*s);c.height=Math.round(bitmap.height*s);const ctx=c.getContext('2d')!;ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bitmap,0,0,c.width,c.height);blob=await new Promise(r=>c.toBlob(r,'image/jpeg',.82));if(blob&&blob.size<=300*1024)break;}bitmap.close();if(!blob||blob.size>300*1024)throw new Error('圖片過大，請選較小的圖片');
 const r=await inventoryFetch('/api/dine-menu/photos',{method:'POST',headers:{'Content-Type':blob.type},body:blob});if(!r.ok)throw new Error(await errorText(r));const {imageUrl:url}=await r.json();if(target==='original')updatePage({original:url,mode:'original'});else update({src:url,crop:undefined,imageWidth:undefined,imageHeight:undefined});
 }catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 function move(e:React.PointerEvent){const start=drag.current;if(!start||!board.current)return;const scale=menuSize(p).width/board.current.querySelector("svg")!.getBoundingClientRect().width;change(d=>{const l=d.pages[page].layers.find(l=>l.id===start.id);if(l){l.x=Math.round(start.lx+(e.clientX-start.x)*scale);l.y=Math.round(start.ly+(e.clientY-start.y)*scale)}},false)}
 return <section className="catalog-editor"><header><h2>完整菜單編輯</h2><button onClick={()=>{if(!dirty||confirm('尚有未儲存修改，確定離開？'))onClose()}}>返回餐點管理</button></header>
 <p>橫式完整菜單的品名、價格、餐點圖片及提醒文字都可分別編輯。「儲存草稿」只儲存後台，按「發布菜單」才會更新顧客看到的菜單。此處修改不會變更點餐品項的售價。</p>
 {error&&<p role="alert" className="catalog-error">{error} <button onClick={()=>{if(!dirty||confirm('重新載入會放棄未儲存修改，繼續？'))load()}}>重新載入</button></p>}{message&&<p role="status">{message}</p>}
 <div className="catalog-tools">{data.pages.map((p,i)=><button key={p.id} aria-pressed={i===page} onClick={()=>{setPage(i);setSelected('')}}>{p.id===TV_MENU_ID||p.id===MERGED_MENU_ID?p.title:`原菜單 ${i+1}（備份）`}</button>)}<button onClick={()=>setPreview(!preview)}>{preview?'繼續編輯':'預覽'}</button><button disabled={busy||!ready||!undo.length} onClick={()=>{setData(undo[undo.length-1]);setUndo(u=>u.slice(0,-1));setDirty(true);setMessage('')}}>復原</button><button disabled={busy||!ready} onClick={()=>save('draft')}>儲存草稿</button><button disabled={busy||!ready} onClick={()=>save('publish')}>發布菜單</button><button type="button" disabled={busy||!ready} onClick={download}>下載 JPG</button>{dirty&&<b>尚未儲存</b>}</div>
 <div className="catalog-work" inert={busy||!ready}><aside hidden={preview}>
 <label>顯示模式<select value={p.mode} onChange={e=>updatePage({mode:e.target.value as CatalogPage['mode']})}><option value="original">原圖</option><option value="layers">分層編輯</option></select></label>
 <label>頁面名稱<input value={p.title} onChange={e=>updatePage({title:e.target.value})}/></label><label>背景色<input type="color" value={p.background} onChange={e=>updatePage({background:e.target.value})}/></label>
 <label>替換整張菜單<input type="file" accept="image/*" disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(f)upload(f,'original');e.target.value=''}}/></label>
 {p.mode==='layers'&&<><div className="catalog-tools"><button onClick={()=>add('text')}>＋文字</button><button onClick={()=>add('image')}>＋圖片</button><button onClick={()=>add('rect')}>＋色塊</button></div>
 {dishes.length>0&&<fieldset><legend>餐點快速編輯</legend><label>選擇餐點<select value={chosenDish} onChange={e=>setSelected(e.target.value?e.target.value+'-name':'')}><option value="">選擇要修改的餐點</option>{dishes.map(l=><option key={l.id} value={l.id.replace(/-name$/,'')}>{l.text}</option>)}</select></label>{chosenDish&&<div className="catalog-tools"><button onClick={()=>setSelected(chosenDish+'-name')}>品名</button><button onClick={()=>setSelected(chosenDish+'-price')}>價格</button><button onClick={()=>setSelected(chosenDish+'-image')}>餐點圖片</button></div>}</fieldset>}
 <label>選擇圖層<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">請選取</option>{p.layers.map((l,i)=><option key={l.id} value={l.id}>{i+1}. {l.text?.slice(0,22)||l.id} {l.hidden?'（隱藏）':''}</option>)}</select></label>
 {layer&&<><label>隱藏<input type="checkbox" checked={layer.hidden} onChange={e=>update({hidden:e.target.checked})}/></label>
 {layer.type==='text'&&<><label>文字（可換行）<textarea rows={3} value={layer.text} onChange={e=>update({text:e.target.value})}/></label><label>字型<select value={layer.fontFamily} onChange={e=>update({fontFamily:e.target.value})}><option value="serif">明體</option><option value="sans-serif">黑體</option></select></label><label>粗體<input type="checkbox" checked={layer.bold} onChange={e=>update({bold:e.target.checked})}/></label><label>字級<input type="number" min="6" max="180" value={layer.fontSize} onChange={e=>update({fontSize:Number(e.target.value)})}/></label></>}
 {layer.type!=='image'&&<label>顏色<input type="color" value={layer.color} onChange={e=>update({color:e.target.value})}/></label>}
 {layer.type==='image'&&<><label>圖片網址<input value={layer.src} onChange={e=>update({src:e.target.value,crop:undefined})}/></label><label>上傳替換圖片<input type="file" accept="image/*" disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(f)upload(f,'layer');e.target.value=''}}/></label>{layer.crop&&<fieldset><legend>原圖取景範圍</legend>{['左','上','寬','高'].map((t,i)=><label key={t}>{t}<input type="number" value={layer.crop![i]} onChange={e=>{const crop=[...layer.crop!] as [number,number,number,number];crop[i]=Number(e.target.value);update({crop})}}/></label>)}</fieldset>}</>}
 {(['x','y','width','height','rotation','opacity'] as const).map((k,i)=><label key={k}>{['水平位置','垂直位置','寬度','高度','旋轉角度','不透明度'][i]}<input type="number" step={k==='opacity'?.1:1} value={layer[k]} onChange={e=>update({[k]:Number(e.target.value)})}/></label>)}
 <div className="catalog-tools"><button onClick={()=>change(d=>{const ls=d.pages[page].layers,i=ls.findIndex(l=>l.id===selected);if(i>0)[ls[i-1],ls[i]]=[ls[i],ls[i-1]]})}>下一層</button><button onClick={()=>change(d=>{const ls=d.pages[page].layers,i=ls.findIndex(l=>l.id===selected);if(i<ls.length-1)[ls[i+1],ls[i]]=[ls[i],ls[i+1]]})}>上一層</button><button onClick={()=>change(d=>d.pages[page].layers.push({...structuredClone(layer),id:crypto.randomUUID(),x:layer.x+20,y:layer.y+20}))}>複製</button><button onClick={()=>{change(d=>{d.pages[page].layers=d.pages[page].layers.filter(l=>l.id!==selected)});setSelected('')}}>刪除圖層</button></div></>}
 </>}
 </aside><div className="catalog-board" ref={board} onPointerMove={move} onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}}><PageArt page={p} origin={origin} selected={preview?'':selected} onSelect={preview?undefined:setSelected} onDrag={preview?undefined:(e,id)=>{const l=p.layers.find(l=>l.id===id)!;setSelected(id);setUndo(u=>[...u.slice(-29),structuredClone(data)]);drag.current={id,x:e.clientX,y:e.clientY,lx:l.x,ly:l.y};e.currentTarget.setPointerCapture(e.pointerId)}}/></div></div></section>;
}
