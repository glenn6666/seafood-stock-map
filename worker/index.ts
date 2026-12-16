import {getCatalog,catalogAdmin} from './catalog';
import {gameLeaderboard} from './game-leaderboard';
import {claimGameVoucher,gameVoucherStatus,gameVoucherAdmin} from './game-vouchers';
import {isAllowedOrigin} from './allowed-origin';
import {storagePhotos,photoSections,normalizePhotoId} from "../web/src/lib/storage-photos";
import {catalogPrice} from "../web/src/lib/catalog";
import {ledgerRoute,ledgerAgentEntries} from "./ledger";
import {groupbuyRoute,type GroupbuyEnv} from "./groupbuy";
import {publicDineMenu,publicDinePhoto,createDineOrder,dineAdminRoute,uploadDinePhoto} from "./dine";
import {isValidImageUrl} from "../web/src/lib/dine-menu";
import {COUPON_SCOPE,COUPON_RULE,storeCouponSubtotal} from '../web/src/lib/coupon-policy';
import {GAME_SECONDS,COUPON_SCORE_MIN,GAME_RULE_VERSION,gameScore,pointsPerCatch,endOfTaipeiDay,type GameTool} from '../web/src/lib/game-rules';

export type Env={DB:D1Database;INVENTORY_TOKEN:string;ALLOWED_ORIGIN:string;LEDGER_AGENT_TOKEN?:string};
type Role="admin"|"staff";
export type Actor={kind:"user";id:string;role:Role;username:string}|{kind:"legacy";role:"admin"};

const columns=["id","zone","name","spec","quantity","unit","minimum","batch","category","price","tracked","photo_id","position_note","fridge_id"];
const ZONES=["01","02","03","04","05","06","07","08","09","unassigned","A","B","C","D","E"];
const STATUSES=["待處理","備貨中","可取貨","已完成","已取消"] as const;
const PBKDF2_ITER=100000; // Cloudflare Workers 上限
const SESSION_DAYS=7;

export class HttpError extends Error{constructor(public status:number,message:string,public extra:Record<string,unknown>={}){super(message)}}
const enc=new TextEncoder();
const b64u=(buf:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const randomToken=(n=32)=>b64u(crypto.getRandomValues(new Uint8Array(n)));
export const sha256=async(s:string)=>b64u(await crypto.subtle.digest("SHA-256",enc.encode(s)));
export const nowIso=()=>new Date().toISOString();
const taipeiDate=()=>new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
const toInt=(p:unknown)=>{const n=parseInt(String(p??"").replace(/[^\d]/g,""),10);return Number.isFinite(n)?n:0};

async function sameSecret(a:string,b:string){
 const [x,y]=await Promise.all([a,b].map(s=>crypto.subtle.digest("SHA-256",enc.encode(s))));
 const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;
 for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];return diff===0;
}
async function pbkdf2(password:string,salt:string,iter:number){
 const key=await crypto.subtle.importKey("raw",enc.encode(password),"PBKDF2",false,["deriveBits"]);
 return b64u(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:enc.encode(salt),iterations:iter},key,256));
}
function checkPassword(p:unknown):string{
 if(typeof p!=="string"||p.length<8||p.length>200)throw new HttpError(400,"密碼需為 8～200 個字元");return p;
}
function checkDisplayName(v:unknown):string{
 if(typeof v!=="string")throw new HttpError(400,"顯示名稱格式不正確");
 const n=v.trim();if(!n)throw new HttpError(400,"顯示名稱不能空白");
 if([...n].length>40)throw new HttpError(400,"顯示名稱最多 40 個字");return n;
}
function checkUsername(u:unknown):string{
 if(typeof u!=="string"||!/^[A-Za-z0-9_.-]{3,40}$/.test(u))throw new HttpError(400,"帳號需為 3～40 個英數字元（可含 _ . -）");return u.toLowerCase();
}
async function readJson(request:Request):Promise<any>{
 if(!request.headers.get("Content-Type")?.startsWith("application/json"))throw new HttpError(415,"需要 JSON 資料");
 const body=await request.text();if(body.length>32000)throw new HttpError(413,"資料過大");
 let v:any;try{v=JSON.parse(body)}catch{throw new HttpError(400,"JSON 格式不正確")}
 if(!v||typeof v!=="object"||Array.isArray(v))throw new HttpError(400,"資料格式不正確");return v;
}

// ---------- 身分驗證 ----------
async function legacyEnabled(env:Env){
 const r=await env.DB.prepare("SELECT value FROM settings WHERE key='legacy_token_enabled'").first<{value:string}>();
 return r?.value!=="0"; // 未設定＝啟用
}
async function userCount(env:Env){return (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{n:number}>())?.n??0}
/** 請求是否帶著記帳代理人憑證（固定時間比對；憑證至少 32 字元，否則視為未設定） */
async function isLedgerAgent(request:Request,env:Env):Promise<boolean>{
 const t=env.LEDGER_AGENT_TOKEN;if(!t||t.length<32)return false;
 const h=request.headers.get("Authorization")??"";if(!h.startsWith("Bearer ")||h.length>1024)return false;
 return sameSecret(h,"Bearer "+t);
}
async function authenticate(request:Request,env:Env):Promise<Actor|null>{
 const h=request.headers.get("Authorization")??"";
 if(!h.startsWith("Bearer ")||h.length>1024)return null;
 const token=h.slice(7);
 const row=await env.DB.prepare(`SELECT u.id,u.role,u.username FROM sessions s JOIN users u ON u.id=s.user_id
  WHERE s.id=? AND s.revoked=0 AND s.expires_at>? AND u.active=1 AND u.deleted_at IS NULL AND s.token_version=u.token_version`).bind(await sha256(token),nowIso()).first<{id:string;role:Role;username:string}>();
 if(row)return {kind:"user",id:row.id,role:row.role,username:row.username};
 // 舊版共用管理密碼：管理員在「帳號」頁停用前都有效（管理員權限）
 if(await sameSecret(h,`Bearer ${env.INVENTORY_TOKEN}`)&&await legacyEnabled(env))return {kind:"legacy",role:"admin"};
 return null;
}
export function requireRole(a:Actor|null,...roles:Role[]):Actor{
 if(!a)throw new HttpError(401,"未授權");
 if(!roles.includes(a.role))throw new HttpError(403,"沒有權限");return a;
}
async function createSession(env:Env,userId:string,tokenVersion:number){
 const token=randomToken();
 await env.DB.prepare("INSERT INTO sessions (id,user_id,token_version,created_at,expires_at) VALUES (?,?,?,?,?)")
  .bind(await sha256(token),userId,tokenVersion,nowIso(),new Date(Date.now()+SESSION_DAYS*864e5).toISOString()).run();
 return token;
}

