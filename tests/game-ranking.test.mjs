// Local D1 only. Run after tests/api.test.mjs on its isolated seeded database.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const base=process.env.API??'http://127.0.0.1:8787';
assert.ok(new URL(base).hostname==='127.0.0.1','Use a local test database only');
const key=()=>crypto.randomUUID();
const hash=async s=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))).toString('base64url');
const sql=command=>execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','execute','DB','--local','--persist-to',process.env.PERSIST??'.wrangler/ranking-tests','--command',command],{stdio:'ignore'});
const ip='192.0.2.151';
async function api(path,body,token){const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','CF-Connecting-IP':ip,...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()}}
const start=async(nickname,playerId=key(),target='shrimp',tool='net')=>{
 const r=await api('/api/public/game/start',{target,tool,nickname,playerId});assert.equal(r.status,200,JSON.stringify(r.data));return r.data;
};
async function age(game,seconds){sql(`UPDATE game_sessions SET started_at=CAST(strftime('%s','now') AS INTEGER)-${seconds} WHERE id_hash='${await hash(game.gameId)}'`)}
const finish=(g,caught=6)=>api('/api/public/game/finish',{gameId:g.gameId,caught});
const board=async(target)=>(await api('/api/public/game/leaderboard'+(target?'?target='+target:''))).data.entries;
assert.equal((await api('/api/public/game/start',{target:'__proto__'})).status,400);
for(const tool of ['tongs','cage'])assert.equal((await api('/api/public/game/start',{tool})).status,400,'removed tools cannot start a game');
assert.equal((await api('/api/public/game/start',{nickname:'<script>',playerId:key()})).status,400);
assert.equal((await api('/api/public/game/leaderboard?target=unknown')).status,400);
const player=key(),g=await start('小蝦高手',player);
assert.equal((await finish(g)).status,400,'too fast cannot rank');
assert.equal((await board()).length,0);
await age(g,30);
const concurrent=await Promise.all([finish(g),finish(g),finish(g)]);
assert.equal(concurrent.filter(r=>r.status===200).length,1,'only one finish claims score and coupon');
let entries=await board();assert.equal(entries.length,1);assert.equal(entries[0].nickname,'小蝦高手');
assert.deepEqual(Object.keys(entries[0]).sort(),['achievedAt','nickname','rank','target','seconds','tool','score','caught'].sort(),'public response has no player, IP, session or coupon identifiers');
const faster=await start('小蝦高手',player,'shrimp','rod');await age(faster,30);assert.equal((await finish(faster)).status,200);
entries=await board();assert.equal(entries.length,1,'one personal best across every target');assert.equal(entries[0].score,1500,"harder tool earns more points");
const crossTarget=await start('小蝦高手',player,'lobster','net');await age(crossTarget,30);assert.equal((await finish(crossTarget)).status,200);
entries=await board();assert.equal(entries.length,1);assert.equal(entries[0].score,1860);assert.equal(entries[0].target,'lobster');assert.equal(entries[0].tool,'net');
const loss=await start('');await age(loss,30);assert.equal((await finish(loss,1)).data.won,false);await age(loss,30);assert.equal((await finish(loss)).status,409,'failed session cannot be upgraded later');
const anonymous=await start('');await age(anonymous,30);const won=await finish(anonymous,19);assert.equal(won.data.eligible,true);assert.equal(won.data.coupon,undefined);assert.equal((await board()).length,1,'blank nickname does not publish a score');
const limited=await start('照常排名');await age(limited,30);const overLimit=await finish(limited,19);assert.equal(overLimit.status,200);assert.equal(overLimit.data.won,true);assert.equal(overLimit.data.coupon,undefined);assert.equal((await board()).length,2,'coupon rate limit does not discard valid rankings');
assert.deepEqual(await board('lobster'),await board(),'legacy target links also return the unified board');
// Ranking order, ties and top-ten boundary, with local fixture scores only.
sql(`INSERT INTO game_scores(id,player_hash,nickname,target,tool,elapsed_sec,created_at,rule_version,score,caught,difficulty) VALUES ${Array.from({length:12},(_,i)=>`('fixture-v11-${i}','fixture-player-${i}','測試玩家${i}','${['shrimp','crab','lobster'][i%3]}','net',30,'2026-11-24T00:00:00Z',11,${3000-Math.floor(i/2)*100},6,'hard')`).join(',')}`);
entries=await board('lobster');assert.equal(entries.length,10);assert.deepEqual(entries.slice(0,3).map(e=>e.rank),[1,1,3]);assert.ok(entries.every((e,i)=>!i||entries[i-1].score>=e.score));
const unlimited=await start('');await age(unlimited,30);
const many=await api('/api/public/game/finish',{gameId:unlimited.gameId,caught:12,score:999999});assert.equal(many.status,200);assert.equal(many.data.score,1320);assert.equal(many.data.coupon,undefined);
const shoes=await start('');await age(shoes,30);
assert.equal((await api('/api/public/game/finish',{gameId:shoes.gameId,caught:6,boots:-1})).status,400);
assert.equal((await api('/api/public/game/finish',{gameId:shoes.gameId,caught:6,boots:2,score:999999})).data.score,560);
const lobster=await start('',key(),'lobster','net');await age(lobster,30);
assert.equal((await api('/api/public/game/finish',{gameId:lobster.gameId,caught:6,boots:2})).data.score,1760,'lobster bonus and shoe penalty are recomputed by server');
const exact=await start('',key(),'shrimp','rod');await age(exact,30);const exactResult=await finish(exact,8);assert.equal(exactResult.data.score,2000);assert.equal(exactResult.data.eligible,true);
const below=await start('',key(),'shrimp','rod');await age(below,30);const belowResult=await api('/api/public/game/finish',{gameId:below.gameId,caught:8,boots:1});assert.equal(belowResult.data.score,1950);assert.equal(belowResult.data.eligible,false);
console.log('PASS: tool scoring, rankings, one score per session, privacy, and no automatic game coupon.');
