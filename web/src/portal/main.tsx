import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../customer/customer.css';
import '../customer/comic.css';
import Dine from '../dine/main';
import {DINE_STORE} from '../lib/dine-menu';
import {LINE_OA_PAGE} from '../dine/line-order';
import {loadApiOrigin} from '../lib/api-config';
import Frozen from './FrozenShop';
import './portal.css';

const ShrimpGame=lazy(()=>import('../customer/ShrimpGame'));
const tabs=[['lookup','團購到貨查詢'],['stock','團購現貨'],['frozen','冷凍現貨'],['menu','線上點餐與菜單'],['game','小遊戲']] as const;
type Tab=typeof tabs[number][0];
const current=():Tab=>location.hash.startsWith('#/o/')?'menu':tabs.find(t=>'#'+t[0]===location.hash)?.[0]??'lookup';
const base=import.meta.env.BASE_URL;
function App(){
 const [active,setActive]=useState<Tab>(current),[visited,setVisited]=useState<Set<Tab>>(()=>new Set([current()]));
 const [origin,setOrigin]=useState(''),[error,setError]=useState('');
 const previousTab=useRef<Tab>('frozen');
 useEffect(()=>{if(active!=='game')previousTab.current=active},[active]);
 useEffect(()=>{loadApiOrigin().then(setOrigin).catch(e=>setError(e.message));const change=()=>{const t=current();setActive(t);setVisited(v=>new Set([...v,t]))};addEventListener('hashchange',change);return()=>removeEventListener('hashchange',change)},[]);
 return <div className="portal">
  <header className="portal-head"><div className="portal-head-inner">
   <a href="#lookup" className="portal-brand"><img src={base+'dine/logo.webp'} alt="安星水產"/><span><strong>{DINE_STORE.branch}</strong><small>ANXING · SEAFOOD</small></span></a>
   <details className="portal-store"><summary>門市資訊 <span>營業時間・地址・電話</span></summary><div><p>{DINE_STORE.hoursText}</p><p>{DINE_STORE.address}</p><a href={'tel:'+DINE_STORE.phone}>{DINE_STORE.phone}</a></div></details>
  </div></header>
  <nav className="portal-nav" aria-label="五大分類">{tabs.map(([id,label])=><a key={id} href={'#'+id} aria-label={id==='game'?'小遊戲：樂甜釣蝦場':undefined} aria-current={active===id?'page':undefined}>{label}</a>)}</nav>
  <div className="portal-body"><aside className="portal-notice"><b>♧ 店家公告</b><span>歡迎使用安星水產泰山店線上服務。</span></aside>
   <a className="portal-line" href={LINE_OA_PAGE} target="_blank" rel="noopener noreferrer"><b>LINE</b><span><strong>官方 LINE 客服</strong><small>商品問題、訂購與配送資訊 ↗</small></span></a>
   {visited.has('lookup')&&<section hidden={active!=='lookup'} className="portal-card"><p className="portal-eyebrow">YOUR GROUP-BUY ORDERS</p><h1>您的到貨查詢</h1><p className="portal-desc">輸入團購暱稱或部分文字，選擇自己的名字後查看到貨明細。</p><GroupFrame mode="lookup" active={active==='lookup'}/><div className="portal-guide"><h2>取貨這樣做</h2><p><b>01　確認商品狀態</b><br/>先查看已到貨與未到貨明細。</p><p><b>02　到店核對取貨</b><br/>向現場工作人員報團購暱稱，核對品項與金額後取貨。</p></div></section>}
   {visited.has('stock')&&<section hidden={active!=='stock'} className="portal-card"><p className="portal-eyebrow">READY TO TAKE HOME</p><h1>團購現貨</h1><p className="portal-desc">選擇商品數量，系統會自動計算金額。填寫群組暱稱後，將明細傳給官方 LINE，等小編確認登記再到店取貨。<br/><strong>遊戲優惠券限店內商品使用，團購商品不可折抵，也不計入滿額門檻。</strong></p><GroupFrame mode="stock" active={active==='stock'}/></section>}
   {visited.has('frozen')&&<section hidden={active!=='frozen'} className="portal-card portal-frozen"><p className="portal-eyebrow">ANXING · FROZEN SELECTION</p><h1>冷凍現貨</h1><p className="portal-desc">選好商品加入購物車，填寫暱稱與電話後，用官方 LINE 傳送訂單。請在聊天室按「傳送」，等店家回覆確認現貨及取貨時間。</p>{origin?<Frozen origin={origin}/>:<p role="status">{error||'正在讀取商品…'}</p>}</section>}
   {visited.has('menu')&&<section hidden={active!=='menu'} className="portal-menu" aria-label="線上點餐與菜單"><Dine/></section>}
   {active==='game'&&(origin?<Suspense fallback={<p role="status">正在載入樂甜釣蝦場…</p>}><ShrimpGame origin={origin} onClose={()=>{location.hash='#'+previousTab.current}}/></Suspense>:<p role="status">{error||'正在載入樂甜釣蝦場…'}</p>)}
  </div>
  <footer className="portal-footer">© {new Date().getFullYear()} 安星水產泰山旗艦店 · 每一份鮮，安心交給我們。<a href={base+'admin.html'}>店家管理 ↗</a></footer>
 </div>;
}
function GroupFrame({mode,active}:{mode:'lookup'|'stock';active:boolean}){
 const ref=useRef<HTMLIFrameElement>(null);
 const [height,setHeight]=useState(420);
 useEffect(()=>{if(!active)return;let observer:ResizeObserver|undefined;
 const attach=()=>{observer?.disconnect();const body=ref.current?.contentDocument?.body;if(!body)return;const resize=()=>setHeight(Math.max(240,body.scrollHeight+32));resize();observer=new ResizeObserver(resize);observer.observe(body)};
 const frame=ref.current;frame?.addEventListener('load',attach);attach();return()=>{observer?.disconnect();frame?.removeEventListener('load',attach)}},[active]);
 return <iframe ref={ref} className="portal-group" title={mode==='lookup'?'團購到貨查詢':'團購現貨商品'} src={base+'group-buy.html?mode='+mode+'&v=20261210-stock-order'} style={{height}}/>;
}
createRoot(document.getElementById('root')!).render(<App/>);