// ---------- 庫存（沿用舊 API 契約） ----------
async function getInventory(env:Env){
 const {results}=await env.DB.prepare("SELECT * FROM inventory ORDER BY zone,name").all();
 return {items:results.map((i:any)=>({id:i.id,zone:i.zone,name:i.name,spec:i.spec,quantity:i.quantity,unit:i.unit,minimum:i.minimum,batch:i.batch,category:i.category,price:i.price,tracked:!!i.tracked,photoId:normalizePhotoId(i.zone,i.photo_id),positionNote:i.position_note,fridgeId:i.fridge_id,imageUrl:i.image_url??""}))};
}
async function postInventory(env:Env,actor:Actor,i:any){
 for(const f of ["id","zone","name","spec","unit","batch","category","price"])if(typeof i[f]!=="string"||i[f].length>300)throw new HttpError(400,"欄位格式不正確");
 if(!i.id||!i.name||!ZONES.includes(i.zone)||!Number.isSafeInteger(i.quantity)||i.quantity<0||!Number.isSafeInteger(i.minimum)||i.minimum<0||typeof i.tracked!=="boolean")throw new HttpError(400,"庫存格式不正確");
 const photoId=normalizePhotoId(i.zone,i.photoId??""),fridgeId=i.fridgeId??"",note=i.positionNote??"";
 if(typeof photoId!=="string"||typeof fridgeId!=="string"||typeof note!=="string"||note.length>120||(photoId&&!storagePhotos.some(p=>p.zone===i.zone&&p.id===photoId))||(fridgeId&&!photoSections(photoId).some(f=>f.id===fridgeId)))throw new HttpError(400,"照片與區塊不符");
 const existing=await env.DB.prepare("SELECT price,quantity FROM inventory WHERE id=?").bind(i.id).first<{price:string;quantity:number}>();
 if(existing&&actor.role==="staff"&&existing.price!==i.price)throw new HttpError(403,"店員不能修改售價");
 // 店員新增商品：不採用店員送來的售價，改用內建目錄售價（目錄外商品為空白，待管理員設定）
 if(!existing&&actor.role==="staff")i={...i,price:catalogPrice.get(i.id)??""};
 const values=[i.id,i.zone,i.name,i.spec,i.quantity,i.unit,i.minimum,i.batch,i.category,i.price,i.tracked?1:0,photoId,note,fridgeId];
 const expected=i.expectedQuantity;
 let sql=`INSERT INTO inventory (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${columns.slice(1).map(c=>`${c}=excluded.${c}`).join(",")}`;
 const binds:unknown[]=[...values];
 if(existing&&Number.isSafeInteger(expected)){sql+=" WHERE inventory.quantity=?";binds.push(expected)}
 const r=await env.DB.prepare(sql).bind(...binds).run();
 if(existing&&Number.isSafeInteger(expected)&&r.meta.changes===0){
  const latest=(await getInventory(env)).items.find(x=>x.id===i.id);
  throw new HttpError(409,"庫存已被其他裝置或訂單更動",{conflict:true,latest});
 }
 const {expectedQuantity:_x,...item}=i;
 return {item:{...item,photoId,fridgeId,positionNote:note}};
}

// ---------- 顧客端展示櫃（與實際儲位分開） ----------
type Unit={id:string;name:string;type:"freezer"|"tank";sort:number;active:number;kind:string;area:string};
async function getUnits(env:Env){return (await env.DB.prepare("SELECT id,name,type,sort,active,kind,area FROM display_units ORDER BY sort,id").all<Unit>()).results}
const pubUnit=(u:Unit)=>({id:u.id,name:u.name,type:u.type,kind:u.kind,area:u.area});
const LIVE_RE=/活|鮮活|live/i,MEAT_RE=/肉|牛|豬|羊|雞|鴨/,SEA_RE=/海鮮|魚|蝦|蟹|貝|蛤|蚵|螺|鮑|魷|章|透抽|干貝|鮭|鱈/;
// display_zone 空白時依分類自動分配；只回傳啟用中的展示櫃。
// 新配置（0005）：01 冷藏 f1 肉／f2 海鮮／f3 其他食品；04 展示櫃 c1 冰鮮魚／c2 貝類／c3 蝦蟹；06 t1 低溫／t4 泰國蝦／t7 常溫；07 s7 乾貨。
// 若新櫃位不存在（尚未套用 0005），退回舊的 freezer-1～3／tank。
const DRY_RE=/乾貨|干貨|乾燥|罐頭|調味|醬|南北貨|魚乾|蝦米|海苔/,PROC_RE=/火鍋|丸|餃|熟食|加工|調理|食品/,SHELL_RE=/貝|蛤|蚵|螺|鮑|蜆|扇|淡菜|海瓜子/,CRUST_RE=/蝦|蟹|魷|章|透抽|花枝|小卷/,ICED_RE=/冰鮮|生鮮|鮮魚|現流/;
function autoUnit(units:Unit[],p:{display_zone:string;category:string;name:string}){
 const act=units.filter(u=>u.active);
 const set=act.find(u=>u.id===p.display_zone);if(set)return set;
 const by=(...ids:string[])=>{for(const id of ids){const u=act.find(x=>x.id===id);if(u)return u}return undefined};
 const tanks=act.filter(u=>u.type==="tank"),fr=act.filter(u=>u.type==="freezer"),t=p.category+" "+p.name;
 if(LIVE_RE.test(p.category)&&tanks.length){
  if(/泰國蝦|淡水長臂蝦/.test(t))return by("t4","t7","t1")??tanks[0];
  if(/常溫|淡水|吳郭|鱸|鯉|草魚|鱒/.test(t))return by("t7","t1")??tanks[0];
  return by("t1")??tanks[0];
 }
 if(!fr.length)return act[0]??null;
 const other=()=>by("f3","freezer-3")??fr[fr.length-1];
 if(DRY_RE.test(p.category))return by("s7")??other();
 if(MEAT_RE.test(p.category))return by("f1","freezer-2")??fr[0];
 if(PROC_RE.test(p.category))return other();
 if(ICED_RE.test(p.category)){if(SHELL_RE.test(t))return by("c2","c1","f2","freezer-1")??fr[0];if(CRUST_RE.test(t))return by("c3","c1","f2","freezer-1")??fr[0];return by("c1","f2","freezer-1")??fr[0]}
 if(SEA_RE.test(p.category)||SEA_RE.test(p.name))return by("f2","freezer-1")??fr[0];
 if(DRY_RE.test(p.name))return by("s7")??other();
 if(MEAT_RE.test(p.name))return by("f1","freezer-2")??fr[0];
 return other();
}
async function updateUnit(env:Env,id:string,b:any){
 const sets:string[]=[],binds:unknown[]=[];
 if(b.name!==undefined){if(typeof b.name!=="string"||!b.name.trim()||b.name.length>30)throw new HttpError(400,"名稱需為 1～30 字");sets.push("name=?");binds.push(b.name.trim())}
 if(b.sort!==undefined){if(!Number.isSafeInteger(b.sort))throw new HttpError(400,"排序需為整數");sets.push("sort=?");binds.push(b.sort)}
 if(b.active!==undefined){if(typeof b.active!=="boolean")throw new HttpError(400,"格式不正確");sets.push("active=?");binds.push(b.active?1:0)}
 if(!sets.length)throw new HttpError(400,"沒有要更新的欄位");
 const r=await env.DB.prepare(`UPDATE display_units SET ${sets.join(",")} WHERE id=?`).bind(...binds,id).run();
 if(!r.meta.changes)throw new HttpError(404,"找不到展示櫃");return {ok:true};
}

