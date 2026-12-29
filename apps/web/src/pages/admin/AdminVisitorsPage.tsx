import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import Button from '../../components/Button';

type Counts = { requests:number; verified:number; limited:number };
type Stats = {pv:number;flagged:number;popular:{route:string;n:number}[];areas:{label:string;n:number}[]; active:number; trend:(Counts & {date:string; ips:number})[]; top:{route:string;n:number}[] };
type Visitor = Counts & {region:string;alert:string;id:string;address:string;firstAt:number;lastAt:number};
type Visit = {at:number;uid:string|null;method:string;route:string;page:number|null;status:number;device:string;browser:string};
const panel = 'rounded-2xl border border-white/10 bg-white/[0.03] p-4';
const time = (at:number) => new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});

function useReport<T>(path:string, version:number) {
  const [data,setData] = useState<T>();
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setData(undefined);
    setFailed(false);
    api.get<T>('/api/admin/visitors'+path).then(value => {
      if (alive) setData(value);
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive=false; };
  },[path,version]);
  return {data,failed};
}

function Timeline({id}:{id:string}) {
  const {data,failed}=useReport<(Visit & {source:string;alert:string;resource:string})[]>('/'+id,0);
  if (!data) return <p role="status">{failed?'时间线加载失败，请收起后重试':'正在加载时间线…'}</p>;
  return <div className="max-h-80 overflow-auto p-3 text-xs">
    <p className="text-muted">{data.length?'该地址最近 100 条以内的记录，不受列表筛选影响':'暂无记录'}</p>
    {data.map((e,i)=><div key={i} className="mt-3 border-l-2 border-amber/40 pl-3 break-all">
      <span className={e.status>=400?'text-amber':'text-mint'}>{e.status}</span> {e.method} {e.route} {e.page && `第 ${e.page} 页`}
      <p className="mt-1 text-muted">{time(e.at)} · {e.source || `${e.device} / ${e.browser}`} · {e.uid || '未识别账号'} {e.resource} {e.alert}</p>
    </div>)}
  </div>;
}

function Overview({stats}:{stats:Stats}) {
  const [days,setDays]=useState(7);
  const series=stats.trend.slice(-days);
  const today=series[series.length-1]!;
  const peak=Math.max(1,...series.map(d=>d.requests));
  return <>
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Object.entries({'今日独立 IP':today.ips,'今日 API 请求':today.requests,'近 5 分钟活跃 IP':stats.active,'今日触发限流 IP':today.limited}).map(([label,value])=>
        <div key={label} className={panel}><dt className="text-xs text-muted">{label}</dt><dd className="mt-2 text-2xl font-semibold tabular-nums">{value.toLocaleString()}</dd></div>)}
    </dl>
    <section className={panel}><p>今日页面浏览 {stats.pv} 次 · 异常 IP {stats.flagged} 个</p><p className="text-sm text-muted">热门页面：{stats.popular.map(t=>`${t.route} ${t.n}`).join(' · ')||'暂无'}</p><p className="text-sm text-muted">地区分布：{stats.areas.map(t=>`${t.label} ${t.n}`).join(' · ')||'暂无'}</p></section>
    <div className="grid gap-4 lg:grid-cols-5">
      <section className={panel+' min-w-0 lg:col-span-3'}>
        <div className="flex justify-between"><h3>请求趋势</h3><button className="text-sm text-amber" onClick={()=>setDays(days===7?30:7)}>切换到 {days===7?30:7} 天</button></div>
        <div className="mt-4 flex gap-1 overflow-x-auto pb-2">
          {series.map(d=><div key={d.date} className="min-w-12 flex-1 text-center text-xs tabular-nums">
            <div className="flex h-28 flex-col items-center justify-end">{d.requests}<div className="mt-1 w-5 rounded-t bg-amber/80" style={{height:80*d.requests/peak}} /></div>
            <div className="mt-2 text-muted">{d.date.slice(5)}</div><div className="text-mint">{d.ips} IP</div>
          </div>)}
        </div>
        <p className="mt-2 text-xs text-muted">今日已识别账号请求 {today.verified} 次 · 未识别 {today.requests-today.verified} 次</p>
      </section>
      <section className={panel+' lg:col-span-2'}><h3>今日热门接口</h3>
        {!stats.top.length && <p className="mt-4 text-muted">暂无请求</p>}
        {stats.top.map(t=><div key={t.route} className="mt-3 flex justify-between gap-3 text-sm"><span className="break-all text-muted">{t.route}</span><b>{t.n}</b></div>)}
      </section>
    </div>
  </>;
}

