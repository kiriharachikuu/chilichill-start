import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {api} from '../lib/api';

type Entry={status:string;title:string;reason:string;version:string;materials:string;user:{uid:number;nickname:string}};
const fields=[['name','创作者名称',50],['field','创作领域',40],['intro','个人介绍',500],['work','代表作品链接（https://）',500],['proof','归属证明（账号验证说明或脱敏截图链接）',1000]] as const;
const input='mt-1 block w-full rounded-xl border border-current/20 bg-transparent p-3';
const button='rounded-full bg-amber px-5 py-2 font-semibold text-black disabled:opacity-50';
export default function CreatorPage({admin=false}:{admin?:boolean}){
 const [page,go]=useState(1),[revision,reload]=useState(0),[busy,lock]=useState(false),[message,notify]=useState('');
 const [rows,set]=useState<Entry[]|null>(null);
 const path=admin?'/api/admin/creators':'/api/creator';
 useEffect(()=>{
  let live=true;set(null);
  const load=admin?api.get<Entry[]>(path,{page}):api.get<{record:Entry|null}>(path).then(({record})=>record?[record]:[]);
  load.then(data=>{if(live)set(data)}).catch(()=>{if(live)notify('无法加载，请检查登录状态和权限。')});
  return ()=>{live=false};
 },[admin,page,path,revision]);
 async function save(body:object){
  lock(true);notify('');
  try{await api.post(path,body);notify('操作成功');reload(n=>n+1)}catch(e){notify(e instanceof Error?e.message:'提交失败，请重试')}finally{lock(false)}
 }
 function decision(action:'approve'|'grant'|'reject'|'revoke',row?:Entry){
  const positive=action==='approve'||action==='grant';
  return <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void save({action,uid:row?.user.uid??Number(f.get('uid')),version:row?.version,value:f.get('value')})}}>
   {!row&&<label>用户 UID<input className={input} name="uid" required pattern="[0-9]+" inputMode="numeric"/></label>}
   <label className="grow">{positive?'公开认证头衔':'原因（将通知本人）'}<input className={input} required name="value" maxLength={positive?40:200}/></label>
   <button disabled={busy} className={button}>{({approve:'通过认证',grant:'直接授予',reject:'驳回申请',revoke:'撤销认证'})[action]}</button>
  </form>
 }
 const mine=rows?.[0];
 return <section className="mx-auto max-w-3xl space-y-6 p-4 text-ink sm:p-8">
 {!admin&&<Link to="/me">返回个人中心</Link>}
 <h1 className="text-2xl font-bold">创作者认证</h1>
 <p role="status">{message||(!rows?'加载中…':'')}</p>
 {!rows&&message&&<button onClick={()=>reload(n=>n+1)}>重新加载</button>}
 {rows&&admin&&<>{decision('grant')}<h2 className="font-bold">待审核与已认证用户</h2>
 {!rows.length&&<p>本页暂无记录</p>}
 {rows.map(row=><article key={row.version} className="space-y-4 break-all rounded-2xl border border-current/20 p-5">
 <h3 className="font-bold">{row.user.nickname} · UID {row.user.uid} · {row.status} {row.title}</h3>
 {row.status==='待审核'?<>{fields.map(([key,label])=><p key={key}>{label}：{JSON.parse(row.materials)[key]}</p>)}{decision('approve',row)}{decision('reject',row)}</>:decision('revoke',row)}
 </article>)}<div className="flex justify-between"><button disabled={page===1} onClick={()=>go(page-1)}>上一页</button>第 {page} 页<button disabled={rows.length<20} onClick={()=>go(page+1)}>下一页</button></div></>}
 {rows&&!admin&&<>{mine&&<p className="break-all font-semibold">{mine.status} {mine.title||mine.reason}</p>}
 {(!mine||['已撤销','已驳回'].includes(mine.status))&&<form className="space-y-5" onSubmit={e=>{e.preventDefault();void save(Object.fromEntries(new FormData(e.currentTarget)))}}>
 <p>通过后，昵称旁将显示金色认证标识。申请材料仅本人和管理员可见，请勿提交身份证、密码等敏感信息。</p>
 {fields.map(([key,label,max])=><label key={key} className="block">{label}<textarea className={input} rows={max>500||key==='intro'?4:1} required name={key} maxLength={max} defaultValue={mine?.materials?JSON.parse(mine.materials)[key]:''}/></label>)}
 <button className={button} disabled={busy}>{mine?'重新申请':'提交申请'}</button></form>}</>}
 </section>
}