// ---------- 商品販售設定 ----------
// 與 0006 遷移相同規則：去掉逗號、空白、NT$、$、結尾「元」後必須是純整數，否則 NULL（待管理員確認）
function parseCost(t:string):number|null{const c=t.trim().replace(/[,\s]/g,"").replace(/^NT\$|^\$/,"").replace(/元$/,"");return /^\d{1,9}$/.test(c)?parseInt(c,10):null}
async function listProducts(env:Env,actor:Actor){
 const {results}=await env.DB.prepare("SELECT * FROM inventory ORDER BY zone,name").all<any>();
 const units=await getUnits(env);
 return {items:results.map(r=>({id:r.id,zone:r.zone,name:r.name,spec:r.spec,unit:r.unit,category:r.category,price:r.price,quantity:r.quantity,onSale:!!r.on_sale,dailyLimit:r.daily_limit,perOrderMax:r.per_order_max,displayZone:r.display_zone,displayUnitId:autoUnit(units,r)?.id??null,imageUrl:r.image_url??"",...(actor.role==="admin"?{cost:r.cost,costNum:r.cost_num,costUnparsed:r.cost_num===null&&String(r.cost??"").trim()!==""}:{})})),units:units.map(u=>({...u,active:!!u.active}))};
}
async function updateProduct(env:Env,id:string,b:any){
 const sets:string[]=[],binds:unknown[]=[];
 if(b.price!==undefined){if(typeof b.price!=="string"||b.price.length>30)throw new HttpError(400,"售價格式不正確");sets.push("price=?");binds.push(b.price)}
 if(b.cost!==undefined){if(typeof b.cost!=="string"||b.cost.length>30)throw new HttpError(400,"成本格式不正確");sets.push("cost=?");binds.push(b.cost)}
 if(b.cost!==undefined&&b.costNum===undefined){sets.push("cost_num=?");binds.push(parseCost(b.cost))} // 舊版前端只送文字成本：能明確判讀才轉數字
 if(b.costNum!==undefined){if(b.costNum!==null&&(!Number.isSafeInteger(b.costNum)||b.costNum<0||b.costNum>100000000))throw new HttpError(400,"成本需為 0 以上整數");sets.push("cost_num=?");binds.push(b.costNum);
  if(b.cost===undefined){sets.push("cost=?");binds.push(b.costNum===null?"":String(b.costNum))}}
 if(b.onSale!==undefined){if(typeof b.onSale!=="boolean")throw new HttpError(400,"上架設定不正確");sets.push("on_sale=?");binds.push(b.onSale?1:0)}
 for(const [k,c] of [["dailyLimit","daily_limit"],["perOrderMax","per_order_max"]] as const)if(b[k]!==undefined){if(!Number.isSafeInteger(b[k])||b[k]<0||b[k]>100000)throw new HttpError(400,"限量需為 0 以上整數");sets.push(`${c}=?`);binds.push(b[k])}
 if(b.imageUrl!==undefined){if(typeof b.imageUrl!=="string"||!isValidImageUrl(b.imageUrl.trim()))throw new HttpError(400,"照片網址不正確（請用上傳的照片）");sets.push("image_url=?");binds.push(b.imageUrl.trim())}
 if(b.displayZone!==undefined){
  if(typeof b.displayZone!=="string"||(b.displayZone!==""&&!(await getUnits(env)).some(u=>u.id===b.displayZone)))throw new HttpError(400,"展示櫃不存在");
  sets.push("display_zone=?");binds.push(b.displayZone);
 }
 if(!sets.length)throw new HttpError(400,"沒有要更新的欄位");
 const r=await env.DB.prepare(`UPDATE inventory SET ${sets.join(",")} WHERE id=?`).bind(...binds,id).run();
 if(!r.meta.changes)throw new HttpError(404,"找不到商品（請先在庫存地圖儲存過一次）");
 return {ok:true};
}

async function bulkOnSale(env:Env,b:any){
 if(!Array.isArray(b.ids)||!b.ids.length||b.ids.length>1000||b.ids.some((x:unknown)=>typeof x!=="string"||x.length>300)||typeof b.onSale!=="boolean")throw new HttpError(400,"請選擇商品");
 const ids=[...new Set(b.ids as string[])];let changed=0;
 for(let k=0;k<ids.length;k+=90){const part=ids.slice(k,k+90);
  const r=await env.DB.prepare(`UPDATE inventory SET on_sale=? WHERE id IN (${part.map(()=>"?").join(",")})`).bind(b.onSale?1:0,...part).run();changed+=r.meta.changes}
 return {ok:true,changed};
}

// ---------- 顧客端頻率限制（固定時間窗，IP 只存雜湊） ----------
const LIMITS={order:{max:5,windowSec:600,msg:"送出次數太頻繁，請 10 分鐘後再試。"},lookup:{max:60,windowSec:600,msg:"查詢次數太頻繁，請稍後再試。"},game:{max:20,windowSec:600,msg:"遊戲次數太頻繁，請 10 分鐘後再玩。"}} as const;
async function ipHash(env:Env,request:Request){return sha256(`ip|${env.INVENTORY_TOKEN}|${request.headers.get("CF-Connecting-IP")??"unknown"}`)}
async function rateLimit(env:Env,request:Request,bucket:keyof typeof LIMITS){
 const L=LIMITS[bucket],ip=request.headers.get("CF-Connecting-IP")??"unknown";
 const keyHash=await sha256(`rl|${env.INVENTORY_TOKEN}|${ip}`);
 const now=Math.floor(Date.now()/1000),win=now-now%L.windowSec;
 const r=await env.DB.prepare("INSERT INTO rate_limits (bucket,key_hash,window_start,count) VALUES (?,?,?,1) ON CONFLICT(bucket,key_hash,window_start) DO UPDATE SET count=count+1 RETURNING count").bind(bucket,keyHash,win).first<{count:number}>();
 if(Math.random()<0.02)await env.DB.prepare("DELETE FROM rate_limits WHERE window_start<?").bind(now-86400).run(); // 只清除一天前的計數紀錄
 if((r?.count??0)>L.max)throw new HttpError(429,L.msg);
}

