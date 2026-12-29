import {useEffect,useState} from 'react';
import {BadgeCheck} from 'lucide-react';
import {api} from '../lib/api';

const queue=new Map<number,Set<(title:string)=>void>>();
function flush(){
 const batch=Array.from(queue.entries());queue.clear();
 for(let i=0;i<batch.length;i+=100){
  const entries=batch.slice(i,i+100);
  void api.get<Record<string,string>>('/api/creator/titles',{uids:entries.map(([id])=>id).join(',')}).then(data=>{
    for(const [id,list] of entries) list.forEach(fn=>fn(data?.[id]||''));
  }).catch(()=>{});
 }
}
export function CreatorMark({uid}:{uid?:number|null}){
 const [title,setTitle]=useState('');const [open,show]=useState(false);
 useEffect(()=>{
  setTitle('');show(false);if(!uid)return;
  if(!queue.size)queueMicrotask(flush);
  const list=queue.get(uid)??new Set<(title:string)=>void>();queue.set(uid,list);list.add(setTitle);
  return ()=>{list.delete(setTitle)};
 },[uid]);
 if(!title)return null;
 const label=`认证创作者 · ${title}`;
 return <span role="button" tabIndex={0} aria-label={label} aria-expanded={open} title={label} className="ml-1 inline-flex cursor-pointer items-center gap-1 align-middle text-sm" onBlur={()=>show(false)} onClick={e=>{e.preventDefault();e.stopPropagation();show(!open)}} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();show(!open)}if(e.key==='Escape')show(false)}}><BadgeCheck size={18} className="fill-yellow-500 text-stone-950"/>{open&&label}</span>
}