const labels:Record<string,string>={requests:'每分钟请求数',pages:'15 秒连续页数',details:'每分钟不同详情数',limits:'10 分钟限流次数',missing:'每分钟 404 次数',normalDays:'普通保留天数（最多 30）',alertDays:'异常保留天数（最多 90）'};
type Controls={config:Record<string,number>;blocks:{id:string;until:number;reason:string}[]};
function Visitors() {
  const [message,notify]=useState('');
  const [address,reveal]=useState('');
  const [busy,setBusy]=useState(false);
  async function control(body:Record<string,unknown>){
    setBusy(true);notify('');reveal('');
    try{
      const result=await api.post<{address?:string}>('/api/admin/visitors/control',body);
      if(result.address) reveal(`${body.id}:${result.address}`);
      else {notify('操作已保存');refresh(v=>v+1);setOpen('');}
    }catch(e){notify(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}
  }
  const [version,refresh]=useState(0);
  const [days,setDays]=useState('1');
  const [filter,setFilter]=useState('all');
  const [page,setPage]=useState(1);
  const [open,setOpen]=useState('');
  const stats=useReport<Stats>('/stats',version);
  const controls=useReport<Controls>('/controls',version);
  const list=useReport<Visitor[]>(`?days=${days}&filter=${filter}&page=${page}`,version);
  const select='rounded-lg border border-white/10 bg-transparent px-2 py-2 text-sm [&>option]:text-black';
  return <div className="min-w-0 space-y-4 text-ink">
    <header className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">访客管理</h2><p className="mt-1 text-xs text-muted">北京时间 · API 请求不等于页面浏览量，同一 IP 可由多人使用</p></div>
      <Button onClick={()=>refresh(v=>v+1)}>刷新</Button></header>
    {(stats.failed||list.failed) && <p role="alert" className="text-amber">加载失败，请检查后端 VISITOR_AUDIT_DB 配置和日志库状态后刷新。</p>}
    {stats.data ? <Overview stats={stats.data}/> : !stats.failed && <p role="status">正在汇总访问数据…</p>}
    <section className={panel}>
      {controls.data && <details className="mb-4"><summary className="cursor-pointer">异常规则与封禁管理 · {controls.data.blocks.length} 条生效中</summary>
        <form className="my-3 grid gap-3 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();void control({action:'rules',config:Object.fromEntries(Array.from(new FormData(e.currentTarget).entries(),([k,v])=>[k,Number(v)]))});}}>
          {Object.entries(controls.data.config).map(([k,v])=><label key={k}>{labels[k]} <input className={select+' w-20'} name={k} defaultValue={v} type="number" min={1} max={k==='normalDays'?30:k==='alertDays'?90:500} required/></label>)}
          <Button type="submit" disabled={busy}>保存规则</Button>
        </form>
        {controls.data.blocks.map(b=><div key={b.id} className="my-2 break-all">{b.id.slice(0,8)} · {b.reason} · {b.until?time(b.until):'永久'} <Button disabled={busy} onClick={()=>void control({action:'unblock',id:b.id})}>解除封禁</Button></div>)}
      </details>}
      <p role="status">{controls.failed?'规则加载失败':message}</p>
      <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto">访客列表</h3>
        <select aria-label="列表时间范围" className={select} value={days} onChange={e=>{setDays(e.target.value);setPage(1);setOpen('');}}><option value="1">近 24 小时</option><option value="7">近 7 天</option><option value="30">近 30 天</option></select>
        <select aria-label="事件类型" className={select} value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);setOpen('');}}><option value="all">全部事件</option><option value="flagged">异常事件</option><option value="verified">已识别账号</option><option value="unknown">未识别账号</option><option value="limited">触发限流</option></select>
      </div>
      {!list.data && !list.failed && <p role="status">加载中…</p>}
      {list.data?.length===0 && <p className="py-8 text-center text-muted">此范围内没有匹配的访问记录</p>}
      {list.data?.slice(0,20).map(v=><div key={v.id} className="mt-3 border-t border-white/10">
        <button aria-expanded={open===v.id} className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left text-sm" onClick={()=>setOpen(open===v.id?'':v.id)}>
          <span><b>{v.address}</b> · {v.requests} 次 {v.limited>0 && <span className="text-amber">限流 {v.limited} 次</span>}<small className="mt-1 block text-muted">首次 {time(v.firstAt)} · 最近 {time(v.lastAt)}</small></span>
          <span className="text-amber">{open===v.id?'收起':'查看时间线'}</span>
        </button>
        <small>{v.region} <span className="text-amber">{v.alert}</span></small>
        {open===v.id && <><Timeline id={v.id}/>
          <Button disabled={busy} onClick={()=>void control({action:'reveal',id:v.id})}>查看完整 IP（留痕）</Button>
          {address.startsWith(v.id+':') && <span>{address.slice(v.id.length+1)}</span>}
          <form className="my-3 flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void control({action:'block',id:v.id,hours:Number(f.get('hours')),reason:f.get('reason')});}}>
            <input required name="reason" maxLength={150} placeholder="封禁原因" className={select}/><select aria-label="封禁时间" className={select} name="hours"><option value="1">1 小时</option><option value="24">24 小时</option><option value="168">7 天</option><option value="0">永久</option></select>
            <label><input type="checkbox" required/> 已核实共享 IP 影响</label><Button type="submit" disabled={busy}>确认封禁</Button>
          </form></>}
      </div>)}
      <div className="mt-4 flex items-center justify-end gap-3 text-sm"><Button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</Button>{page}<Button disabled={!list.data || list.data.length<=20} onClick={()=>setPage(page+1)}>下一页</Button></div>
    </section>
  </div>;
}

export default function AdminVisitorsPage() {
  const {user}=useAuth();
  return user?.role==='ADMIN'?<Visitors/>:<p>仅管理员可查看访客记录。</p>;
}