// ---------- 釣蝦遊戲與優惠券 ----------
// 固定 30 秒不限捕獲數，以難度計分；2000 分以上可每日扭蛋，台灣時間當日有效。
// 遊戲在前端進行，伺服器只能做合理性檢查（開局時間、最短／最長時間、單局只能領一次、IP 限額），無法完全防止腳本作弊；折扣金額固定且小，風險有限。
// 海鮮與工具的適合度決定每隻積分；後端依開局工具重算，不接受客戶端自訂倍率。
const TARGETS={shrimp:{goal:COUPON_SCORE_MIN,seconds:GAME_SECONDS},crab:{goal:COUPON_SCORE_MIN,seconds:GAME_SECONDS},lobster:{goal:COUPON_SCORE_MIN,seconds:GAME_SECONDS}} as const;
const TOOLS=["rod","net"] as const;
type Target=keyof typeof TARGETS;
const GAME={seconds:TARGETS.shrimp.seconds,target:TARGETS.shrimp.goal,graceSec:15},COUPON={discount:10,minTotal:1000};
async function gameStart(env:Env,request:Request,b:any){
 const target=(b?.target??"shrimp") as Target,tool=b?.tool??"rod";
 if(!Object.hasOwn(TARGETS,target)||!(TOOLS as readonly string[]).includes(tool))throw new HttpError(400,"遊戲資料不正確");
 const nickname=typeof b?.nickname==='string'?b.nickname.trim().normalize('NFKC'):'';
 if([...nickname].length>12||/[<>\u0000-\u001f\u007f]/.test(nickname))throw new HttpError(400,'排行榜暱稱請填寫 12 字內，勿使用特殊控制符號');
 if(nickname&&(typeof b.playerId!=='string'||!/^[A-Za-z0-9_-]{20,64}$/.test(b.playerId)))throw new HttpError(400,'玩家識別資料不正確，請重新整理');
 await rateLimit(env,request,"game");
 const id=randomToken(24),now=Math.floor(Date.now()/1000);
 await env.DB.prepare("INSERT INTO game_sessions (id_hash,ip_hash,started_at,target,tool,nickname,player_hash,difficulty,rule_version) VALUES (?,?,?,?,?,?,?,?,?)").bind(await sha256(id),await ipHash(env,request),now,target,tool,nickname,typeof b.playerId==='string'&&/^[A-Za-z0-9_-]{20,64}$/.test(b.playerId)?await sha256('player|'+b.playerId):'','normal',GAME_RULE_VERSION).run();
 if(Math.random()<0.02)await env.DB.prepare("DELETE FROM game_sessions WHERE started_at<?").bind(now-86400).run();
 const t=TARGETS[target];
 return {gameId:id,seconds:t.seconds,target:t.goal,couponScoreMin:COUPON_SCORE_MIN,kind:target,tool,pointsPerCatch:pointsPerCatch(target,tool as GameTool),ruleVersion:GAME_RULE_VERSION};
}
async function gameFinish(env:Env,request:Request,b:any){
 if(typeof b.gameId!=="string"||!/^[A-Za-z0-9_-]{20,64}$/.test(b.gameId)||!Number.isSafeInteger(b.caught)||b.caught<0)throw new HttpError(400,"遊戲資料不正確");
 const idh=await sha256(b.gameId),ip=await ipHash(env,request),now=Math.floor(Date.now()/1000);
 const g=await env.DB.prepare("SELECT * FROM game_sessions WHERE id_hash=?").bind(idh).first<any>();
 if(!g||g.ip_hash!==ip)throw new HttpError(404,"找不到這局遊戲，請重新開始");
 if(g.finished)throw new HttpError(409,"這局已經結束了，請再玩一局");
 if(g.rule_version!==GAME_RULE_VERSION)throw new HttpError(409,"玩法已更新，請重新整理後再玩一局");
 const el=now-g.started_at,T=TARGETS[(g.target in TARGETS?g.target:"shrimp") as Target];
 if(el>T.seconds+GAME.graceSec){await env.DB.prepare("UPDATE game_sessions SET finished=1 WHERE id_hash=?").bind(idh).run();throw new HttpError(409,"這局已逾時，請再玩一局")}
 if(el<GAME_SECONDS)throw new HttpError(400,"每局固定 30 秒，請等倒數結束後結算");
 const boots=b.boots??0;
 if(!Number.isSafeInteger(boots)||boots<0)throw new HttpError(400,"鞋子次數不正確");
 const score=gameScore(g.target as Target,g.tool as GameTool,b.caught,boots);
 if(!Number.isSafeInteger(score))throw new HttpError(400,"遊戲分數不正確");
 const passed=score>=COUPON_SCORE_MIN;
 // 一局只記錄一次成績；達標只取得資格，發券另由門市核對。
 const statements=[env.DB.prepare("UPDATE game_sessions SET finished=1,caught=?,final_score=?,finished_at=? WHERE id_hash=? AND finished=0").bind(b.caught,score,nowIso(),idh)];
 if(b.caught>0&&g.nickname&&g.player_hash)statements.push(env.DB.prepare('INSERT INTO game_scores (id,player_hash,nickname,target,tool,elapsed_sec,created_at,difficulty,rule_version,score,caught) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE changes()=1').bind(idh,g.player_hash,g.nickname,g.target,g.tool,GAME_SECONDS,nowIso(),g.difficulty,GAME_RULE_VERSION,score,b.caught));
 const [r]=await env.DB.batch(statements);
 if(!r.meta.changes)throw new HttpError(409,"這局已經結束了，請再玩一局");
 return {won:passed,eligible:passed,score,caught:b.caught};
}
const checkCode=(c:unknown)=>{if(typeof c!=="string"||!/^SHRIMP-[A-Za-z0-9_-]{20,40}$/.test(c))throw new HttpError(400,"優惠碼格式不正確");return c};
async function loadCoupon(env:Env,code:string){
 const c=await env.DB.prepare("SELECT * FROM coupons WHERE code_hash=?").bind(await sha256(code)).first<any>();
 if(!c)throw new HttpError(404,"優惠券不存在");
 if(c.used_order_id)throw new HttpError(409,"優惠券已使用過");
 if(c.expires_at<=nowIso())throw new HttpError(409,"優惠券已過期");
 return c;
}
async function couponCheck(env:Env,b:any){
 if(b.channel&&b.channel!=='shop')throw new HttpError(400,COUPON_RULE);
 const c=await loadCoupon(env,checkCode(b.code));
 return {valid:true,discount:c.discount,minTotal:c.min_total,expiresAt:c.expires_at,scope:COUPON_SCOPE,restrictions:COUPON_RULE};
}

