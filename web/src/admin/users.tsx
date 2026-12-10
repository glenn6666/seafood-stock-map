import {useEffect,useState} from "react";
import {inventoryFetch} from "../lib/pages-api";
import {errorText} from "../lib/api-config";
type U={id:string;username:string;displayName:string;role:"admin"|"staff";active:boolean};
const J={"Content-Type":"application/json"};
import type {Me} from "../main";
export default function Users({me,onLegacyDisabled}:{me:Me;onLegacyDisabled:()=>void}){
 const [legacy,setLegacy]=useState<boolean|null>(null);
 const loadLegacy=()=>inventoryFetch("/api/settings/legacy-token").then(async r=>r.ok&&setLegacy((await r.json()).enabled));
 useEffect(()=>{loadLegacy()},[]);
 async function setLegacyEnabled(enabled:boolean){
  if(!enabled&&!confirm("停用原管理密碼後，任何人都無法再用它登入或操作（包括目前用它登入的裝置）。確定停用？"))return;
  const r=await inventoryFetch("/api/settings/legacy-token",{method:"POST",headers:J,body:JSON.stringify({enabled})});
  if(!r.ok){setMsg(await errorText(r));return}setMsg(enabled?"已重新啟用原管理密碼":"已停用原管理密碼");setLegacy(enabled);if(!enabled)onLegacyDisabled();
 }
 const [users,setUsers]=useState<U[]>([]),[msg,setMsg]=useState(""),[f,setF]=useState({username:"",displayName:"",password:"",role:"staff"});
 const [edit,setEdit]=useState<{id:string;displayName:string;username:string}|null>(null),[busy,setBusy]=useState(false);
 const load=()=>inventoryFetch("/api/users").then(async r=>r.ok?setUsers((await r.json()).users):setMsg(await errorText(r)));
 useEffect(()=>{load()},[]);
 async function patch(u:U,body:object,ok:string){const r=await inventoryFetch(`/api/users/${u.id}`,{method:"PATCH",headers:J,body:JSON.stringify(body)});setMsg(r.ok?ok:await errorText(r));load()}
 async function add(e:React.FormEvent){e.preventDefault();const r=await inventoryFetch("/api/users",{method:"POST",headers:J,body:JSON.stringify(f)});if(r.ok){setF({username:"",displayName:"",password:"",role:"staff"});setMsg("已新增帳號")}else setMsg(await errorText(r));load()}
 async function saveName(e:React.FormEvent,u:U){
  e.preventDefault();if(!edit)return;
  const displayName=edit.displayName.trim(),username=edit.username.trim();
  if(!displayName){setMsg("顯示名稱不能空白");return}
  if([...displayName].length>40){setMsg("顯示名稱最多 40 個字");return}
  if(!/^[A-Za-z0-9_.-]{3,40}$/.test(username)){setMsg("帳號需為 3～40 個英數字元（可含 _ . -）");return}
  const body:Record<string,string>={};
  if(displayName!==u.displayName)body.displayName=displayName;
  if(username.toLowerCase()!==u.username)body.username=username;
  if(!Object.keys(body).length){setEdit(null);return}
  if(body.username&&!confirm(`確定把帳號「${u.username}」改成「${username.toLowerCase()}」？之後要用新帳號登入。`))return;
  setBusy(true);
  const r=await inventoryFetch(`/api/users/${u.id}`,{method:"PATCH",headers:J,body:JSON.stringify(body)});
  setBusy(false);
  if(!r.ok){setMsg(await errorText(r));return}
  setMsg("已更新名稱");setEdit(null);load();
 }
 async function remove(u:U){
  const name=u.displayName||u.username;
  if(!confirm(`確定刪除帳號「${name}」（帳號：${u.username}）？\n刪除後這個帳號就不能再登入，也會從清單移除；過去的訂單、記帳等紀錄會保留。`))return;
  setBusy(true);
  const r=await inventoryFetch(`/api/users/${u.id}/delete`,{method:"POST"});
  setBusy(false);
  setMsg(r.ok?`已刪除帳號「${name}」`:await errorText(r));
  if(r.ok&&edit?.id===u.id)setEdit(null);
  load();
 }
 const isSelf=(u:U)=>!me.legacy&&!!me.username&&me.username===u.username;
 return <main className="admin-page"><h1>帳號管理</h1>{msg&&<p className="admin-msg" role="status">{msg}</p>}
  <section className="admin-card"><h2>原管理密碼（INVENTORY_TOKEN）</h2>
   <p className="admin-hint">狀態：<strong>{legacy===null?"讀取中":legacy?"啟用中（具管理員權限）":"已停用"}</strong>。建議所有人改用個人帳號後停用。</p>
   {legacy?<button className="danger" onClick={()=>setLegacyEnabled(false)}>停用原管理密碼</button>:legacy===false&&!me.legacy&&<button onClick={()=>setLegacyEnabled(true)}>重新啟用</button>}</section>
  <form className="admin-card admin-form" onSubmit={add}><h2>新增帳號</h2>
   <input placeholder="帳號（英數）" value={f.username} onChange={e=>setF({...f,username:e.target.value})} required autoCapitalize="none"/>
   <input placeholder="顯示名稱" value={f.displayName} onChange={e=>setF({...f,displayName:e.target.value})}/>
   <input type="password" placeholder="密碼（至少 8 字）" value={f.password} onChange={e=>setF({...f,password:e.target.value})} required/>
   <select value={f.role} onChange={e=>setF({...f,role:e.target.value})}><option value="staff">店員</option><option value="admin">管理員</option></select>
   <button>新增</button></form>
  <div className="admin-list">{users.map(u=><div key={u.id} className={"admin-card"+(u.active?"":" muted")}>
   <div className="row"><strong>{u.displayName||u.username}</strong><span className="tag">{u.role==="admin"?"管理員":"店員"}</span>{!u.active&&<span className="tag warn">已停用</span>}{isSelf(u)&&<span className="tag">你</span>}</div>
   <small>帳號：{u.username}</small>
   {edit?.id===u.id?<form className="admin-form user-edit" onSubmit={e=>saveName(e,u)}>
    <label>顯示名稱<input value={edit.displayName} onChange={e=>setEdit({...edit,displayName:e.target.value})} maxLength={40} autoFocus/></label>
    <label>帳號（登入用，英數）<input value={edit.username} onChange={e=>setEdit({...edit,username:e.target.value})} autoCapitalize="none" autoComplete="off"/></label>
    <div className="actions"><button className="primary" disabled={busy}>儲存</button><button type="button" onClick={()=>setEdit(null)}>取消</button></div>
   </form>:<div className="actions">
    <button onClick={()=>patch(u,{active:!u.active},u.active?"已停用，該帳號登入立即失效":"已啟用")}>{u.active?"停用":"啟用"}</button>
    <button onClick={()=>{const p=prompt(`為 ${u.username} 設定新密碼（至少 8 字）`);if(p)patch(u,{password:p},"已重設密碼，原登入已失效")}}>重設密碼</button>
    <button onClick={()=>patch(u,{role:u.role==="admin"?"staff":"admin"},"已變更角色")}>改為{u.role==="admin"?"店員":"管理員"}</button>
    <button onClick={()=>{setMsg("");setEdit({id:u.id,displayName:u.displayName||u.username,username:u.username})}}>改名稱</button>
    {!isSelf(u)&&<button className="danger" disabled={busy} onClick={()=>remove(u)}>刪除</button>}
   </div>}</div>)}</div></main>;
}
