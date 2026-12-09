import {useEffect,useState} from 'react';
type Entry={rank:number;nickname:string;target:string;tool:string;seconds:number;achievedAt:string;score:number;caught:number};
const toolNames:Record<string,string>={rod:'釣竿',net:'網子'};
const targetNames:Record<string,string>={shrimp:'蝦',crab:'螃蟹',lobster:'龍蝦'};
export default function GameLeaderboard({origin,refresh=0}:{origin:string;refresh?:number}){
 const [entries,setEntries]=useState<Entry[]>([]),[status,setStatus]=useState('loading'),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setStatus('loading');
  fetch(origin+'/api/public/game/leaderboard',{credentials:'omit',cache:'no-store',signal:controller.signal})
   .then(async r=>{if(!r.ok)throw Error();return r.json()})
   .then(d=>{setEntries(d.entries);setStatus('ready')})
   .catch(()=>{if(!controller.signal.aborted)setStatus('error')});
  return()=>controller.abort();
 },[origin,refresh,retry]);
 return <details className="game-leaderboard"><summary>🏆 高手總排行榜 · 前 10 名</summary>
  <p>所有海鮮與工具組合一起排名，30 秒積分由高到低排列，同分並列；每位玩家只保留最高分，並標示該次挑戰組合。</p>
  {status==='loading'?<p role="status">正在讀取排行榜…</p>:status==='error'?<p role="status">暫時無法載入。<button type="button" onClick={()=>setRetry(n=>n+1)}>重新讀取</button></p>:entries.length?<ol aria-label="總積分排行榜">{entries.map((entry,i)=><li key={i}><b className="rank-number">{entry.rank}</b><span><strong>{entry.nickname}</strong><small>{targetNames[entry.target]??'海鮮'}＋{toolNames[entry.tool]??entry.tool} · {entry.caught} 隻</small></span><b>{entry.score.toLocaleString()} 分</b></li>)}</ol>:<p>還沒有人上榜，填寫暱稱挑戰第一名！</p>}
 </details>;
}