// ---------- 記帳匯出（對應 Google 試算表「每日收支紀錄」欄位順序） ----------
// 每天一列「網站收入」（已扣優惠券的實收），另一列「進貨支出 網站訂單成本」；已取消訂單不計。公式欄位留空，交由試算表第一列函數延伸。
const LEDGER_COLS=["項次","收支(每日)","日期","收支","會計項目","內容","備註 ","數量","單價","員工姓名","小計","稅金","總計","金額計算","客戶/廠商","記錄人","公司名稱","聯絡人","統編","付款方式","郵局/銀行","年月 ","年月日 ","入帳日","金流備註","年月","收支","員工薪資"];
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
function ledgerRow(f:{cat:string;content:string;date:string;note:string;amount:number;recorder:string;party:string}){
 const r=Array(LEDGER_COLS.length).fill("");
 r[1]=`${f.cat} ${f.content}`;r[2]=f.date.replace(/-/g,"");r[4]=f.cat;r[5]=f.content;r[6]=f.note;r[7]="1";r[8]=String(f.amount);r[14]=f.party;r[15]=f.recorder;
 return r;
}
export async function bookkeepingExport(env:Env,actor:Actor,url:URL){
 const from=url.searchParams.get("from")??"",to=url.searchParams.get("to")??"";
 if(!DATE_RE.test(from)||!DATE_RE.test(to)||from>to)throw new HttpError(400,"請選擇正確的日期區間");
 if((Date.parse(to)-Date.parse(from))/864e5>92)throw new HttpError(400,"一次最多匯出 93 天");
 const {results:orders}=await env.DB.prepare("SELECT id,sale_date,total,COALESCE(subtotal,total) AS subtotal,discount,status FROM orders WHERE sale_date BETWEEN ? AND ? AND status<>'已取消' ORDER BY sale_date").bind(from,to).all<any>();
 const {results:lines}=await env.DB.prepare(`SELECT oi.order_id,oi.qty,oi.unit_cost,i.cost_num AS cur_cost,oi.name FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN inventory i ON i.id=oi.item_id
  WHERE o.sale_date BETWEEN ? AND ? AND o.status<>'已取消'`).bind(from,to).all<any>();
 const recorder=actor.kind==="user"?actor.username:"管理密碼";
 const byDay=new Map<string,any>();
 for(const o of orders){const d=byDay.get(o.sale_date)??{date:o.sale_date,orders:0,pending:0,subtotal:0,discount:0,couponOrders:0,total:0,cost:0,costEstimatedLines:0,costMissingLines:0,missingNames:[] as string[]};
  d.orders++;if(o.status!=="已完成")d.pending++;d.subtotal+=o.subtotal;d.discount+=o.discount;if(o.discount>0)d.couponOrders++;d.total+=o.total;byDay.set(o.sale_date,d)}
 const dayOf=new Map(orders.map(o=>[o.id,o.sale_date]));
 for(const l of lines){const d=byDay.get(dayOf.get(l.order_id));if(!d)continue;
  if(l.unit_cost!==null&&l.unit_cost!==undefined)d.cost+=l.unit_cost*l.qty;
  else if(l.cur_cost!==null&&l.cur_cost!==undefined){d.cost+=l.cur_cost*l.qty;d.costEstimatedLines++}
  else{d.costMissingLines++;if(!d.missingNames.includes(l.name))d.missingNames.push(l.name)}}
 const days=[...byDay.values()].sort((a,b)=>a.date<b.date?-1:1);
 const rows:string[][]=[];const tag=`網站匯出 ${from}~${to}`;
 for(const d of days){
  const parts=[`網站訂單 ${d.orders} 筆`];
  if(d.discount>0)parts.push(`優惠券 ${d.couponOrders} 筆折 NT$${d.discount}（原價 NT$${d.subtotal}）`);
  if(d.pending)parts.push(`其中 ${d.pending} 筆尚未完成`);
  rows.push(ledgerRow({cat:"網站收入",content:"網站訂單",date:d.date,note:`${parts.join("；")}；${tag}`,amount:d.total,recorder,party:"網站顧客"}));
  const cn=[`網站訂單商品成本（${d.orders} 筆訂單）`];
  if(d.costEstimatedLines)cn.push(`${d.costEstimatedLines} 項以目前成本估算`);
  if(d.costMissingLines)cn.push(`${d.costMissingLines} 項缺成本未計`);
  if(d.cost>0||d.costMissingLines)rows.push(ledgerRow({cat:"進貨支出",content:"網站訂單成本",party:"網站訂單成本",date:d.date,note:`${cn.join("；")}；${tag}`,amount:d.cost,recorder}));
 }
 const {results:prev}=await env.DB.prepare("SELECT from_date,to_date,days,exported_by,exported_at FROM export_log WHERE kind='bookkeeping' AND from_date<=? AND to_date>=? ORDER BY exported_at DESC LIMIT 50").bind(to,from).all<any>();
 const dset=new Set(days.map(d=>d.date));
 const already=[...new Set(prev.flatMap(p=>String(p.days).split(",").filter(x=>dset.has(x))))].sort();
 return {from,to,columns:LEDGER_COLS,days,rows,alreadyExportedDays:already,previousExports:prev.map(p=>({from:p.from_date,to:p.to_date,days:p.days?p.days.split(","):[],by:p.exported_by,at:p.exported_at}))};
}
async function markExported(env:Env,actor:Actor,b:any){
 if(typeof b.from!=="string"||typeof b.to!=="string"||!DATE_RE.test(b.from)||!DATE_RE.test(b.to)||b.from>b.to)throw new HttpError(400,"日期區間不正確");
 const days=Array.isArray(b.days)?b.days.filter((x:unknown)=>typeof x==="string"&&DATE_RE.test(x)&&x>=b.from&&x<=b.to).slice(0,100):[];
 await env.DB.prepare("INSERT INTO export_log (id,kind,from_date,to_date,days,exported_by,exported_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),"bookkeeping",b.from,b.to,days.join(","),actor.kind==="user"?actor.username:"管理密碼",nowIso()).run();
 return {ok:true};
}

// ---------- 訂單 ----------
type OrderLine={id:string;qty:number};
function parseLines(raw:unknown):OrderLine[]{
 if(!Array.isArray(raw)||!raw.length||raw.length>50)throw new HttpError(400,"請選擇商品");
 const m=new Map<string,number>();
 for(const l of raw){if(!l||typeof l.id!=="string"||l.id.length>300||!Number.isSafeInteger(l.qty)||l.qty<=0||l.qty>10000)throw new HttpError(400,"商品數量不正確");m.set(l.id,(m.get(l.id)??0)+l.qty)}
 return [...m].map(([id,qty])=>({id,qty}));
}
async function findOrderByKey(env:Env,key:string){return env.DB.prepare("SELECT * FROM orders WHERE idempotency_key=?").bind(key).first<any>()}
async function orderDetail(env:Env,o:any,{internal}:{internal:boolean}){
 const {results}=await env.DB.prepare("SELECT item_id,name,spec,unit,qty,unit_price FROM order_items WHERE order_id=? ORDER BY name").bind(o.id).all<any>();
 const base={orderNo:o.order_no,status:o.status,customerName:o.customer_name,total:o.total,subtotal:o.subtotal??o.total,discount:o.discount??0,createdAt:o.created_at,updatedAt:o.updated_at,channel:o.channel??"shop",pickupAt:o.pickup_at??"",items:results.map(r=>({...(internal?{id:r.item_id}:{}),name:r.name,spec:r.spec,unit:r.unit,qty:r.qty,unitPrice:r.unit_price,market:!!(o.channel==="dine"&&(r.unit_price===0||r.unit_price===null))}))};
 return internal?{...base,id:o.id,phone:o.phone,note:o.note,source:o.source,createdBy:o.created_by,lookupToken:o.lookup_token}:base;
}
async function createOrder(env:Env,b:any,source:"admin"|"customer",createdBy:string){
 const key=b.idempotencyKey;
 if(typeof key!=="string"||!/^[A-Za-z0-9_-]{16,80}$/.test(key))throw new HttpError(400,"缺少送出識別碼");
 const scopedKey=`${source}:${key}`;
 const prior=await findOrderByKey(env,scopedKey);if(prior)return {order:prior,duplicate:true};
 const name=typeof b.customerName==="string"?b.customerName.trim():"",phone=typeof b.phone==="string"?b.phone.trim():"",note=typeof b.note==="string"?b.note.trim():"";
 if(!name||name.length>40)throw new HttpError(400,"請填寫姓名（40 字內）");
 if(source==="customer"&&!/^[0-9+\-\s]{6,20}$/.test(phone))throw new HttpError(400,"請填寫正確的聯絡電話");
 if(phone.length>20||note.length>300)throw new HttpError(400,"電話或備註過長");
 const lines=parseLines(b.items);
 const ph=lines.map(()=>"?").join(",");
 const {results:prods}=await env.DB.prepare(`SELECT id,name,spec,unit,category,price,cost_num,quantity,on_sale,daily_limit,per_order_max FROM inventory WHERE id IN (${ph})`).bind(...lines.map(l=>l.id)).all<any>();
 const byId=new Map(prods.map(p=>[p.id,p]));
 const saleDate=taipeiDate();
 for(const l of lines){
  const p=byId.get(l.id);
  if(!p||(source==="customer"&&!p.on_sale))throw new HttpError(400,"有商品目前無法訂購");
  if(source==="customer"&&p.per_order_max>0&&l.qty>p.per_order_max)throw new HttpError(409,`「${p.name}」每筆最多 ${p.per_order_max} ${p.unit}`);
  if(p.quantity<l.qty)throw new HttpError(409,`「${p.name}」庫存不足`);
 }
 const id=crypto.randomUUID(),orderNo=`${saleDate.replace(/-/g,"")}-${randomToken(4).toUpperCase().replace(/[^A-Z0-9]/g,"X").slice(0,5)}`,ts=nowIso();
 const subtotal=lines.reduce((s,l)=>s+toInt(byId.get(l.id).price)*l.qty,0);
 // 優惠券（僅顧客下單）：伺服器重新計算小計並檢查門檻；扣券與訂單在同一個交易內完成
 let coupon:any=null;
 const eligibleSubtotal=storeCouponSubtotal(prods,p=>toInt(p.price)*(lines.find(l=>l.id===p.id)?.qty??0));
 if(b.couponCode!==undefined&&b.couponCode!==null&&b.couponCode!==""){
  if(source!=="customer")throw new HttpError(400,"後台訂單不能使用顧客優惠券");
  coupon=await loadCoupon(env,checkCode(b.couponCode));
  if(eligibleSubtotal<coupon.min_total)throw new HttpError(400,`店內商品未滿 NT$${coupon.min_total.toLocaleString("en-US")}，無法使用優惠券。${COUPON_RULE}`);
 }
 const discount=coupon?Math.min(coupon.discount,eligibleSubtotal):0,total=subtotal-discount;
 const guard=(cond:string,...bind:unknown[])=>env.DB.prepare(`INSERT OR REPLACE INTO _guard (id,ok) VALUES (1, CASE WHEN ${cond} THEN 1 ELSE 0 END)`).bind(...bind);
 const stmts:D1PreparedStatement[]=[
  env.DB.prepare("INSERT INTO orders (id,order_no,idempotency_key,lookup_token,source,customer_name,phone,note,status,total,subtotal,discount,coupon_hash,sale_date,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'待處理',?,?,?,?,?,?,?,?)")
   .bind(id,orderNo,scopedKey,randomToken(24),source,name,phone,note,total,subtotal,discount,coupon?.code_hash??"",saleDate,createdBy,ts,ts),
 ];
 if(coupon)stmts.push(
  env.DB.prepare("UPDATE coupons SET used_order_id=? WHERE code_hash=? AND used_order_id IS NULL AND expires_at>?").bind(id,coupon.code_hash,ts),
  guard("changes()=1"),
 );
 for(const l of lines){
  const p=byId.get(l.id);
  stmts.push(
   env.DB.prepare(`UPDATE inventory SET quantity=quantity-?, tracked=1 WHERE id=? AND quantity>=?${source==="customer"?" AND on_sale=1":""}`).bind(l.qty,l.id,l.qty),
   guard("changes()=1"),
   env.DB.prepare("INSERT INTO daily_sales (item_id,sale_date,qty) VALUES (?,?,?) ON CONFLICT(item_id,sale_date) DO UPDATE SET qty=qty+excluded.qty").bind(l.id,saleDate,l.qty),
   guard("(SELECT daily_limit FROM inventory WHERE id=?)=0 OR (SELECT qty FROM daily_sales WHERE item_id=? AND sale_date=?)<=(SELECT daily_limit FROM inventory WHERE id=?)",l.id,l.id,saleDate,l.id),
   env.DB.prepare("INSERT INTO order_items (order_id,item_id,name,spec,unit,qty,unit_price,unit_cost) VALUES (?,?,?,?,?,?,?,?)").bind(id,l.id,p.name,p.spec,p.unit,l.qty,toInt(p.price),p.cost_num??null),
  );
 }
 try{await env.DB.batch(stmts)}
 catch(e){
  const again=await findOrderByKey(env,scopedKey);if(again)return {order:again,duplicate:true};
  // 交易已整批回滾：判斷是庫存或每日限量不足
  const {results:now}=await env.DB.prepare(`SELECT i.id,i.name,i.quantity,i.daily_limit,COALESCE(d.qty,0) AS sold FROM inventory i LEFT JOIN daily_sales d ON d.item_id=i.id AND d.sale_date=? WHERE i.id IN (${ph})`).bind(saleDate,...lines.map(l=>l.id)).all<any>();
  if(coupon){const c=await env.DB.prepare("SELECT used_order_id,expires_at FROM coupons WHERE code_hash=?").bind(coupon.code_hash).first<any>();if(c?.used_order_id)throw new HttpError(409,"優惠券已使用過");if(c&&c.expires_at<=nowIso())throw new HttpError(409,"優惠券已過期")}
  for(const l of lines){const n=now.find(x=>x.id===l.id);if(!n)continue;
   if(n.quantity<l.qty)throw new HttpError(409,`「${n.name}」庫存不足`);
   if(n.daily_limit>0&&n.sold+l.qty>n.daily_limit)throw new HttpError(409,`「${n.name}」已達今日限量`);}
  console.error("order batch failed",e);throw new HttpError(409,"訂單未成立，請重新確認數量後再送出");
 }
 return {order:(await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(id).first<any>()),duplicate:false};
}
async function cancelOrder(env:Env,id:string){
 const o=await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(id).first<any>();
 if(!o)throw new HttpError(404,"找不到訂單");
 if(o.status==="已取消")return {alreadyCancelled:true};
 if(o.status==="已完成")throw new HttpError(409,"已完成的訂單不能取消");
 const ts=nowIso();
 try{await env.DB.batch([
  env.DB.prepare("UPDATE orders SET status='已取消',restocked=1,updated_at=? WHERE id=? AND restocked=0 AND status NOT IN ('已取消','已完成')").bind(ts,id),
  env.DB.prepare("INSERT OR REPLACE INTO _guard (id,ok) VALUES (1, CASE WHEN changes()=1 THEN 1 ELSE 0 END)"),
  env.DB.prepare("UPDATE inventory SET quantity=quantity+(SELECT qty FROM order_items WHERE order_id=? AND item_id=inventory.id) WHERE id IN (SELECT item_id FROM order_items WHERE order_id=?)").bind(id,id),
  env.DB.prepare("UPDATE daily_sales SET qty=MAX(0,qty-(SELECT qty FROM order_items WHERE order_id=? AND item_id=daily_sales.item_id)) WHERE sale_date=? AND item_id IN (SELECT item_id FROM order_items WHERE order_id=?)").bind(id,o.sale_date,id),
 ])}catch{
  const n=await env.DB.prepare("SELECT status FROM orders WHERE id=?").bind(id).first<any>();
  if(n?.status==="已取消")return {alreadyCancelled:true};throw new HttpError(409,"取消失敗，請重新整理");
 }
 return {alreadyCancelled:false};
}
async function setStatus(env:Env,id:string,status:string){
 if(!STATUSES.includes(status as any)||status==="已取消")throw new HttpError(400,"狀態不正確");
 const r=await env.DB.prepare("UPDATE orders SET status=?,updated_at=? WHERE id=? AND status NOT IN ('已取消')").bind(status,nowIso(),id).run();
 if(!r.meta.changes)throw new HttpError(409,"訂單不存在或已取消");return {ok:true};
}

// ---------- 帳號 ----------
async function listUsers(env:Env){
 const {results}=await env.DB.prepare("SELECT id,username,display_name,role,active,created_at FROM users WHERE deleted_at IS NULL ORDER BY created_at").all<any>();
 return {users:results.map(u=>({id:u.id,username:u.username,displayName:u.display_name,role:u.role,active:!!u.active,createdAt:u.created_at}))};
}
async function insertUser(env:Env,b:any,onlyIfEmpty:boolean){
 const username=checkUsername(b.username),password=checkPassword(b.password),role:Role=onlyIfEmpty?"admin":(b.role==="admin"?"admin":"staff");
 const displayName=typeof b.displayName==="string"?b.displayName.slice(0,40):"";
 const salt=randomToken(16),hash=await pbkdf2(password,salt,PBKDF2_ITER),id=crypto.randomUUID();
 const sql=`INSERT INTO users (id,username,display_name,role,pw_hash,pw_salt,pw_iter,created_at) SELECT ?,?,?,?,?,?,?,?${onlyIfEmpty?" WHERE NOT EXISTS (SELECT 1 FROM users)":""}`;
 let r;try{r=await env.DB.prepare(sql).bind(id,username,displayName,role,hash,salt,PBKDF2_ITER,nowIso()).run()}catch{throw new HttpError(409,"帳號已存在")}
 if(!r.meta.changes)throw new HttpError(409,"已經有管理員，請改用帳號登入");
 return {id,username,role};
}
async function updateUser(env:Env,actor:Actor,id:string,b:any){
 const u=await env.DB.prepare("SELECT * FROM users WHERE id=? AND deleted_at IS NULL").bind(id).first<any>();if(!u)throw new HttpError(404,"找不到帳號");
 const sets:string[]=[],binds:unknown[]=[];let revoke=false;
 if(b.displayName!==undefined){sets.push("display_name=?");binds.push(checkDisplayName(b.displayName))}
 if(b.username!==undefined){const n=checkUsername(typeof b.username==="string"?b.username.trim():b.username);
  if(n!==u.username){if(await env.DB.prepare("SELECT 1 FROM users WHERE username=?").bind(n).first())throw new HttpError(409,"帳號已被使用（含已刪除的帳號）");sets.push("username=?");binds.push(n)}}
 if(b.role!==undefined){if(!["admin","staff"].includes(b.role))throw new HttpError(400,"角色不正確");sets.push("role=?");binds.push(b.role);revoke=true}
 if(b.active!==undefined){if(typeof b.active!=="boolean")throw new HttpError(400,"格式不正確");sets.push("active=?");binds.push(b.active?1:0);if(!b.active)revoke=true}
 if(b.password!==undefined){const p=checkPassword(b.password),salt=randomToken(16);sets.push("pw_hash=?,pw_salt=?,pw_iter=?");binds.push(await pbkdf2(p,salt,PBKDF2_ITER),salt,PBKDF2_ITER);revoke=true}
 if(!sets.length)throw new HttpError(400,"沒有要更新的欄位");
 const demoting=u.role==="admin"&&u.active&&((b.role&&b.role!=="admin")||b.active===false);
 if(demoting){const n=(await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1").first<{n:number}>())!.n;if(n<=1)throw new HttpError(409,"至少需保留一位啟用中的管理員")}
 if(revoke)sets.push("token_version=token_version+1");
 try{await env.DB.batch([
  env.DB.prepare(`UPDATE users SET ${sets.join(",")} WHERE id=? AND deleted_at IS NULL`).bind(...binds,id),
  ...(revoke?[env.DB.prepare("UPDATE sessions SET revoked=1 WHERE user_id=?").bind(id)]:[]),
 ]);}catch(e){if(sets.includes("username=?")&&/UNIQUE/i.test(String((e as Error)?.message??e)))throw new HttpError(409,"帳號已被使用（含已刪除的帳號）");throw e}
 return {ok:true,selfRevoked:revoke&&actor.kind==="user"&&actor.id===id};
}
// 軟刪除：保留資料列與歷史紀錄，只標記 deleted_at、停用並讓所有登入失效；已刪除帳號不會出現在清單，也不能登入。
async function deleteUser(env:Env,actor:Actor,id:string){
 const u=await env.DB.prepare("SELECT * FROM users WHERE id=? AND deleted_at IS NULL").bind(id).first<any>();if(!u)throw new HttpError(404,"找不到帳號");
 if(actor.kind==="user"&&actor.id===id)throw new HttpError(409,"不能刪除自己的帳號");
 const owner=(await env.DB.prepare("SELECT value FROM settings WHERE key='ledger_owner'").first<{value:string}>())?.value;
 if(owner&&owner===id)throw new HttpError(409,"此帳號是記帳的負責人，請先在記帳解除「只限負責人」再刪除");
 const stmts=[
  env.DB.prepare("UPDATE users SET deleted_at=?,active=0,token_version=token_version+1 WHERE id=? AND deleted_at IS NULL").bind(nowIso(),id),
  env.DB.prepare("UPDATE sessions SET revoked=1 WHERE user_id=?").bind(id),
 ];
 if(u.role==="admin"&&u.active){
  // 與更新放在同一個交易：若刪除後沒有任何啟用中的管理員，寫入 ok=0 觸發 _guard 的 CHECK 讓整批回滾
  stmts.push(env.DB.prepare("INSERT OR REPLACE INTO _guard (id,ok) SELECT 1, CASE WHEN EXISTS (SELECT 1 FROM users WHERE role='admin' AND active=1 AND deleted_at IS NULL) THEN 1 ELSE 0 END"));
 }
 try{await env.DB.batch(stmts)}catch(e){if(String((e as Error)?.message??e).includes("CHECK"))throw new HttpError(409,"至少需保留一位啟用中的管理員");throw e}
 return {ok:true};
}

// ---------- 路由 ----------
async function route(request:Request,env:Env,url:URL):Promise<unknown>{
 const p=url.pathname,m=request.method;
 // 顧客端（免登入）：只回傳可售商品的名稱／規格／售價／可訂數量
 if(p==="/api/public/menu"&&m==="GET"){
  const d=taipeiDate();
  const units=await getUnits(env);
  const {results}=await env.DB.prepare("SELECT i.*,COALESCE(s.qty,0) AS sold FROM inventory i LEFT JOIN daily_sales s ON s.item_id=i.id AND s.sale_date=? WHERE i.on_sale=1 ORDER BY i.category,i.name").bind(d).all<any>();
  return {items:results.map(r=>{let a=Math.max(0,r.quantity);if(r.daily_limit>0)a=Math.min(a,Math.max(0,r.daily_limit-r.sold));if(r.per_order_max>0)a=Math.min(a,r.per_order_max);const u=autoUnit(units,r);return {id:r.id,name:r.name,spec:r.spec,unit:r.unit,category:r.category,price:r.price,available:a,displayUnit:u?pubUnit(u):null,imageUrl:r.image_url??""}}),
   units:units.filter(u=>u.active).map(pubUnit),game:{seconds:GAME.seconds,target:GAME.target,targets:TARGETS,tools:TOOLS,discount:COUPON.discount,minTotal:COUPON.minTotal}};
 }
 if(p==="/api/public/dine-catalog"&&m==="GET")return getCatalog(env);
 if(p==="/api/public/dine-menu"&&m==="GET")return publicDineMenu(env);
 const dp=p.match(/^\/api\/public\/dine-photos\/([0-9a-f-]{36})$/);
 if(dp&&m==="GET")return publicDinePhoto(env,dp[1]);
 if(p==="/api/public/orders"&&m==="POST"){
  await rateLimit(env,request,"order");
  const body=await readJson(request);
  if(body.couponCode&&body.channel&&body.channel!=='shop')throw new HttpError(400,COUPON_RULE);
  if(body.channel&&!['shop','dine'].includes(body.channel))throw new HttpError(400,'此處僅接受店內商品訂單，團購請使用團購服務');
  const {order}=body.channel==="dine"?await createDineOrder(env,body):await createOrder(env,body,"customer","顧客");
  return {orderNo:order.order_no,lookupToken:order.lookup_token,status:order.status,total:order.total,discount:order.discount??0,channel:order.channel??"shop",pickupAt:order.pickup_at??""};
 }
 if(p==="/api/public/game/start"&&m==="POST")return gameStart(env,request,await readJson(request).catch(()=>({})));
 if(p==="/api/public/game/finish"&&m==="POST")return gameFinish(env,request,await readJson(request));
 if(p==='/api/public/game/vouchers/claim'&&m==='POST'){await rateLimit(env,request,'lookup');return claimGameVoucher(env,await readJson(request))}
 if(p==='/api/public/game/vouchers/status'&&m==='POST'){await rateLimit(env,request,'lookup');return gameVoucherStatus(env,await readJson(request))}
 if(p==='/api/public/game/leaderboard'&&m==='GET'){
  await rateLimit(env,request,'lookup');
  const target=url.searchParams.get('target');
  if(target&&target!=='all'&&!Object.hasOwn(TARGETS,target))throw new HttpError(400,'排行榜分類不正確');
  return gameLeaderboard(env.DB);
 }
 if(p==="/api/public/coupons/check"&&m==="POST"){await rateLimit(env,request,"lookup");return couponCheck(env,await readJson(request))}
 const lk=p.match(/^\/api\/public\/orders\/([A-Za-z0-9_-]{20,64})$/);
 if(lk&&m==="GET"){
  await rateLimit(env,request,"lookup");
  const o=await env.DB.prepare("SELECT * FROM orders WHERE lookup_token=?").bind(lk[1]).first<any>();
  if(!o)throw new HttpError(404,"查無此訂單");return {order:await orderDetail(env,o,{internal:false})};
 }
 // 登入／首位管理員
 if(p==="/api/auth/login"&&m==="POST"){
  const b=await readJson(request);
  const u=typeof b.username==="string"?await env.DB.prepare("SELECT * FROM users WHERE username=? AND deleted_at IS NULL").bind(b.username.toLowerCase()).first<any>():null;
  const pw=typeof b.password==="string"?b.password.slice(0,200):"";
  const ok=u?await sameSecret(await pbkdf2(pw,u.pw_salt,u.pw_iter),u.pw_hash):(await pbkdf2(pw,"x",PBKDF2_ITER),false);
  if(!u||!ok||!u.active)throw new HttpError(401,"帳號或密碼不正確");
  return {token:await createSession(env,u.id,u.token_version),user:{username:u.username,role:u.role,displayName:u.display_name}};
 }
 if(p==="/api/auth/status"&&m==="GET")return {needsBootstrap:await userCount(env)===0};
 // 記帳代理人專用憑證（選用，未設定 LEDGER_AGENT_TOKEN 就完全停用）：只能 GET／POST /api/ledger/entries，其他路徑一律拒絕
 if(await isLedgerAgent(request,env)){
  if(p==="/api/ledger/entries"&&(m==="GET"||m==="POST"))return ledgerAgentEntries(request,env,url);
  throw new HttpError(403,"此憑證只能新增與查詢記帳明細");
 }
 const actor=await authenticate(request,env);
 if(p.startsWith('/api/game-vouchers'))return gameVoucherAdmin(env,requireRole(actor,"admin","staff"),url,m,m==='POST'?await readJson(request):{});
 if(p==="/api/auth/bootstrap"&&m==="POST"){
  if(actor?.kind!=="legacy")throw new HttpError(403,"只有在尚未建立帳號時，才能用原管理密碼建立第一位管理員");
  const u=await insertUser(env,await readJson(request),true);
  return {user:u};
 }
 if(p==="/api/auth/logout"&&m==="POST"){
  const h=request.headers.get("Authorization")??"";if(h.startsWith("Bearer "))await env.DB.prepare("UPDATE sessions SET revoked=1 WHERE id=?").bind(await sha256(h.slice(7))).run();return {ok:true};
 }
 if(p==="/api/me"&&m==="GET"){const a=requireRole(actor,"admin","staff");return {role:a.role,legacy:a.kind==="legacy",username:a.kind==="user"?a.username:null,needsBootstrap:a.kind==="legacy"&&await userCount(env)===0}}
 if(p==="/api/settings/legacy-token"){
  const a=requireRole(actor,"admin");
  if(m==="GET")return {enabled:await legacyEnabled(env)};
  if(m==="POST"){const b=await readJson(request);if(typeof b.enabled!=="boolean")throw new HttpError(400,"格式不正確");
   if(b.enabled&&a.kind!=="user")throw new HttpError(403,"請以管理員帳號重新啟用");
   if(!b.enabled&&await userCount(env)===0)throw new HttpError(409,"請先建立第一位管理員，再停用原管理密碼");
   await env.DB.prepare("INSERT INTO settings (key,value,updated_at,updated_by) VALUES ('legacy_token_enabled',?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(b.enabled?"1":"0",nowIso(),a.kind==="user"?a.username:"管理密碼").run();
   return {enabled:b.enabled};}
 }
 if(p==="/api/inventory"){
  const a=requireRole(actor,"admin","staff");
  if(m==="GET")return getInventory(env);
  if(m==="POST")return postInventory(env,a,await readJson(request));
 }
 if(p==="/api/products"&&m==="GET")return listProducts(env,requireRole(actor,"admin","staff"));
 if(p==="/api/display-units"&&m==="GET"){requireRole(actor,"admin","staff");return {units:(await getUnits(env)).map(u=>({...u,active:!!u.active}))}}
 const du=p.match(/^\/api\/display-units\/([a-z0-9-]{1,40})$/);
 if(du&&m==="PATCH"){requireRole(actor,"admin");return updateUnit(env,du[1],await readJson(request))}
 if(p==="/api/products/photos"&&m==="POST")return uploadDinePhoto(request,env,requireRole(actor,"admin","staff")); // 商品照片沿用 dine_photos 儲存
 if(p==="/api/products/bulk-on-sale"&&m==="POST"){requireRole(actor,"admin","staff");return bulkOnSale(env,await readJson(request))}
 const pm=p.match(/^\/api\/products\/(.{1,300})$/);
 if(pm&&m==="PATCH"){
  const a=requireRole(actor,"admin","staff"),b=await readJson(request);
  if(a.role!=="admin"&&(b.cost!==undefined||b.costNum!==undefined))throw new HttpError(403,"成本僅限管理員編輯");
  return updateProduct(env,decodeURIComponent(pm[1]),b);
 }
 if(p==="/api/orders"&&m==="GET"){
  requireRole(actor,"admin","staff");
  const st=url.searchParams.get("status");
  const q=st&&STATUSES.includes(st as any)?env.DB.prepare("SELECT * FROM orders WHERE status=? ORDER BY created_at DESC LIMIT 200").bind(st):env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 200");
  const {results}=await q.all<any>();
  return {orders:await Promise.all(results.map(o=>orderDetail(env,o,{internal:true})))};
 }
 if(p==="/api/orders"&&m==="POST"){
  const a=requireRole(actor,"admin","staff");
  const {order,duplicate}=await createOrder(env,await readJson(request),"admin",a.kind==="user"?a.username:"管理密碼");
  return {order:await orderDetail(env,order,{internal:true}),duplicate};
 }
 const om=p.match(/^\/api\/orders\/([0-9a-f-]{36})\/(cancel|status)$/);
 if(om&&m==="POST"){
  requireRole(actor,"admin","staff");
  if(om[2]==="cancel")return cancelOrder(env,om[1]);
  return setStatus(env,om[1],(await readJson(request)).status);
 }
 if(p==="/api/dine-catalog")return catalogAdmin(request,env,actor);
 if(p==="/api/dine-menu"||p.startsWith("/api/dine-menu/"))return dineAdminRoute(request,env,url,actor,readJson);
 if(p.startsWith("/api/ledger/"))return ledgerRoute(request,env,url,actor);
 if(p.startsWith("/api/groupbuy/"))return groupbuyRoute(request,env as GroupbuyEnv,url,requireRole(actor,"admin","staff"),readJson);
 if(p==="/api/export/bookkeeping"&&m==="GET")return bookkeepingExport(env,requireRole(actor,"admin"),url);
 if(p==="/api/export/bookkeeping/mark"&&m==="POST"){const a=requireRole(actor,"admin");return markExported(env,a,await readJson(request))}
 if(p==="/api/users"&&m==="GET"){requireRole(actor,"admin");return listUsers(env)}
 if(p==="/api/users"&&m==="POST"){const a=requireRole(actor,"admin");if(a.kind==="legacy"&&await userCount(env)===0)throw new HttpError(403,"請先建立第一位管理員");return {user:await insertUser(env,await readJson(request),false)}}
 const um=p.match(/^\/api\/users\/([0-9a-f-]{36})$/);
 if(um&&m==="PATCH"){const a=requireRole(actor,"admin");return updateUser(env,a,um[1],await readJson(request))}
 const ud=p.match(/^\/api\/users\/([0-9a-f-]{36})\/delete$/);
 if(ud&&m==="POST"){const a=requireRole(actor,"admin");return deleteUser(env,a,ud[1])}
 throw new HttpError(404,"Not found");
}

export default {
 /** 每日排程：刪除超過 2 年的單據照片（只刪照片內容，紀錄保留） */
 async scheduled(_c:ScheduledController,env:Env,ctx:ExecutionContext){ctx.waitUntil(import("./ledger-recon").then(m=>m.purgeOldReceipts(env)).then(r=>console.log("receipts purge",JSON.stringify(r))))},
 async fetch(request:Request,env:Env):Promise<Response>{
 const origin=request.headers.get("Origin");
 const headers=new Headers({"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin","X-Content-Type-Options":"nosniff"});
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(!env.ALLOWED_ORIGIN||!env.INVENTORY_TOKEN||env.INVENTORY_TOKEN.length<8||!env.DB)return reply({error:"後端設定尚未完成"},503);
 const allowed=isAllowedOrigin(origin,env.ALLOWED_ORIGIN);
 if(origin&&!allowed)return reply({error:"不允許此網站來源"},403);
 if(origin&&allowed)headers.set("Access-Control-Allow-Origin",origin);
 const url=new URL(request.url);
 if(!url.pathname.startsWith("/api/"))return reply({error:"Not found"},404);
 if(request.method==="OPTIONS"){
  headers.set("Access-Control-Allow-Methods","GET, POST, PUT, PATCH, OPTIONS");
  headers.set("Access-Control-Allow-Headers","Authorization, Content-Type");
  headers.set("Access-Control-Max-Age","600");
  return new Response(null,{status:204,headers});
 }
 try{const out=await route(request,env,url);
  // 單據照片等二進位回應：沿用 CORS 標頭直接回傳
  if(out instanceof Response){const h=new Headers(out.headers);const ao=headers.get("Access-Control-Allow-Origin");if(ao){h.set("Access-Control-Allow-Origin",ao);h.set("Vary","Origin")}return new Response(out.body,{status:out.status,headers:h})}
  return reply(out)}
 catch(e){if(e instanceof HttpError)return reply({error:e.message,...e.extra},e.status);console.error(e);return reply({error:"資料庫目前無法使用，請稍後再試"},503)}
}};
