import { randomUUID } from 'node:crypto';
import { prisma } from '../prisma';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';

export async function registerVisitorAudit(app: FastifyInstance, file: string) {
  let db: DatabaseSync;
  try {
    const sqlite = await import('node:sqlite');
    db = new sqlite.DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS visit(
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, ip TEXT NOT NULL, uid TEXT,
        method TEXT, route TEXT, page INTEGER, status INTEGER, device TEXT, browser TEXT);
      CREATE INDEX IF NOT EXISTS visit_at ON visit(at);
      CREATE INDEX IF NOT EXISTS visit_ip_at ON visit(ip,at)`);
  } catch (err) {
    app.log.error({err}, '访客日志不可用');
    return;
  }
  const columns = db.prepare('PRAGMA table_info(visit)').all();
  for (const name of ['alert','region','source','resource']) {
    if (!columns.some(c=>c.name===name)) db.exec(`ALTER TABLE visit ADD COLUMN ${name} TEXT`);
  }
  const insert = db.prepare('INSERT INTO visit(id,at,ip,uid,method,route,page,status,device,browser,alert,region,source,resource) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const regions = new Map<string,string>();
  try {
    if (process.env.VISITOR_REGIONS) {
      const data = JSON.parse(readFileSync(process.env.VISITOR_REGIONS,'utf8'));
      for (const [prefix,label] of Object.entries(data)) if(typeof label==='string') regions.set(prefix,label.slice(0,64));
    }
  } catch { app.log.warn('本地地区库不可用'); }
  const region = (ip:string) => regions.get(ip) || regions.get(ip.split('.').slice(0,3).join('.')+'.*') || '未知';
  const base='/api/admin/visitors';
  const admin={preHandler:app.requireAdmin};
  const bans = new Map<string,{id:string;until:number;reason:string}>();
  await prisma.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS VisitorBlock (ip TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL,until INTEGER NOT NULL,reason TEXT NOT NULL)');
  for(const b of await prisma.$queryRawUnsafe<{ip:string;id:string;until:bigint;reason:string}[]>('SELECT * FROM VisitorBlock')) {
    if(!b.until || Number(b.until)>Date.now()) bans.set(b.ip,{id:b.id,until:Number(b.until),reason:b.reason});
  }
  const positive=z.number().int().min(1).max(500);
  const rules=z.object({requests:positive,pages:positive,details:positive,limits:positive,missing:positive,normalDays:positive.max(30),alertDays:positive.max(90)});
  db.exec('CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY,requests INTEGER, ips INTEGER,pv INTEGER)');
  await prisma.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS VisitorRules (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  const saved=await prisma.$queryRawUnsafe<{data:string}[]>('SELECT data FROM VisitorRules WHERE id=1');
  let config=rules.parse(saved.length?JSON.parse(saved[0]!.data):{requests:100,pages:5,details:30,limits:5,missing:20,normalDays:30,alertDays:90});
  app.addHook('onRequest',async(req,reply)=>{
    const ban=bans.get(req.ip);
    if(ban && (!ban.until || ban.until>Date.now()) && req.url.startsWith('/api/')) return reply.code(403).send({message:'该地址暂时无法访问，请联系管理员'});
  });
  app.get(base+'/controls',admin,async(_,reply)=>{
    reply.header('Cache-Control','no-store');
    return {config,blocks:[...bans.values()].filter(b=>!b.until||b.until>Date.now())};
  });
  app.post(base+'/control',admin,async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const input=z.discriminatedUnion('action',[
      z.object({action:z.literal('rules'),config:rules}),
      z.object({action:z.literal('reveal'),id:z.uuid()}),
      z.object({action:z.literal('unblock'),id:z.uuid()}),
      z.object({action:z.literal('block'),id:z.uuid(),hours:z.union([z.literal(0),z.literal(1),z.literal(24),z.literal(168)]),reason:z.string().trim().min(1).max(150)})
    ]).parse(req.body);
    const id=input.action==='rules'?'rules':input.id;
    const ip=input.action==='unblock'?[...bans].find(([,b])=>b.id===id)?.[0]:db.prepare('SELECT ip FROM visit WHERE id=?').get(id)?.ip;
    if(input.action!=='rules' && typeof ip!=='string') return reply.code(404).send({message:'记录已过期'});
    if(input.action==='block' && ip===req.ip) return reply.code(400).send({message:'不能封禁当前地址'});
    const until=input.action==='block' && input.hours?Date.now()+input.hours*3600000:0;
    const user=req.user!;
    await prisma.$transaction(async tx=>{
      if(input.action==='rules') await tx.$executeRaw`INSERT OR REPLACE INTO VisitorRules VALUES(1,${JSON.stringify(input.config)})`;
      if(input.action==='block') await tx.$executeRaw`INSERT OR REPLACE INTO VisitorBlock VALUES(${ip},${id},${until},${input.reason})`;
      if(input.action==='unblock') await tx.$executeRaw`DELETE FROM VisitorBlock WHERE id=${id}`;
      await tx.adminAuditLog.create({data:{actorId:user.sub,actorNickname:user.nickname||user.sub,action:'visitor.'+input.action,targetType:'Visitor',targetId:id,detail:JSON.stringify(input)}});
    });
    if(input.action==='rules') config=input.config;
    if(input.action==='block') bans.set(String(ip),{id,until,reason:input.reason});
    if(input.action==='unblock') bans.delete(String(ip));
    return input.action==='reveal'?{address:ip}:{ok:true};
  });
  type Hit={at:number;route:string;status:number;page:number;resource:string};
  const hits=new Map<string,Hit[]>();
  const reports=new Map<string,number[]>();
  const pages=z.object({name:z.enum(['home','groups','group','sites','activities','activity','gallery','about','login','terms','privacy','developers','blackhouse','space','me','submit']),source:z.enum(['站内','直接','搜索','外部'])}).strict();
  app.post('/api/visits',{preHandler:app.optionalAuthenticate,bodyLimit:512},async(req,reply)=>{
    const now=Date.now();
    const recent=(reports.get(req.ip)||[]).filter(at=>at>now-60000);
    if(recent.length>=60) return reply.code(429).send({message:'上报过于频繁'});
    if(reports.size>=5000) reports.delete(reports.keys().next().value!);
    reports.set(req.ip,[...recent,now]);
    const event=pages.parse(req.body);
    if(queue.length<5000) queue.push([randomUUID(),now,req.ip,req.user?.sub??null,'PV',event.name,null,204,null,null,null,region(req.ip),event.source,null]);
    return reply.code(204).send();
  });
  const queue: (string|number|null)[][] = [];
  let lost = 0;
  let scheduled: NodeJS.Immediate | undefined;
  function flush() {
    if (lost) app.log.warn({lost}, '访客日志队列已满');
    lost = 0;
    if (!queue.length) return;
    const batch = queue.splice(0, 100);
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const row of batch) insert.run(...row);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* BEGIN failed */ }
      app.log.error({err, lost:batch.length}, '访客日志写入失败');
    }
  }
  function schedule() {
    if (!scheduled && queue.length >= 100) scheduled = setImmediate(() => {
      scheduled = undefined;
      flush();
      schedule();
    });
  }
  function prune() {
    try {
      const now=Date.now();
      db.exec(`INSERT OR REPLACE INTO daily SELECT date(at/1000,'unixepoch','+8 hours'),sum(method!='PV'),count(distinct ip),sum(method='PV') FROM visit WHERE date(at/1000,'unixepoch','+8 hours')<date('now','+8 hours') AND date(at/1000,'unixepoch','+8 hours') NOT IN (SELECT day FROM daily) GROUP BY 1`);
      db.prepare('DELETE FROM visit WHERE (alert IS NULL AND at < ?) OR (alert IS NOT NULL AND at < ?)').run(now-config.normalDays*86400000,now-config.alertDays*86400000);
      for(const [ip,b] of bans) if(b.until && b.until<=now) bans.delete(ip);
      void prisma.$executeRaw`DELETE FROM VisitorBlock WHERE until>0 AND until<=${now}`.catch(()=>app.log.warn('过期封禁清理失败'));
    }
    catch (err) { app.log.error({err}, '访客日志清理失败'); }
  }
  prune();
  const cleanup = setInterval(prune, 3600000).unref();
  const timer = setInterval(flush, 1000).unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    clearInterval(cleanup);
    if (scheduled) clearImmediate(scheduled);
    while (queue.length) flush();
    db.close();
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'OPTIONS' || !req.url.startsWith('/api/') || !isIP(req.ip)) return;
    const route = req.routeOptions.url || 'unknown';
    if (/^\/api\/(health|uploads?|admin\/visitors|visits)(\/|$)/.test(route)) return;
    if (queue.length >= 5000) { lost++; return; }
    const page = (req.query as {page?:unknown} | undefined)?.page;
    const ua = req.headers['user-agent'] || '';
    const device = /Android|iPhone|iPad|Windows|Macintosh|Linux/i.exec(ua)?.[0] ?? '未知';
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|Chrome|Safari/i.exec(ua)?.[0] ?? '未知';
    const at=Date.now();
    const param=(req.params as {id?:unknown})?.id;
    const resource=/^\/api\/(groups|sites|activities|gallery)\/:id$/.test(route)&&typeof param==='string'&&/^[\w-]{1,64}$/.test(param)?param:'';
    const history=(hits.get(req.ip)||[]).filter(h=>h.at>at-600000).slice(-500);
    history.push({at,route,status:reply.statusCode,page:typeof page==='string'&&/^\d{1,6}$/.test(page)?Number(page):0,resource});
    if(hits.size>=5000) hits.delete(hits.keys().next().value!);
    hits.set(req.ip,history);
    const minute=history.filter(h=>h.at>at-60000);
    const sequence=minute.filter(h=>h.route===route&&h.page&&h.at>at-15000).slice(-config.pages);
    const alert=minute.length>config.requests?'高频请求':history.filter(h=>h.status===429).length>=config.limits?'频繁限流':minute.filter(h=>h.status===404).length>=config.missing?'大量未找到':new Set(minute.filter(h=>h.resource).map(h=>h.route+h.resource)).size>=config.details?'批量详情':sequence.length===config.pages&&sequence.every((h,i)=>!i||h.page===sequence[i-1]!.page+1)?'连续翻页':null;
    queue.push([randomUUID(), at, req.ip, req.user?.sub ?? null, req.method, route,
      typeof page === 'string' && /^[1-9]\d{0,5}$/.test(page) ? Number(page) : null,
      reply.statusCode, device, browser,alert,region(req.ip),null,resource]);
    schedule();
  });
  app.get('/api/admin/visitors/stats', {preHandler: app.requireAdmin}, async (_, reply) => {
    reply.header('Cache-Control','no-store');
    const now = Date.now();
    const day = 86400000;
    const offset = 8 * 3600000;
    const today = Math.floor((now + offset) / day) * day - offset;
    const start = today - 29 * day;
    const daily = db.prepare(`SELECT CAST((at-?)/86400000 AS INTEGER) AS d,
      count(*) AS requests, count(distinct ip) AS ips, count(uid) AS verified,
      count(distinct CASE WHEN status=429 THEN ip END) AS limited
      FROM visit WHERE method!='PV' AND at BETWEEN ? AND ? GROUP BY d`).all(start,start,now);
    const trend = Array.from({length:30}, (_,d) => ({
      date:new Date(start + d*day + offset).toISOString().slice(0,10),
      requests:0, ips:0, verified:0, limited:0, ...daily.find(row => row.d === d),
    }));
    const active = db.prepare('SELECT count(distinct ip) AS n FROM visit WHERE at>=?').get(now-300000)?.n;
    const top = db.prepare(`SELECT route,count(*) AS n FROM visit WHERE method!='PV' AND at>=?
      GROUP BY route ORDER BY n DESC LIMIT 5`).all(today);
    const summary=db.prepare(`SELECT coalesce(sum(method='PV'),0) pv,count(distinct CASE WHEN alert IS NOT NULL THEN ip END) flagged FROM visit WHERE at>=?`).get(today);
    const popular=db.prepare(`SELECT route,count(*) n FROM visit WHERE method='PV' AND at>=? GROUP BY route ORDER BY n DESC LIMIT 5`).all(today);
    const areas=db.prepare(`SELECT coalesce(region,'未知') label,count(distinct ip) n FROM visit WHERE at>=? GROUP BY 1 ORDER BY n DESC LIMIT 5`).all(today);
    return {trend,active,top,...summary,popular,areas};
  });
  app.get<{Querystring:{page?:string,days?:string,filter?:string}}>('/api/admin/visitors', {preHandler: app.requireAdmin}, async (req, reply) => {
    reply.header('Cache-Control','no-store');
    const {page='1',days='30',filter='all'} = req.query;
    if (!/^[1-9]\d{0,5}$/.test(page) || !['1','7','30'].includes(days)) return reply.code(400).send({message:'分页参数错误'});
    const condition = filter==='flagged'?'alert IS NOT NULL':filter==='limited' ? 'status=429' : filter==='verified' ? 'uid IS NOT NULL' : filter==='unknown' ? 'uid IS NULL' : '1';
    const rows = db.prepare(`SELECT min(id) AS id, ip, count(*) AS requests, min(at) AS firstAt,
      max(region) region,max(alert) alert,count(uid) AS verified, sum(status=429) AS limited, max(at) AS lastAt FROM visit
      WHERE at>=? AND ${condition} GROUP BY ip ORDER BY lastAt DESC, ip LIMIT 21 OFFSET ?`)
      .all(Date.now()-Number(days)*86400000,(Number(page)-1)*20);
    return rows.map(({ip,...row}) => ({...row, address: String(ip).includes(':')
      ? String(ip).split(':').slice(0,2).join(':') + ':…' : String(ip).split('.').slice(0,2).join('.') + '.*.*'}));
  });
  app.get<{Params:{id:string}}>('/api/admin/visitors/:id', {preHandler:app.requireAdmin}, async (req,reply) => {
    reply.header('Cache-Control','no-store');
    return db.prepare(`SELECT at,uid,method,route,page,status,device,browser,alert,resource,source FROM visit
      WHERE ip=(SELECT ip FROM visit WHERE id=?) ORDER BY at DESC LIMIT 100`).all(req.params.id);
  });
}
